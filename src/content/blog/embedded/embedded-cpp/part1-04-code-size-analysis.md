---
title: "C++ 코드 크기 분석 — 가상 함수·템플릿·예외 비용 추적"
slug: "embedded/embedded-cpp/part1-04-code-size-analysis"
date: 2026-04-28T09:04:00
description: "PR 하나에 펌웨어가 51 KB 커졌습니다. size, nm, 맵 파일, objdump로 원인이 된 한 줄을 찾고, 가상 함수·템플릿·예외가 각각 몇 바이트인지 같은 프로그램에서 잽니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 4
tags: [cpp, embedded, code-size, bloat, tools, nm, objdump, bloaty]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **크게 늘어난 바이트는 내가 쓴 코드보다 그 코드가 부른 라이브러리에 있을 때가 많습니다.** `nm`으로 큰 심벌을 찾고, 맵 파일에서 누가 그것을 불렀는지 거꾸로 따라가면 고칠 한 줄이 나옵니다.

## 어떤 문제를 푸는가

센서 값의 평균을 UART로 내보내는 펌웨어에 PR(Pull Request)이 하나 올라왔습니다. 바뀐 것은 세 가지입니다.

- 출력할 곳을 바꿀 수 있게 가상 함수로 된 `Sink`를 넣었습니다.
- 평균 함수 템플릿을 두 가지 길이로 더 씁니다.
- 사용자가 고르는 채널 번호를 `samples.at(picked)`로 읽어 범위를 검사합니다.

플래시 사용량이 33,936바이트에서 85,880바이트가 됐습니다. 리뷰에서는 가상 함수나 템플릿을 먼저 의심하기 쉽습니다. 이 글은 추측하지 않고 원인을 찾는 순서를 따라갑니다. 답은 셋째 줄이고, 앞의 둘은 합쳐도 100바이트가 안 됩니다.

## 실험 프로그램

세 변경을 매크로로 켜고 끌 수 있게 했습니다. 처음 읽을 때는 `main()`만 보아도 됩니다.

```cpp title="app.cpp"
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdio>

static volatile std::uint32_t uart_dr;             // stands in for the UART data register
volatile std::int16_t adc;                         // stands in for the sensor, 0.1 degree units
volatile unsigned channel;                         // selected by the user at run time
#ifndef SAMPLES
#define SAMPLES 8
#endif
std::array<std::int16_t, SAMPLES> samples;

#ifdef CHANGE_VIRTUAL
struct Sink {
    virtual void write(const char* text) = 0;
protected:
    ~Sink() = default;
};
struct UartSink final : Sink {
    void write(const char* text) override { while (*text) uart_dr = *text++; }
};
struct NullSink final : Sink { void write(const char*) override {} };
UartSink uart;
NullSink null;
Sink* sink = &uart;
void send(const char* text) { sink->write(text); }
#else
void send(const char* text) { while (*text) uart_dr = *text++; }
#endif

void report(int tenths) {
    char line[24];
#ifdef CHANGE_FLOAT
    std::snprintf(line, sizeof line, "t=%.1f\n", tenths / 10.0);
#else
    std::snprintf(line, sizeof line, "t=%d.%d\n", tenths / 10, tenths % 10);
#endif
    send(line);
}

template <std::size_t N>
__attribute__((noinline)) int average() {
    int sum = 0;
    for (std::size_t i = 0; i < N; ++i) sum += samples[i];
    return sum / static_cast<int>(N);
}

int main() {
    for (std::size_t i = 0;; i = (i + 1) % samples.size()) {
        samples[i] = adc;
        report(average<8>());
#ifdef CHANGE_TEMPLATE
        report(average<2>());
        report(average<4>());
#endif
        const unsigned picked = channel;
#if defined(CHANGE_AT)
        report(samples.at(picked));                          // checked access
#elif defined(CHANGE_CHECK)
        if (picked < samples.size()) report(samples[picked]);
#else
        report(samples[picked % samples.size()]);
#endif
    }
}
```

`average()`의 `noinline`은 인스턴스마다 크기를 보려고 붙였습니다. 없으면 `main()`에 합쳐져 이름이 남지 않을 수 있습니다.

`startup.cpp`는 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)의 것을, `memory.ld`는 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 것을 그대로 씁니다. 아직 읽지 않은 글이어도 됩니다. 두 코드 블록을 `app.cpp`와 같은 폴더에 그 이름으로 저장하기만 합니다. 툴체인의 기본 시작 파일을 뺐으므로 라이브러리가 찾는 이름 셋을 따로 채웁니다.

