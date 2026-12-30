---
title: "Make 함수 분석 — wildcard·patsubst·foreach·shell"
slug: "tools/build/gnu-make/chapter05-functions"
date: 2026-06-03T09:05:00
description: "소스 파일을 추가하거나 지웠는데 Make는 성공이라 하고 프로그램은 그대로인 이유를 다섯 경우로 재현하고, wildcard·find·filter-out·sort·patsubst로 믿을 수 있는 소스 목록을 만듭니다."
tags: [make, build, functions]
series: "GNU Make"
seriesOrder: 5
draft: false
topics: ["tools", "tools/build"]
---

## 왜 함수가 필요한가

[Ch 4](/blog/tools/build/gnu-make/chapter04-pattern-rules)의 패턴 규칙으로 컴파일 규칙은 한 줄이 됐습니다. 파일 목록은 아직 손으로 적습니다.

```makefile
SRCS := main.c temp.c humid.c
OBJS := main.o temp.o humid.o
```

파일이 늘 때마다 두 줄을 같이 고쳐야 합니다. Make의 함수는 이 목록을 디스크에서 읽고 이름을 바꿔 줍니다. `wildcard`는 있는 파일을 찾고, `patsubst`는 이름을 규칙대로 바꿉니다.

```makefile
SRCS := $(wildcard src/*.c)
OBJS := $(patsubst src/%.c,build/%.o,$(SRCS))
```

이제 파일만 넣으면 빌드에 들어갈 것 같습니다. 그런데 새 파일을 넣었는데 프로그램이 그대로이거나, 지운 파일의 코드가 계속 도는 일이 생깁니다. Make는 이때 오류를 내지 않습니다. **내가 보는 폴더와 Make가 가진 목록은 언제 달라질까요?** 이 장은 작은 센서 프로그램에서 다섯 경우를 하나씩 일으키고, 고치면서 함수를 익힙니다. 나머지 함수는 뒤쪽 표에 모았습니다.

출력은 GNU Make 4.4.1, macOS 27.2.1, AppleClang 21에서 얻었습니다. macOS에 들어 있는 `make`는 3.81이므로 `make --version`을 먼저 확인합니다. 예제는 3.81에서도 되지만 메시지 모양과 파일 시각을 비교하는 방식이 다릅니다. Homebrew로 `make`를 설치하면 `gmake`라는 이름으로 새 버전을 쓸 수 있습니다.

## 빠진 파일을 말해 주지 않는 프로그램

센서 드라이버마다 파일이 하나씩 있고, 각 파일은 프로그램이 시작할 때 자기 이름을 스스로 등록합니다. `main.c`는 등록된 이름만 찍습니다.

```c title="src/sensor.h"
#pragma once
void sensor_register(const char *name);
#define SENSOR(id) \
    __attribute__((constructor)) static void reg_##id(void) { sensor_register(#id); }
```

```c title="src/temp.c"
#include "sensor.h"
SENSOR(temp)
```

```c title="src/main.c"
#include <stdio.h>
#include "sensor.h"

static const char *names[8];
static int count;

void sensor_register(const char *name) {
    if (count < 8) names[count++] = name;
}

int main(void) {
    printf("%d sensors:", count);
    for (int i = 0; i < count; i++) printf(" %s", names[i]);
    printf("\n");
}
```

`constructor`는 `main()`보다 먼저 부르라는 GCC와 Clang의 표시입니다. 다른 파일이 `temp.c`의 함수를 직접 부르지 않으므로, 이 파일이 링크에서 빠져도 `undefined reference`가 나지 않습니다. 테스트나 명령, 플러그인을 이렇게 등록하는 프로젝트가 많고, 그런 곳에서는 목록이 틀린 것을 링커가 알려 주지 않습니다.

```makefile title="Makefile"
CPPFLAGS := -Isrc

SRCS := $(wildcard src/*.c)
OBJS := $(patsubst src/%.c,build/%.o,$(SRCS))

build/app: $(OBJS)
	$(CC) -o $@ $^

$(OBJS): build/%.o: src/%.c
	@mkdir -p $(@D)
	$(CC) $(CPPFLAGS) -c $< -o $@
```

