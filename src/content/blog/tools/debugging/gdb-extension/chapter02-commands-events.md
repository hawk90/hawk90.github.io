---
title: "GDB 커스텀 명령·Convenience Function·Event 훅·Breakpoint"
slug: "tools/debugging/gdb-extension/chapter02-commands-events"
date: 2026-05-27T09:02:00
description: "버퍼를 빌려 가고 돌려주지 않는 곳을 찾는 도구를 GDB Python으로 만듭니다. 멈추지 않고 기록하는 breakpoint에서 시작해 명령, 설정, 조건 함수, 종료 코드를 붙이고, 도구가 호출을 놓쳤는지 확인하는 법까지 다룹니다."
tags: [gdb, python, command, event, breakpoint]
series: "GDB Extension and IDE"
seriesOrder: 2
draft: false
topics: ["tools", "tools/debugging"]
---

장비를 켜면 한동안 잘 돌다가 어느 순간부터 아무것도 보내지 않습니다. 메모리를 보니 버퍼 네 개가 모두 사용 중입니다. 누군가 버퍼를 빌려 가고 돌려주지 않은 것입니다. 누구일까요?

빌리는 함수에 breakpoint를 걸면 매번 멈춥니다. 정상으로 돌려주는 호출이 대부분이라, 멈출 때마다 `bt`를 적어 두고 나중에 반납과 짝을 맞춰야 합니다. 열 번이면 하겠지만 수백 번이면 못 합니다. 이 짝 맞추기를 GDB 안의 Python에게 시킵니다.

[Ch 1](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics)에서는 멈춘 자리의 값을 읽는 명령 `whereami`를 만들었습니다. 이 글의 도구는 프로그램이 **도는 동안** 일어난 일을 기억합니다. 만들면서 사용자 명령, 설정, 조건 함수, 이벤트를 하나씩 붙입니다.

:::tldr
빌릴 때와 돌려줄 때 멈추지 않는 breakpoint를 걸어 목록을 만들면, 끝까지 남은 것이 돌아오지 않은 버퍼입니다. 도구가 호출을 놓칠 수 있으므로 입구에서 센 횟수와 기록한 횟수를 항상 비교합니다.
:::

## 실습 준비

버퍼 네 개를 돌려 쓰는 수신 프로그램입니다. 프레임 40개를 처리하고, 다섯 번마다 상태를 보고합니다.

```c title="pool.c"
/* pool.c: a receiver whose pool of four buffers slowly runs dry */
#include <stddef.h>
#include <stdint.h>

struct buf { uint8_t used, len, data[30]; };
struct buf bufs[4];
volatile uint32_t sent, dropped;

__attribute__((noinline)) struct buf *pool_get(void)
{
    struct buf *b = NULL;
    for (int i = 0; i < 4 && b == NULL; i++)
        if (!bufs[i].used) b = &bufs[i];
    if (b) b->used = 1;
    return b;
}

__attribute__((noinline)) void pool_put(struct buf *b) { b->used = 0; }

__attribute__((noinline)) void send(const struct buf *b) { sent += b->len; }

__attribute__((noinline)) void handle_frame(int n)
{
    struct buf *b = pool_get();
    if (b == NULL) { dropped++; return; }
    b->len = 1;
    if (n % 7 == 0) return;                /* bad checksum: ignore the frame */
    send(b);
    pool_put(b);
}

__attribute__((noinline)) void report_status(int n)
{
    struct buf *b = pool_get();
    if (b == NULL) { dropped++; return; }
    b->len = (uint8_t)n;
    pool_put(b);
}

__attribute__((noreturn)) void finish(void)   /* semihosting: end the emulator run */
{
    register uint32_t r0 __asm__("r0") = 0x18, r1 __asm__("r1") = 0x20026;
    __asm__ volatile("bkpt 0xab" : : "r"(r0), "r"(r1));
    for (;;) { }
}

int main(void)
{
    for (int n = 1; n <= 40; n++) {
        handle_frame(n);
        if (n % 5 == 0) report_status(n);
    }
    finish();
}

extern uint32_t stack_top[];
__attribute__((section(".vectors"), used))
void *const vectors[2] = { stack_top, (void *)main };
```

주소 0에 벡터 표를, RAM에 변수를 두는 링커 스크립트입니다.

```ld title="pool.ld"
SECTIONS {
  . = 0;          .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) }
  . = 0x20000000; .data : { *(.data*) } .bss : { *(.bss*) }
  stack_top = 0x20004000;
}
```

