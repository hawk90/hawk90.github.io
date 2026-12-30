---
title: "DWARF .debug_loc 분석 — Variable Location Expression VM"
slug: "tools/debugging/dwarf-elf/chapter04-debug-loc"
date: 2026-05-23T09:04:00
description: "print tracked가 <optimized out>을 답하는 순간, DWARF에는 무엇이 적혀 있을까요. 변수 위치를 PC 구간별로 적은 위치 목록과 스택 머신으로 계산하는 위치 식을 읽고, 값이 보이는 지점을 찾거나 다시 계산하는 순서를 정리합니다."
tags: [dwarf, debug-loc, expression-vm, optimization]
series: "DWARF and ELF Internals"
seriesOrder: 4
draft: false
topics: ["tools", "tools/debugging"]
---

최적화된 펌웨어에서 `print tracked`를 쳤더니 GDB가 `<optimized out>`이라고 답합니다. 소스에는 분명히 있는 변수이고, 한 줄 위에서는 값이 보였습니다. 변수가 사라진 걸까요, 디버그 정보가 잘못된 걸까요?

둘 다 아닙니다. 컴파일러는 변수마다 "이 주소에서는 여기에 있다"는 표를 DWARF에 적어 두고, 디버거는 멈춘 PC로 그 표를 찾습니다. 이 장은 작은 함수 하나에서 그 표를 읽어, 값이 어디서부터 안 보이는지, 그래도 값을 알아낼 방법이 있는지 확인합니다.

:::tldr
변수의 위치는 PC 구간마다 다르고, 어느 구간에도 들지 않는 PC에서 멈추면 `<optimized out>`이 나옵니다. 위치는 주소 하나가 아니라 작은 스택 머신으로 계산하는 식입니다. 값이 안 보이면 `info scope`로 보이는 구간을 찾아 그곳에서 멈추거나, 남아 있는 다른 변수로 계산합니다.
:::

## 같은 변수가 자리를 옮긴다

예제는 인자 하나, 지역 변수 하나를 쓰는 함수입니다.

```c title="locals.c"
int global = 7;
extern int consume(int);
int sample(int input) {
    int tracked = input + 3;
    consume(tracked);
    return tracked + input + global;
}
```

Homebrew clang 23.1.8로 x86-64 리눅스용 오브젝트를 만들고 기계어를 봅니다. macOS에서도 `--target`만 주면 됩니다.

```bash
clang --target=x86_64-unknown-linux-gnu -g -gdwarf-5 -O2 -c locals.c -o locals.o
llvm-objdump -d --no-show-raw-insn locals.o
```

```text
0000000000000000 <sample>:
       0:      	pushq	%rbx
       1:      	movl	%edi, %ebx
       3:      	leal	0x3(%rbx), %edi
       6:      	callq	0xb <sample+0xb>
       b:      	leal	0x3(,%rbx,2), %eax
      12:      	addl	(%rip), %eax            # 0x18 <sample+0x18>
      18:      	popq	%rbx
      19:      	retq
```

`input`은 `%rdi`로 들어옵니다. 하지만 `%rdi`는 곧 `consume`의 인자를 담아야 하므로 0x1에서 `%rbx`로 옮깁니다. `%rbx`는 함수가 다른 함수를 불러도 값이 보존되는 레지스터입니다. `tracked`는 `consume`에 넘기는 동안 `%rdi`에만 있습니다. 그 뒤의 반환값은 `2 * input + 3`으로 한 번에 계산해서, `tracked`를 어디에도 남겨 두지 않습니다.

![sample 함수의 PC에 따른 변수 위치. input은 0x0부터 rdi, 0x6부터 rbx에 있고 0x19에서는 진입값으로 계산한다. tracked는 0x6부터 0xb 사이에만 rdi에 있고 나머지 구간에는 위치가 없다](/images/blog/tools/diagrams/location-by-pc.svg)