```cpp title="crt.cpp"
// what crtbegin.o and crti.o would supply; -nostartfiles leaves them out
extern "C" {
void* __dso_handle = nullptr;
void _init() {}
void _fini() {}
}
```

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh out [options]     SPECS=--specs=nano.specs: newlib-nano, APP=name: name.cpp
out=$1; shift; app=${APP:-app}
cpu="-mcpu=cortex-m4 -mthumb"
flags="-std=c++20 -Os -g -Wall -Wextra -fno-exceptions -fno-rtti -ffunction-sections -fdata-sections"
for file in startup crt $app; do
    arm-none-eabi-g++ $cpu $flags "$@" -c $file.cpp -o $file.o || exit 1
done
arm-none-eabi-g++ $cpu $SPECS --specs=nosys.specs -nostartfiles -T memory.ld startup.o crt.o $app.o "$@" \
    -Wl,--gc-sections,--no-warn-rwx-segments,--defsym=end=_end,-Map=$out.map \
    -o $out.elf > $out.log 2>&1 || { cat $out.log; exit 1; }
arm-none-eabi-size $out.elf
```

`-Map`이 만드는 맵 파일은 링커가 무엇을 어디에 왜 넣었는지 적은 기록입니다. `-ffunction-sections`는 함수마다 섹션을 따로 만들어, 안 쓰는 함수를 `--gc-sections`가 버리고 맵 파일에도 함수별로 나오게 합니다. 이 글의 스크립트는 이 옵션이 있어야 동작합니다.

```bash
chmod +x build.sh
./build.sh base
./build.sh pr -DCHANGE_VIRTUAL -DCHANGE_TEMPLATE -DCHANGE_AT
```

숫자는 Arm GNU Toolchain 14.2.Rel1과 Cortex-M4 옵션으로 만든 ELF에서 읽었습니다. C 라이브러리는 옵션을 주지 않았을 때 쓰이는 newlib이고, 작은 판인 newlib-nano는 뒤에서 비교합니다. 크기만 재는 글이라 보드에서 실행하지는 않았습니다.

## 워크플로 1 — 어디서 크기가 오는가

### 전체 크기는 `size`로

변경 전과 후의 ELF를 나란히 놓고 어느 열이 늘었는지 봅니다.

```text
$ arm-none-eabi-size base.elf pr.elf
   text	   data	    bss	    dec	    hex	filename
  32192	   1744	    412	  34348	   862c	base.elf
  84096	   1784	    884	  86764	  152ec	pr.elf
```

| 열 | 담긴 것 | 플래시 | RAM |
| --- | --- | :---: | :---: |
| `text` | 코드, 상수, 문자열, vtable, 예외 테이블 | O | |
| `data` | 초깃값이 있는 변수. 초깃값은 플래시에 두고 부팅할 때 복사 | O | O |
| `bss` | 0으로 시작하는 변수 | | O |

플래시는 `text + data`, 시작할 때 정해지는 RAM은 `data + bss`입니다. `dec`는 셋을 다 더한 값이라 어느 메모리의 사용량도 아닙니다. 스택과 힙은 여기에 없습니다. `size -A`를 쓰면 세 열로 묶기 전의 섹션별 크기와 주소가 나옵니다.

플래시가 33,936에서 85,880으로 51,944바이트 늘었습니다. RAM도 512바이트 늘었습니다.

### 큰 심벌은 `nm`으로

심벌은 함수나 변수의 이름입니다. 크기순으로 늘어놓고 처음 보는 이름을 찾습니다.

```text
$ arm-none-eabi-nm -S --size-sort -r -C pr.elf | head -6
080043dc 00002b8c t d_print_comp_inner
0800b8b8 00002210 T _svfprintf_r
08010650 00001278 T _vfiprintf_r
0800ea50 00001044 T _dtoa_r
080021f8 00000838 t d_type
08006fc4 00000738 t d_print_mod
```

왼쪽부터 주소, 크기(둘 다 16진수), 종류, 이름입니다. C++ 컴파일러는 인자의 타입까지 넣어 함수 이름을 바꿉니다. 이것을 맹글링(mangling)이라고 하고 [Part 1-05](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)에서 다룹니다. `-C`는 맹글된 이름을 읽을 수 있게 풀고, `-S --size-sort -r`은 큰 것부터 보여 줍니다. 종류의 `t`는 코드, `r`은 상수, `d`는 초깃값 있는 변수, `b`는 0으로 시작하는 변수입니다. 대문자는 파일 밖에서도 보이는 이름, 소문자는 파일 안에서만 쓰는 이름입니다. `W`와 `V`는 여러 파일에 있어도 하나만 남기는 정의로, 템플릿 인스턴스와 vtable이 여기에 속합니다.

`_svfprintf_r`, `_vfiprintf_r`, `_dtoa_r`은 `base.elf`에도 있는 `snprintf`의 부품입니다. 새로 들어온 가장 큰 것은 0x2b8c, 즉 11,148바이트인 `d_print_comp_inner`입니다. PR에는 이런 이름이 없습니다.

### 누가 불렀는지는 맵 파일로

정적 라이브러리는 오브젝트 파일의 묶음이고, 링커는 필요한 이름이 들어 있는 오브젝트만 꺼냅니다. 맵 파일의 첫 부분에 어떤 오브젝트를 누가 어떤 이름 때문에 꺼냈는지 적혀 있습니다.

```text
libstdc++.a(cp-demangle.o)    libstdc++.a(vterminate.o) (__cxa_demangle)
```

"`vterminate.o`가 `__cxa_demangle`을 써서 `cp-demangle.o`를 꺼냈다"는 뜻입니다(경로를 줄이고 한 줄로 붙였습니다). 이 줄을 내 코드가 나올 때까지 이어 붙이면 됩니다. 손으로 하면 번거로우니 스크립트에 맡깁니다. 찾는 것이 C++ 함수라면 `nm`에서 `-C`를 빼고 본 `_Z…` 이름을 넣습니다.

```python title="why.py"
#!/usr/bin/env python3
# usage: python3 why.py firmware.map symbol      who pulled this function into the image
import re, sys