보드 대신 QEMU의 Cortex-M4 보드 모델에서 돌립니다. `finish()`는 semihosting으로 에뮬레이터를 끝내는 함수이고, GDB에는 프로그램이 정상 종료한 것으로 보입니다.

```bash title="sim.sh"
# sim.sh ELF GDB-ARGS...: start the board under GDB, then run the given commands
gdb=${GDB:-gdb-multiarch}; elf=$1; shift
"$gdb" -q -nx -batch "$elf" \
  -ex "target remote | exec qemu-system-arm -M mps2-an386 -display none -monitor none -serial none -semihosting -kernel $elf -S -gdb stdio" \
  "$@"
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -Og -Wall -Wextra -ffreestanding -nostdlib -T pool.ld pool.c -o pool.elf
```

먼저 쓰려는 GDB에 Python이 들어 있는지 확인합니다. Arm GNU Toolchain 14.2.Rel1의 macOS용 `arm-none-eabi-gdb`에는 없었습니다.

```text
$ arm-none-eabi-gdb -nx -batch -ex 'python print(1)'
Python scripting is not supported in this copy of GDB.
```

Debian과 Ubuntu에서는 `gdb-multiarch`를 설치합니다. 다른 GDB를 쓰려면 `GDB=경로`를 앞에 붙입니다. 이 글의 출력은 따로 적지 않으면 GDB 18.1과 QEMU 11.2.0에서 얻었습니다. PC에서 도는 Linux 프로그램이라면 `sim.sh` 대신 `gdb`로 열고 `continue` 대신 `run`을 칩니다. Python 부분은 같습니다.

## 1. 멈추지 않고 적는다

빌린 버퍼의 목록은 두 사건으로 만들 수 있습니다. `pool_get()`이 주소를 돌려줄 때 넣고, `pool_put()`이 주소를 받을 때 뺍니다. 끝까지 남은 것이 돌아오지 않은 버퍼입니다.

![왼쪽 breakpoint 세 개, 곧 pool_get()의 입구와 반환 줄, pool_put()의 입구가 멈추지 않고 가운데 목록 held를 고친다. 오른쪽의 pool-held 명령, pool-limit 설정, $held(b) 조건, check_pool.py가 이 목록을 읽는다.](/images/blog/gdb-extension/diagrams/ch02-pool-tracker.svg)

`gdb.Breakpoint`를 상속하고 `stop()`을 정의하면, breakpoint에 걸릴 때마다 GDB가 이 함수를 부릅니다. `True`를 돌려주면 멈추고 `False`면 계속 달립니다. 기록만 할 때는 언제나 `False`입니다.

```python title="pool.py"
"""pool.py: remember who holds each buffer of pool.c."""
import gdb

for point in globals().get("points", []):     # sourced again: drop the old breakpoints
    if point.is_valid():
        point.delete()

held = {}                                     # buffer address -> who took it
entered = returned = 0

def describe(frame):
    """Return 'function(arg=value) file:line' for a frame."""
    args, block = [], frame.block()
    while block.function is None:
        block = block.superblock
    for symbol in block:
        if symbol.is_argument:
            args.append(f"{symbol.name}={symbol.value(frame)}")
    sal = frame.find_sal()
    return f"{frame.name()}({', '.join(args)}) {sal.symtab.filename}:{sal.line}"

class Enter(gdb.Breakpoint):
    """The entry of pool_get(): count it, to know that Take misses nothing."""
    def stop(self):
        global entered
        entered += 1
        return False

class Take(gdb.Breakpoint):
    """The return line of pool_get()."""
    result = "b"                              # where the returned pointer is

    def stop(self):
        global returned
        returned += 1
        buf = int(gdb.parse_and_eval(self.result))
        if buf != 0:
            held[buf] = f"#{returned} {describe(gdb.newest_frame().older())}"
        return False

class Give(gdb.Breakpoint):
    """The entry of pool_put(b)."""
    def stop(self):
        held.pop(int(gdb.parse_and_eval("b")), None)
        return False

class PoolHeld(gdb.Command):
    """pool-held [FUNCTION]: list the buffers that are still taken, oldest first."""
    def __init__(self):
        super().__init__("pool-held", gdb.COMMAND_STATUS)

    def invoke(self, arg, from_tty):
        self.dont_repeat()
        argv = gdb.string_to_argv(arg)
        if len(argv) > 1:
            raise gdb.GdbError("usage: pool-held [FUNCTION]")
        for buf, who in held.items():
            if not argv or f" {argv[0]}(" in who:
                gdb.write(f"{buf:#x}  {who}\n")
        gdb.write(f"{len(held)} held, {returned} of {entered} calls recorded\n")

    def complete(self, text, word):
        if word is None:                      # GDB is only looking for the word start
            return None
        names = {who.split()[1].split("(")[0] for who in held.values()}
        return [name for name in names if name.startswith(word)]

points = [Take("pool.c:15"), Give("pool_put"), Enter("pool_get")]
PoolHeld()
```