```text
$ make && ./build/app
cc -Isrc -c src/main.c -o build/main.o
cc -Isrc -c src/temp.c -o build/temp.o
cc -o build/app build/main.o build/temp.o
1 sensors: temp
```

## 하위 폴더의 파일이 빠진다

`src/i2c/humid.c`를 `SENSOR(humid)`로 추가했습니다.

```text
$ make
make: 'build/app' is up to date.
$ ./build/app
1 sensors: temp
```

`wildcard`의 `*`는 `/`를 넘지 않습니다. 그래서 `src/*.c`는 바로 아래만 봅니다. 셸에서 쓰던 습관으로 `src/**/*.c`라고 적어도 모든 깊이를 찾지 않습니다. Make에서 `**`는 `*`와 같아서 **정확히 한 단계 아래**만 찾습니다. 이번에는 `src/main.c`와 `src/temp.c`가 빠지고 `humid.c`만 남아 링크 오류가 납니다.

깊이를 모르면 `shell` 함수로 `find`를 부릅니다. `shell`은 명령의 출력을 가져오면서 줄바꿈을 공백으로 바꿔 목록으로 만듭니다. `find`는 순서를 약속하지 않으므로 `sort`로 고정합니다. 링크 순서가 실행할 때마다 달라지지 않게 하려는 것입니다.

```makefile
SRCS := $(sort $(shell find src -name '*.c'))
```

```text
cc -Isrc -c src/i2c/humid.c -o build/i2c/humid.o
cc -o build/app build/i2c/humid.o build/main.o build/temp.o
```

`:=`로 받는 것도 중요합니다. `=`로 적으면 `$(SRCS)`를 쓸 때마다 `find`가 다시 돕니다([Ch 3](/blog/tools/build/gnu-make/chapter03-variables)). 반대로 폴더가 하나뿐이고 깊어질 일이 없다면 `wildcard`가 더 간단하고, 셸을 띄우지 않습니다.

## 이름이 같은 파일이 서로를 가린다

폴더를 나누면 `src/temp.c`와 `src/i2c/temp.c`처럼 이름이 겹치기 쉽습니다. 뒤의 파일은 `SENSOR(temp_i2c)`입니다. 위의 `patsubst`는 폴더를 살려 `build/temp.o`와 `build/i2c/temp.o`를 따로 만드니 괜찮습니다. 문제는 오브젝트를 한 폴더에 모으려고 `notdir`로 경로를 떼는 Makefile입니다.

```makefile
VPATH := src src/i2c
OBJS := $(addprefix build/,$(notdir $(SRCS:.c=.o)))

build/%.o: %.c
	@mkdir -p $(@D)
	$(CC) $(CPPFLAGS) -c $< -o $@
```

소스가 네 개인데 `$(info OBJS=[$(OBJS)])`로 찍어 보면 목록에는 `build/temp.o`가 두 번 들어갑니다. Make는 같은 타겟을 한 번만 만들고 `$^`에서도 중복을 지웁니다. `VPATH`에서 먼저 찾은 `src/temp.c`만 컴파일되고, 오류 없이 센서 하나가 사라집니다.

```text
OBJS=[build/humid.o build/temp.o build/main.o build/temp.o]
...
cc -o build/app build/humid.o build/temp.o build/main.o
2 sensors: humid temp
```

폴더 구조를 그대로 옮기는 `patsubst src/%.c,build/%.o`를 쓰면 겹칠 일이 없습니다. 파일마다 폴더가 필요하므로 레시피에 `@mkdir -p $(@D)`를 둡니다. 한 폴더에 모아야 하는 사정이 있다면 겹친 이름을 세어서 막습니다. `sort`는 중복을 지우므로 개수가 달라지면 겹친 것입니다.

```makefile
$(if $(filter-out $(words $(OBJS)),$(words $(sort $(OBJS)))),$(error duplicate object names))
```

## 원하지 않는 파일까지 들어온다

`find`는 가리지 않고 다 가져옵니다. `src/i2c/humid_test.c`에 자기 `main()`이 있으면 이번에는 링커가 알려 줍니다.