text = open(sys.argv[1]).read()
symbol = sys.argv[2]
short = lambda path: re.sub(r'.*/', '', path)

# "member.o\n      requester.o (reason)" pairs from the first part of the map
head = text.split('Archive member included', 1)[1].split('\n\n', 2)[1]
pulled = {}
for member, requester, reason in re.findall(r'^(\S+)\s+(\S+) \((.*)\)$', head, re.M):
    pulled[short(member)] = (short(requester), reason)

# " .text.symbol\n   0x...  0x...  file" from the memory map (needs -ffunction-sections)
placed = text.split('Linker script and memory map', 1)[1]
found = re.search(r'^ \.[\w.]+\.%s\s+0x(?!0+\s)\w+\s+0x\w+ (\S+)$' % re.escape(symbol), placed, re.M)
if not found:
    sys.exit(f'{symbol}: no section of its own in the image')
name = short(found.group(1))
print(f'{symbol} is in {name}')
while name in pulled:
    name, reason = pulled[name]
    print(f'  wanted by {name}: {reason}')
```

```text
$ python3 why.py pr.map d_print_comp_inner
d_print_comp_inner is in libstdc++.a(cp-demangle.o)
  wanted by libstdc++.a(vterminate.o): __cxa_demangle
  wanted by libstdc++.a(eh_terminate.o): __gnu_cxx::__verbose_terminate_handler()
  wanted by libstdc++.a(eh_alloc.o): std::terminate()
  wanted by libstdc++.a(functexcept.o): __cxa_allocate_exception
  wanted by app.o: std::__throw_out_of_range_fmt(char const*, ...)