`Take`는 `pool_get()`의 마지막 줄인 15행에 겁니다. 그 자리에서는 결과가 지역 변수 `b`에 있습니다. `gdb.newest_frame().older()`는 `pool_get()`을 부른 프레임이고, `describe()`가 그 함수의 이름과 인자, 줄을 글자로 만듭니다. 멈춘 자리가 `for`나 중괄호 안이면 `frame.block()`은 그 안쪽 범위를 돌려주므로, `while`로 함수 전체의 범위까지 올라간 다음 인자를 고릅니다. 값을 그 자리에서 글자로 바꿔 두어야 합니다. 프레임은 함수가 돌아가면 사라지기 때문입니다.

`Enter`가 왜 필요한지는 3절에서 봅니다.

## 2. 물어보는 명령을 만든다

위 파일의 `PoolHeld`가 사용자 명령입니다. `gdb.Command`를 상속하고 이름을 주면, 그 이름을 쳤을 때 `invoke()`가 불립니다. 클래스의 docstring은 `help pool-held`에 나옵니다. 인자가 틀렸을 때 `gdb.GdbError`를 던지면 traceback 없이 문구만 보입니다.

프로그램이 끝나는 자리에서 물어봅니다.

```bash
bash sim.sh pool.elf -x pool.py -ex 'break finish' -ex continue -ex 'print dropped' -ex pool-held -ex kill
```

```text
Breakpoint 4, finish () at pool.c:42
42	    register uint32_t r0 __asm__("r0") = 0x18, r1 __asm__("r1") = 0x20026;
$1 = 15
0x20000000  #8 handle_frame(n=7) pool.c:24
0x20000020  #16 handle_frame(n=14) pool.c:24
0x20000040  #25 handle_frame(n=21) pool.c:24
0x20000060  #33 handle_frame(n=28) pool.c:24
4 held, 48 of 48 calls recorded
```

`pool_get()`은 48번 불렸고 돌아오지 않은 것은 네 번입니다. 빌린 곳은 모두 `handle_frame()`의 24행이고, 인자 `n`은 7, 14, 21, 28입니다. `n`이 7의 배수일 때만 다른 길로 간다는 뜻입니다. 코드를 보면 `n % 7 == 0`에서 `pool_put()`을 부르지 않고 돌아갑니다. 네 번째인 28번 프레임 뒤로는 빌릴 버퍼가 없어 15번을 버렸습니다.

**빌린 줄만 적었다면 답이 나오지 않았습니다.** 정상인 프레임도 같은 24행에서 빌리기 때문입니다. 무엇이 다른 호출이었는지는 인자가 알려 줍니다. 자기 프로그램에 맞출 때는 `describe()`에 태스크 이름이나 메시지 번호처럼 호출을 구별하는 값을 넣습니다.

### 자동 완성에서 걸리는 것

`pool-held han` 뒤에 Tab을 누르면 `complete()`가 후보를 냅니다. 직접 만들 때 두 가지에 걸리기 쉽습니다.

- 생성자의 셋째 인자로 `gdb.COMPLETE_NONE` 같은 상수를 주면 `complete()`는 불리지 않습니다. 이 메서드는 그 인자가 없을 때만 쓰입니다.
- `word`가 `None`인 호출이 먼저 옵니다. GDB가 단어의 시작을 찾는 단계입니다. 확인하지 않으면 `startswith first arg must be str or a tuple of str, not NoneType`이라는 `TypeError`가 나고 후보가 나오지 않습니다.

Tab을 누르지 않아도 `complete pool-held han`이라는 명령으로 결과를 볼 수 있습니다. 파일 이름이나 심볼 이름을 완성할 때는 메서드를 만들지 않고 `gdb.COMPLETE_FILENAME`, `gdb.COMPLETE_SYMBOL`을 줍니다.

## 3. 도구가 놓친 호출이 없는지 센다

