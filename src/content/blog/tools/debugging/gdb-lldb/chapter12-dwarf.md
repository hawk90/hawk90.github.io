---
title: "DWARF 디버그 정보 — 디버거가 변수와 라인을 찾는 방식"
slug: "tools/debugging/gdb-lldb/chapter12-dwarf"
date: 2026-05-24T09:12:00
description: "나누기 0으로 죽은 자리에서 rate=<optimized out>이 나왔을 때 값을 찾는 과정으로, 디버거의 답이 어느 DWARF 표에서 오는지 봅니다. 표를 하나씩 지워 어느 답이 사라지는지 확인하고, 이상한 답에서 의심할 표를 고릅니다."
tags: [gdb, lldb, DWARF, ELF, debug-info]
series: "GDB and LLDB"
seriesOrder: 12
draft: false
topics: ["tools", "tools/debugging"]
---

펌웨어가 fault 핸들러에서 멈춰 있습니다. `bt`를 치니 죽은 줄까지 나왔는데, 정작 보고 싶은 값이 없습니다.

```text
#0  fault () at pump.c:32
#1  <signal handler called>
#2  0x0000005a in to_ticks (ml=<optimized out>, rate=<optimized out>) at pump.c:9
#3  pump_run (ml=30, rate=0) at pump.c:20
#4  0x00000096 in main () at pump.c:28
```

9행은 `rate`로 나누는 줄입니다. `rate`가 0이었는지 알고 싶은데 `#2`는 `<optimized out>`이라고 합니다. 그런데 한 줄 아래 `#3`에는 같은 값이 `rate=0`으로 나옵니다. 왜 한쪽에서만 보일까요?

디버거는 이 출력을 표 하나에서 읽지 않습니다. 줄 번호, 함수 이름, 변수 값, 호출한 함수가 서로 다른 표에서 나옵니다. 이 표들의 형식이 DWARF이고, `-g`를 주면 컴파일러가 실행 파일(ELF)에 넣어 줍니다. 어느 답이 어느 표에서 오는지 알면, 답이 이상할 때 무엇을 확인할지 바로 정할 수 있습니다.

이 글은 표를 *쓰는 쪽*에서 봅니다. 표가 파일에 어떤 바이트로 적히는지는 [DWARF and ELF Internals](/blog/tools/debugging/dwarf-elf/chapter02-dwarf-overview) 시리즈가 다룹니다.

## 실습 준비

밸브를 필요한 시간만큼 여는 작은 펌웨어입니다. 유량 `flow_rate`를 설정하지 않아 0으로 남은 상황을 만들었습니다.

```c title="pump.c"
/* pump.c: opens a valve for as long as the requested volume needs */
#include <stdint.h>

volatile uint32_t valve, request_ml = 30, flow_rate = 0;
uint32_t total_ticks;

static inline uint32_t to_ticks(uint32_t ml, uint32_t rate)
{
    uint32_t seconds = ml * 60u / rate;
    return seconds * 100u;
}

__attribute__((noipa)) void valve_open(uint32_t ticks)
{
    valve = ticks;
}

__attribute__((noipa)) uint32_t pump_run(uint32_t ml, uint32_t rate)
{
    uint32_t ticks = to_ticks(ml, rate);
    valve_open(ticks);
    return total_ticks + ticks + ml;
}

int main(void)
{
    *(volatile uint32_t *)0xE000ED14 |= 1u << 4;   /* CCR.DIV_0_TRP: x / 0 is a fault */
    total_ticks = pump_run(request_ml, flow_rate);
    for (;;) { }
}

void fault(void) { for (;;) { } }

extern uint32_t stack_top[];
__attribute__((section(".vectors"), used))
void *const vectors[16] = { stack_top, (void *)main, [2 ... 15] = (void *)fault };
```

주소 0에 벡터 표를, SRAM에 변수를 두는 링커 스크립트입니다.

```ld title="pump.ld"
SECTIONS {
  . = 0;          .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) }
  . = 0x20000000; .data : { *(.data*) } .bss : { *(.bss*) }
  stack_top = 0x20004000;
}
```