```text
ld: 1 duplicate symbols
make: *** [Makefile:7: build/app] Error 1
```

이름으로 걸러 냅니다. `filter-out`은 패턴에 맞는 단어를 빼고, `filter`는 맞는 단어만 남깁니다. `%`는 아무 글자나 되고, 단어 전체가 맞아야 합니다.

```makefile
SRCS := $(filter-out %_test.c,$(shell find src -name '*.c'))
TESTS := $(filter %_test.c,$(shell find src -name '*.c'))
```

테스트 파일에 `main()`이 없으면 링크도 성공하고, 테스트 코드가 제품에 들어간 채 끝납니다. 이름 규칙을 먼저 정하고 걸러야 합니다. 편집기가 남긴 `temp_old.c`나 `temp (1).c`도 같은 길로 들어옵니다.

## 빌드 중에 만드는 파일은 첫 빌드에서 빠진다

보정값 파일 `adc.txt`에서 `src/gen_adc.c`를 만드는 규칙을 붙였습니다. `all`이 이 파일을 먼저 만들게 했습니다.

```makefile
all: src/gen_adc.c build/app

src/gen_adc.c: adc.txt
	printf '#include "sensor.h"\nSENSOR(%s)\n' "$$(cat $<)" > $@
```

새로 받은 폴더에서 두 번 빌드한 결과입니다.

```text
$ make
printf '#include "sensor.h"\nSENSOR(%s)\n' "$(cat adc.txt)" > src/gen_adc.c
cc -Isrc -c src/i2c/humid.c -o build/i2c/humid.o
cc -Isrc -c src/main.c -o build/main.o
cc -Isrc -c src/temp.c -o build/temp.o
cc -o build/app build/i2c/humid.o build/main.o build/temp.o
$ ./build/app
2 sensors: humid temp
$ make
cc -Isrc -c src/gen_adc.c -o build/gen_adc.o
cc -o build/app build/gen_adc.o build/i2c/humid.o build/main.o build/temp.o
$ ./build/app
3 sensors: adc0 humid temp
```

`find`는 Makefile을 **읽을 때** 돌고, 파일은 그 뒤 레시피가 돌 때 생깁니다. 첫 빌드의 목록에는 없는 것이 당연합니다. 개발자 PC에는 지난번에 만든 파일이 남아 있어 늘 셋이 나오고, 깨끗한 폴더에서 한 번만 빌드하는 CI(변경마다 자동으로 빌드하는 서버)의 결과물만 센서가 빠집니다.

Make가 만드는 파일은 찾지 말고 이름을 적습니다. 두 번째 빌드부터는 `find`에도 나오므로 `sort`로 합쳐 중복을 지웁니다.

```makefile
FOUND := $(filter-out %_test.c,$(shell find src -name '*.c'))
GENERATED := src/gen_adc.c
SRCS := $(sort $(FOUND) $(GENERATED))
```

## 지운 파일의 코드가 남는다

`src/temp.c`를 폴더에서 빼고 다시 빌드했습니다. 아직 `find`와 `sort`만 쓰는 Makefile입니다.

```text
$ make
make: 'build/app' is up to date.
$ ./build/app
2 sensors: humid temp
```

없는 파일의 센서가 그대로 나옵니다. Make는 타겟보다 새로운 의존 파일이 있을 때만 다시 만듭니다. 목록에서 `temp.o`가 빠졌지만, 남은 파일은 모두 `build/app`보다 오래됐습니다. 다시 링크할 이유가 없습니다. 파일을 더할 때는 새 `.o`가 생기므로 이 문제가 드러나지 않습니다. 브랜치를 바꾼 뒤 동작이 이상하다가 `make clean`을 해서 낫는다면 이 경우를 의심합니다.

목록 자체를 파일로 적어 의존성에 넣으면 해결됩니다. 매번 비교하되 **내용이 달라졌을 때만** 파일을 새로 써서, 평소에는 다시 링크하지 않게 합니다.