점선 구간에서 멈추고 `print tracked`를 하면 `<optimized out>`입니다. 변수마다 막대가 끊기거나 색이 바뀌는 지점을 컴파일러가 표로 적은 것이 다음 절의 위치 목록입니다.

## 위치 목록 읽기

DWARF는 변수나 함수 하나를 DIE(Debugging Information Entry)라는 항목 하나로 적습니다([2장](/blog/tools/debugging/dwarf-elf/chapter02-dwarf-overview)). 변수 DIE의 `DW_AT_location` 속성이 그 변수의 위치입니다. 위치가 하나뿐이면 식을 속성에 바로 적고, 구간마다 다르면 위치 목록(location list)을 가리킵니다. DWARF 5는 목록을 `.debug_loclists` 섹션에, DWARF 4는 `.debug_loc` 섹션에 둡니다.

```text
$ llvm-dwarfdump --debug-loclists locals.o
...
0x00000014:
            DW_LLE_offset_pair     (0x0000000000000000, 0x0000000000000006): DW_OP_reg5 RDI
            DW_LLE_offset_pair     (0x0000000000000006, 0x0000000000000019): DW_OP_reg3 RBX
            DW_LLE_offset_pair     (0x0000000000000019, 0x000000000000001a): DW_OP_entry_value(DW_OP_reg5 RDI), DW_OP_stack_value

0x00000027:
            DW_LLE_offset_pair     (0x0000000000000006, 0x000000000000000b): DW_OP_reg5 RDI
```

첫 목록이 `input`, 둘째 목록이 `tracked`이고 그림의 막대와 그대로 맞습니다. 구간의 끝 주소는 포함하지 않습니다. `DW_OP_reg5 RDI`는 "값이 `%rdi`에 있다"는 뜻입니다. 5라는 번호와 레지스터 이름의 대응은 DWARF가 아니라 CPU별 ABI 문서가 정합니다.

디버거가 하는 일은 세 단계입니다.

1. 멈춘 PC가 들어 있는 구간을 찾습니다.
2. 구간이 있으면 그 줄의 식을 계산해 위치를 얻고, 값을 읽습니다.
3. 구간이 없으면 기본 위치(`DW_LLE_default_location`)를 찾습니다. 그것도 없으면 `<optimized out>`입니다.

덤프를 직접 읽지 않아도 GDB의 `info scope`가 같은 내용을 보여 줍니다. 프로그램을 실행할 필요도 없습니다.

```text
$ gdb -q -nx -batch -ex 'info scope sample' locals.o
Scope for sample:
Symbol input is multi-location:
  Range 0x0-0x6: a variable in $rdi
  Range 0x6-0x19: a variable in $rbx
  Range 0x19-0x1a: a complex DWARF expression:
     0: DW_OP_entry_value
       2: DW_OP_reg5 [$rdi]
     3: DW_OP_stack_value

, length 4.
Symbol tracked is multi-location:
  Range 0x6-0xb: a variable in $rdi
, length 4.
```

이제 처음 질문에 답할 수 있습니다. `tracked`를 보려면 0x6에서 멈추면 됩니다(`break *0x6`, 링크한 파일이라면 해당 주소). 0xb에서 이미 멈췄다면 `input`이 `%rbx`에 남아 있으니 소스의 식을 그대로 써서 `print input + 3`으로 구합니다.

## 위치 식 읽기 — 작은 스택 머신

위치가 늘 레지스터 이름 하나로 끝나지는 않습니다. "프레임 시작에서 20바이트 아래", "`r5`에서 3을 뺀 값"처럼 계산이 필요합니다. 그래서 DWARF는 위치를 작은 프로그램으로 적습니다. 명령(`DW_OP_*`)이 스택에 값을 올리고 꺼내며, 마지막에 맨 위에 남은 것이 답입니다.

![DWARF 위치 식의 스택 상태. DW_OP_breg6 -8은 rbp-8을 올리고, constu 4와 plus를 거쳐 rbp-4가 된다. deref가 그 주소의 값을 읽고, stack_value가 스택 맨 위를 주소가 아닌 변수의 값으로 표시한다](/images/blog/tools/diagrams/dwarf-expr-vm.svg)