Cortex-M은 기본 설정에서 0으로 나누면 결과를 0으로 두고 지나갑니다. `main`의 첫 줄이 이를 fault로 바꿉니다. `noipa`는 컴파일러가 그 함수를 호출하는 쪽에 펼치거나 내부를 들여다보지 못하게 하는 GCC 속성입니다. `to_ticks`에는 붙이지 않았으므로 `pump_run` 안으로 펼쳐집니다.

보드 대신 QEMU의 Cortex-M4 보드 모델에서 돌립니다. 스크립트는 GDB가 QEMU를 직접 띄우고, 명령을 실행한 뒤 끝내게 합니다.

```bash title="stop.sh"
# stop.sh FILE COMMAND...: run $BOARD on a model board, give GDB the debug information of FILE
gdb=${GDB:-arm-none-eabi-gdb}; board=${BOARD:-pump.elf}; file=$1; shift
args=(); for c in "$@"; do args+=(-ex "$c"); done
"$gdb" -q -nx -batch "$file" \
  -ex "target remote | exec qemu-system-arm -M mps2-an386 -display none -monitor none -serial none -kernel $board -S -gdb stdio" \
  "${args[@]}" -ex kill
```

빌드하고 fault 핸들러에서 멈춥니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -ffreestanding -nostdlib -T pump.ld pump.c -o pump.elf
bash stop.sh pump.elf 'break fault' continue bt
```

Debian이나 Ubuntu에서는 앞에 `GDB=gdb-multiarch`를 붙입니다. 첫머리의 `bt`가 이 명령의 결과입니다. 끝에 나오는 `Terminated via GDBstub`은 `kill`로 QEMU를 끝냈다는 메시지입니다. 이 글의 출력은 Arm GNU Toolchain 14.2.Rel1, GDB 18.1, QEMU 11.2.0으로 얻었습니다. 컴파일러가 다르면 주소와 레지스터는 달라질 수 있습니다.

실제 보드라면 `stop.sh` 대신 [8장](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging)의 방법으로 연결하고 같은 GDB 명령을 칩니다.

## 답은 표 네 개에서 나온다

디버거가 보드에서 얻는 것은 레지스터와 메모리의 숫자뿐입니다. 죽은 명령의 주소, 곧 PC는 `0x5a`였습니다. 디버거는 이 주소로 표를 찾습니다.

![PC 0x5a에서 화살표 네 개가 표로 이어집니다. debug_line은 pump.c의 9행, debug_info는 pump_run 안에 펼쳐진 to_ticks, debug_loclists는 rate가 r1에 있다는 것, debug_frame은 pump_run을 부른 main을 알려 줍니다.](/images/blog/gdb-lldb/diagrams/ch12-one-pc-four-tables.svg)

정말 그런지 표를 하나씩 지워 봅니다. 보드에서 도는 코드는 그대로 두고, GDB에 주는 파일에서만 지웁니다.

```bash
for s in line info loclists; do
  arm-none-eabi-objcopy --remove-section=.debug_$s pump.elf no-$s.elf
  echo "== without .debug_$s"
  bash stop.sh no-$s.elf 'break fault' continue bt
done
```

`bt`에서 `#2`와 `#3`만 옮기면 다음과 같습니다.

```text
== without .debug_line
#2  0x0000005a in to_ticks (ml=<optimized out>, rate=<optimized out>)
#3  pump_run (ml=30, rate=0) at pump.c:20
== without .debug_info
#2  0x0000005a in pump_run ()
#3  0x00000096 in main ()
== without .debug_loclists
#2  0x0000005a in to_ticks (ml=<optimized out>, rate=<optimized out>) at pump.c:9
#3  pump_run (ml=<optimized out>, rate=<optimized out>) at pump.c:20
```

| 지운 표 | 사라진 답 | 남은 답 |
|------|------|------|
| `.debug_line` | 지금 실행하던 줄 | 함수 이름, 변수 값, 호출 순서 |
| `.debug_info` | 줄, 변수, 펼쳐진 함수 `to_ticks` | 함수 이름과 호출 순서 |
| `.debug_loclists` | `ml`과 `rate`의 값 | 줄, 함수, 호출 순서 |