```makefile
build/app: $(OBJS) build/objs.txt
	$(CC) -o $@ $(OBJS)

build/objs.txt: FORCE
	@mkdir -p $(@D)
	@echo '$(OBJS)' | cmp -s - $@ || echo '$(OBJS)' > $@
```

`FORCE`는 `FORCE:`라고만 적은 빈 규칙입니다. 위 코드에 이 한 줄을 함께 넣어야 하고, 빠뜨리면 Make가 `FORCE`를 만들 규칙이 없다며 멈춥니다. 그 이름의 파일이 생기지 않으므로 여기에 기대는 규칙은 매번 돕니다. `cmp -s`는 같으면 0을 돌려주므로 `||` 뒤는 다를 때와 파일이 아직 없을 때만 실행됩니다. 링크 레시피에서 `$^` 대신 `$(OBJS)`를 쓴 것은 `objs.txt`까지 링커에 넘기지 않으려는 것입니다.

macOS의 make 3.81은 파일 시각을 초 단위로 봅니다. 앞의 빌드가 끝나고 1초 안에 파일을 더하거나 빼면 다시 링크하지 않았고, 나중에 `make`를 다시 불러도 그대로였습니다. 1초 넘게 띄우면 됐고, 4.4.1에서는 바로 됐습니다.

## 모은 Makefile

![소스 목록이 만들어지는 네 단계. shell find가 디스크의 .c 네 개를 찾고, filter-out이 humid_test.c를 빼고, sort가 만들 파일 gen_adc.c를 더해 정렬하고, patsubst가 build 아래의 .o 이름으로 바꾼다](/images/blog/gnu-make/diagrams/ch05-source-list.svg)

함수마다 목록 하나를 받아 목록 하나를 내놓습니다. 어느 단계에서 틀렸는지 보려면 중간 값을 변수로 나눠 둡니다.

```makefile title="Makefile"
CPPFLAGS := -Isrc
GENERATED := src/gen_adc.c

FOUND := $(filter-out %_test.c,$(shell find src -name '*.c'))
SRCS := $(sort $(FOUND) $(GENERATED))
OBJS := $(patsubst src/%.c,build/%.o,$(SRCS))

$(if $(FOUND),,$(error no .c files under src/))

build/app: $(OBJS) build/objs.txt
	$(CC) -o $@ $(OBJS)

$(OBJS): build/%.o: src/%.c
	@mkdir -p $(@D)
	$(CC) $(CPPFLAGS) -c $< -o $@

# Rewritten only when the list changes, so the program is relinked only then.
build/objs.txt: FORCE
	@mkdir -p $(@D)
	@echo '$(OBJS)' | cmp -s - $@ || echo '$(OBJS)' > $@

src/gen_adc.c: adc.txt
	printf '#include "sensor.h"\nSENSOR(%s)\n' "$$(cat $<)" > $@

.PHONY: FORCE clean show
FORCE:
clean:
	$(RM) -r build $(GENERATED)
show:
	@printf '%s\n' $(words $(SRCS)) $(SRCS)
```

깨끗한 폴더에서 한 번에 셋이 나오고, 다시 `make`를 부르면 아무것도 하지 않습니다. `src/temp.c`를 빼면 링크만 다시 하고, 되돌리면 또 링크합니다.

```text
$ mv src/temp.c ..
$ make && ./build/app
cc -o build/app build/gen_adc.o build/i2c/humid.o build/main.o
2 sensors: adc0 humid
```

`$(if 조건,참,거짓)`은 조건이 빈 문자열이 아니면 참입니다. 폴더 이름을 틀리거나 다른 곳에서 `make`를 불러 목록이 비면 여기서 멈춥니다. `wildcard`도 맞는 파일이 없을 때 조용히 빈 값을 주므로 같은 검사가 필요합니다.

```text
find: src: No such file or directory
Makefile:8: *** no .c files under src/.  Stop.
```

`make show`는 Make가 가진 목록과 개수를 찍습니다. 파일을 넣었는데 반영되지 않으면 소스를 보기 전에 이것부터 확인합니다.

