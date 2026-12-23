---
title: "GDB·LLDB TUI와 프런트엔드 — gdb-dashboard·gef·pwndbg·VS Code"
slug: "tools/debugging/gdb-lldb/chapter10-tui-frontends"
date: 2026-05-24T09:10:00
description: "print를 되풀이하던 버그 하나를 display, TUI, 직접 만든 Python 창, gdb-dashboard, 편집기의 DAP로 차례로 쫓으며 멈출 때마다 치는 명령을 셉니다. TUI 화면이 깨지거나 소스가 안 보일 때, 편집기에서만 안 멈출 때의 해결법도 재현해 정리합니다."
tags: [gdb, TUI, Frontend, DAP]
series: "GDB and LLDB"
seriesOrder: 10
draft: false
topics: ["tools", "tools/debugging"]
---

버그를 쫓다 보면 같은 명령을 끝없이 되풀이합니다. `continue`로 한 바퀴 돌리고, `print i`, `print ch`를 치고, 방금 값이 아까와 같은지 화면을 거슬러 올라가 비교합니다. 다섯 바퀴쯤 돌면 무엇을 비교하던 중이었는지 헷갈립니다.

GDB의 화면을 바꾸면 이 반복을 줄일 수 있습니다. 문제는 고를 것이 많다는 점입니다. GDB에 들어 있는 TUI(Text User Interface)도 있고, 직접 만드는 창, 스크립트 하나로 설치하는 dashboard, 편집기의 디버그 화면도 있습니다. 이 장은 도구를 나열하지 않고 질문 하나를 따라갑니다. **멈출 때마다 무엇이 한눈에 보여야 하고, 그러려면 화면을 어디까지 바꿔야 할까요?**

작은 버그 하나를 다섯 가지 화면으로 쫓으면서, 멈출 때마다 손으로 치는 명령을 셉니다.

:::tldr
명령 수는 `display` 두 줄에서 가장 많이 줄어듭니다. 그다음부터는 명령이 거의 줄지 않습니다. 직접 만든 창은 달라진 값에 표시를 붙이고, dashboard는 무엇을 볼지 모를 때 변수를 통째로 보여 주며, 편집기는 고치고 다시 빌드하는 일을 한곳에 모읍니다. 어떤 변수가 망가지는지 이미 안다면 화면을 바꾸지 말고 [Ch 5](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints)의 `watch -location`을 씁니다.
:::

## 쫓을 버그 — 켜지지 않는 팬

온도 센서 값 네 개의 평균이 한계를 넘으면 팬을 켜는 프로그램입니다. 온도의 단위는 0.1도라서 `limit = 500`은 50도입니다.

```c title="fan.c"
/* fan.c: turn the fan on when the average temperature passes the limit */
#include <stdint.h>
#include <stdio.h>

#define WINDOW 4

struct channel {
    int16_t recent[WINDOW];     /* last samples, unit 0.1 C */
    int16_t limit;              /* fan turns on above this average */
    uint16_t next;              /* slot for the next sample */
};

static void push(struct channel *ch, int16_t sample)
{
    ch->recent[ch->next] = sample;
    ch->next++;
    if (ch->next > WINDOW)
        ch->next = 0;
}

static int average(const struct channel *ch)
{
    int sum = 0;
    for (int i = 0; i < WINDOW; i++)
        sum += ch->recent[i];
    return sum / WINDOW;
}

int main(void)
{
    static const int16_t input[] = {410, 430, 450, 470, 705,
                                    520, 560, 600, 640, 650};
    struct channel ch = {.limit = 500};

    for (int i = 0; i < 10; i++) {
        push(&ch, input[i]);
        int avg = average(&ch);
        printf("sample %d: %d, average %d, fan %s\n",
               i, input[i], avg, avg > ch.limit ? "on" : "off");
    }
    return 0;
}
```

Debian 13 arm64 VM의 GCC 14.2에서 `-Wall -Wextra`로 빌드해도 경고가 없습니다.

```text
$ gcc -Wall -Wextra -g -O0 fan.c -o fan
$ ./fan
...
sample 6: 560, average 500, fan off
sample 7: 600, average 537, fan off
sample 8: 640, average 580, fan off
sample 9: 650, average 580, fan off
```

sample 7부터 평균이 500을 넘었는데 팬이 꺼져 있습니다. 평균 계산이 틀렸는지, 비교가 틀렸는지, `ch` 안의 다른 값이 틀렸는지 아직 모릅니다. 의심할 값이 여러 개라 한 바퀴마다 상태를 통째로 봐야 합니다.

이 글의 출력은 같은 VM의 GDB 16.3, LLDB 19.1.7로 얻었고, 화면은 `tmux`에서 떴습니다. TUI 화면은 테두리를 빼고 실으려고 `set tui border-kind space`를 켰습니다. 스택 주소는 환경 변수의 길이에 따라 달라지므로 실행할 때마다 다를 수 있습니다.

## 1단계 — 맨 GDB

`push()`가 끝난 직후인 37행에 멈춰 몇 번째 샘플인지와 `ch`를 봅니다.

```text
$ gdb -q ./fan
(gdb) break fan.c:37
(gdb) run
Breakpoint 1, main () at fan.c:37
37	        int avg = average(&ch);
(gdb) print i
$1 = 0
(gdb) print ch
$2 = {recent = {410, 0, 0, 0}, limit = 500, next = 1}
(gdb) continue
...
(gdb) print i
$9 = 4
(gdb) print ch
$10 = {recent = {410, 430, 450, 470}, limit = 705, next = 0}
```

다섯 번째 멈춤에서 `limit`이 500에서 705로 바뀌었습니다. 처음에 한 번 정하고 바꾸지 않아야 할 값입니다. 여기까지 GDB에 보낸 명령은 16개입니다. `break`와 `run`, 멈춤 다섯 번에 `print`가 두 개씩, 그 사이의 `continue` 네 번입니다. 앞으로도 같은 기준으로 셉니다. Enter로 되풀이한 것도 하나로 치고, 셸에서 GDB를 켜거나 스크립트를 만드는 일은 넣지 않습니다.

명령 수보다 큰 비용은 따로 있습니다. `$10`이 이상하다는 것은 `$8`을 기억해야 알 수 있습니다. 멈출 때마다 보여야 할 것을 적으면 세 가지입니다.

1. 지금 서 있는 소스 줄
2. 의심하는 값 전부
3. 그중 **방금 바뀐 값**

## 2단계 — `display`와 TUI

`display`는 등록한 식을 멈출 때마다 찍고([Ch 2](/blog/tools/debugging/gdb-lldb/chapter02-basic-commands)), TUI는 위쪽에 소스를, 아래쪽에 명령을 보여 줍니다. 둘을 같이 쓰면 1번과 2번이 해결됩니다. 멈춘 상태에서 이어서 칩니다.

```text
(gdb) display i
(gdb) display ch
(gdb) tui enable
(gdb) continue
```