`.debug_info`를 지워도 함수 이름이 남는 것은 디버그 정보와 별개인 심볼 테이블(`.symtab`)에도 이름과 주소가 있기 때문입니다. `.debug_info`는 다른 표를 찾는 출발점이기도 해서, 이것이 없으면 줄 번호 표가 남아 있어도 GDB가 쓰지 못합니다.

`.debug_line`을 지웠는데도 `#3`에 `pump.c:20`이 남은 점이 눈에 띕니다. 이 숫자는 줄 번호 표에서 온 것이 아닙니다. 다음 절에서 봅니다.

## 줄 번호와 함수 이름

디버거 없이도 주소를 줄로 바꿀 수 있습니다. 고객이 보내 온 로그에 주소만 있을 때 쓰는 방법입니다.

```bash
arm-none-eabi-addr2line -e pump.elf -f -i -a 0x5a
```

```text
0x0000005a
to_ticks
pump.c:9
pump_run
pump.c:20
```

실제 출력에는 파일 이름 앞에 빌드한 디렉터리의 전체 경로가 붙습니다. 주소 하나에 답이 둘입니다. `0x5a`의 명령은 `to_ticks`의 9행에서 왔지만, 그 코드가 놓인 곳은 `pump_run` 안입니다. 이렇게 함수를 부르지 않고 코드를 그 자리에 펼친 것이 인라인입니다.

LLDB에서는 명령 하나로 줄, 인라인, 변수의 위치까지 나옵니다.

```bash
lldb --batch -o "image lookup -v -a 0x5a" pump.elf
```

`Summary`에 `to_ticks`의 9행과 `pump_run`의 20행이 있고, `Variable` 줄에는 `rate`가 `[0x50, 0x69)` 구간에서 `R1`에 있다고 나옵니다.

`.debug_info`에는 함수와 변수가 나무 모양으로 적혀 있고, `pump_run` 아래에 펼쳐진 `to_ticks`가 매달려 있습니다.

```bash
arm-none-eabi-readelf --debug-dump=info pump.elf | grep -A7 'DW_TAG_inlined_subroutine)'
```

```text
 <2><19a>: Abbrev Number: 20 (DW_TAG_inlined_subroutine)
    <19b>   DW_AT_abstract_origin: <0x213>
    <19f>   DW_AT_entry_pc    : 0x64
    <1a3>   DW_AT_GNU_entry_view: 0
    <1a4>   DW_AT_ranges      : 0xc
    <1a8>   DW_AT_call_file   : 1
    <1a9>   DW_AT_call_line   : 20
    <1aa>   DW_AT_call_column : 22
```

`DW_AT_call_line`이 펼쳐진 자리, 곧 20행입니다. 앞에서 `.debug_line`을 지워도 `pump.c:20`이 남은 이유가 이것입니다. GDB는 이 항목으로 `#2`와 `#3`이라는 두 줄을 만들지만, 스택에 있는 프레임은 `pump_run` 하나입니다.

## `<optimized out>`은 값이 사라졌다는 뜻이 아니다

최적화한 코드에서는 변수가 레지스터를 옮겨 다닙니다. 그래서 `.debug_loclists`에는 "이 주소 구간에서는 이 레지스터"라는 목록이 변수마다 있습니다. DWARF 4로 빌드한 파일이라면 섹션 이름이 `.debug_loc`입니다. GDB의 `info address`로 두 프레임의 `rate`를 물어봅니다.

```bash
bash stop.sh pump.elf 'break fault' continue 'frame 2' 'info address rate' up 'info address rate' 'print rate'
```

먼저 `#2`, 펼쳐진 `to_ticks`의 `rate`입니다.

```text
Symbol "rate" is multi-location:
  Range 0x64-0x64: a variable in $r1
```

구간이 `0x64`에서 시작해 `0x64`에서 끝나므로 길이가 0입니다. 어느 주소도 들어가지 않으니 PC `0x5a`에 맞는 항목이 없습니다. GDB는 어디를 읽을지 몰라 `<optimized out>`이라고 답합니다.

다음은 `#3`, `pump_run`의 `rate`입니다.

```text
Symbol "rate" is multi-location:
  Base address 0x50  Range 0x50-0x69: a variable in $r1
  Range 0x69-0x78: a complex DWARF expression:
     0: DW_OP_entry_value
       2: DW_OP_regval_type<unsigned long long [0x2d]> [$r1]
...
$1 = 0
```