왼쪽 명령을 하나씩 실행할 때 오른쪽 스택이 바뀝니다. 마지막 줄이 중요합니다. **스택 맨 위의 값은 기본적으로 변수의 *주소*로 취급되고, `DW_OP_stack_value`가 붙어야 변수의 *값*이 됩니다.** 레지스터 5번이 `r5`인 Arm에서 `DW_OP_breg5 -3`만 보고 "값이 `r5` − 3"이라고 읽으면 틀립니다. 그 주소의 메모리를 읽어야 값입니다.

| 덤프에 보이는 식 | 읽는 법 | 결과 |
|------------|------|------|
| `DW_OP_reg5` | 레지스터 5번에 값이 있다 | 레지스터 |
| `DW_OP_breg5 -8` | 레지스터 5번의 값 − 8이 주소다 | 메모리 |
| `DW_OP_fbreg -20` | 프레임 기준 주소 − 20이 주소다 | 메모리 |
| `DW_OP_addr 0x20000010` | 이 주소에 있다(전역 변수) | 메모리 |
| `DW_OP_breg5 -3, DW_OP_stack_value` | 레지스터 5번의 값 − 3이 변수의 값이다 | 값 |
| `DW_OP_constu 42, DW_OP_stack_value` | 값이 42다. 저장된 곳은 없다 | 값 |
| `DW_OP_reg4, DW_OP_piece 4, …` | 앞 4바이트는 `r4`에 있다. 나머지가 이어진다 | 조각 |

`reg`와 `breg`는 한 글자 차이지만 뜻이 다릅니다. `reg5`는 레지스터가 *값을 담고* 있고, `breg5`는 레지스터가 *주소 계산의 출발점*입니다.

### 프레임 기준 주소

`DW_OP_fbreg`의 기준은 함수 DIE의 `DW_AT_frame_base`가 정합니다. 이것도 위치 식이고, 컴파일러마다 다르게 적습니다.

| 컴파일러와 옵션 | `DW_AT_frame_base` | 기준 |
|------|------|------|
| clang x86-64 `-O0` | `DW_OP_reg6 RBP` | `%rbp`의 값 |
| clang x86-64 `-O2` | `DW_OP_reg7 RSP` | `%rsp`의 값 |
| GCC Arm, AArch64 | `DW_OP_call_frame_cfa` | CFA |

CFA(Canonical Frame Address)는 "이 함수를 부르기 직전의 스택 포인터"처럼 함수 안에서 변하지 않는 기준 주소입니다. 함수가 실행되는 동안 스택 포인터는 계속 움직이지만, [5장](/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame)의 CFI가 어느 PC에서든 CFA를 계산해 줍니다. 그래서 `DW_OP_call_frame_cfa` 하나면 위치 목록 없이 기준 주소를 정할 수 있습니다(DWARF 5 §2.5.1.3).

### 두 레지스터에 나뉜 변수

32비트 Arm에서 64비트 변수는 레지스터 두 개를 씁니다. Cortex-M4용으로 컴파일해 봅니다.

```c title="piece.c"
extern long long produce(void);
extern void consume64(long long);
void pass(void) {
    long long my_ll = produce();
    consume64(my_ll);
    consume64(my_ll + 1);
}
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -c piece.c -o piece.o
python3 visible.py piece.o pass
```

```text
pass: 0x0-0x1c (28 bytes)
  my_ll: 14/28 bytes
    0xa-0xd (DW_OP_reg0 (r0); DW_OP_piece: 4; DW_OP_reg1 (r1); DW_OP_piece: 4)
    0xd-0x18 (DW_OP_reg4 (r4); DW_OP_piece: 4; DW_OP_reg5 (r5); DW_OP_piece: 4)
```