그 뒤로는 Enter만 누릅니다. GDB에서 빈 줄은 직전 명령을 되풀이합니다. `fan`의 `printf` 출력이 같은 터미널에 찍혀 화면이 어긋나면 Ctrl과 `L`을 함께 눌러 다시 그립니다. 까닭과 근본 해결은 아래 [프로그램 출력이 화면을 깨뜨릴 때](#프로그램-출력이-화면을-깨뜨릴-때)에 있습니다. 다시 그린 뒤의 다섯 번째 멈춤입니다.

```text
  fan.c
        35     for (int i = 0; i < 10; i++) {
        36         push(&ch, input[i]);
 B+>    37         int avg = average(&ch);
        38         printf("sample %d: %d, average %d, fan %s\n",
        39                i, input[i], avg, avg > ch.limit ? "on" : "off");
...
multi-thre Thread 0xfffff7ff00 (src) In: main          L37   PC: 0xaaaaaaaa08a8
1: i = 3
2: ch = {recent = {410, 430, 450, 470}, limit = 500, next = 4}
Continuing.

Breakpoint 1, main () at fan.c:37
1: i = 4
2: ch = {recent = {410, 430, 450, 470}, limit = 705, next = 0}
(gdb)
```

37행 앞의 `B+>`는 세 기호입니다. `B`는 한 번 이상 멈춘 breakpoint(아직이면 `b`), `+`는 켜져 있다는 표시(꺼지면 `-`), `>`는 현재 줄입니다. 가운데 상태 줄은 키보드 포커스가 있는 창 `(src)`, 현재 함수, 줄 번호, PC(Program Counter)를 보여 줍니다. 포커스는 화살표 키를 받는 창입니다. 어떤 창을 어떻게 나눠 보일지는 배치(layout)라고 부르고 `layout` 명령으로 바꿉니다.

멈출 때마다 치는 명령이 3개에서 1개로 줄었습니다. 다섯 번째 멈춤까지는 9개입니다. `break`, `run`, `display` 두 번, `tui enable`, `continue` 네 번입니다. 첫 멈춤에서 `print` 두 번을 `display` 두 번으로 바꿔 치기만 하면 되므로, 두 번째 멈춤부터 바로 이득입니다.

### 자주 쓰는 키와 명령

| 키 또는 명령 | 동작 |
|------|------|
| `C-x a` | TUI 켜기와 끄기. `C-x C-a`, `C-x A`도 같음 |
| `C-x o` | 다음 창으로 포커스 옮기기 |
| `C-x s` | SingleKey 모드. `n`, `s`, `c`, `f`를 Enter 없이 바로 실행. `q`로 나옴 |
| `C-L` | 화면 다시 그리기. `refresh` 명령과 같음 |
| 화살표, `PgUp`, `PgDn` | 포커스가 있는 창 스크롤 |
| `layout src`, `layout asm`, `layout split` | 소스, 어셈블리, 둘 다 |
| `layout regs` | 레지스터 창 켜기. `src`에서는 소스와, `asm`과 `split`에서는 어셈블리와 함께 나옴. 직접 만든 창은 사라짐 |
| `winheight src +3` | 소스 창을 3줄 늘리기 |
| `info win` | 보이는 창의 이름, 크기, 포커스 |

`C-x 1`, `C-x 2`까지 담은 전체 목록은 [GDB Extension and IDE Ch 6](/blog/tools/debugging/gdb-extension/chapter06-frontends)에 있습니다.

`C-x a`는 Ctrl을 누른 채 `x`를 누르고, 둘 다 뗀 뒤 `a`를 누르는 것입니다. 한 줄씩 오래 따라갈 때는 `C-x s`가 가장 편합니다. 다섯 번째 멈춤까지의 `continue`가 `c` 키 하나씩이 됩니다. `p`처럼 배정되지 않은 글자를 치면 잠깐 명령 줄로 돌아가므로 `print`도 그대로 칠 수 있습니다.

마우스로 화면의 글자를 긁어 복사할 수 없으면 `set tui mouse-events off`를 칩니다. 기본값에서는 TUI가 클릭을 가져가고, 끄면 터미널의 글자 선택이 돌아옵니다. 설정을 그대로 두고 Shift를 누른 채 긁어도 됩니다.

### `display`가 사라지는 순간

망가지는 변수가 `limit`이라는 것을 알았으니 실전이라면 `watch -location ch.limit`이 가장 빠릅니다. 그 결과는 [마지막 절](#화면을-어디까지-바꿀까)에 있습니다. 여기서는 화면끼리 비교하려고 손으로 더 쫓습니다. `limit`을 바꾼 줄을 찾으려고 `push()` 안에 멈추면, 방금까지 나오던 두 줄이 사라집니다.

```text
(gdb) break push
(gdb) continue
Breakpoint 2, push (ch=0xfffffffffa98, sample=520) at fan.c:15
15	    ch->recent[ch->next] = sample;
(gdb) info display
Auto-display expressions now in effect:
Num Enb Expression
1:   y  i (cannot be evaluated in the current context)
2:   y  ch (cannot be evaluated in the current context)
```

`display`에 지역 변수를 넣으면 그 변수가 있는 블록 안에서만 계산합니다. `push()`에서는 `display *ch`를 새로 등록해야 하고, `main()`으로 돌아가면 그쪽은 또 꺼집니다. 게다가 세 번째로 필요했던 "방금 바뀐 값"은 여전히 위아래 줄을 비교해야 압니다. 이 두 가지가 거슬리고, 같은 구조체를 며칠째 보고 있다면 다음 단계로 갑니다. 창을 만드는 데 Python 62줄이 들기 때문에, 한 번 보고 말 버그라면 여기서 멈추는 편이 낫습니다.

## 3단계 — 창을 직접 만들기

GDB 10부터는 Python으로 TUI 창을 추가할 수 있습니다. 아래 창은 어느 함수에 멈추든 `main()`의 `ch`를 찾아 보여 주고, 직전 멈춤과 달라진 값에 `*`를 붙입니다.

```python title="chanwin.py"
# chanwin.py: a TUI window that shows "ch" in main() and marks what changed
import gdb

def number(value):
    try:
        return int(value)
    except gdb.error:                       # <optimized out>
        return "?"

class ChannelWindow:
    def __init__(self, tui):
        self.tui = tui
        tui.title = "channel"
        self.old, self.new = {}, {}
        gdb.events.stop.connect(self.on_stop)
        gdb.events.exited.connect(self.on_exit)
        gdb.events.before_prompt.connect(self.render)

    def close(self):
        gdb.events.stop.disconnect(self.on_stop)
        gdb.events.exited.disconnect(self.on_exit)
        gdb.events.before_prompt.disconnect(self.render)

    def read(self):
        try:
            frame = gdb.newest_frame()
            while frame is not None and frame.name() != "main":
                frame = frame.older()
            if frame is None:
                return {}
            ch = frame.read_var("ch")
            recent = ch["recent"]
            values = {f"recent[{i}]": number(recent[i])
                      for i in range(recent.type.range()[1] + 1)}
            values["limit"] = number(ch["limit"])
            values["next"] = number(ch["next"])
            return values
        except (gdb.error, ValueError):     # not running, or no such variable
            return {}

    def on_stop(self, event):
        self.old, self.new = self.new, self.read()
        self.render()

    def on_exit(self, event):               # do not compare with the last run
        self.old, self.new = {}, {}
        self.render()

    def render(self):
        if not self.tui.is_valid():
            return
        if not self.new:
            self.new = self.read()
        lines = []
        for name, value in self.new.items():
            was = self.old.get(name, value)
            mark = f"  * was {was}" if was != value else ""
            lines.append(f"{name:10}{value:>6}{mark}"[:self.tui.width - 1])
        text = "\n".join(lines[:self.tui.height]) or "no data"
        self.tui.write(text, True)

gdb.register_window_type("channel", ChannelWindow)
```

뼈대는 세 부분입니다. `register_window_type()`이 창 이름과 클래스를 등록하고, GDB는 배치에 그 창이 나타날 때 객체를 만들어 `render()`를 부릅니다. 멈출 때의 갱신은 GDB가 해 주지 않으므로 [Ch 9](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting)의 `gdb.events.stop`에 직접 연결했습니다. `before_prompt`에도 연결한 것은 TUI를 껐다 켰을 때 낡은 값이 남지 않게 하려는 것이고, `exited`에서는 지난 실행의 값과 비교하지 않도록 비웁니다. `close()`에서 연결을 풀지 않으면 배치를 바꿀 때마다 죽은 창의 콜백이 쌓입니다. 다른 프로그램에 쓸 때는 `read()`만 고칩니다. 바꿀 것은 함수 이름 `main`, 변수 이름 `ch`, `values`에 담는 필드입니다.

창의 배치는 `tui new-layout`으로 정합니다.

```gdb title="fan.gdb"
source ~/fan/chanwin.py
tui new-layout fan {-horizontal src 5 channel 3} 2 status 0 cmd 1
tui new-layout fanasm {-horizontal asm 2 channel 1} 2 regs 2 status 0 cmd 1
```

이름 뒤에 창과 비율을 번갈아 적습니다. 중괄호로 묶고 `-horizontal`을 붙이면 옆으로 나란히 놓입니다. 첫 배치 `fan`은 소스와 `channel`을 5:3으로 나눠 위에 두고, 아래에 명령 창을 그 절반 높이로 둡니다. `status`는 높이가 고정이라 0으로 적습니다.

파일들은 `~/fan`에 있다고 하고, `-x`로 읽혀 `layout fan`을 칩니다. 이번에는 문제의 샘플 705가 들어오는 순간에 `push()` 안에서 바로 멈추겠습니다.

```text
$ gdb -q -x fan.gdb ./fan
(gdb) layout fan
(gdb) break push if sample == 705
(gdb) run
(gdb) next
```

이번에도 프로그램이 찍은 줄 때문에 화면이 겹쳐 보이면 `C-L`을 누릅니다. 정리한 화면입니다.

```text wrap=false
  fan.c                                                   channel
        10     uint16_t next;              /* slot for t recent[0]    410
        11 };                                            recent[1]    430
        12                                               recent[2]    450
        13 static void push(struct channel *ch, int16_t  recent[3]    470
        14 {                                             limit        705  * was 500
 B+     15     ch->recent[ch->next] = sample;            next           4
   >    16     ch->next++;
        17     if (ch->next > WINDOW)
        18         ch->next = 0;
```

`next` 한 번에 답이 나왔습니다. 15행을 실행하자 `limit`이 바뀌었고, 그때 `next`는 4였습니다. `recent`는 0번부터 3번까지이므로 `recent[4]`는 배열을 지나 바로 뒤의 `limit`입니다. 주소를 찍어 보면 같은 자리입니다.

```text
(gdb) print &ch->recent[4]
$1 = (int16_t *) 0xfffffffffa00
(gdb) print &ch->limit
$2 = (int16_t *) 0xfffffffffa00
```

원인은 17행입니다. `next`가 4가 되어도 `>`로는 걸리지 않아 한 번 더 쓰고 나서야 0으로 돌아갑니다. `>=`로 고치면 sample 4부터 팬이 켜집니다.

37행에 멈추며 다섯 바퀴를 도는 방식으로 세면 `layout fan`, `break`, `run`, `continue` 네 번으로 7개입니다(`C-L`은 세지 않음). 2단계의 9개와 큰 차이가 없습니다. 창을 만들어 얻은 것은 명령 수가 아니라, **바뀐 값에 표시가 붙고 `push()` 안에서도 같은 자리에 같은 값이 있다**는 점입니다.

### 레지스터 창은 언제 켜나

이 버그는 소스만으로 풀렸으므로 레지스터가 필요 없었습니다. 레지스터와 어셈블리는 소스 한 줄 안에서 무슨 일이 일어나는지 봐야 할 때 켭니다. 최적화 때문에 변수가 `<optimized out>`으로 나오거나, 매크로 한 줄이 여러 번 쓰거나, 소스가 없는 코드일 때입니다. 확인 삼아 `fanasm` 배치로 같은 자리에 멈추고 기계어 명령 여섯 개를 나아갔습니다. 이 배치는 터미널 폭이 100칸 이상이어야 읽을 만합니다. 프로그램이 돌고 있던 중이라 `run`은 처음부터 다시 시작할지 묻고, `y`로 답합니다.

```text
(gdb) layout fanasm
(gdb) run
(gdb) stepi 6
```

```text wrap=false
    0xaaaaaaaa07c8 <push+32>        ldrh    w2, [sp, #6]           recent[3]    470
   >0xaaaaaaaa07cc <push+36>        strh    w2, [x0, x1, lsl #1]   limit        500
    0xaaaaaaaa07d0 <push+40>        ldr     x0, [sp, #8]           next           4

 x0             0xfffffffff9f8      281474976709112
 x1             0x4                 4
 x2             0x2c1               705
```

`strh`는 `w2`의 아래 16비트를 `x0 + x1 × 2`에 씁니다. `x0`이 `ch`의 주소, `x1`이 4이므로 구조체 시작에서 8바이트 뒤, 즉 `limit` 자리에 705를 쓰기 직전입니다. `stepi`를 한 번 더 치면 창의 `limit`이 `705  * was 500`으로 바뀝니다. 실수 값을 보려면 `tui reg float`로 레지스터 창의 종류를 바꿉니다. `general`, `vector`, `next` 등도 됩니다.

### 다음에도 쓰려면

`fan.gdb`의 내용을 홈의 `~/.gdbinit`에 넣으면 `-x` 없이 `layout fan`만 치면 됩니다. 프로젝트 폴더의 `.gdbinit`은 기본 설정에서 읽히지 않습니다([Ch 2](/blog/tools/debugging/gdb-lldb/chapter02-basic-commands)). 넣을 때 걸리는 곳이 둘 있습니다.

- **`source`가 `tui new-layout`보다 먼저 와야 합니다.** 순서가 바뀌면 `Unknown window "channel"` 오류가 나고, 그 파일의 나머지 줄도 실행되지 않습니다.
- **`layout fan`은 `~/.gdbinit`에 넣지 않습니다.** 출력이 터미널이 아닌 자동화 스크립트에서 `Cannot enable the TUI when output is not a terminal`로 멈추고, 역시 그 뒤의 줄이 모두 빠집니다. 배치를 정의까지만 해 두고 필요할 때 켭니다.

## TUI에서 막히는 곳

앞의 세션을 따라 하면 이 중 하나는 만납니다.

| 증상 | 원인 | 해결 |
|------|------|------|
| 창 위에 글자가 겹쳐 찍힘 | 프로그램이 같은 터미널에 출력함 | `C-L`, 근본적으로는 `set inferior-tty` |
| 위 화살표로 지난 명령이 안 나옴 | 포커스가 소스 창에 있음 | `focus cmd` 또는 `C-p` |
| `[ No Source Available ]` | 디버그 정보가 없거나 소스 경로가 다름 | 상태 줄의 `L`을 보고 구분 |
| `error opening terminal [TERM=...]` | 원격 기기가 그 터미널을 모름 | `TERM`을 바꾸거나 정의를 설치 |
| 줄이 엉뚱한 자리에 그려짐 | 터미널이 알려 준 크기가 틀림 | `shell stty rows 24 cols 90` |

### 프로그램 출력이 화면을 깨뜨릴 때

37행에서 `continue`를 되풀이하면 `fan`의 `printf`가 화면을 밀어 올립니다. 아래는 `layout fan`의 네 번째 멈춤입니다. `channel` 창의 줄과 값이 어긋나 읽을 수 없습니다.

```text wrap=false
        32                                     520, 560, recent[2]    430  * was 0
        33     struct channel ch = {.limit = 500};       recent[3]      0
        34                                               limit        450  * was 0
        35     for (int i = 0; i < 10; i++) {            next           1
        36         push(&ch, input[i]);                               470  * was 0
 B+>    37         int avg = average(&ch);                              3        2
```

GDB로 실행한 프로그램은 기본적으로 GDB와 같은 터미널을 씁니다. TUI는 자기가 그린 창만 알고, 남이 찍은 글자는 모릅니다.

아래 그림에서 지금 볼 것은 왼쪽입니다. GDB가 그린 TUI 위로 프로그램의 출력(주황 점선)이 끼어듭니다. 가운데 dashboard와 오른쪽 편집기는 4단계와 5단계에서 다시 봅니다.

![GDB 화면을 그리는 세 길 — TUI와 Python 창은 GDB가 터미널을 나눠 그리고, dashboard는 멈출 때마다 줄을 이어 찍고, 편집기의 변수 창은 어댑터와 DAP로 묻고 답한다. 디버깅 중인 프로그램의 출력은 같은 터미널이면 TUI 화면을 덮어쓴다](/images/blog/gdb-lldb/diagrams/ch10-screen-layers.svg)

`C-L`을 누르면 창은 돌아오지만 `printf`가 찍은 글자는 지워집니다. 출력도 봐야 한다면 프로그램에 터미널을 따로 줍니다. 두 번째 터미널이나 `tmux` 창에서 이름을 확인하고, 그 터미널의 셸이 입력을 가로채지 않게 재워 둡니다.

```text
$ tty
/dev/pts/1
$ sleep infinity
```

GDB에서 그 이름을 주고 실행합니다. `tty /dev/pts/1`도 같은 명령입니다.

```text
(gdb) set inferior-tty /dev/pts/1
(gdb) run
```

이제 `sample 0: ...` 줄은 두 번째 터미널에만 나오고 TUI는 깨지지 않습니다. 프로그램이 `scanf`로 입력을 받으면 그것도 두 번째 터미널에서 칩니다. 그쪽에 `Failed to set controlling terminal`이라는 경고가 뜰 수 있습니다. 그 터미널을 이미 셸이 쓰고 있어서 나오는 말이고, 이 실험에서 입력과 출력은 모두 정상이었습니다.

`gdbserver`로 원격 디버깅을 하면 이 문제가 없습니다. 출력이 `gdbserver`를 띄운 터미널로 나가기 때문입니다. 대신 breakpoint를 `break 37`처럼 줄 번호만으로 걸지 않습니다. 연결 직후에는 동적 로더에 멈춰 있습니다. Debian에 `libc6-dbg`가 깔려 있으면 로더에도 소스 정보가 있어서, GDB가 37행을 `fan.c`가 아니라 로더의 소스 `dl-start.S`에서 찾았습니다. `break fan.c:37`로 파일까지 적습니다.

### 소스가 안 보일 때

`[ No Source Available ]`이 뜨면 상태 줄의 줄 번호를 봅니다.

```text
multi-thre Thread 0xfffff7ff00 (src) In: push          L??   PC: 0xaaaaaaaa07b0
multi-thre Thread 0xfffff7ff00 (src) In: push          L15   PC: 0xaaaaaaaa07b4
```

- **`L??`이면 줄 번호 정보가 없습니다.** `-g` 없이 빌드한 코드입니다. `-g`를 넣어 다시 빌드합니다.
- **`L15`처럼 번호가 있으면 정보는 있는데 파일을 못 찾은 것입니다.** 빌드한 뒤 소스를 옮겼거나, 다른 컴퓨터에서 빌드한 실행 파일입니다. 함수 이름이 `__GI___libc_write`처럼 내 것이 아니라면 라이브러리 안에 멈춘 것이니, `up`을 되풀이해 내 함수까지 올라갑니다.

내 소스를 못 찾은 것이라면 `info source`로 빌드할 때의 폴더를 확인하고, 지금 폴더로 바꿔 읽게 합니다. `set substitute-path`만으로는 화면이 그대로이므로 `update`로 다시 읽습니다.

```text
(gdb) info source
Current source file is fan.c
Compilation directory is /tmp/build
...
(gdb) set substitute-path /tmp/build /tmp/moved
(gdb) update
```

### SSH, tmux, 시리얼 콘솔에서

SSH는 내 터미널의 이름을 `TERM`으로 원격에 넘깁니다. 원격 기기에 그 이름의 정의(terminfo)가 없으면 TUI는 켜지지 않습니다. 최근에 나온 터미널에서 오래된 보드로 접속할 때 겪습니다.

```text
$ gdb -q --tui ./fan
Cannot enable the TUI: error opening terminal [TERM=xterm-ghostty]
```

당장은 `TERM=xterm-256color gdb -q --tui ./fan`으로 널리 있는 이름을 빌려 씁니다. 자주 접속하는 기기라면 내 컴퓨터에서 정의를 한 번 보내 둡니다. `board`는 접속할 호스트입니다.

```bash
infocmp -x "$TERM" | ssh board -- tic -x -
```

`TERM=dumb`에서는 `terminal doesn't support cursor addressing`이 나옵니다. 편집기 안의 명령 창처럼 커서를 옮길 수 없는 곳이므로 진짜 터미널에서 실행합니다. 색만 나오지 않는다면 `tput colors`로 터미널이 색을 지원하는지 봅니다.

줄이 밀리거나 창이 화면 밖까지 나가면 크기를 의심합니다. 시리얼 콘솔에는 터미널 크기를 알려 주는 통로가 없어 실제와 다른 값이 남아 있기 쉽습니다. 24줄 90칸짜리 터미널을 40줄 120칸이라고 속이고 TUI를 켜자 줄이 겹쳤습니다. `shell stty size`로 확인하고 `shell stty rows 24 cols 90`으로 실제 크기를 알려 주니 GDB를 다시 시작하지 않아도 화면이 바로잡혔습니다.

## 4단계 — dashboard

직접 창을 만들려면 무엇을 볼지 이미 알아야 합니다. 처음 보는 코드에서 어느 변수를 봐야 할지 모를 때는 지역 변수와 스택을 통째로 보여 주는 도구가 낫습니다. [gdb-dashboard](https://github.com/cyrus-and/gdb-dashboard)는 GDB의 Python으로 쓴 파일 하나입니다.

README는 이 파일을 홈의 `.gdbinit`으로 받으라고 하지만, 그러면 쓰던 `~/.gdbinit`을 덮어쓸 수 있습니다. 판을 고정해 다른 곳에 받고, 내용을 읽어 본 뒤 `-x`로 켭니다. GDB가 읽는 스크립트는 내 권한으로 무엇이든 할 수 있기 때문입니다.

```bash
mkdir -p ~/tools
curl -fL -o ~/tools/dashboard.gdbinit \
  https://raw.githubusercontent.com/cyrus-and/gdb-dashboard/v0.17.5/.gdbinit
less ~/tools/dashboard.gdbinit
gdb -q -x ~/tools/dashboard.gdbinit ./fan
```

기본 상태로는 멈출 때마다 57줄이 찍혔습니다(폭 90칸, 다섯 번째 멈춤). 어셈블리와 레지스터가 절반을 넘습니다. 필요한 것만 남기면 16줄입니다.

```text
>>> dashboard -layout source variables
─── Source ───────────────────────────────────────────────────────────────────────
...
!37          int avg = average(&ch);
...
─── Variables ────────────────────────────────────────────────────────────────────
loc avg = 440, i = 4, input = {[0] = 410, [1] = 430, [2] = 450, [3] = 470, [4] = 705, [5]
= 520, [6] = 560, [7] = 600, [8] = 640, …, ch = {recent = {[0] = 410, [1] = 430, [2] = 450
, [3] = 470},limit = 705,next = 0}
```

아무것도 등록하지 않았는데 `ch`가 보이고, `push()`로 들어가면 인자 `ch`가 가리키는 구조체 내용까지 펼쳐 줍니다. 다섯 번째 멈춤까지 친 명령은 기본 화면이면 6개, 위처럼 두 모듈만 남기면 `dashboard -layout`까지 7개로 3단계와 같습니다. 화면을 나누지 않고 줄을 이어 찍는 방식이라 프로그램 출력이 섞여도 깨지지 않습니다. 대신 바뀐 변수에 표시가 없어, `limit`이 달라졌다는 것은 다시 눈으로 찾아야 합니다.

### GEF와 pwndbg는 언제

[GEF](https://github.com/hugsy/gef)와 [pwndbg](https://github.com/pwndbg/pwndbg)도 멈출 때마다 상태를 찍지만 묻는 질문이 다릅니다. 같은 버그에 GEF 2026.01을 켜자 멈춤마다 80줄 가까이 나왔고, 대부분은 레지스터 값과 그 값이 가리키는 메모리였습니다. `ch`라는 변수는 없고, 망가진 `limit`은 스택 덤프 속에 있습니다.

```text
0x0000fffffffff9f8│+0x0018: 0x01d601c201ae019a   ← $x0
0x0000fffffffffa00│+0x0020: 0x0000ffff000002c1
```

둘째 줄의 `0x02c1`이 705입니다. 소스와 변수 이름이 있는 내 프로그램이라면 멀리 돌아가는 길입니다. 반대로 소스가 없는 실행 파일에서 포인터가 어디를 가리키는지 좇는 보안 분석이라면 이 화면이 맞습니다. 두 도구의 명령과 요구 사항은 [GDB Extension and IDE Ch 6](/blog/tools/debugging/gdb-extension/chapter06-frontends)에 있습니다. 이런 스크립트는 저마다 멈출 때 화면을 찍으므로 한 번에 하나만 켭니다.

## 5단계 — 편집기에서

고치고 다시 빌드하는 일이 디버깅과 섞이기 시작하면 편집기로 옮길 때입니다. 편집기는 GDB를 직접 알지 못합니다. DAP(Debug Adapter Protocol)라는 공통 규약으로 묻고, 그 말을 디버거에게 옮기는 **디버그 어댑터**가 답합니다. GDB는 14부터 Python을 넣어 빌드한 판이라면 `gdb -i=dap`으로 스스로 어댑터가 되고, LLDB는 `lldb-dap`이라는 프로그램이 따로 있습니다.

Neovim 0.10.4와 [nvim-dap](https://github.com/mfussenegger/nvim-dap) 0.10.0으로 두 어댑터를 모두 연결한 설정입니다. nvim-dap은 기본 키를 정하지 않으므로 키도 직접 적습니다.

```bash
git clone --depth 1 --branch 0.10.0 https://github.com/mfussenegger/nvim-dap \
  ~/.local/share/nvim/site/pack/dap/start/nvim-dap
```

```lua title="~/.config/nvim/init.lua"
-- init.lua: nvim-dap with GDB's own DAP server and with lldb-dap
local dap = require('dap')

dap.adapters.gdb = { type = 'executable', command = 'gdb', args = { '-q', '-i=dap' } }
dap.adapters.lldb = { type = 'executable', command = 'lldb-dap-19' }  -- name on Debian 13

local function program()
  return vim.fn.input('Path to executable: ', vim.fn.getcwd() .. '/', 'file')
end
dap.configurations.c = {
  { name = 'GDB', type = 'gdb', request = 'launch', program = program },
  { name = 'LLDB', type = 'lldb', request = 'launch', program = program },
}

vim.keymap.set('n', '<F5>', dap.continue)
vim.keymap.set('n', '<F10>', dap.step_over)
vim.keymap.set('n', '<F11>', dap.step_into)
vim.keymap.set('n', '<F12>', dap.step_out)
vim.keymap.set('n', '<Leader>b', dap.toggle_breakpoint)
vim.keymap.set('n', '<Leader>dl', dap.run_last)
vim.keymap.set('n', '<Leader>ds', function()
  local widgets = require('dap.ui.widgets')
  widgets.sidebar(widgets.scopes, { width = 36 }).open()
end)
```

37행에서 `\b`로 breakpoint를 걸고 `F5`로 GDB를 고른 뒤, `\ds`로 변수 창을 열어 `ch`를 Enter로 펼쳤습니다. `\`는 Neovim의 기본 `<Leader>` 키입니다. `F5`를 네 번 더 누른 화면입니다.

```text wrap=false
Locals                              │  {
  avg: 440                          │      int sum = 0;
  ch:                               │      for (int i = 0; i < WINDOW; i++)
    limit: 705                      │          sum += ch->recent[i];
    next: 0                         │      return sum / WINDOW;
    recent:                         │  }
  i: 4                              │
  input:                            │  int main(void)
```

### 변수 창은 무엇을 묻나

`F5` 한 번에 편집기가 보낸 요청을 nvim-dap 로그에서 뽑았습니다. 1단계에서 손으로 치던 일을 편집기가 대신합니다.

| 요청 | 1단계의 명령으로 치면 | 답 |
|---|---|---|
| `continue` | `continue` | 실행 재개 |
| `stackTrace` | `backtrace` | 프레임 목록과 줄 번호 |
| `scopes` | 어떤 변수 묶음이 있나 | `Locals`, `Registers`와 각각의 번호 |
| `variables` (묶음마다, 펼친 구조체마다 한 번) | `info locals`, `info registers`, `print ch` | 그 번호에 들어 있는 변수들 |

`scopes`와 `variables`의 답에는 `variablesReference`라는 번호가 붙습니다. 0이면 더 펼칠 것이 없고, 아니면 그 번호로 다시 물어 안쪽을 받습니다. 구조체를 펼치면 `variables`가 하나 늘어나는 이유입니다. 이 번호는 메모리 주소가 아니며 **멈춰 있는 동안만 유효합니다**. 그래서 편집기는 멈출 때마다 처음부터 다시 묻습니다.

메모리 창은 별도의 `readMemory` 요청을 씁니다. 어댑터가 시작할 때 이 기능이 있다고 알려야 편집기가 보낼 수 있습니다. GDB 16.3은 있다고 답했고 lldb-dap 19.1.7은 그런 답이 없었습니다. LLDB로 바꾼 뒤 메모리 창만 안 된다면 고장이 아니라 없는 기능입니다. 메시지 형식 자체는 [GDB Extension and IDE Ch 5](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol)에서 다룹니다.

### 편집기에서만 안 될 때

편집기에서 breakpoint가 안 걸리면 편집기 설정, 어댑터, 디버거 중 어디가 문제인지 알 수 없습니다. 편집기를 빼고 어댑터에게 직접 물어보면 갈립니다. 아래 스크립트는 편집기가 하는 순서대로 묻고 답을 찍습니다. `ch`만 한 단계 더 펼칩니다.

```python title="askdap.py"
# askdap.py: ask a debug adapter what an editor's variable pane would ask
# usage: python3 askdap.py PROGRAM SOURCE LINE CONDITION ADAPTER [ARG...]
import json, os, subprocess, sys

program, source, line, condition = sys.argv[1:5]
if not os.path.isfile(program):         # GDB answers launch with success even then
    sys.exit(f"no such program: {program}")
adapter = subprocess.Popen(sys.argv[5:], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
seq = 0

def send(command, **arguments):
    global seq
    seq += 1
    body = json.dumps({"seq": seq, "type": "request", "command": command,
                       "arguments": arguments}).encode()
    adapter.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
    adapter.stdin.flush()
    print(f"-> {command}")
    return seq

def wait(kind, key):
    """Read until the response to request `key`, or until the event `key`."""
    while True:
        size = 0
        while (header := adapter.stdout.readline().strip()):
            if header.lower().startswith(b"content-length:"):
                size = int(header.split(b":")[1])
        if size == 0:
            sys.exit(f"adapter closed the stream while waiting for {key}")
        message = json.loads(adapter.stdout.read(size))
        body = message.get("body") or {}
        if message["type"] == "event":
            if message["event"] == "breakpoint":
                print("<- event breakpoint, verified:", body["breakpoint"]["verified"])
            elif message["event"] in ("initialized", "stopped", "terminated"):
                print("<- event", message["event"])
            if message["event"] == "terminated" and key == "stopped":
                sys.exit("program ended without stopping")
        elif not message["success"]:
            sys.exit(f"<- FAILED {message['command']}: {message.get('message')}")
        if message["type"] == kind and message.get("request_seq", message.get("event")) == key:
            return body

caps = wait("response", send("initialize", adapterID="demo"))
print("   memory view:", caps.get("supportsReadMemoryRequest", False))
send("launch", program=os.path.abspath(program))
wait("event", "initialized")
reply = wait("response", send("setBreakpoints", source={"path": os.path.abspath(source)},
             breakpoints=[{"line": int(line), "condition": condition}]))
print("   breakpoint verified:", reply["breakpoints"][0]["verified"])
wait("response", send("configurationDone"))
thread = wait("event", "stopped")["threadId"]
frame = wait("response", send("stackTrace", threadId=thread))["stackFrames"][0]
print("   frame:", frame["name"], frame["line"])

def show(reference, depth):
    for v in wait("response", send("variables", variablesReference=reference))["variables"]:
        print("   " + "  " * depth + v["name"], "=", v["value"])
        if v["name"] == "ch":
            show(v["variablesReference"], depth + 1)

scopes = wait("response", send("scopes", frameId=frame["id"]))["scopes"]
print("   scopes:", ", ".join(s["name"] for s in scopes))
for scope in scopes:
    if scope["name"] in ("Arguments", "Locals"):
        show(scope["variablesReference"], 0)
wait("response", send("disconnect", terminateDebuggee=True))
adapter.stdin.close()
print("adapter exit code:", adapter.wait(timeout=10))
```

```text
$ python3 askdap.py fan fan.c 37 "i == 4" gdb -q -i=dap
-> initialize
   memory view: True
-> launch
<- event initialized
-> setBreakpoints
   breakpoint verified: False
-> configurationDone
<- event breakpoint, verified: True
...
<- event stopped
-> stackTrace
   frame: main 37
-> scopes
   scopes: Locals, Registers
-> variables
   avg = 440
   i = 4
   input = 
   ch = 
-> variables
     recent = 
     limit = 705
     next = 0
-> disconnect
<- event terminated
adapter exit code: 0
```

`launch`의 답은 일부러 기다리지 않습니다. GDB는 `configurationDone`을 받은 뒤에야 `launch`에 답하므로, 여기서 답을 기다리면 스크립트와 어댑터가 서로를 기다리며 멈춥니다. 시간 제한도 없으니, 출력이 멈춘 채 그대로면 Ctrl-C로 끊고 마지막에 찍힌 요청을 봅니다.

어댑터를 `lldb-dap-19`로 바꾸면(Debian 13의 실행 파일 이름입니다) 같은 질문에 답의 순서와 이름이 다릅니다.

| | `gdb -i=dap` 16.3 | `lldb-dap` 19.1.7 |
|---|---|---|
| `setBreakpoints`의 첫 답 | `verified: False`. 실행 파일을 읽은 뒤 이벤트로 `True` | 바로 `verified: True` |
| `main()`의 `scopes` | `Locals`, `Registers` | `Locals`, `Globals`, `Registers` |
| 함수 인자 | `Arguments`로 따로 묶음 | `Locals`에 함께 |
| `static` 배열 `input` | `Locals` | `Globals` |

그래서 **GDB에서는 시작 직후에 breakpoint가 미확인으로 표시돼도 고장이 아닙니다.** 실행한 뒤에도 그대로면 그때 의심합니다. nvim-dap은 이때 줄 앞의 `B`를 `R`로 바꿉니다. 확인 순서는 다음과 같습니다.

1. **터미널의 GDB에서 `break fan.c:37`이 되는지 봅니다.** `No symbol table is loaded`가 나오면 `-g` 없이 빌드한 것입니다. 편집기와 상관없습니다.
2. **편집기가 보내는 것처럼 전체 경로로 겁니다.** 소스를 `/tmp/moved`로 옮긴 경우, 1번은 되는데 이것만 실패합니다.

    ```text
    (gdb) break fan.c:37
    Breakpoint 1 at 0x8a8: file fan.c, line 37.
    (gdb) break /tmp/moved/fan.c:37
    No source file named /tmp/moved/fan.c.
    ```

    nvim-dap 로그를 보면 편집기는 열어 둔 파일의 전체 경로를 보냅니다. 터미널에서는 되는데 편집기에서만 안 된다면 이 차이부터 의심합니다. 어댑터 인자에 경로 치환을 넣습니다. nvim-dap이면 `args = { '-q', '-iex', 'set substitute-path /home/dev/fan /tmp/moved', '-i=dap' }`입니다.
3. **`askdap.py`로 어댑터에게 직접 묻습니다.** 여기서 멈추면 어댑터와 디버거는 정상이고, 편집기 설정의 실행 파일 경로나 어댑터 이름이 틀린 것입니다. `program ended without stopping`이 나오면 바로 위의 `verified`를 봅니다. `False`뿐이면 breakpoint가 걸리지 않은 것이니 2번으로 돌아갑니다. `True`가 있으면 위치는 맞고, 조건이 한 번도 참이 되지 않았거나 조건식의 변수 이름이 틀린 것입니다.
4. **그래도 모르면 대화를 기록합니다.** GDB는 `-iex 'set debug dap-log-file /tmp/dap.log'`, lldb-dap은 환경 변수 `LLDBDAP_LOG=/tmp/dap.log`, nvim-dap은 `:lua require('dap').set_log_level('TRACE')` 뒤에 `:DapShowLog`입니다. 마지막 요청에 답이 있는지부터 봅니다.

세션을 끝낼 때만 어댑터가 비정상 종료했다고 나온다면 조회한 값까지 의심할 필요는 없습니다. 이 VM의 lldb-dap 19.1.7은 `disconnect`에 답한 뒤 `free(): invalid pointer`로 죽어서, `askdap.py`의 마지막 줄이 `adapter exit code: -6`이었습니다. -6은 SIGABRT로 끝났다는 뜻입니다. 변수 값은 그 전에 모두 맞게 왔습니다. 종료 코드를 보고 성공을 판단하는 자동화라면 `gdb -i=dap`을 씁니다.

### VS Code와 Cortex-M

VS Code도 DAP로 어댑터와 대화합니다. 이 절은 실행한 결과가 아니라 [launch.json 레퍼런스](https://code.visualstudio.com/docs/cpp/launch-json-reference)와 각 확장의 README를 근거로 적습니다. Microsoft C/C++ 확장의 `cppdbg`는 어댑터가 GDB와 MI(Machine Interface, 프로그램이 GDB를 조종하는 텍스트 규약)로 대화하는 구성입니다. 그래서 `setupCommands`에 `-enable-pretty-printing`을 넣어야 [Ch 9](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting)의 pretty-printer가 변수 창에 반영됩니다. CodeLLDB 확장은 MI 없이 LLDB를 직접 씁니다. 각각의 `launch.json`은 [GDB Extension and IDE Ch 6](/blog/tools/debugging/gdb-extension/chapter06-frontends)에 있습니다.

Cortex-M 보드라면 [Cortex-Debug](https://github.com/Marus/cortex-debug) 확장이 GDB 서버를 띄우는 일까지 맡습니다. J-Link, OpenOCD, ST-LINK, pyOCD 등을 지원합니다. 함께 쓰는 Peripheral Viewer 확장이 SVD(System View Description) 파일을 읽어 주변장치 레지스터를 이름으로 보여 줍니다. 펌웨어의 RTT(Real-Time Transfer) 로그도 J-Link와 OpenOCD에서 받습니다. 터미널 화면으로는 얻기 어려운 것이 바로 이 레지스터 이름이므로, 주변장치 설정을 의심할 때 옮길 이유가 됩니다. 연결이 안 되면 확장을 의심하기 전에 [Ch 8](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging)의 순서로 터미널에서 먼저 붙여 봅니다.

## 다른 터미널 화면 — cgdb와 LLDB `gui`

다섯 단계에 넣지 않은 터미널 화면이 둘 있습니다. vi 키가 손에 익었거나 LLDB를 쓸 때 고릅니다.

**cgdb**는 위에 소스 창, 아래에 진짜 GDB를 두는 별도 프로그램입니다. `Esc`를 누르면 소스 창에서 `j`, `k`, `/`로 vi처럼 움직이고 찾을 수 있으며, `i`를 누르면 GDB로 돌아옵니다. 소스 창에서 `Ctrl-W`를 누르면 두 창이 위아래와 좌우로 바뀝니다. cgdb 0.8.0에서는 프로그램 출력이 GDB 창 안에만 찍혀 소스 창이 깨지지 않았습니다. 변수 창은 없으므로 `display`와 같이 씁니다. 설정 파일 `~/.cgdb/cgdbrc`는 [GDB Extension and IDE Ch 6](/blog/tools/debugging/gdb-extension/chapter06-frontends)에 있습니다.

실행은 `cgdb -q ./fan`으로 합니다. `-q`를 빼면 24줄 터미널에서는 GDB의 시작 문구가 창보다 길어 `--Type <RET> for more`에서 멈추고, 처음 친 명령이 그 질문의 답으로 먹힙니다.

**LLDB**에는 `gui` 명령이 있습니다. 멈춘 뒤 `gui`를 치면 소스, 변수, 스레드 창이 한꺼번에 나옵니다. `Tab`으로 변수 창에 가서 `ch`를 고르고 Space로 펼치면 `limit`과 `next`가 나무 모양으로 보입니다. 계속 실행하려면 `Shift-Tab`으로 소스 창에 돌아와 `c`를 누릅니다. 변수 창에서 누른 `c`는 값을 문자로 바꿔 표시하라는 키입니다. 다시 멈추면 펼친 것이 접히므로 멈출 때마다 다시 펼쳐야 했습니다. GDB TUI와 다른 점이 셋 있습니다.

| | GDB TUI | LLDB `gui` |
|---|---|---|
| 변수 창 | 없음. `display`나 Python 창으로 | 기본으로 있고 펼칠 수 있음. 다시 멈추면 접힘 |
| 명령 창 | 항상 있음 | 없음. `Esc`로 나가서 침 |
| 프로그램 출력 | 화면에 겹쳐 찍힘 | 가려져 있다가 `(lldb)`로 돌아와 다음 명령을 치면 나옴 |

소스 창에서는 `n`, `s`, `f`, `c`가 바로 실행되고 `b`가 고른 줄에 breakpoint를 겁니다. `h`를 누르면 그 창의 키가 모두 나옵니다. 명령을 섞어 쳐야 하는 일에는 GDB TUI가, 한 번 멈춘 자리에서 구조체를 펼쳐 둘러보는 일에는 `gui`가 편합니다.

## 화면을 어디까지 바꿀까

같은 버그에서 센 결과입니다. 37행에 다섯 번 멈춰 `limit = 705`를 볼 때까지의 명령이고, Enter로 되풀이한 것도 하나로 셌습니다. 편집기는 명령이 아니라 키와 메뉴로 움직이므로 합계를 비교하지 않았습니다. 멈춘 뒤에는 `F5` 한 번이면 됩니다.

| 단계 | 멈출 때마다 | 합계 | 바뀐 값 표시 | 다른 함수에 들어가면 |
|---|---|---|---|---|
| 1. 맨 GDB | 3개 | 16개 | 없음 | 식을 바꿔 다시 침 |
| 2. `display`와 TUI | 1개 | 9개 | 없음 | 표시가 꺼짐 |
| 3. Python 창 | 1개 | 7개 | **있음** | **그대로 보임** |
| 4. dashboard | 1개 | 6 ~ 7개 | 없음 | 그 함수의 변수로 바뀜 |
| 5. 편집기 | 키 1번 | 세지 않음 | 없음 | 그 함수의 변수로 바뀜 |

명령은 2단계에서 이미 줄 만큼 줄었습니다. 3단계부터는 명령이 아니라 다른 불편이 있을 때 갑니다.

| 지금 겪는 일 | 옮길 곳 |
|---|---|
| 어떤 변수가 망가지는지 이미 앎 | 화면은 그대로 두고 `watch -location ch.limit` |
| 두 번째 멈춤에서 같은 `print`를 또 침 | `display`와 `C-x a` |
| 값이 언제 바뀌었는지 위아래 줄을 비교함. 며칠째 같은 구조체를 봄 | Python 창과 `tui new-layout` |
| 처음 보는 코드라 무엇을 봐야 할지 모름 | gdb-dashboard |
| vi처럼 소스를 뒤지며 읽음 | cgdb |
| macOS처럼 LLDB를 쓰는 환경 | `gui` |
| 고치고 빌드하고 다시 실행하기를 되풀이함 | 편집기와 DAP |
| 주변장치 레지스터를 이름으로 봐야 함 | VS Code와 Cortex-Debug |
| 소스 없는 실행 파일의 포인터를 좇음 | GEF 또는 pwndbg |
| 같은 확인을 사람 없이 되풀이함 | `gdb -batch`와 Python |

첫 줄이 가장 중요합니다. 이 버그도 `limit`이 변한다는 것을 안 순간부터는 화면이 필요 없었습니다. `ch`를 초기화한 뒤인 35행에 멈춰 `watch -location ch.limit`을 걸고 `continue`를 한 번 치면, `Old value = 500`, `New value = 705`와 함께 15행 바로 다음에서 멈춥니다. 화면은 **무엇을 감시할지 모를 때** 그것을 찾는 도구입니다.

애초에 도구가 잡아 줄 수 있는 버그이기도 합니다. `-fsanitize=undefined`로 빌드하면 `fan.c:15:15: runtime error: index 4 out of bounds`가 바로 나옵니다. AddressSanitizer는 조용했습니다. 넘친 자리가 같은 구조체 안이라 잘못된 메모리로 보지 않기 때문입니다. 두 도구의 차이는 [Sanitizers Ch 2](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan)에서 다룹니다.

## 정리

- 멈출 때마다 소스 줄, 의심하는 값, 방금 바뀐 값이 보여야 합니다. 앞의 둘은 `display`와 TUI로 되고, 마지막은 창을 직접 만들어야 합니다.
- 화면이 깨지면 `C-L`, 계속 깨지면 `set inferior-tty`로 프로그램의 터미널을 떼어 냅니다.
- 소스가 안 보이면 `L??`과 `L15`를 구분합니다. 앞은 빌드 문제, 뒤는 경로 문제입니다.
- 편집기에서만 안 되면 전체 경로로 breakpoint를 걸어 봅니다. 그래도 안 되면 `askdap.py`로 어댑터에 직접 물어 편집기와 어댑터 중 어느 쪽 문제인지 가릅니다.

## 다음 장 예고

[Ch 11: 실전 팁](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips)은 화면에 값이 제대로 나오지 않을 때부터 다룹니다. 최적화한 코드의 `<optimized out>`과 STL 출력 길이를 다룬 뒤, 이 장의 배치와 함께 `.gdbinit`에 둘 설정과 `record full`로 거꾸로 실행하는 방법으로 이어집니다.

## 관련 항목

- [Ch 5: Breakpoint와 Watchpoint](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) — 망가지는 변수를 알 때 쓰는 `watch -location`
- [Ch 9: Python 스크립팅](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting) — `chanwin.py`가 쓰는 이벤트와 값 읽기
- [GDB Extension and IDE Ch 5: MI와 DAP](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol) — 조건부 breakpoint와 `evaluate`까지 메시지 단위로 본 글
- [GDB Extension and IDE Ch 6: 프런트엔드 비교](/blog/tools/debugging/gdb-extension/chapter06-frontends) — Emacs, Vimspector, `launch.json` 다섯 구성
- [Python 디버깅 Ch 2: debugpy](/blog/tools/debugging/python/chapter02-debugpy-ide) — 같은 DAP로 Python을 디버깅할 때
- [GDB 매뉴얼의 TUI 장](https://sourceware.org/gdb/current/onlinedocs/gdb.html/TUI.html) — 키, 배치, 설정 전체 목록
- [DAP 명세](https://microsoft.github.io/debug-adapter-protocol/specification) — 요청과 이벤트의 정본
- [GDB NEWS](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=gdb/NEWS;hb=refs/tags/gdb-16.3-release) — Python TUI 창(GDB 10)과 DAP(GDB 14)가 들어온 판