`0x5a`는 첫 구간에 들어가므로 GDB는 `r1`을 읽어 0이라고 답합니다. 두 `rate`는 같은 값이지만 컴파일러가 위치를 한쪽에만 남긴 것입니다. **펼쳐진 함수에서 `<optimized out>`이 나오면 다시 빌드하기 전에 `up`으로 바깥 함수의 같은 값을 봅니다.** 다만 바깥 함수가 그 값을 변수로 갖고 있을 때만 통합니다. `to_ticks`의 지역 변수 `seconds`처럼 바깥에 짝이 없는 값은 이 방법으로 찾지 못합니다.

여기서 원인이 나왔습니다. `up`을 한 번 더 해 `main`에서 `print flow_rate`를 치면 0이고, 설정하지 않은 유량이 그대로 나눗셈에 들어갔습니다.

### 구간은 있는데 되살리지 못한 경우

유량을 4로 고쳐 넣고 `valve_open`에서 멈추면 이번에는 `pump_run`의 `rate`도 보이지 않습니다.

```bash
bash stop.sh pump.elf 'set var flow_rate = 4' 'break valve_open' continue bt
```

```text
#0  valve_open (ticks=ticks@entry=45000) at pump.c:15
#1  0x0000006a in pump_run (ml=30, rate=<optimized out>) at pump.c:21
#2  0x00000096 in main () at pump.c:28
```

`pump_run`은 `valve_open`을 부른 상태이고, 이때 적용되는 것은 위 목록의 둘째 구간 `0x69-0x78`입니다. 호출한 함수가 `r1`을 덮어써도 되므로 컴파일러는 레지스터 이름 대신 `DW_OP_entry_value`를 적었습니다. "이 함수에 들어올 때 `r1`에 있던 값"이라는 뜻입니다. GDB는 `main`이 무엇을 넘겼는지로 그 값을 되살리려 하지만, `main`은 `volatile` 변수를 읽어 넘겼고 디버그 정보에 그 값을 다시 구할 식이 없습니다. 그래서 결과는 같은 `<optimized out>`입니다.

두 경우는 할 일이 다릅니다.

| `info address`가 보여 주는 것 | 뜻 | 할 일 |
|------|------|------|
| 현재 PC가 들어가는 구간이 없음 | 이 자리의 위치가 적혀 있지 않음 | 바깥 프레임을 보거나, 구간 안의 주소에 `break *주소`로 다시 멈춤 |
| `DW_OP_entry_value`인데 값이 안 나옴 | 들어올 때의 값을 되살리지 못함 | 함수 첫머리에서 멈추거나, 호출한 함수의 원래 변수를 봄 |

둘째 경우에 `up`으로 `main`에 가서 `print flow_rate`를 치면 4가 나옵니다. 그 사이에 값이 바뀌지 않았을 때만 믿을 수 있는 답입니다.

`bt`의 `#1`처럼 다른 함수를 부르고 기다리는 프레임은 돌아갈 주소(`0x6a`)가 아니라 그 바로 앞, 호출 명령의 주소로 구간을 찾습니다. 목록이 `0x6a`가 아니라 `0x69`에서 나뉘는 것도 이 때문입니다. 위치 식을 더 읽어야 하면 [DWARF and ELF Internals 4장](/blog/tools/debugging/dwarf-elf/chapter04-debug-loc)을 봅니다.

## 누가 불렀는지는 `.debug_frame`이 안다

`pump_run`을 부른 곳을 찾으려면 스택에서 돌아갈 주소를 꺼내야 합니다. `.debug_frame`에는 주소마다 그 위치를 계산하는 규칙이 있습니다.

```bash
arm-none-eabi-readelf --debug-dump=frames-interp pump.elf | grep -A4 'pc=00000050'
```

```text
00000030 00000018 00000000 FDE cie=00000000 pc=00000050..00000078
   LOC   CFA      r3    r4    r5    ra    
00000050 r13+0    u     u     u     u     
00000052 r13+16   c-16  c-12  c-8   c-4   
```