같은 프로그램을 제품처럼 `-O2`로 빌드해 봅니다. 버그는 그대로입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -O2 -Wall -Wextra -ffreestanding -nostdlib -T pool.ld pool.c -o o2.elf
bash sim.sh o2.elf -x pool.py -ex 'break finish' -ex continue -ex pool-held -ex kill
```

```text
0 held, 15 of 48 calls recorded
```

남은 버퍼가 0개라고 나옵니다. 사실이 아닙니다. 컴파일러가 `pool_get()`의 반환을 두 갈래로 나눴고, 15행으로 남은 것은 버퍼가 없을 때 가는 쪽뿐이었습니다. 도구는 실패한 15번만 보고 빌려 간 33번을 모두 놓쳤습니다.

처음에 `Enter`를 만든 이유가 이것입니다. 입구에서 센 48번과 기록한 15번이 다르므로 이 결과를 믿으면 안 된다는 것을 바로 알 수 있습니다. **기록하는 도구는 자기가 놓친 호출도 알 수 있어야 합니다.** `info breakpoints`의 횟수로는 확인할 수 없습니다. `stop()`이 `False`를 돌려준 breakpoint에는 `already hit` 줄이 나오지 않았습니다.

해결은 둘 중 하나입니다. `-Og`로 빌드해도 문제가 재현되면 그쪽에서 찾습니다. `-O2`에서만 재현되면 반환 명령에 직접 겁니다. `arm-none-eabi-objdump -d o2.elf`로 `pool_get`을 보면 `bx lr`이 `0x1a`와 `0x22`에 있습니다. 포인터 반환값은 `r0`에 있으므로 변수 `b` 대신 `$r0`을 읽습니다.

```python title="pool_o2.py"
"""pool_o2.py: watch both return instructions of an -O2 build of pool.c."""
class TakeR0(Take):
    result = "$r0"                            # AAPCS32: a pointer is returned in r0

points[0].delete()
points[0:1] = [TakeR0("*0x1a"), TakeR0("*0x22")]
```

```bash
bash sim.sh o2.elf -x pool.py -x pool_o2.py -ex 'break finish' -ex continue -ex pool-held -ex kill
```

이번에는 `-Og` 때와 같은 네 줄과 `4 held, 48 of 48 calls recorded`가 나옵니다. 주소 두 개는 이 빌드의 것이므로, 다시 빌드하면 디스어셈블리부터 다시 봅니다. `pool_get()`이 부른 자리에 펼쳐진(inline) 빌드에서는 이 방법도 쓸 수 없습니다. 그때는 그 함수에 `noinline`을 붙여 빌드합니다.

`pool.py`의 `pool.c:15`도 소스를 고치면 어긋날 수 있습니다. 이때는 횟수로 걸러지지 않습니다. 줄을 12로 바꿔 돌리니 `b`가 아직 0일 때 읽어, 48번을 모두 기록하고도 남은 것이 없다고 답했습니다. 소스를 고친 뒤에는 15행이 여전히 `return b;`인지 보고, **새는 프로그램에서 네 개를 찾아내는지 먼저 확인합니다.**

## 4. 멈출 때를 정한다

목록은 끝난 뒤에 보는 것이고, 새기 시작한 순간에 멈추고 싶을 때도 있습니다. 기준이 되는 개수는 상황마다 다르므로 `set`으로 바꿀 수 있는 설정으로 만듭니다. 조건에 쓸 함수도 함께 만듭니다.

```python title="pool_more.py"
"""pool_more.py: options and conditions on top of pool.py (source pool.py first)."""
import gdb

class PoolLimit(gdb.Parameter):
    """Stop when a buffer is taken while at least this many are held (0: never stop)."""
    set_doc = "Set how many held buffers make GDB stop."
    show_doc = "Show how many held buffers make GDB stop."

    def __init__(self):
        super().__init__("pool-limit", gdb.COMMAND_BREAKPOINTS, gdb.PARAM_ZUINTEGER)
        self.value = 0

    def get_show_string(self, text):
        return f"GDB stops at {text} held buffers (0: never)."

class TakeOrStop(Take):
    def stop(self):
        before = len(held)
        super().stop()
        limit = gdb.parameter("pool-limit")
        return limit > 0 and before >= limit

class Held(gdb.Function):
    """$held(PTR): 1 if PTR is a buffer that is still taken, otherwise 0."""
    def __init__(self):
        super().__init__("held")

    def invoke(self, ptr):
        return int(int(ptr) in held)