이 Makefile도 헤더가 바뀐 것은 모릅니다. `sensor.h`를 고쳐도 다시 컴파일하지 않으며, 그 처리는 [Ch 6](/blog/tools/build/gnu-make/chapter06-conditionals)의 `-MMD -MP`가 맡습니다. 컴파일 옵션만 바꿨을 때도 다시 빌드하지 않습니다.

### 공백이 든 파일 이름은 쓰지 않는다

Make의 목록은 공백으로 나뉩니다. `src/my file.c`를 넣으면 `src/my`와 `file.c` 두 단어가 됩니다. `wildcard`도 마찬가지이고, 함수로 피할 방법이 없습니다. 소스 이름에는 공백을 넣지 않는 것이 답이고, 아래 메시지가 나오면 이름부터 봅니다.

```text
Makefile:13: target 'src/my' doesn't match the target pattern
```

### 자동으로 찾는 것이 늘 옳은가

목록을 손으로 적는 프로젝트도 많습니다. 파일을 추가한 커밋에 목록 변경이 함께 남고, 실수로 남은 파일이 제품에 들어가지 않습니다. 대신 적는 것을 잊습니다. 드라이버를 자주 추가하고 폴더 전체가 제품에 들어가면 자동 수집이 편하고, 보드마다 들어갈 파일이 다르면 적는 편이 분명합니다. 어느 쪽이든 `objs.txt` 처리는 필요합니다. 손으로 목록에서 지운 파일도 다시 링크되지 않기 때문입니다.

## 규칙까지 찍어 낼 때 — `call`과 `eval`

목록이 아니라 규칙이 되풀이될 때가 있습니다. 버스마다 정적 라이브러리를 하나씩 만든다고 해 봅니다. 이름만 다른 규칙을 `define`에 틀로 적고, `call`로 이름을 채우고, `eval`로 Makefile에 넣습니다. `define`은 여러 줄을 담는 변수이고, `$(1)`은 `call`이 넘긴 첫 인자입니다.

```makefile title="bus.mk"
BUSES := i2c spi
i2c_SRCS := i2c_core.c i2c_dma.c
spi_SRCS := spi_core.c

# $(1): bus name
define bus-library
build/lib$(1).a: $$(patsubst %.c,build/%.o,$$($(1)_SRCS))
	$$(AR) rcs $$@ $$^
endef

$(foreach bus,$(BUSES),$(eval $(call bus-library,$(bus))))

all: $(patsubst %,build/lib%.a,$(BUSES))

build/%.o: %.c
	@mkdir -p $(@D)
	$(CC) -c $< -o $@
```

`foreach`는 목록의 단어를 하나씩 `bus`에 넣고 뒤의 식을 반복합니다. 같은 폴더에 `i2c_core.c`, `i2c_dma.c`, `spi_core.c`를 만들어 두고 `make -f bus.mk all`을 부르면 `libi2c.a`와 `libspi.a`가 생깁니다.

`$$`가 많은 것은 글자가 **두 번** 풀리기 때문입니다. `call`이 한 번, `eval`이 읽은 결과를 규칙으로 쓰면서 한 번입니다. `eval`을 빼고 `$(info $(call bus-library,i2c))`로 찍으면 첫 번째 결과가 보입니다.

```makefile
build/libi2c.a: $(patsubst %.c,build/%.o,$(i2c_SRCS))
	$(AR) rcs $@ $^
```

`$(1)`은 이름으로 바뀌었고 `$$`는 `$` 하나가 됐습니다. 레시피에 `$$` 대신 `$`를 쓰면 `$@`가 `call` 단계에서 빈 값으로 풀려, 실행된 명령이 인자 없는 `ar rcs`가 됩니다. **나중에 풀려야 하는 `$`는 `$$`로** 적고, 안 되면 `eval`을 `info`로 바꿔 틀이 어떻게 채워졌는지 봅니다.