기준이 되는 주소가 CFA(Canonical Frame Address)입니다. 이 함수에서는 `push`를 하기 전, 곧 함수에 막 들어왔을 때의 스택 포인터 값입니다. `r13`은 스택 포인터이고 `ra`는 돌아갈 주소입니다. 첫 명령 `push {r3, r4, r5, lr}`이 16바이트를 쌓으므로 `0x52`부터는 스택 포인터에 16을 더해야 CFA가 됩니다. `c-4`는 CFA에서 4를 뺀 자리에 저장돼 있다는 뜻입니다. `u`는 이 표에 복구 규칙이 없다는 표시입니다.

![pump_run의 스택입니다. SP 0x20003fe8부터 위로 r3, r4, r5, 돌아갈 주소가 4바이트씩 있고, 그 위 경계인 CFA는 0x20003ff8입니다. 돌아갈 주소는 CFA - 4인 0x20003ff4에 있습니다.](/images/blog/gdb-lldb/diagrams/ch12-pump-run-cfa.svg)

직접 읽어 확인합니다.

```bash
bash stop.sh pump.elf 'break fault' continue 'x/4wx 0x20003fe8' 'info symbol 0x96'
```

```text
0x20003fe8:	0x00000210	0x20000004	0x00000000	0x00000097
main + 30 in section .text
```

마지막 값 `0x97`이 돌아갈 주소입니다. 맨 아래 비트 1은 Thumb 코드라는 표시이므로 실제 주소는 `0x96`이고, `bt`의 `#4`와 같습니다.

`#1`의 `<signal handler called>`는 이 표에서 나온 것이 아닙니다. 예외가 걸릴 때 하드웨어가 스택에 저장한 레지스터를 GDB가 알아보고 표시한 줄입니다.

### 이 표가 없어도 될 때와 안 될 때

`pump.elf`에서 `.debug_frame`을 지우면 `bt`는 똑같이 나옵니다. 표가 없으면 GDB가 함수 앞부분의 명령을 읽어 스택을 추측하기 때문입니다. 추측은 코드 모양에 따라 틀립니다. 아래 함수는 `n > 9`이면 스택을 쓰지 않고 먼저 돌아갑니다.

```c title="frame.c"
/* frame.c: a function that saves registers only after an early return */
#include <stdint.h>

volatile uint32_t out;

__attribute__((noipa)) uint32_t ends(const uint32_t *p) { return p[0] + p[7]; }

__attribute__((noipa)) uint32_t early(uint32_t n)
{
    if (n > 9) return 0;
    uint32_t a[8] = { n };
    out = ends(a);
    return ends(a) + n;
}

int main(void) { out = early(3); for (;;) { } }

extern uint32_t stack_top[];
__attribute__((section(".vectors"), used))
void *const vectors[2] = { stack_top, (void *)main };
```

표가 있는 파일과 없는 파일로 같은 자리에서 멈춥니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -ffreestanding -nostdlib -T pump.ld frame.c -o frame.elf
arm-none-eabi-objcopy --remove-section=.debug_frame frame.elf frame-no.elf
BOARD=frame.elf bash stop.sh frame.elf 'break ends' continue bt
BOARD=frame.elf bash stop.sh frame-no.elf 'break ends' continue bt
```

```text
#0  ends (p=p@entry=0x20003fd0) at frame.c:6
#1  0x00000036 in early (n=n@entry=3) at frame.c:12
#2  0x00000054 in main () at frame.c:16