`visible.py`는 [아래](#함수-하나의-변수를-한눈에-보기)에서 만드는 스크립트입니다. 조각은 메모리에 놓일 순서대로 적으므로, 리틀 엔디언에서는 앞의 `r0`가 하위 4바이트, `r1`이 상위 4바이트입니다. 레지스터 하나만 보고 값을 옮겨 적으면 절반을 놓칩니다.

## 저장된 곳이 없어도 답하는 경우

최적화가 변수를 없애도 값을 *계산할 방법*이 남아 있으면 컴파일러가 식으로 적어 둡니다. 다음 네 가지가 나옵니다.

### 다른 변수에서 계산한다

`locals.c`를 이번에는 Arm GCC 14.2로 컴파일합니다. 같은 함수인데 `input`의 위치가 다릅니다.

```text
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -c locals.c -o m4.o
$ python3 visible.py m4.o sample
sample: 0x0-0x1c (28 bytes)
  input: 28/28 bytes
    0x0-0x8 (DW_OP_reg0 (r0))
    0x8-0x12 (DW_OP_reg4 (r4))
    0x12-0x16 (DW_OP_breg5 (r5): -3; DW_OP_stack_value)
    ...
```

0x12에서 `r4`는 덧셈 결과로 덮어써져 `input`이 레지스터에서 사라집니다. 그런데 `r5`에는 `tracked`가 있고 `tracked`는 `input + 3`입니다. 그래서 GCC는 "`r5` − 3이 `input`의 값"이라고 적었습니다. 디버거는 평소처럼 숫자를 보여 줍니다. 앞에서 손으로 한 `input + 3` 계산을 컴파일러가 거꾸로 해 둔 셈입니다.

### 상수가 되었다

변수의 값이 컴파일할 때 정해지면 위치 대신 `DW_AT_const_value` 속성에 값을 적습니다. 다음 `x`가 그런 변수입니다.

```c title="ip.c"
extern void use(int);
void f(void) {
    int x = 10;
    int *p = &x;
    use(*p);
}
```

```text
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -c ip.c -o ip.o
$ gdb -q -nx -batch -ex 'info scope f' ip.o
Scope for f:
Symbol x is a constant with value 10 (0xa), length 4.
Symbol p is multi-location:
  Range 0x0-0x6: a complex DWARF expression:
     0: DW_OP_implicit_pointer DIE 53 offset 0

, length 4.
```

### 가리키던 대상이 사라졌다

위 출력의 `p`는 `x`를 가리키는 포인터인데, `x`가 메모리에서 사라져 가리킬 주소가 없습니다. `DW_OP_implicit_pointer`는 "이 포인터는 저 DIE의 변수를 가리켰다"고 적습니다(§2.6.1.1.4). 덕분에 주소는 없어도 `print *p`에는 답할 수 있습니다. Debian 13 arm64에서 GCC 14.2로 빌드하고 GDB 16.3으로 실행한 결과입니다. `ipm.c`는 `use`와 `main`을 채우는 파일입니다.

```c title="ipm.c"
#include <stdio.h>
void f(void);
void use(int v) { printf("%d\n", v); }
int main(void) { f(); return 0; }
```

```text
$ gcc -g -O2 ip.c ipm.c -o ip
$ gdb -q -batch -ex 'break f' -ex run -ex 'print p' -ex 'print *p' ./ip
...
$1 = (int *) <synthetic pointer>
$2 = 10
```

이 연산을 쓸지는 컴파일러가 정합니다. 같은 파일을 clang 23.1.8 `-O2`로 컴파일하면 `p`에 위치 속성이 아예 없습니다.

### 함수에 들어올 때의 값을 되찾는다

첫 예제의 `input`은 마지막 `retq` 명령(0x19)에서 `DW_OP_entry_value(DW_OP_reg5 RDI)`였습니다. "함수에 *들어올 때* `%rdi`에 있던 값"이라는 뜻입니다. 이미 덮어쓴 레지스터의 옛 값을 어떻게 알까요? 프로그램이 저장해 둔 것이 아니라, 디버거가 *호출한 쪽*의 정보로 계산합니다. `sample`이 `consume`을 부르는 자리에는 이런 DIE가 있습니다.

```text
0x00000048:     DW_TAG_call_site
                  DW_AT_call_origin	(0x00000056 "consume")
                  DW_AT_call_return_pc	(0x000000000000000b)

0x0000004e:       DW_TAG_call_site_parameter
                    DW_AT_location	(DW_OP_reg5 RDI)
                    DW_AT_call_value	(DW_OP_breg3 RBX+3)
```

"`consume`을 부를 때 `%rdi`에 넣은 값은 `%rbx + 3`"입니다. `%rbx`는 호출이 끝날 때까지 보존되므로 `consume` 안에서 멈춰도 계산할 수 있습니다.

따라서 **호출한 쪽에 이 정보가 없으면 진입값도 구하지 못합니다.** 같은 Debian 환경에서 두 경우를 모두 볼 수 있었습니다.

```c title="ev.c"
#include <stdio.h>
__attribute__((noinline)) void consume(int v) { __asm__ volatile("" :: "r"(v) : "memory"); }
__attribute__((noinline)) int sample(int input) {
    int tracked = input + 3;
    consume(tracked);
    consume(tracked * 2);
    return tracked + input;
}
int main(int argc, char **argv) { (void)argv; return sample(argc + 41) & 1; }
```

```text
$ gcc -g -O2 ev.c -o ev
$ gdb -q -batch -ex 'break consume' -ex run -ex bt ./ev
...
#0  consume (v=v@entry=45) at ev.c:2
#1  0x0000aaaaaaaa07dc in sample (input=42) at ev.c:5
#2  0x0000aaaaaaaa0650 in main (argc=<optimized out>, argv=<optimized out>) at ev.c:9
```

`v@entry=45`가 되찾은 진입값입니다. `main`의 `argc`에도 `DW_OP_entry_value` 식이 있었지만 `<optimized out>`입니다. `main`을 부르는 C 라이브러리 쪽에 호출 정보가 없기 때문입니다. RTOS(Real-Time Operating System) 태스크 함수의 인자도 처지가 비슷합니다. 태스크는 소스의 함수 호출이 아니라 스케줄러가 복원한 레지스터로 시작하므로, 인자를 알려 줄 호출 자리가 없습니다.

## 함수 하나의 변수를 한눈에 보기

`info scope`는 구간을 나열할 뿐, 함수의 어느 만큼이 덮였는지는 세어 주지 않습니다. `visible.py`는 함수 하나를 골라 변수마다 *위치가 있는 바이트 수*와 구간을 찍습니다. pyelftools 0.32를 씁니다.

```python title="visible.py"
import sys
from elftools.dwarf.descriptions import describe_DWARF_expr, set_global_machine_arch
from elftools.dwarf.locationlists import BaseAddressEntry, LocationEntry, LocationParser
from elftools.elf.elffile import ELFFile


def text(die, name):
    return die.attributes[name].value.decode() if name in die.attributes else "?"


def variables(die):
    """Variables of this function, without the ones of inlined callees."""
    for child in die.iter_children():
        if child.tag in ("DW_TAG_formal_parameter", "DW_TAG_variable"):
            yield child
        elif child.tag == "DW_TAG_lexical_block":
            yield from variables(child)


def ranges(die, cu, parser, low, high):
    """Yield (start, end, expression) for every place the variable has."""
    if "DW_AT_const_value" in die.attributes:
        yield low, high, "constant"
        return
    attr = die.attributes.get("DW_AT_location")
    if attr is None:
        return
    where = parser.parse_from_attribute(attr, cu["version"], die)
    if not isinstance(where, list):
        yield low, high, describe_DWARF_expr(where.loc_expr, cu.structs, cu.cu_offset)
        return
    base = cu.get_top_DIE().attributes["DW_AT_low_pc"].value
    for entry in where:
        if isinstance(entry, BaseAddressEntry):
            base = entry.base_address
        elif isinstance(entry, LocationEntry):
            shift = 0 if entry.is_absolute else base
            expr = describe_DWARF_expr(entry.loc_expr, cu.structs, cu.cu_offset)
            if entry.begin_offset == entry.end_offset == -1:
                yield low, low, "default: " + expr      # any PC not listed
            else:
                yield shift + entry.begin_offset, shift + entry.end_offset, expr


path, wanted = sys.argv[1:]
found = False
with open(path, "rb") as stream:
    elf = ELFFile(stream)
    set_global_machine_arch(elf.get_machine_arch())     # register names
    dwarf = elf.get_dwarf_info()
    parser = LocationParser(dwarf.location_lists())
    for cu in dwarf.iter_CUs():
        for func in cu.iter_DIEs():
            if func.tag != "DW_TAG_subprogram" or text(func, "DW_AT_name") != wanted:
                continue
            if "DW_AT_low_pc" not in func.attributes:
                continue
            found = True
            low = func.attributes["DW_AT_low_pc"].value
            size = func.attributes["DW_AT_high_pc"].value
            print(f"{wanted}: {low:#x}-{low + size:#x} ({size} bytes)")
            for var in variables(func):
                places = list(ranges(var, cu, parser, low, low + size))
                seen = sum(end - start for start, end, _ in places)
                print(f"  {text(var, 'DW_AT_name')}: {seen}/{size} bytes")
                for start, end, expr in places:
                    print(f"    {start:#x}-{end:#x} {expr}")
if not found:
    sys.exit(f"{wanted}: no such function with its own code")
```

`ranges`가 핵심입니다. 상수, 위치 속성 없음, 식 하나, 위치 목록의 네 경우를 나눕니다. 목록의 구간은 유닛의 시작 주소에 대한 상대값이므로 `base`를 더합니다. 중간에 기준 주소를 바꾸는 항목(`BaseAddressEntry`)이 나오면 그때부터 새 기준을 씁니다. 다만 다른 함수에 인라인된 사본은 찾지 않습니다. 기본 위치 항목은 `default:`로 찍고 바이트 수에는 넣지 않습니다.

```text
$ python3 visible.py locals.o sample
sample: 0x0-0x1a (26 bytes)
  input: 26/26 bytes
    0x0-0x6 (DW_OP_reg5 (rdi))
    0x6-0x19 (DW_OP_reg3 (rbx))
    0x19-0x1a (DW_OP_entry_value: (DW_OP_reg5 (rdi)); DW_OP_stack_value)
  tracked: 5/26 bytes
    0x6-0xb (DW_OP_reg5 (rdi))
```

센서 태스크가 있는 [6장](/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools)의 펌웨어에 돌리면 `raw`, `arg`, `s` 모두 `76/76 bytes`입니다. `-O2`라고 해서 늘 안 보이는 것은 아닙니다.

## 최적화를 낮추면 얼마나 더 보이나

흔한 조언은 "`-Og`로 빌드하라"입니다. 실제로 얼마나 나아지는지 FreeRTOS V11.2.0의 `tasks.c`를 Cortex-M4F용 GCC 14.2로 빌드해 `llvm-dwarfdump --statistics`로 쟀습니다. 설정 파일과 컴파일 옵션은 6장의 `build.sh`와 같고 `-O` 단계만 바꿨습니다.

| 옵션 | 코드 크기 | 범위 중 위치가 있는 비율 | 위치가 전혀 없는 변수 |
|------|----------:|----------:|------------------:|
| `-O0` | 12,113 | 59,492 / 59,492 = 100% | 0 / 343 |
| `-Og` | 7,825 | 27,682 / 38,236 = 72.4% | 79 / 342 |
| `-O2` | 7,196 | 25,574 / 37,180 = 68.8% | 141 / 425 |

코드 크기는 바이트이고, 비율은 `sum_all_variables(#bytes in parent scope covered by DW_AT_location)`을 `sum_all_variables(#bytes in parent scope)`로 나눈 값입니다. 인라인된 사본도 변수로 세기 때문에 총개수가 옵션마다 다릅니다.

이 파일에서 `-Og`는 전혀 안 보이는 변수를 줄였지만 비율은 조금만 올렸습니다. 변수를 확실히 보려면 `-O0`이고, 대신 코드가 `-O2`의 1.7배로 커집니다. 그래서 펌웨어 전체를 바꾸지 말고 **들여다볼 파일 하나만 `-O0`으로** 다시 빌드하는 편이 현실적입니다. [GDB와 LLDB 11장](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips)이 권하는 `-Og`는 고치고 디버깅하기를 되풀이하는 개발 빌드에 맞고, `-Og`에서도 안 보이는 변수가 있을 때 그 파일만 `-O0`으로 내립니다.

두 가지를 조심합니다. 옵션을 바꾸면 실행 시간과 스택 사용량이 달라져 타이밍 문제는 사라져 버릴 수 있습니다. 또 `-O0`의 100%는 *자리가 있다*는 뜻이지 값이 맞다는 뜻이 아닙니다. 함수의 첫 명령에 멈추면 인자가 아직 스택에 저장되지 않아 쓰레기 값이 보입니다. `break *sample` 대신 `break sample`을 쓰면 GDB가 그 준비 코드를 건너뜁니다.

## 값이 안 보일 때

먼저 `info scope 함수이름`을 실행합니다. 나온 결과에 따라 할 일이 달라집니다.

| `info scope`가 보여 주는 것 | 뜻 | 할 일 |
|------|------|------|
| 구간이 있지만 지금 PC는 밖이다 | 이 지점에서만 위치가 없다 | 구간 안의 주소에 `break *주소`를 걸고 다시 실행한다 |
| 구간이 있고 PC도 안인데 `DW_OP_entry_value`이다 | 호출한 쪽 정보가 없어 계산하지 못했다 | 함수 첫머리에서 멈춰 인자를 읽는다 |
| 변수 이름이 없거나 `optimized out`이라고 나온다 | 위치 속성이 없다 | 다른 변수로 계산하거나 그 파일만 `-O0`으로 빌드한다 |
| 함수를 찾지 못한다 | 디버그 정보가 없는 파일이다 | [6장](/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools)의 증상표를 본다 |

다시 실행할 수 없는 상황(core dump, 현장 보드)이라면 첫 줄과 둘째 줄의 방법은 쓸 수 없습니다. 이때는 디스어셈블을 보고 그 값에서 나온 다른 레지스터를 찾습니다. 앞에서 0xb에 멈춰 `print input + 3`으로 `tracked`를 구한 것이 그 예입니다. `input`이 `%rbx`에 남아 있어서 가능했습니다. `-g3`는 매크로 정보를 더할 뿐이어서 여기에는 도움이 되지 않습니다.

## 참고 — 덤프에서 만나는 이름들

DWARF 4로 빌드한 파일은 섹션이 `.debug_loc`이고 진입값 연산이 `DW_OP_GNU_entry_value`로 나옵니다. 표준이 되기 전에 쓰던 GNU 확장 이름이고 뜻은 같습니다. `DW_OP_GNU_implicit_pointer`와 `DW_OP_GNU_addr_index`도 각각 표준의 `implicit_pointer`와 `addrx`에 해당합니다. DWARF 5의 목록은 재배치할 주소를 줄여 더 작아졌습니다(§1.4). `locals.c`의 두 목록은 `.debug_loc`에서 111바이트, `.debug_loclists`에서 헤더까지 45바이트입니다.

목록 항목의 종류는 구간을 적는 방식만 다릅니다(Table 7.10).

| `DW_LLE_*` | 값 | 구간을 적는 방식 |
|------|----|------|
| `end_of_list` | 0x00 | 목록 끝 |
| `base_addressx` / `base_address` | 0x01 / 0x06 | 기준 주소를 바꾼다(주소 표의 번호 / 주소) |
| `offset_pair` | 0x04 | 기준 주소에서의 시작과 끝 |
| `startx_endx` / `start_end` | 0x02 / 0x07 | 시작과 끝(주소 표의 번호 / 주소) |
| `startx_length` / `start_length` | 0x03 / 0x08 | 시작과 길이(주소 표의 번호 / 주소) |
| `default_location` | 0x05 | 다른 구간에 들지 않는 PC의 위치 |

위치 식의 연산 가운데 덤프에서 자주 만나는 것은 다음 묶음으로 나뉩니다. 인자의 크기와 정확한 동작은 [DWARF 5](https://dwarfstd.org/doc/DWARF5.pdf) §2.5.1과 Table 7.9에 있습니다.

| 묶음 | 연산 |
|------|------|
| 상수와 주소를 올린다 | `lit0`~`lit31`, `const1u`~`const8s`, `constu`, `consts`, `addr`, `addrx` |
| 레지스터 | `reg0`~`reg31`, `regx`, `breg0`~`breg31`, `bregx`, `fbreg`, `call_frame_cfa` |
| 메모리를 읽는다 | `deref`, `deref_size`, `xderef` |
| 산술과 비트 | `plus`, `plus_uconst`, `minus`, `mul`, `div`, `mod`, `abs`, `neg`, `and`, `or`, `xor`, `not`, `shl`, `shr`, `shra` |
| 스택 정리 | `dup`, `drop`, `swap`, `over`, `rot`, `pick` |
| 비교와 분기 | `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `skip`, `bra` |
| 타입이 있는 값 | `const_type`, `regval_type`, `deref_type`, `convert`, `reinterpret` |
| 결과의 종류 | `stack_value`, `implicit_value`, `implicit_pointer`, `piece`, `bit_piece`, `entry_value` |

`implicit_value`는 메모리나 레지스터에 없는 변수의 값을 바이트 그대로 목록에 적어 둔 것입니다. 보통의 연산은 대상 CPU의 주소 크기 정수로 계산합니다. `float`처럼 다른 타입으로 계산해야 할 때만 "타입이 있는 값" 묶음이 쓰입니다.

## 정리

- `<optimized out>`은 "이 PC에는 위치가 적혀 있지 않다"는 답입니다. 같은 변수가 다른 PC에서는 보일 수 있습니다.
- 위치 식은 기본이 주소이고, `DW_OP_stack_value`가 붙으면 값입니다. `reg`는 값이 든 레지스터, `breg`는 주소 계산의 출발점입니다.
- 변수가 사라져도 남은 레지스터, 상수, 호출한 쪽의 정보로 값을 계산할 수 있으면 컴파일러가 식으로 남깁니다. 남기지 않은 식은 직접 계산합니다.
- 최적화 단계는 파일 하나만 낮춥니다. `tasks.c`에서 `-Og`의 효과는 기대보다 작았습니다.

## 다음 장 예고

`%rbx`가 보존된다는 사실도, 프레임 기준 주소 CFA도 디버거가 어딘가에서 읽어야 합니다. [5장](/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame)은 그 정보를 담은 CFI를 읽어, 디버거가 스택을 거슬러 올라가는 방법을 봅니다.

## 관련 항목

- [3장: 줄 표](/blog/tools/debugging/dwarf-elf/chapter03-debug-line) — 멈춘 PC가 소스의 몇 번째 줄인지 정하는 데이터
- [GDB와 LLDB 12장: DWARF](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) — 같은 정보를 디버거 명령 쪽에서 본 개관
- [GDB와 LLDB 3장: 상태 들여다보기](/blog/tools/debugging/gdb-lldb/chapter03-inspecting-state) — 레지스터와 메모리를 직접 읽는 명령
- [DWARF 5 표준](https://dwarfstd.org/doc/DWARF5.pdf) — 위치 식은 §2.5, 위치의 종류와 목록은 §2.6