규칙이 두세 개라면 직접 적는 편이 읽기 쉽습니다. 이 방식은 [Buildroot](https://buildroot.org/downloads/manual/manual.html)처럼 수많은 패키지가 `$(eval $(generic-package))` 한 줄로 같은 규칙을 얻을 때 값을 합니다.

### 나뉜 Makefile에서 자기 위치 알기

폴더마다 `module.mk`를 두고 `include`로 모을 때, 각 파일은 `MAKEFILE_LIST`로 자기 폴더를 압니다. 읽은 Makefile의 이름이 차례로 쌓이는 변수라서 마지막 단어가 지금 파일입니다.

```makefile title="mods/foo/module.mk"
THIS_DIR := $(dir $(lastword $(MAKEFILE_LIST)))
SRCS += $(THIS_DIR)foo.c
```

`mods/bar`에도 같은 파일을 두고 둘을 `include`했더니 `SRCS`가 `mods/bar/foo.c mods/bar/bar.c`가 됐습니다. 처음 쓰는 변수에 `+=`를 하면 `=`처럼 풀리지 않은 채 저장되고, 나중에 읽을 때는 `THIS_DIR`이 이미 `mods/bar/`이기 때문입니다. `include`보다 먼저 `SRCS :=`를 한 줄 적으면 `mods/foo/foo.c mods/bar/bar.c`로 바르게 나옵니다. `THIS_DIR`도 `:=`로 적어야 합니다. 폴더를 나누는 구조는 [Ch 6](/blog/tools/build/gnu-make/chapter06-conditionals#makefile-분할-패턴)에서 이어집니다.

## 함수 찾아보기

호출은 `$(이름 인자,인자)`입니다. 인자를 나누는 것은 쉼표뿐이라 **쉼표 뒤의 공백도 값에 들어갑니다**. `$(patsubst %.c, %.o, main.c temp.c)`의 결과는 `[ main.o  temp.o]`로 앞에 공백이 붙습니다. 목록으로 쓰면 괜찮지만 `ifeq`로 비교하면 다르다고 나옵니다. 값이 의심스러우면 `$(info [$(X)])`처럼 대괄호로 감싸 찍습니다.

아래 표의 `FILES`는 `src/main.c src/i2c/humid.c src/i2c/humid_test.c README.md`입니다.

| 하려는 일 | 식 | 결과 |
|-----------|----|------|
| 맞는 것만 남기기 | `$(filter %.c,$(FILES))` | `.c` 세 개 |
| 맞는 것 빼기 | `$(filter-out %_test.c,$(FILES))` | `humid_test.c`만 빠짐 |
| 이름 바꾸기 | `$(patsubst %.c,%.o,main.c.bak)` | `main.c.bak` (단어 전체가 맞아야 함) |
| 짧은 표기 | `$(FILES:src/%.c=build/%.o)` | `patsubst`와 같음 |
| 글자 그대로 바꾸기 | `$(subst .c,.o,main.c.bak)` | `main.o.bak` (어디든 바꿈) |
| 정렬하고 중복 지우기 | `$(sort b.c a.c b.c)` | `a.c b.c` |
| 폴더, 파일 이름 | `$(dir src/i2c/humid.c)`, `$(notdir ...)` | `src/i2c/`, `humid.c` |
| 확장자 떼기, 확장자만 | `$(basename src/i2c/humid.c)`, `$(suffix ...)` | `src/i2c/humid`, `.c` |
| 앞뒤에 붙이기 | `$(addprefix build/,main.o temp.o)`, `$(addsuffix .c,main)` | `build/main.o build/temp.o`, `main.c` |
| 개수, 몇 번째 | `$(words $(FILES))`, `$(word 2,$(FILES))` | `4`, `src/i2c/humid.c` |
| 처음, 끝, 구간 | `$(firstword ...)`, `$(lastword ...)`, `$(wordlist 2,3,...)` | 번호는 1부터 |
| 남는 공백 지우기 | `$(strip   a    b  )` | `a b` |
| 절대 경로 | `$(realpath 경로)`, `$(abspath 경로)` | 없는 경로면 `realpath`만 빈 값 |
| 반복 | `$(foreach d,i2c spi,src/$(d)/bus.c)` | `src/i2c/bus.c src/spi/bus.c` |
| 비었으면 기본값 | `$(or $(MODE),release)` | `release` |

헷갈리기 쉬운 것은 넷입니다.

- **`filter`와 `findstring`**: `$(filter humid,humid_test)`는 단어가 다르므로 빈 값이고, `$(findstring humid,humid_test)`는 일부만 맞아도 `humid`를 줍니다. 옵션이나 이름을 고를 때는 `filter`를 씁니다.
- **`basename`**: 셸의 `basename`은 폴더를 떼지만 Make의 것은 확장자를 뗍니다. 셸과 같은 일은 `notdir`이 합니다.
- **`sort`**: 정적 라이브러리처럼 순서에 뜻이 있는 목록에는 쓰지 않습니다.
- **`or`와 기본값이 있는 변수**: `CC := $(or $(CC),gcc)`의 결과는 `gcc`가 아니라 `cc`입니다. `CC`에는 처음부터 `cc`가 들어 있어서 비지 않습니다. `ifndef CC` 검사도 같은 이유로 걸리지 않습니다. 사용자가 정한 값인지는 [Ch 3](/blog/tools/build/gnu-make/chapter03-variables)의 `$(origin CC)`로 봅니다.

메시지 함수는 셋입니다. `$(info ...)`는 글자만 찍고, `$(warning ...)`은 파일과 줄 번호를 붙이고, `$(error ...)`는 그 자리에서 멈춥니다. 레시피 안에 적으면 레시피가 돌기 전에, 전체가 풀리는 때 나옵니다. 그래서 `printf`보다 아래에 적은 `$(info ...)`가 먼저 찍힙니다.

## 정리

| 보이는 것 | 원인 | 고치는 법 |
|-----------|------|-----------|
| 새 파일이 있는데 `up to date` | `wildcard`가 하위 폴더를 안 봄 | `shell find`, 또는 폴더마다 패턴 추가 |
| 오류 없이 파일 하나가 빠짐 | `notdir`로 `.o` 이름이 겹침 | 폴더를 살리는 `patsubst` |
| `main`이 두 번 정의됨 | 테스트까지 수집 | `filter-out %_test.c` |
| 두 번째 빌드에서만 들어옴 | 만들 파일을 디스크에서 찾음 | 이름을 직접 적고 `sort`로 합침 |
| 지운 코드가 계속 돎 | 목록이 줄어도 다시 링크하지 않음 | 목록을 파일로 적어 의존성에 넣음 |

셋째 줄 말고는 Make도 링커도 성공이라고 합니다. 그래서 `make show`로 목록을 보고, 고친 Makefile은 새로 받은 폴더에서 **한 번만** 빌드해 확인합니다.

## 다음 장 예고

[Ch 6: 조건문과 include](/blog/tools/build/gnu-make/chapter06-conditionals)에서는 Makefile을 읽을 때 갈라지는 `ifeq`·`ifdef`와, 다른 파일을 합치는 `include`를 다룹니다. 이 장에서 남겨 둔 헤더 의존성도 `-MMD -MP`로 해결합니다.

## 참고 자료

- [GNU Make Manual, 8장 Functions](https://www.gnu.org/software/make/manual/html_node/Functions.html) — 함수 전체 목록과 정의
- [GNU Make Manual, 4.4.3 The Function wildcard](https://www.gnu.org/software/make/manual/html_node/Wildcard-Function.html) — 맞는 파일이 없을 때의 결과
- [GNU Make Manual, 4.7 Rules without Recipes or Prerequisites](https://www.gnu.org/software/make/manual/html_node/Force-Targets.html) — `FORCE` 타겟이 매번 도는 이유
- [GNU Make Manual, 8.10 The eval Function](https://www.gnu.org/software/make/manual/html_node/Eval-Function.html) — 두 번 풀리는 순서

## 관련 항목

- [Ch 4: 패턴 규칙](/blog/tools/build/gnu-make/chapter04-pattern-rules) — 이 장의 `$(OBJS): build/%.o: src/%.c` 규칙과 `VPATH`
- [Ch 3: 변수](/blog/tools/build/gnu-make/chapter03-variables) — `:=`와 `=`의 확장 시점
- [CMake Ch 2: 언어](/blog/tools/build/cmake/chapter02-language) — 목록과 함수를 CMake에서는 어떻게 다루는지