#0  ends (p=0x20003fd0) at frame.c:6
```

표가 없는 쪽은 부른 함수를 하나도 찾지 못했습니다. 직접 만든 C 코드에서는 `-g`면 표가 생기지만, 손으로 쓴 어셈블리는 `.cfi_*` 지시어를 적어야 생깁니다. RTOS(Real-Time Operating System)의 문맥 전환 코드에서 `bt`가 끊기면 이 표부터 봅니다. 리눅스 프로그램은 같은 내용을 `.eh_frame`에 담는 경우가 많습니다. 두 섹션의 차이는 [DWARF and ELF Internals 5장](/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame#eh_frame-vs-debug_frame)에 있습니다.

## 표는 멀쩡한데 틀린 답이 나올 때

지금까지는 표가 없으면 답도 비었습니다. 더 위험한 것은 **다른 빌드의 표**를 쓰는 경우입니다. 답이 그럴듯하게 나오기 때문입니다. `valve_open`에 한 줄을 더한 `newer.c`를 빌드하고, 보드에는 예전 `pump.elf`를 둔 채 새 파일을 GDB에 줍니다.

```bash
awk '/valve = ticks/ { print "    if (ticks > 60000u) ticks = 60000u;" } { print }' pump.c > newer.c
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -ffreestanding -nostdlib -T pump.ld newer.c -o newer.elf
bash stop.sh newer.elf 'break fault' continue bt compare-sections
```

```text
#2  0x0000005a in to_ticks (ml=<optimized out>, rate=<optimized out>) at newer.c:10
#3  pump_run (ml=30, rate=0) at newer.c:21
#4  0x00000096 in main () at newer.c:28
Section .text, range 0x0 -- 0xac: MIS-MATCHED!
Section .data, range 0x20000000 -- 0x20000004: matched.
warning: One or more sections of the target image does not match the loaded file
```

`bt`만 보면 멀쩡합니다. 하지만 10행은 `return seconds * 100u;`로, 나눗셈이 아닙니다. 새 빌드에서는 `valve_open`이 길어져 `pump_run`이 `0x50`에서 `0x58`로 밀렸고, 같은 `0x5a`가 다른 명령을 가리키게 됐습니다. 차이를 알려 준 것은 보드의 메모리와 파일을 비교하는 `compare-sections`입니다. 코드가 든 `.text`가 `MIS-MATCHED!`이면 이후의 답은 모두 버리고, 보드에 올린 것과 같은 빌드의 ELF를 찾습니다. `.data`는 프로그램이 돌면서 바뀌므로 어긋나도 이상한 것이 아닙니다.

보드가 없고 로그만 있다면 메모리를 비교할 수 없습니다. 이때는 빌드마다 붙는 번호인 build-id로 짝을 맞춥니다([7장](/blog/tools/debugging/gdb-lldb/chapter07-core-dump)).

### 소스만 못 찾을 때

`.debug_info`에는 빌드한 디렉터리도 적힙니다. CI 서버에서 빌드한 파일을 내 PC에서 열면 그 경로가 없어 줄 번호만 나오고 소스는 나오지 않습니다.

```text
(gdb) list pump_run
warning: 15	pump.c: No such file or directory
```

`info source`의 `Compilation directory`에 나온 경로를 내 소스가 있는 곳으로 바꿔 줍니다. 아래 두 경로는 예입니다.

```text
(gdb) info source
(gdb) set substitute-path /build/pump /home/me/pump
(gdb) list pump_run
```

GDB는 현재 디렉터리에서도 소스를 찾습니다(`show directories`의 `$cwd`). 거기에 이름이 같은 다른 `pump.c`가 있으면 경고 없이 그 파일이 열릴 수 있으니, 소스가 나온 뒤 `info source`의 `Located in`으로 어느 파일인지 확인합니다. 빌드할 때 `-ffile-prefix-map=$PWD=.`을 주면 처음부터 절대 경로 대신 `.`이 적힙니다.

## 이상한 답에서 표를 고르기

답이 이상하면 왼쪽 열에서 증상을 찾고, 다시 빌드하기 전에 가운데 열을 확인합니다.

| 보이는 것 | 먼저 확인할 것 | 원인과 조치 |
|------|------|------|
| 함수가 `??` | `nm`에 그 주소를 포함하는 함수가 있는가 | 없으면 심볼까지 지운 파일이거나 다른 코드의 주소다. 지우기 전 ELF를 GDB에 준다 |
| 함수 이름만 나오고 줄과 인자가 없음 | `readelf -S`에 `.debug_info`가 있는가 | 없으면 그 파일은 `-g` 없이 빌드했거나 `strip -g`를 거쳤다 |
| 줄은 나오는데 `No symbol "rate"` | `info source`의 `Producer`에 `-g1`이 있는가 | `-g1`은 지역 변수를 적지 않는다. `-g`로 빌드한다. 없으면 [11장 2절](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips#2-no-symbol-x-in-current-context)의 다른 원인을 본다 |
| `<optimized out>` | `info address 변수` | 구간이 없으면 바깥 프레임, `DW_OP_entry_value`면 호출한 함수를 본다 |
| `bt`가 중간에 끊김 | `readelf --debug-dump=frames-interp`에 그 주소가 있는가 | 없으면 스택을 되짚는 규칙(CFI, Call Frame Information)이 없는 코드다. 있으면 스택이 깨졌는지 본다 |
| 답이 다 나오는데 앞뒤가 안 맞음 | `compare-sections`의 `.text` | `MIS-MATCHED!`면 다른 빌드의 ELF다 |
| 줄 번호는 맞는데 소스가 없음 | `info source`의 `Compilation directory` | `set substitute-path`로 경로를 바꾼다 |

보드에 디버그 정보를 넣을 필요는 없습니다. `.debug_*` 섹션은 `readelf -S`의 `Flg` 열에 `A`가 없습니다. 메모리에 올리지 않는 섹션이라 플래시를 차지하지도 않습니다. 대신 이미지를 배포할 때마다 그 빌드의 ELF를 보관합니다. 디버그 정보가 너무 커서 줄여야 한다면 `-g1`, split-DWARF, dwz 가운데 무엇이 맞는지 [DWARF and ELF Internals 6장](/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools#무엇을-고르나)에서 고릅니다.

## 죽지 않게 고치기

원인은 0인 `flow_rate`를 그대로 나눗셈에 넘긴 것이었습니다. `to_ticks`가 0을 거절하게 고칩니다.

```c
static inline uint32_t to_ticks(uint32_t ml, uint32_t rate)
{
    if (rate == 0) return 0;    /* flow rate not configured: keep the valve closed */
    uint32_t seconds = ml * 60u / rate;
    return seconds * 100u;
}
```

이 코드로 바꿔 `fixed.c`로 빌드하고 `fault`와 `valve_open`에 함께 멈춤을 걸면 `valve_open (ticks=ticks@entry=0)`에서 멈춥니다. fault는 사라졌고 밸브는 열리지 않습니다. 제품이라면 조용히 닫아 두는 것으로 끝내지 않고 설정 오류를 알려야 합니다.

## 정리

- 디버거의 답은 표 네 개에서 나옵니다. 줄은 `.debug_line`, 함수와 변수는 `.debug_info`, 변수의 위치는 `.debug_loclists`, 호출한 함수는 `.debug_frame`입니다.
- `<optimized out>`이 나오면 `info address`로 구간을 봅니다. 펼쳐진 함수라면 `up` 한 번으로 값이 나올 수 있습니다.
- `.debug_frame`이 없어도 GDB는 스택을 추측하지만, 코드 모양에 따라 실패합니다.
- 답이 그럴듯해도 `.text`가 `MIS-MATCHED!`면 믿지 않습니다. 이미지와 같은 빌드의 ELF를 보관합니다.

## 시리즈를 마치며

"GDB and LLDB"의 마지막 글입니다. 1장에서 `-g`가 빠지면 줄 번호가 사라지는 것을 봤고, 이 글에서 그 줄 번호가 어느 표에 있는지 확인했습니다. 앞으로 디버거의 답이 이상하면 위의 표에서 시작하고, 표 안의 바이트까지 읽어야 할 때 [DWARF and ELF Internals](/blog/tools/debugging/dwarf-elf/chapter01-elf-overview)로 넘어가면 됩니다.

## 관련 항목

- [Ch 4: Call Stack 분석](/blog/tools/debugging/gdb-lldb/chapter04-backtrace-frames) — `up`, `info frame`, 인라인 프레임
- [Ch 7: core dump 분석](/blog/tools/debugging/gdb-lldb/chapter07-core-dump) — build-id로 디버그 파일 짝 맞추기
- [Ch 11: 실전 팁](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips) — 출력 문구로 원인 가리기
- [DWARF and ELF Internals 3장: .debug_line](/blog/tools/debugging/dwarf-elf/chapter03-debug-line) — 줄 번호 표가 저장되는 방식
- [GDB 문서: Optimized Code](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Optimized-Code.html)
- [DWARF 5 표준 PDF](https://dwarfstd.org/doc/DWARF5.pdf) — 위치 목록 2.6.2절, 호출 프레임 정보 6.4절