```

마지막 줄이 답입니다. `app.o`가 `std::__throw_out_of_range_fmt`를 불렀습니다. `at()`이 범위를 벗어났을 때 부르는 함수입니다.

![app.o의 at()이 functexcept.o를 부르고, eh_alloc.o, eh_terminate.o, vterminate.o를 거쳐 30,608바이트인 cp-demangle.o까지 이어지는 사슬. 앞의 다섯 오브젝트는 각각 600바이트보다 작다](/images/blog/embedded-cpp/diagrams/part1-04-pull-chain.svg)

[Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#라이브러리-고르기--none-nano-full)에서 함수 안 `static`이 끌고 온 것과 같은 사슬이고, 시작점만 `at()`으로 바뀌었습니다. 예외를 던지려면 예외 객체를 할당해야 하고, 할당에 실패하면 프로그램을 끝내야 합니다. 끝낼 때 예외의 타입 이름을 사람이 읽을 수 있게 찍으려고 맹글된 이름을 푸는 코드가 들어옵니다. 그 코드가 가장 큽니다.

`-fno-exceptions`로 빌드했는데도 이렇게 됩니다. 이 옵션은 내 소스에만 적용되고, 툴체인에 들어 있는 `libstdc++.a`는 예외를 켜고 이미 컴파일된 것이기 때문입니다. 게다가 잡아 줄 `catch`가 없으니 범위를 벗어나면 `std::terminate()`로 끝납니다. 51 KB를 쓰고 얻은 것은 멈추는 동작입니다.

`size`에 나오지 않는 비용도 있습니다. 함께 들어온 `eh_alloc.o`는 메모리가 모자랄 때도 예외를 던질 수 있도록 여유분을 미리 잡아 둡니다. `pr.elf`를 역어셈블하면 `main()`보다 먼저 도는 초기화 함수가 `malloc(1088)`을 부릅니다. 예외를 한 번도 던지지 않아도 힙에서 1,088바이트가 나갑니다.

### 내 코드가 직접 부르는지는 `objdump`로

이름만 보고 `at()`을 떠올리기 어려우면 부르는 자리를 봅니다.

```text
$ arm-none-eabi-objdump -d -C --disassemble=main pr.elf
...
 800017a:	2907      	cmp	r1, #7
 800017c:	d903      	bls.n	8000186 <main+0x36>
 800017e:	4809      	ldr	r0, [pc, #36]	@ (80001a4 <main+0x54>)
 8000180:	2208      	movs	r2, #8
 8000182:	f000 f841 	bl	8000208 <std::__throw_out_of_range_fmt(char const*, ...)>
...
```

`#7`은 `samples`의 마지막 번호입니다. 7보다 크면 예외를 던지는 함수로 갑니다. `main()`에 늘어난 명령은 몇 개뿐이고 나머지는 모두 그 호출 뒤에 딸려 왔습니다. 어느 소스 줄인지 모르겠으면 `-S`를 더합니다. `-g`로 빌드했으면 명령 사이에 소스가 함께 나옵니다.

## 워크플로 2 — PR이 늘린 크기를 나누기

앞에서는 큰 심벌 하나를 따라갔습니다. PR 전체를 볼 때는 변경 전후의 두 빌드를 비교합니다. 같은 툴체인과 같은 옵션으로, 오브젝트를 새로 만들어 비교해야 합니다.

### 오브젝트별로

맵 파일에는 오브젝트마다 차지한 크기도 있습니다. 두 맵 파일의 차이를 큰 것부터 출력합니다.

```python title="members.py"
#!/usr/bin/env python3
# usage: python3 members.py new.map old.map      flash bytes gained per object file
import collections, re, sys

def flash_bytes(path):
    text = open(path).read().split('Linker script and memory map', 1)[1]
    total = collections.Counter()
    for section, address, size, name in re.findall(
            r'^ (\.\S+)\s+(0x\w+)\s+(0x\w+) (\S+)$', text, re.M):
        # merged string sections overlap in the map, so they are left out
        if 0x08000000 <= int(address, 16) < 0x10000000 and '.str1.' not in section:
            total[re.sub(r'.*/', '', name)] += int(size, 16)
    return total

new, old = map(flash_bytes, sys.argv[1:3])
new.subtract(old)
for name, delta in new.most_common(8):
    print(f'{delta:+7d}  {name}')
print(f'{sum(new.values()):+7d}  all objects (merged strings not counted)')
```

```text
$ python3 members.py pr.map base.map
 +30608  libstdc++.a(cp-demangle.o)
  +2820  libgcc.a(unwind-arm.o)
  +1624  libstdc++.a(eh_personality.o)
  +1024  libgcc.a(pr-support.o)
   +972  libc.a(libc_a-strerror.o)
   +947  libstdc++.a(system_error.o)
   +736  libc.a(libc_a-strcmp.o)
   +566  libstdc++.a(stdexcept.o)
 +47213  all objects (merged strings not counted)
```

내 코드(`app.o`)가 늘린 것은 이 목록에 들지도 못했습니다. 합이 앞의 51,944보다 작은 것은 문자열과 `.data`를 세지 않았기 때문입니다. 링커가 같은 문자열을 합치므로 맵 파일의 문자열 크기는 오브젝트별로 나눠 더할 수 없습니다. 이 스크립트는 큰 쪽을 가리키는 용도로만 쓰고 전체 크기는 `size`로 봅니다. `0x08000000`은 이 칩의 플래시 주소이므로 다른 칩에서는 바꿉니다.

### 심벌별로

설치할 수 있으면 [bloaty](https://github.com/google/bloaty)가 편합니다. `--` 뒤가 기준 파일입니다.

```text
$ bloaty -d symbols --demangle=full -s vm -n 6 pr.elf -- base.elf
    FILE SIZE        VM SIZE    
 --------------  -------------- 
  +252% +77.6Ki +40e2% +29.1Ki    [292 Others]
  [NEW] +11.4Ki  [NEW] +10.9Ki    d_print_comp_inner
  +702% +4.94Ki  +702% +4.94Ki    [section .text]
  [NEW] +2.23Ki  [NEW] +2.05Ki    d_type
  [NEW] +1.93Ki  [NEW] +1.80Ki    d_print_mod
  [NEW] +1.32Ki  [NEW] +1.23Ki    d_expression_1
  [NEW] +1.21Ki  [NEW] +1.16Ki    cplus_demangle_operators
  +142%  +100Ki  +153% +51.2Ki    TOTAL
```

`VM SIZE`가 칩의 메모리에 올라가는 크기입니다. RAM만 쓰는 `.bss`도 들어 있어서, `TOTAL`의 51.2Ki는 플래시 증가 51,944바이트에 `.bss` 472바이트를 더한 값입니다. `FILE SIZE`에는 디버그 정보까지 들어 있으므로 플래시로 읽지 않습니다. 파일별로 보는 `-d compileunits`는 bloaty 1.1에서 `Data is in new DWARF format we don't understand`로 실패했습니다. GCC 14가 기본으로 만드는 DWARF 5를 읽지 못해서이며, `-gdwarf-4`로 다시 빌드하면 됩니다. 디버그 정보의 형식만 바뀌고 `size`의 값은 그대로였습니다.

설치할 수 없으면 `nm`의 크기와 이름만 뽑아 비교합니다. 주소까지 비교하면 앞의 함수 하나만 커져도 뒤의 줄이 모두 달라집니다.

```bash
sizes() { arm-none-eabi-nm -S --size-sort -C "$1" | cut -d' ' -f2,4- | sort; }
diff <(sizes base.elf) <(sizes pr.elf)
```

### 변경별로

가장 확실한 방법은 변경을 하나씩만 켜서 다시 빌드하는 것입니다. PR이라면 커밋마다 재면 됩니다.

| 켠 변경 | newlib 플래시 | 증가 | newlib-nano 플래시 | 증가 |
| --- | ---: | ---: | ---: | ---: |
| 없음 (`base`) | 33,936 |  | 2,976 |  |
| 가상 함수 (`-DCHANGE_VIRTUAL`) | 33,960 | +24 | 3,012 | +36 |
| 템플릿 두 개 더 (`-DCHANGE_TEMPLATE`) | 34,000 | +64 | 3,056 | +80 |
| `at()` (`-DCHANGE_AT`) | 85,800 | +51,864 | 3,236 | +260 |
| PR 전체, 위의 셋 | 85,880 | +51,944 | 3,352 | +376 |
| `%.1f` (`-DCHANGE_FLOAT`), PR과 별개 | 33,904 | −32 | 15,809 | +12,833 |

RAM은 이 표에 없으므로 `size`의 `data + bss`로 따로 봅니다. `SPECS=--specs=nano.specs ./build.sh nano_base`처럼 부르면 newlib-nano로 링크합니다. 마지막 줄의 newlib-nano 값에는 `-u _printf_float`도 넣었습니다. 단위는 바이트이고 플래시는 `text + data`입니다.

이 표에서 볼 것은 두 가지입니다. 첫째, 같은 `at()`이 라이브러리에 따라 51,864바이트이기도 하고 260바이트이기도 합니다. newlib-nano와 함께 오는 `libstdc++_nano.a`는 예외 없이 컴파일되어 `__throw_out_of_range_fmt`가 곧바로 `abort()`를 부르기 때문입니다. 둘째, 마지막 줄의 `%.1f`는 반대로 newlib에서는 오히려 줄었는데 newlib-nano에서는 12,833바이트가 늘었습니다. newlib의 `snprintf`에는 실수 출력이 이미 들어 있고, newlib-nano에서는 `-u _printf_float`로 새로 넣어야 하기 때문입니다.

한 기능의 비용은 **이미 무엇이 링크되어 있느냐에** 달려 있습니다. 다른 글이나 다른 프로젝트의 숫자를 가져오지 말고 내 이미지에서 재야 합니다.

## 고치고 다시 재기

범위 검사는 필요하므로 `samples[picked]`로 바꿔 검사를 없애면 안 됩니다. 검사를 직접 쓰고, 벗어났을 때 할 일을 정합니다.

```cpp
if (picked < samples.size()) report(samples[picked]);
```

예제는 범위를 벗어난 채널을 출력하지 않고 넘어갑니다. 제품에서는 오류를 세거나 기본 채널로 돌리는 식으로 정합니다. 나머지 두 변경은 그대로 두고 빌드했습니다.

```text
$ ./build.sh fixed -DCHANGE_VIRTUAL -DCHANGE_TEMPLATE -DCHANGE_CHECK
   text	   data	    bss	    dec	    hex	filename
  32272	   1752	    412	  34436	   8684	fixed.elf
```

플래시 증가가 51,944바이트에서 88바이트로 줄었습니다.

고친 뒤에는 꼭 다시 빌드해서 확인합니다. 맵 파일은 어떤 오브젝트를 **처음** 꺼낸 쪽만 적기 때문입니다. `pr.map`에서 `_malloc_r`을 찾으면 `eh_alloc.o`가 불렀다고 나오지만, 예외를 없앤 `fixed.map`에도 `_malloc_r`은 남아 있습니다.

```text
$ python3 why.py fixed.map _malloc_r
_malloc_r is in libc.a(libc_a-mallocr.o)
  wanted by libc.a(libc_a-svfprintf.o): _malloc_r
  wanted by libc.a(libc_a-snprintf.o): _svfprintf_r
  wanted by app.o: snprintf
```

이번에는 `snprintf`가 불렀습니다. 부르는 쪽이 둘이면 하나를 없애도 바이트는 줄지 않습니다.

다른 방법도 있습니다. 예외를 쓰지 않는 펌웨어라면 newlib-nano로 바꾸는 것이 가장 넓게 효과가 있습니다. 앞의 표에서 `base`가 33,936바이트에서 2,976바이트가 됐습니다. 다만 `printf`의 형식이 줄고 예외를 잡지 못하므로 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#라이브러리-고르기--none-nano-full)에서 잃는 것을 먼저 확인합니다. 예외를 써야 한다면 종료 메시지를 찍는 함수만 짧은 것으로 바꿉니다(같은 글의 `verbose.cpp`). `std::abort()`만 부르게 바꿔 `pr`에 함께 링크했을 때 증가는 약 17 KB였습니다. 이름 해석기는 빠지지만 예외를 던지고 되감는 코드는 남습니다.

## 워크플로 3 — 템플릿 인스턴스 세기

템플릿은 인자마다 함수를 따로 만듭니다. 몇 개가 생겼고 각각 얼마인지는 이름으로 걸러서 봅니다.

```text
$ arm-none-eabi-nm -S --size-sort -C pr.elf | grep 'average<'
08000114 00000018 W int average<2u>()
080000f4 00000020 W int average<8u>()
0800012c 00000024 W int average<4u>()
```

16진수이므로 24, 32, 36바이트입니다. 길이마다 함수가 하나씩 생겼고, 소스는 같은데 크기는 다릅니다. 본문이 짧으면 인스턴스가 늘어도 이 정도입니다. 본문이 길고 타입이 여럿일 때 문제가 되므로, 이 명령으로 줄 수와 크기의 합을 봅니다. 줄이는 방법은 [Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost)에 있습니다.

목록에 없다고 해서 비용이 없는 것은 아닙니다. 부르는 함수 안으로 인라인되면 이름은 사라지고 부르는 쪽이 커집니다.

## 워크플로 4 — vtable 크기 추적

가상 함수가 있는 클래스에는 함수 주소를 모은 표인 vtable이 하나씩 생깁니다. 이것도 `nm`에 나옵니다.

```text
$ arm-none-eabi-nm -S -C pr.elf | grep 'vtable for UartSink'
08012374 0000000c V vtable for UartSink
```

가상 함수가 `write()` 하나인데 12바이트입니다. 앞에 칸이 둘 더 있기 때문입니다. offset-to-top은 여러 클래스를 상속할 때 객체의 시작 위치를 찾는 값이고, 그다음은 타입 정보의 주소입니다. `-fno-rtti`에서는 0이지만 칸은 남습니다([Itanium C++ ABI](https://itanium-cxx-abi.github.io/cxx-abi/abi.html#vtable-components)). 단일 상속이면 `(2 + 가상 함수 수) × 4`바이트로 어림합니다. 객체마다 vtable의 주소를 담는 4바이트가 더 들고, `NullSink`의 vtable은 아무도 쓰지 않아 버려졌습니다.

이 계산에 들어가지 않는 것이 소멸자입니다. `Sink`의 소멸자를 `protected`에서 공개된 가상 소멸자로 바꾸어 빌드했습니다.

| `Sink`의 소멸자 | vtable | text | data | bss |
| --- | ---: | ---: | ---: | ---: |
| `protected`, 가상 아님 | 12 | 32,208 | 1,752 | 412 |
| `public`, 가상 | 20 | 32,584 | 1,772 | 824 |

가상 소멸자는 vtable에 칸을 둘 차지합니다. 객체만 정리하는 것과 정리한 뒤 메모리까지 돌려주는 것입니다. 뒤의 것이 `operator delete`와 `free`를 부르므로 `new`를 쓰지 않아도 함께 링크됩니다. 전역 객체에 소멸자가 생겨 종료할 때 부를 목록도 필요해졌습니다. RAM이 432바이트 늘어난 것은 주로 이 목록입니다.

`Sink*`로 `delete`할 일이 없으면 예제처럼 소멸자를 `protected`이고 가상이 아니게 둡니다. 실수로 `delete`하면 컴파일이 실패하므로 안전하기도 합니다. `Sink*`로 `delete`한다면 가상 소멸자가 필요합니다. 가상 함수 자체를 없앨지는 [Part 2-08](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)에서 비교합니다.

## 워크플로 5 — 예외 비용 재기

앞에서는 원하지 않은 예외 코드가 들어왔습니다. 일부러 쓴다면 얼마가 드는지 작은 프로그램으로 따로 쟀습니다. 길이가 64를 넘는 패킷을 거절하는 코드를 반환값과 예외 두 방식으로 썼습니다.

```cpp title="errors.cpp"
#include <cstdint>
#include <cstdio>

volatile unsigned received;                        // length field of a packet
static volatile int critical_depth;
struct Critical {                                  // needs its destructor on every way out
    Critical() { critical_depth = critical_depth + 1; }
    ~Critical() { critical_depth = critical_depth - 1; }
};
volatile unsigned errors, accepted;

#ifdef USE_THROW
__attribute__((noinline)) unsigned check(unsigned n) { if (n > 64) throw n; return n; }
__attribute__((noinline)) unsigned take(unsigned n) { Critical c; return check(n) + 4; }
int main() {
    for (;;) {
        try { accepted = take(received); } catch (unsigned) { errors = errors + 1; }
    }
}
#else
__attribute__((noinline)) bool check(unsigned n) { return n <= 64; }
__attribute__((noinline)) bool take(unsigned n, unsigned& total) {
    Critical c;
    if (!check(n)) return false;
    total = n + 4;
    return true;
}
int main() {
    for (;;) {
        unsigned total;
        if (take(received, total)) accepted = total; else errors = errors + 1;
    }
}
#endif
```

`APP=errors`로 빌드했고 단위는 바이트입니다.

| 빌드 | 전체 text | `check` | `take` | `main` | `errors.o`의 text |
| --- | ---: | ---: | ---: | ---: | ---: |
| 반환값, `-fno-exceptions` | 256 | 10 | 36 | 44 | 90 |
| 반환값, `-fexceptions` | 4,848 | 10 | 36 | 44 | 114 |
| 예외, `-fexceptions -DUSE_THROW` | 77,532 | 32 | 40 | 56 | 200 |

비용은 세 층으로 나뉩니다.

1. **옵션만 켠 비용.** 함수의 명령은 한 바이트도 달라지지 않았습니다. 대신 함수마다 스택을 되감는 방법을 적은 `.ARM.exidx`가 8바이트씩 붙고, 그 표가 되감기 함수를 부르므로 약 4.5 KB가 들어옵니다. `throw`가 하나도 없어도 듭니다.
2. **첫 `throw`의 비용.** 예외를 할당하고 던지고 잡는 라이브러리와 앞에서 본 이름 해석기가 들어옵니다. 여기서는 약 71 KB입니다. 이미 예외를 쓰는 펌웨어라면 다시 들지 않습니다.
3. **쓸 때마다 드는 비용.** `errors.o`는 반환값 방식의 90바이트에서 200바이트가 됐습니다. 던지는 코드, 잡는 코드, 소멸자를 어디서 부를지 적은 `.ARM.extab`이 늘어난 것입니다. 반환값 방식도 부르는 함수마다 검사가 들어가므로, 부르는 단계가 깊어지면 이 차이는 달라질 수 있습니다.

64 KB 칩에서는 2번 때문에 이 구성을 쓸 수 없습니다. 플래시가 1 MB라면 2번은 한 번 내는 비용이므로 3번과 실패를 다루는 방식을 비교합니다. 던지는 시간과 설계는 [Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design)에서 다룹니다.

## PR마다 자동으로 막기

51 KB는 눈에 띄지만 300바이트씩 열 번 늘면 아무도 모릅니다. 기준 빌드와 비교해 한도를 넘으면 실패하는 검사를 CI(Continuous Integration)에 넣습니다.

```bash title="size_gate.sh"
#!/bin/bash
# usage: ./size_gate.sh new.elf old.elf max_flash_growth max_ram_growth     (bytes)
set -euo pipefail
usage() { arm-none-eabi-size "$1" | awk 'NR == 2 { print $1 + $2, $2 + $3 }'; }
new=$(usage "$1"); old=$(usage "$2")
flash=$(( ${new% *} - ${old% *} )); ram=$(( ${new#* } - ${old#* } ))
echo "flash $flash of $3, ram $ram of $4"
bad=0
(( flash <= $3 )) || { echo "FAIL: flash growth"; bad=1; }
(( ram <= $4 )) || { echo "FAIL: ram growth"; bad=1; }
symbols=$(arm-none-eabi-nm "$1")
if grep -q ' __cxa_throw$' <<< "$symbols"; then echo "FAIL: __cxa_throw is linked"; bad=1; fi
exit $bad
```

```text
$ ./size_gate.sh pr.elf base.elf 256 256
flash 51944 of 256, ram 512 of 256
FAIL: flash growth
FAIL: ram growth
FAIL: __cxa_throw is linked
$ ./size_gate.sh fixed.elf base.elf 256 256
flash 88 of 256, ram 8 of 256
```

플래시와 RAM을 따로 셉니다. `./build.sh ram -DSAMPLES=512`로 버퍼만 늘린 빌드는 플래시가 0바이트, RAM이 1,008바이트 늘어 RAM에서만 실패합니다. `dec` 하나로 검사하면 이것을 플래시 문제로 오해합니다.

`__cxa_throw`는 크기와 별개로 막습니다. 예외를 쓰지 않기로 한 프로젝트에서는 이 이름이 들어온 것 자체가 신호입니다. 예외를 쓰는 프로젝트라면 이 줄을 뺍니다. 한도 256은 예시이므로 남은 플래시와 PR의 수를 보고 정합니다. 한도보다 작은 증가가 쌓이는 것은 이 검사로 막지 못하므로, 칩의 전체 용량에 대한 한도도 함께 둡니다. 링크 옵션 `-Wl,--print-memory-usage`가 영역별 사용률을 보여 줍니다.

## 자주 만나는 이름

`nm`에서 이런 이름이 크게 나오면 `why.py`로 부른 쪽을 확인한 뒤 고칩니다. `no section of its own`이 나오면 맹글된 이름을 넣었는지 먼저 봅니다. `strcmp`처럼 어셈블리로 쓴 라이브러리 함수는 이름이 맞아도 자기 섹션이 없어 찾지 못합니다. 그때는 맵 파일에서 `libc_a-strcmp.o`를 직접 찾습니다.

| 큰 심벌 | 정체 | 흔한 원인 | 고칠 방향 |
| --- | --- | --- | --- |
| `d_print_comp_inner`, `d_type` | 예외 타입 이름을 푸는 코드 | `at()`, 함수 안 `static`, `new`, `throw` | 앞의 "고치고 다시 재기" |
| `__gxx_personality_v0`, `_Unwind_*` | 스택 되감기 | 예외, 또는 `-fexceptions`로 만든 코드 | 예외를 쓰는지부터 정함 |
| `_dtoa_r`, `_printf_float` | 실수 출력 | `%f`, 또는 newlib의 `snprintf` | 정수로 나눠 출력하거나 newlib-nano |
| `_svfprintf_r`, `_vfiprintf_r` | `printf` 계열 | `snprintf`, `assert` | newlib-nano 또는 작은 출력 함수 |
| `__udivmoddi4`, `__aeabi_ldivmod` | 64비트 나눗셈 | `long long`이나 `uint64_t`의 `/`와 `%` | 32비트로 충분한지 확인 |
| `_malloc_r`, `_free_r` | 힙 | `new`, 가상 소멸자, newlib의 `snprintf` | 부른 쪽이 여럿인지 확인 |

## 숫자를 잘못 읽는 경우

- **ELF 파일의 크기를 봄.** `ls -l`의 크기에는 디버그 정보가 들어 있습니다. `strip`하면 파일은 작아지지만 플래시에 쓰는 내용은 같습니다. 분석하려면 이름이 필요하므로 strip하지 않은 ELF를 보관합니다.
- **`.o`의 크기를 더함.** 안 쓰는 함수는 링크할 때 빠지고 라이브러리는 그때 들어옵니다. `errors.o`는 200바이트인데 이미지의 플래시(`text + data`)는 약 77 KB였습니다.
- **LTO를 켠 맵 파일에서 내 함수를 찾음.** LTO는 파일 경계를 넘어 함수를 합칩니다. 이 예제에서는 `main()`이 `Reset_Handler()` 안으로 들어가 이름이 사라졌습니다. 라이브러리를 부른 사슬은 그대로 나왔습니다. 내 함수는 LTO를 끈 빌드에서 비교하고, 최종 크기는 제품과 같은 옵션으로 잽니다.
- **배치가 다른 이미지를 봄.** 부트로더 헤더나 서명, 정렬 때문에 생긴 빈 곳은 `size`에 나오지 않습니다. 슬롯에 들어가는지는 최종 `.bin`으로 확인합니다([Modern Recipes 8-10](/blog/embedded/modern-recipes/part8-10-code-size-optimization)).

## 정리

1. `size`로 플래시(`text + data`)와 RAM(`data + bss`) 중 무엇이 늘었는지 봅니다.
2. `nm`으로 새로 들어온 큰 심벌을 찾고, 맵 파일에서 내 오브젝트가 나올 때까지 거꾸로 따라갑니다.
3. 의심되는 변경을 하나씩 켜서 잽니다. 이 예제의 가상 함수와 템플릿은 수십 바이트, `at()` 하나는 약 51 KB였습니다.
4. 고친 뒤 다시 빌드해 실제로 줄었는지 확인하고, 증가 한도를 CI에 넣습니다.

예외 코드는 `-fno-exceptions`를 켜도 라이브러리를 통해 들어옵니다. 이 글의 바이트 수는 이 툴체인과 옵션의 값이므로, 순서만 가져가고 숫자는 직접 잽니다.

## 관련 항목

- [Part 1-02: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — 크기를 줄이는 옵션
- [Part 1-03: 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — 함수 안 `static`이 76 KB를 끌고 오는 같은 사슬과 라이브러리 고르기
- [Modern Recipes 3-10: 맵 파일 읽기](/blog/embedded/modern-recipes/part3-10-map-file-analysis) — 맵 파일의 나머지 부분
- [GNU ld의 맵 파일](https://sourceware.org/binutils/docs-2.43/ld/Options.html), [GNU nm](https://sourceware.org/binutils/docs-2.43/binutils/nm.html), [GNU size](https://sourceware.org/binutils/docs-2.43/binutils/size.html)
- [libstdc++와 `-fno-exceptions`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/libstdc++/manual/manual/using_exceptions.html)

## 다음 글

[Part 1-05: ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility) — C와 C++를 함께 링크할 때 이름, 호출 규약, 구조체 배치가 어긋나는 경우를 다룹니다.