points[0].delete()                            # TakeOrStop replaces Take
points[0] = TakeOrStop("pool.c:15")
PoolLimit()
Held()
```

`gdb.Parameter`는 `set pool-limit 1`과 `show pool-limit`를 만듭니다. 종류를 고를 때 0의 뜻을 확인합니다. `PARAM_UINTEGER`에서는 0이 예약된 값이라 쓰지 않고, `PARAM_ZUINTEGER`에서는 0도 보통 값입니다. 여기서는 0을 "멈추지 않음"으로 쓰므로 뒤의 것을 골랐습니다.

```bash
bash sim.sh pool.elf -x pool.py -x pool_more.py -ex 'set pool-limit 1' -ex continue -ex bt -ex pool-held -ex kill
```

```text
Breakpoint 4, pool_get () at pool.c:15
15	    return b;
#0  pool_get () at pool.c:15
#1  0x00000058 in handle_frame (n=n@entry=8) at pool.c:24
#2  0x000000de in main () at pool.c:50
0x20000000  #8 handle_frame(n=7) pool.c:24
0x20000020  #9 handle_frame(n=8) pool.c:24
2 held, 9 of 9 calls recorded
```

이 프로그램은 버퍼를 한 번에 하나만 쓰므로 1로 정했습니다. 멈춘 곳은 8번 프레임이지만 범인은 목록에 먼저 있던 7번입니다. 버퍼를 여러 개 함께 쓰는 프로그램이라면 정상일 때 가장 많이 쓰는 개수를 기준으로 잡습니다. 낮게 잡으면 정상인 곳에서 멈춥니다.

`gdb.Function`은 식 안에서 `$이름(...)`으로 부르는 함수를 만듭니다. `print`에도 쓰지만 breakpoint 조건에 넣을 때 쓸모가 큽니다. 아래 조건은 **이미 돌려준 버퍼를 보내는** 다른 버그를 잡습니다.

```text
(gdb) break send if !$held(b)
```

`pool_put(b)`과 `send(b)`의 순서를 바꾼 프로그램에서 돌리자 첫 프레임에서 바로 멈췄습니다.

```text
Breakpoint 5, send (b=b@entry=0x20000000 <bufs>) at pool.c:20
20	__attribute__((noinline)) void send(const struct buf *b) { sent += b->len; }
```

조건을 거는 자리는 `Give`와 겹치지 않게 합니다. `break pool_put if $held(b)`는 한 번도 멈추지 않았습니다. 같은 주소의 `Give`가 먼저 불려 목록에서 뺀 뒤에 조건을 계산했기 때문입니다.

### `stop()`에서 하지 않는 것

[GDB 매뉴얼](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Breakpoints-In-Python.html)은 `stop()` 안에서 프로그램을 진행시키거나, 선택한 프레임을 바꾸거나, breakpoint를 만들고 지우지 말라고 합니다. `Take`가 `older()`로 프레임을 **읽기만** 하고 `up`을 실행하지 않는 이유입니다.

`False`를 돌려줘도 그때마다 프로그램은 멈췄다가 다시 달립니다. 실제 보드에서는 프로브를 거치므로 시간이 더 걸리고, 통신 시간 제한이 있는 코드는 그 때문에 다르게 움직일 수 있습니다. 플래시에서 도는 코드에는 하드웨어 breakpoint가 필요한데 그 수도 정해져 있습니다. 이 도구는 `-Og`에서 세 개, 반환 명령이 둘인 `-O2`에서는 네 개를 쓰고, 직접 거는 breakpoint가 여기에 더해집니다.

## 5. 고친 뒤 자동으로 확인한다

버그를 고칩니다. 체크섬이 틀리면 보내지 않되, 버퍼는 언제나 돌려줍니다.

```bash
mkdir -p fixed
awk '/bad checksum/ { print "    if (n % 7 != 0) send(b);               /* bad checksum: do not send */"; getline; next } { print }' pool.c > fixed/pool.c
diff pool.c fixed/pool.c
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -g -Og -Wall -Wextra -ffreestanding -nostdlib -T pool.ld fixed/pool.c -o fixed.elf
```

```text
27,28c27
<     if (n % 7 == 0) return;                /* bad checksum: ignore the frame */
<     send(b);
---
>     if (n % 7 != 0) send(b);               /* bad checksum: do not send */
```

같은 확인을 사람이 읽지 않아도 되게 종료 코드로 바꿉니다. 프로그램이 끝난 것은 `exited` 이벤트로 압니다. 이벤트는 GDB에서 일이 생길 때 부를 함수를 등록해 두는 곳입니다.

```python title="check_pool.py"
"""check_pool.py: run to the end and fail if a buffer is still taken."""
import gdb

ended = []
gdb.events.exited.connect(lambda event: ended.append(getattr(event, "exit_code", None)))
gdb.execute("continue")

if ended != [0]:
    raise gdb.GdbError(f"CHECK FAILED: no normal end, exit codes {ended}")
if entered == 0 or returned != entered:
    raise gdb.GdbError(f"CHECK FAILED: recorded {returned} of {entered} calls")
if held:
    gdb.execute("pool-held")
    raise gdb.GdbError("CHECK FAILED: buffers were not returned")
print(f"CHECK PASSED: {returned} calls, nothing held")
```

```bash
bash sim.sh pool.elf -x pool.py -x check_pool.py; echo "exit code $?"
bash sim.sh fixed.elf -x pool.py -x check_pool.py; echo "exit code $?"
bash sim.sh o2.elf -x pool.py -x check_pool.py; echo "exit code $?"
```

세 실행의 마지막 두 줄만 옮겼습니다.

```text
CHECK FAILED: buffers were not returned
exit code 1
CHECK PASSED: 48 calls, nothing held
exit code 0
CHECK FAILED: recorded 15 of 48 calls
exit code 1
```

버그가 있는 것은 실패, 고친 것은 통과입니다. 셋째는 도구가 호출을 놓친 `-O2` 빌드입니다. 횟수를 비교하지 않았다면 버그가 있는데도 통과했을 것입니다.

`-batch`로 돌린 GDB는 프로그램이 죽어도 그것만으로는 실패로 끝나지 않습니다. 그래서 스크립트가 직접 판정하고 `gdb.GdbError`를 던집니다. `exit_code`는 속성이 아예 없을 때도 있어 `getattr()`로 읽었습니다. 프로세스를 GDB가 강제로 끝낸 경우가 그렇습니다. 검사 스크립트 뒤에 다른 명령을 붙이면 종료 코드가 그 명령의 결과로 바뀌므로 맨 뒤에 둡니다. 판정 스크립트를 더 단단하게 만드는 법은 [GDB and LLDB Ch 9](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting)에 있습니다.

## 이벤트를 쓸 때 주의할 것

### 두 번 읽으면 두 번 연결된다

스크립트를 고치며 `source`를 되풀이하면 breakpoint와 연결이 쌓입니다. `pool.py`는 첫머리에서 예전 breakpoint를 지웁니다. 이벤트는 예전 함수를 들고 있다가 끊습니다. 멈출 때마다 목록을 찍는 다음 스크립트가 그 예입니다.

```python title="pool_watch.py"
"""pool_watch.py: print the list at every stop."""
import gdb

def show(event):
    gdb.execute("pool-held")

if "shown" in globals():                      # sourced again: drop the old connection
    gdb.events.stop.disconnect(shown)
gdb.events.stop.connect(show)
shown = show
```

`-x`를 두 번 주어 다시 읽힌 상황을 만들고 `report_status`에서 멈춥니다.

```bash
bash sim.sh pool.elf -x pool.py -x pool_watch.py -x pool_watch.py \
  -ex 'break report_status' -ex continue -ex continue -ex kill
```

목록은 멈출 때마다 한 번만 나왔습니다. 두 번째로 멈춘 자리입니다.

```text
Breakpoint 4, report_status (n=n@entry=10) at pool.c:33
33	{
0x20000000  #8 handle_frame(n=7) pool.c:24
1 held, 11 of 11 calls recorded
```

### 다른 스레드에서는 `gdb.post_event()`만 부른다

기록을 서버로 보내려고 Python 스레드를 띄웠다면, 그 스레드에서 `gdb.execute()` 같은 함수를 직접 부르지 않습니다. 매뉴얼이 스레드에서 불러도 안전하다고 적은 것은 `gdb.post_event()`와 `gdb.interrupt()`입니다. 할 일을 함수로 만들어 넘기면 GDB가 자기 스레드에서 부릅니다.

```python title="post.py"
import gdb, threading

def worker():
    gdb.post_event(lambda: gdb.write(f"in {threading.current_thread().name}\n"))

thread = threading.Thread(target=worker)
thread.start()
thread.join()
gdb.write("worker joined\n")
```

```text
(gdb) source post.py
worker joined
(gdb) in MainThread
```

넘긴 함수는 `source`가 끝난 뒤에 불렸습니다. `-batch`에서는 부를 틈이 없어 `in MainThread` 줄이 나오지 않았습니다. 화면이 편집기에 붙어 있을 때 이 함수를 쓰는 예는 [Ch 6](/blog/tools/debugging/gdb-extension/chapter06-frontends)에 있습니다.

## 반환값 하나만 보고 싶을 때

호출 하나의 반환값만 궁금하다면 `finish` 명령으로 충분합니다. 그 일을 스크립트에 넣을 때는 `gdb.FinishBreakpoint`를 씁니다. 지정한 프레임이 돌아가는 자리에 한 번만 거는 breakpoint입니다.

```python title="ret.py"
import gdb

class ReturnWatch(gdb.FinishBreakpoint):
    def __init__(self):
        super().__init__(gdb.newest_frame(), internal=True)

    def stop(self):
        gdb.write(f"returned {self.return_value}\n")
        return True

    def out_of_scope(self):
        gdb.write("left without a normal return\n")
```

```bash
bash sim.sh pool.elf -x ret.py -ex 'tbreak pool_get' -ex continue -ex 'python ReturnWatch()' -ex continue -ex kill
```

```text
Temporary breakpoint 1, pool_get () at pool.c:12
12	    for (int i = 0; i < 4 && b == NULL; i++)
returned 0x20000000 <bufs>

Breakpoint -1, handle_frame (n=n@entry=1) at pool.c:25
25	    if (b == NULL) { dropped++; return; }
```

번호가 `-1`인 것은 `internal=True`로 만들었기 때문입니다. 이런 breakpoint는 `info breakpoints`에 나오지 않고 `maint info breakpoints`에만 나옵니다. `longjmp`나 C++ 예외로 함수를 벗어나면 `stop()` 대신 `out_of_scope()`가 불립니다.

`Take`에 이것을 쓰지 않은 이유는 앞의 규칙 때문입니다. 호출마다 반환값을 보려면 입구의 `stop()` 안에서 새 breakpoint를 만들어야 합니다. 인라인된 프레임에는 만들 수도 없습니다.

## 이름 하나가 여러 곳에 걸릴 때

PC 프로그램에서 `malloc`에 같은 도구를 쓰려 하면 다른 문제를 만납니다. Debian 13 arm64의 GDB 16.3에서 크기가 1 MB를 넘는 `malloc`에만 멈추는 breakpoint를 걸고 처음부터 실행했습니다. 크기는 첫 인자가 들어 있는 레지스터 `$x0`에서 읽었습니다.

```text
(gdb) python BigMalloc()
Breakpoint 3 at 0xfffff7e67804: malloc. (46 locations)
(gdb) run
big malloc: 281474842453488 bytes
#0  malloc (size=40) at ../include/rtld-malloc.h:56
#1  _dl_init_paths (llp=<optimized out>, ...) at ./elf/dl-load.c:700
```

40바이트 할당이 281조 바이트로 읽혔습니다. 단서는 `(46 locations)`입니다. 프로그램을 띄우는 동적 로더에도 `malloc`이라는 이름의 작은 함수가 있고, 부르는 자리마다 펼쳐져 있었습니다. 펼쳐진 자리는 함수를 호출하는 순간이 아니라 다른 함수의 한가운데입니다. 첫 인자를 `x0`에 넣는다는 약속은 호출할 때만 지키므로, 여기서 `$x0`은 상관없는 값입니다.

libc의 함수 이름인 `__libc_malloc`에 거니 위치가 하나로 줄고 크기도 맞았습니다. 이 이름은 Debian 13의 glibc 2.41에서 확인한 것입니다. 레지스터로 인자를 읽는 breakpoint를 만들면 **위치가 몇 곳인지부터 봅니다.** 다만 메모리 누수를 찾는 것이 목적이라면 직접 만들지 말고 [Valgrind Memcheck](/blog/tools/debugging/valgrind/chapter02-memcheck)나 [ASan](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan)을 씁니다. 이 글의 도구는 그런 도구를 돌릴 수 없는 보드나, 직접 만든 풀처럼 도구가 모르는 자원에 어울립니다.

## 매번 읽지 않아도 되게 한다

자주 쓰는 도구는 GDB가 시작할 때 읽는 파일에 적습니다. Linux에서는 `~/.config/gdb/gdbinit`이나 `~/.gdbinit`이고, 먼저 찾은 하나만 읽습니다.

```text
source /home/me/gdb-helpers/pool.py
```

그러나 `pool.py`는 `pool.c`가 있는 프로그램에서만 뜻이 있습니다. 이런 도구는 프로젝트 디렉터리의 `.gdbinit`에 두는 편이 맞는데, 이 파일은 허락해야 읽힙니다. Debian 13의 GDB 16.3에서는 이렇게 거절했습니다.

```text
warning: File "/root/ext/ch02/proj/.gdbinit" auto-loading has been declined by your `auto-load safe-path' set to "$debugdir:$datadir/auto-load".
To enable execution of this file add
	add-auto-load-safe-path /root/ext/ch02/proj/.gdbinit
line to your configuration file "/root/.config/gdb/gdbinit".
```

안내대로 자기 설정 파일에 그 파일 하나를 적습니다. 프로젝트의 `.gdbinit`이 스스로를 허락할 수는 없습니다.

> ⚠️ `set auto-load safe-path /`는 쓰지 않습니다. 모든 경로를 허락하므로, 남에게 받은 저장소에서 GDB를 띄우기만 해도 그 안의 스크립트가 실행됩니다. 처음 쓰는 GDB라면 `show auto-load safe-path`도 확인합니다. 이 글에서 쓴 macOS용 GDB 18.1은 목록이 `:${prefix}/share/auto-load`였고, 허락하지 않은 디렉터리의 `.gdbinit`도 경고 없이 실행했습니다.

## 무엇으로 만들지 고르기

필요한 동작을 왼쪽에서 찾습니다. 여러 줄이 해당하면 이 글처럼 한 파일에 모읍니다.

| 하고 싶은 일 | 만드는 것 | 이 글의 예 |
|------|------|------|
| 같은 명령 몇 줄을 되풀이 | Python 없이 `define`이나 `commands` | — |
| 지나갈 때마다 기록하거나 판단 | `gdb.Breakpoint`의 `stop()` | `Take`, `Give` |
| 쳐서 물어보기 | `gdb.Command` | `pool-held` |
| 동작을 `set`으로 바꾸기 | `gdb.Parameter` | `pool-limit` |
| 조건이나 식 안에서 쓰기 | `gdb.Function` | `$held(b)` |
| 멈춤, 종료, 라이브러리 로드에 반응 | `gdb.events`의 `stop`, `exited`, `new_objfile` | `check_pool.py`, `pool_watch.py` |
| 호출 하나의 반환값 | `gdb.FinishBreakpoint` | `ReturnWatch` |

변수에 쓰는 순간을 기록할 때는 `gdb.Breakpoint`에 `gdb.BP_WATCHPOINT`를 넘깁니다. `stop()`은 그대로 쓸 수 있습니다. 명령이 많아지면 `prefix=True`로 만든 명령 아래에 `"pool held"`처럼 이름을 붙여 묶습니다.

## 정리

- 빌리고 돌려주는 짝은 `stop()`이 `False`를 돌려주는 breakpoint로 기록합니다. 부른 함수의 줄뿐 아니라 인자도 남겨야 어떤 호출이 달랐는지 보입니다.
- 기록하는 도구에는 입구에서 센 횟수를 함께 둡니다. `-O2`에서 48번 중 15번만 보고도 "남은 것 없음"이라고 답했습니다.
- 명령, 설정, 조건 함수는 같은 기록을 꺼내 쓰는 방법입니다. 필요한 것만 붙입니다.
- 자동 검사는 정상 종료, 놓친 호출, 남은 버퍼를 차례로 확인하고 실패하면 `gdb.GdbError`를 던집니다.
- `source`를 되풀이해도 쌓이지 않게 예전 breakpoint와 이벤트 연결을 지웁니다.

## 다음 장 예고

[Ch 3: Pretty-printer](/blog/tools/debugging/gdb-extension/chapter03-pretty-printers)는 `print`가 구조체를 보여 주는 방식을 바꿉니다. 원형 큐 구조체가 `{capacity = 4, used = 3, …}` 대신 `DebugQueue 3/4 = {30, 40, 10}`처럼 보이게 만듭니다.

## 관련 항목

- [Ch 1: Python API 입문](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics) — `gdb.Value`, 프레임, 심볼을 읽는 법
- [GDB and LLDB Ch 5: Breakpoint·Watchpoint](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) — Python 없이 쓰는 `commands`와 조건, 한 번 걸릴 때의 비용
- [GDB and LLDB Ch 12: DWARF](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) — 최적화한 코드에서 변수를 읽지 못하는 이유
- [GDB 매뉴얼: CLI Commands In Python](https://sourceware.org/gdb/current/onlinedocs/gdb.html/CLI-Commands-In-Python.html) — `COMMAND_*`, `COMPLETE_*` 전체 목록
- [GDB 매뉴얼: Events In Python](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Events-In-Python.html) — 이벤트 종류와 속성
