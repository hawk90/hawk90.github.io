---
title: "GDB 프런트엔드 비교 — TUI·cgdb·dashboard·gef·IDE"
slug: "tools/debugging/gdb-extension/chapter06-frontends"
date: 2026-05-27T09:06:00
description: "터미널에서 되던 GDB 명령과 printer가 편집기에서 안 보일 때, Python 없는 GDB, 읽히지 않은 파일, 꺼진 pretty-printing, 버려진 정지 이벤트 출력 가운데 어느 것인지 가립니다. Cortex-Debug와 GDB DAP에서 직접 돌려 확인했습니다."
tags: [gdb, tui, cgdb, gef, vscode, neovim, frontend]
series: "GDB Extension and IDE"
seriesOrder: 6
draft: false
topics: ["tools", "tools/debugging"]
---

펌웨어의 화면 버퍼를 한 줄로 요약해 주는 GDB 확장을 만들었습니다. 터미널에서는 `print fb`가 `image 32x16, 256 lit`이라고 답하고, 멈출 때마다 지금 몇 번째 프레임인지도 찍힙니다. 그런데 같은 파일을 편집기의 디버거에서 쓰면 변수 창에는 `{...}`만 보이거나, 멈춰도 아무 말이 없거나, `Undefined command`가 나옵니다.

이 장의 질문은 하나입니다. **터미널에서 되던 GDB 확장이 편집기에서 안 될 때, 어디서 끊긴 것일까요?** 편집기도 결국 GDB를 띄우지만, 띄우는 GDB와 시작하는 폴더와 켜는 설정과 출력을 받는 길이 다릅니다. 이 넷을 차례로 확인하면 끊긴 곳이 나옵니다.

:::tldr
네 가지를 순서대로 봅니다. ① 편집기가 띄운 GDB에 Python이 있는가. ② 확장 파일을 **절대 경로**로 읽었는가. ③ 콘솔의 `print`는 요약인데 변수 창만 `{...}`라면 `-enable-pretty-printing`을 보냈는가. ④ 멈출 때 찍던 출력만 사라졌다면 GDB의 DAP가 버린 것이므로 `gdb.post_event()`로 미룹니다.
:::

확장을 만드는 법은 [Ch 2](/blog/tools/debugging/gdb-extension/chapter02-commands-events)와 [Ch 3](/blog/tools/debugging/gdb-extension/chapter03-pretty-printers)에서 다뤘습니다. 어떤 화면을 쓸지 아직 고르지 않았다면 같은 버그를 다섯 가지 화면으로 쫓은 [GDB and LLDB Ch 10](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends)이 먼저입니다.

## 같은 확장을 네 길로 돌려 보기

앞 장까지는 리눅스 프로그램을 썼지만, 이 장은 툴체인에 든 GDB와 Cortex-Debug까지 다루므로 펌웨어를 씁니다. 32×16 RGB 버퍼에 줄무늬를 그리는 Cortex-M3 프로그램이고, QEMU의 `mps2-an385` 보드에서 돌립니다. 확장은 두 파일입니다. `view-rgb.py`는 버퍼를 이미지 파일로 저장하는 명령 `view_rgb`이고 [뒤](#결과를-파일로-남기기)에 있습니다. `fbtools.py`는 다음과 같습니다.

```python title="fbtools.py"
"""One printer, one stop hook. Load it with an absolute path."""
import gdb
import gdb.printing

def summary(value):
    w, h = int(value["width"]), int(value["height"])
    if not (1 <= w <= 4096 and 1 <= h <= 4096):
        return f"bad image {w}x{h}"
    data = gdb.selected_inferior().read_memory(int(value["data"]), w * h * 3)
    lit = sum(1 for i in range(0, w * h * 3, 3) if data[i][0] > 128)
    return f"image {w}x{h}, {lit} lit"

class ImagePrinter:
    def __init__(self, value):
        self.value = value
    def to_string(self):
        return summary(self.value)

printers = gdb.printing.RegexpCollectionPrettyPrinter("fbtools")
printers.add_printer("image", "^image$", ImagePrinter)
gdb.printing.register_pretty_printer(None, printers, replace=True)

def report():
    thread = gdb.selected_thread()
    if thread is None or not thread.is_stopped():
        return                          # already running again
    frame = int(gdb.parse_and_eval("frame"))
    gdb.write(f"[fbtools] frame {frame}, {summary(gdb.parse_and_eval('fb'))}\n")

gdb.events.stop.connect(lambda event: report())
gdb.write("[fbtools] loaded\n")
```

들어 있는 것은 둘입니다. `ImagePrinter`는 `struct image`를 한 줄로 바꾸는 pretty-printer이고, `report()`는 멈출 때마다 상태를 찍는 함수입니다. 맨 아래의 `connect()`가 `report()`를 정지 이벤트에 연결합니다.

GDB에 닿는 길은 넷입니다. MI(Machine Interface)는 프로그램이 GDB를 조종하는 텍스트 규약이고, DAP(Debug Adapter Protocol)는 편집기와 디버거 사이의 규약입니다. 메시지 형식은 [Ch 5](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol)에 있습니다.

| 길 | 쓰는 곳 | 이 장에서 실행한 것 |
|---|---|---|
| 터미널 | GDB를 직접 실행, TUI(Text User Interface), cgdb | 셋 모두 |
| MI | VS Code의 Cortex-Debug | 확장 1.12.1의 디버그 어댑터에 요청을 직접 보냄 |
| MI | VS Code의 C/C++ 확장(`cppdbg`) | 소스에서 확인한 방식대로 GDB만 띄움 |
| DAP | nvim-dap처럼 `gdb -i=dap`을 쓰는 편집기 | 요청을 직접 보냄. Neovim 0.10.4와 nvim-dap 0.10.0으로도 확인 |

VS Code 자체는 실행하지 않았습니다. GDB는 Debian 13의 `gdb-multiarch` 16.3이고, 네 길 모두 23행에 breakpoint를 걸었습니다. 확장을 절대 경로로 읽게 한 뒤의 결과입니다.

| | 터미널 | Cortex-Debug | `cppdbg` 방식 | GDB DAP |
|---|---|---|---|---|
| `fb`의 값 | 요약 한 줄 | 요약 한 줄 | **`{...}`** | 요약 한 줄 |
| 멈출 때의 `report()` 출력 | 나옴 | 나옴 | 나옴 | **안 나옴** |
| `view_rgb` 명령 | 됨 | 됨 | 됨 | 됨 |
| 상대 경로로 적은 `source` | 시작한 폴더에 따라 다름 | `cwd` 기준 | **실패**(원격 연결 기준) | 편집기의 폴더 기준 |

굵은 칸이 터미널과 다른 곳입니다. 확장을 고장 내는 이유가 길마다 다르므로, 하나씩 가려냅니다.

## 1. 그 GDB에 Python이 있나

편집기는 터미널에서 쓰던 GDB와 다른 GDB를 띄울 수 있습니다. 임베디드에서는 툴체인에 든 GDB가 특히 그렇습니다. Arm GNU Toolchain 14.2.Rel1의 macOS(arm64)판 `arm-none-eabi-gdb`로 같은 파일을 읽은 결과입니다.

```text
$ arm-none-eabi-gdb -q -nx -batch -ex 'source fbtools.py' fb.elf
fbtools.py:1: Error in sourced command file:
Undefined command: "".  Try "help".
$ arm-none-eabi-gdb -q -nx -batch -ex 'python print(1)'
Python scripting is not supported in this copy of GDB.
$ arm-none-eabi-gdb --configuration | grep python
             --without-python
             --without-python-libdir
```

첫 메시지만 보면 파일이 깨진 것 같습니다. Python 없이 빌드한 GDB는 `.py` 파일도 GDB 명령으로 읽으려다 첫 줄에서 멈추기 때문입니다. 따옴표 안의 낱말은 그 파일의 첫 낱말이라 파일마다 다릅니다. **`source`가 1행에서 `Undefined command`로 멈추면 파일이 아니라 GDB를 의심합니다.** `gdb -i=dap`도 Python으로 만든 기능이라, 이 GDB는 ``Interpreter `dap' unrecognized``라고 답합니다.

같은 툴체인도 운영체제와 버전에 따라 다르게 빌드됩니다. 여기서 확인한 것은 macOS판뿐이므로, 쓰는 GDB에 `--configuration`을 직접 물어봅니다. Python이 없다면 Python이 든 GDB를 설치해 편집기에 그 경로를 알려 줍니다. Debian과 Ubuntu에는 `gdb-multiarch`가 있습니다.

| 편집기 | GDB를 정하는 설정 |
|---|---|
| Cortex-Debug | `gdbPath` |
| `cppdbg` | `miDebuggerPath` |
| nvim-dap | 어댑터의 `command` |

Cortex-Debug는 시작할 때 `Launching GDB: /usr/bin/gdb-multiarch -q --interpreter=mi2 ...`라고 Debug Console에 적습니다. 어느 GDB가 떴는지 이 줄로 확인합니다.

## 2. 확장 파일을 읽었나

Python이 있는데 `Undefined command: "view_rgb"`가 나오면 명령이 등록되지 않은 것입니다. 까닭은 둘이고, GDB가 시작할 때 찍은 줄로 가릅니다.

- **`Python Exception`이 있으면** 파일은 읽었지만 등록하기 전에 오류가 난 것입니다. 그 오류를 고칩니다. 이때는 `gdbinit`의 나머지 줄도 실행되지 않습니다.
- **`No such file or directory`가 있으면** 파일을 못 찾은 것입니다. 까닭은 대개 폴더입니다.

처음에는 프로젝트 폴더에 이렇게 적은 파일을 두었습니다.

```text title="gdbinit (상대 경로)"
source view-rgb.py
source fbtools.py
```

프로젝트 폴더에서 `gdb -x gdbinit`으로 시작하면 잘 됩니다. 다른 폴더에서 Neovim을 켰을 때는 같은 파일이 이렇게 실패했습니다.

```text
warning: view-rgb.py: No such file or directory
warning: fbtools.py: No such file or directory
```

`source`에 적은 상대 경로는 `gdbinit`이 있는 폴더가 아니라 **GDB가 시작한 폴더**를 기준으로 찾습니다. 오류가 아니라 `warning`이라서 GDB는 멈추지 않고, 디버깅도 평소처럼 됩니다. 확장만 조용히 빠집니다.

`gdbinit` 안에 적었을 때의 이야기입니다. `cppdbg`의 `setupCommands`에 `source`를 바로 적으면 같은 실수가 경고가 아니라 오류가 됩니다. MIEngine 소스대로라면 `ignoreFailures`를 켜지 않은 한 디버깅이 시작되지 않습니다. 또 GDB는 시작한 폴더에 파일이 없으면 `directory`로 더한 소스 폴더도 찾습니다. 그래서 `directory`를 쓴 설정에서는 상대 경로도 우연히 될 수 있습니다.

`cppdbg`에서는 프로젝트 폴더에서 편집기를 켜도 이렇게 됩니다. `cppdbg`의 엔진인 MIEngine은 이 장처럼 `miDebuggerServerAddress`로 GDB 서버에 붙을 때 GDB를 [GDB 실행 파일이 있는 폴더에서 시작합니다](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/MICore/Transports/LocalTransport.cs#L30-L49). `/usr/bin/gdb-multiarch`라면 `/usr/bin`입니다. Linux에서 내 컴퓨터의 프로그램을 바로 실행할 때는 [디버깅할 프로그램이 있는 폴더](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/MICore/Transports/RunInTerminalTransport.cs#L112-L127)에서 시작합니다. 작업 폴더로 옮기는 명령은 `setupCommands`보다 나중에 보냅니다. 어느 쪽이든 시작하는 곳이 프로젝트 폴더라고 믿을 수 없으므로, `source` 뒤에는 절대 경로를 씁니다.

```text title="gdbinit (절대 경로)"
source /home/dev/fb/view-rgb.py
source /home/dev/fb/fbtools.py
```

VS Code의 설정 파일이라면 `${workspaceFolder}`로 시작하는 경로를 씁니다. 편집기가 절대 경로로 바꿔 줍니다.

### 프로젝트의 `.gdbinit`은 길마다 다르게 다룹니다

이름을 `.gdbinit`으로 지어 프로젝트 폴더에 두면 자동으로 읽힐 것 같지만, GDB는 기본 설정에서 거부합니다. 받은 소스에 든 스크립트가 GDB를 띄우기만 해도 실행되는 것을 막는 장치입니다.

```text
warning: File "/root/fb/.gdbinit" auto-loading has been declined by your `auto-load safe-path' set to "$debugdir:$datadir/auto-load".
```

터미널, Cortex-Debug, GDB DAP에서 모두 이 경고가 나왔습니다. `cppdbg`는 경우에 따라 다릅니다. GDB 서버에 붙을 때는 MIEngine이 `cwd`의 `.gdbinit`을 `-x`로 직접 읽히므로 이 보호가 적용되지 않습니다. Linux에서 프로그램을 바로 실행할 때는 `-x`를 붙이지 않습니다. 남의 저장소를 `cppdbg`로 디버깅할 때는 `.gdbinit`부터 열어 봅니다.

허용할 때는 `set auto-load safe-path /`로 보호를 모두 끄지 말고, 그 파일 하나만 홈의 GDB 설정 파일(`~/.gdbinit` 또는 `~/.config/gdb/gdbinit`)에 적습니다.

```text
add-auto-load-safe-path /home/dev/fb/.gdbinit
```

이렇게 해도 GDB가 그 폴더에서 시작할 때만 읽힙니다. 팀이 같이 쓰는 설정이라면 편집기 설정에 경로를 드러내 적는 편이 찾기 쉽습니다.

### 편집기 없이 확인하기

다음 스크립트는 1번과 2번을 한꺼번에 봅니다. 보드도 편집기도 필요 없습니다. 일부러 `/`로 옮긴 뒤 GDB를 띄우므로 상대 경로가 섞여 있으면 드러납니다.

```bash title="doors.sh"
#!/bin/sh
# usage: sh doors.sh GDB /abs/path/INIT_FILE COMMAND      no target needed
gdb=$1 init=$2 cmd=$3
echo "1. Python:";            "$gdb" -q -nx -batch -ex 'python import sys; print(sys.version.split()[0])'
cd /                          # an editor may start GDB in any directory
echo "2. console, from /:";   "$gdb" -q -batch -x "$init" -ex "help $cmd"
echo "3. MI, from /:"
printf -- '-interpreter-exec console "help %s"\n-gdb-exit\n' "$cmd" |
  "$gdb" -q --interpreter=mi3 -x "$init" | grep -E '^(&|~|\^error)'
```

상대 경로로 적은 파일과 절대 경로로 적은 파일의 결과입니다.

```text
$ sh doors.sh gdb-multiarch $PWD/gdbinit view_rgb        # relative paths inside
1. Python:
3.13.5
2. console, from /:
warning: view-rgb.py: No such file or directory
warning: fbtools.py: No such file or directory
Undefined command: "view_rgb".  Try "help".
...
$ sh doors.sh gdb-multiarch $PWD/abs.gdbinit view_rgb    # absolute paths inside
1. Python:
3.13.5
2. console, from /:
[fbtools] loaded
This command is not documented.
3. MI, from /:
~"[fbtools] loaded\n"
~"This command is not documented.\n"
```

`This command is not documented.`가 성공입니다. 설명을 적지 않았을 뿐 명령은 등록됐다는 뜻입니다. 여기까지 되는데 편집기에서만 안 된다면, 편집기가 다른 GDB를 쓰거나 이 파일을 읽으라는 설정이 빠진 것입니다. 설정은 [아래](#편집기마다-확장을-싣는-설정)에 모았습니다.

## 3. 변수 창에 `{...}`가 나오나

명령은 되는데 변수 창의 값이 `{...}`라면 원인은 둘 중 하나입니다. 디버그 콘솔에서 `print fb`를 쳐서 가릅니다(`cppdbg`는 `-exec print fb`).

- **`{width = 32, ...}`처럼 필드가 그대로 나오면** printer가 등록되지 않은 것입니다. 2번으로 돌아가 `fbtools.py`를 읽었는지 봅니다. `view_rgb`는 다른 파일에 있으므로, 그 명령이 된다고 해서 printer까지 읽힌 것은 아닙니다.
- **요약 한 줄이 나오는데 변수 창만 `{...}`라면** MI의 기본값 때문입니다. MI는 켜 달라고 하기 전에는 pretty-printer를 쓰지 않습니다.

둘째 경우를 재현했습니다. `fb`는 전역 변수라 지역 변수 목록에 없으므로 Watch 창에 식 `fb`를 적어 올립니다. 이때 편집기가 보내는 `-var-create`로 비교한 결과입니다.

```text
-var-create - @ fb
^done,name="var1",numchild="3",value="{...}",type="struct image",has_more="0"

-enable-pretty-printing
-var-create - @ fb
^done,name="var1",numchild="0",value="image 32x16, 256 lit",type="struct image",dynamic="1",has_more="0"
```

이 명령을 누가 보내느냐가 편집기마다 다릅니다.

- Cortex-Debug는 시작할 때 스스로 보냅니다. 따로 할 일이 없습니다.
- `cppdbg`는 `setupCommands`에 적어야 보냅니다.
- GDB DAP는 MI를 거치지 않고 항상 printer를 씁니다.

반대로 DAP에서 값이 빈칸이면 그 구조체에 맞는 printer가 없다는 뜻입니다. printer를 싣지 않고 돌리자 `fb`의 값은 빈 문자열이었고, 펼치면 `width`, `height`, `data`가 나왔습니다. 고장이 아니라 2번으로 돌아갈 신호입니다.

터미널에서도 요약이 안 나오는 변수라면 편집기 탓이 아닙니다. 이 printer는 `struct image`에만 등록했으므로, 포인터인 `img`는 터미널에서도 요약 대신 주소로 나옵니다. **비교할 때는 터미널에서 같은 식을 먼저 찍어 봅니다.**

## 4. 멈출 때 찍던 출력만 사라졌나

GDB DAP에서는 명령도 되고 값도 요약되는데 `report()`의 출력만 없었습니다. 파일을 읽을 때의 `[fbtools] loaded`는 보였으므로 출력 길이 모두 막힌 것도 아닙니다.

GDB의 대화 기록을 켜면 답이 보입니다. 어댑터 인자에 `-iex 'set debug dap-log-file /tmp/dap.log'`를 더해 다시 돌렸습니다.

```text
+++ continue
...
[fbtools] frame 1144076, image 32x16, 256 lit
```

`report()`는 실행됐고, 출력이 편집기로 가지 않고 기록에만 남았습니다.

![report()의 출력이 가는 길. 바로 찍으면 continue 명령이 출력을 받아 기록 파일에만 적는다. gdb.post_event()로 미루면 명령이 끝난 뒤에 불려 편집기의 콘솔로 간다](/images/blog/gdb-extension/diagrams/ch06-output-path.svg)

위쪽 길이 지금 겪는 일입니다. GDB의 DAP 코드는 `continue`나 `step`을 실행할 때 [명령의 출력을 문자열로 받아](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=gdb/python/lib/gdb/dap/startup.py;hb=refs/tags/gdb-16.3-release#l207) 이 기록에만 적습니다. `gdb.execute(cmd, from_tty=True, to_string=True)`라는 줄입니다. 정지 이벤트는 그 명령이 끝나기 전에 불리므로 `report()`의 출력도 함께 잡힙니다. GDB 17.2의 소스도 같습니다.

해결은 출력을 명령이 끝난 뒤로 미루는 것입니다. [Ch 2](/blog/tools/debugging/gdb-extension/chapter02-commands-events)에서 본 `gdb.post_event()`가 그 일을 합니다. `fbtools.py`의 `connect()` 줄만 바꿉니다.

```python
gdb.events.stop.connect(lambda event: gdb.post_event(report))
```

이제 GDB DAP에서도 멈출 때마다 출력이 도착합니다. Neovim의 dap-repl 창에 나온 줄입니다. 같은 번호가 두 번 나온 것은 연결할 때 한 번, 그 프레임의 breakpoint에서 또 한 번 멈췄기 때문입니다.

```text
[fbtools] loaded
[fbtools] frame 1557554, image 32x16, 256 lit
[fbtools] frame 1557554, image 32x16, 256 lit
[fbtools] frame 1557555, image 32x16, 256 lit
```

### 미루면 잃는 것

`post_event()`에 넘긴 함수는 GDB가 다음 일을 기다리는 상태로 돌아왔을 때 불립니다. 그래서 두 곳에서 다르게 보입니다.

- **`gdb -batch`에서는 나오지 않습니다.** `-ex`로 준 명령을 모두 실행하고 바로 끝나므로 부를 틈이 없습니다. 위의 한 줄로 바꾼 뒤 `-batch`로 돌리자 `report()`의 출력이 하나도 없었습니다.
- **터미널에서는 프롬프트 뒤에 찍힙니다.** `(gdb) [fbtools] frame 2199, ...`처럼 보이지만 프롬프트는 살아 있으므로 그대로 다음 명령을 칩니다. 빈 Enter는 누르지 않습니다. 직전 명령이 `continue`였다면 프로그램이 다시 돕니다.

`report()`의 첫머리에서 아직 멈춰 있는지 확인하는 것도 이 때문입니다. breakpoint가 자동으로 `continue`하는 설정이면 함수가 불릴 때 프로그램이 이미 돌고 있을 수 있습니다. 그래서 **DAP로 쓸 확장에만 미루고, CI의 `-batch`에서 쓸 확장은 바로 찍게 둡니다.**

멈출 때마다 화면을 찍는 다른 도구도 같은 일을 겪습니다. gdb-dashboard v0.17.5를 GDB DAP에 싣자 대시보드가 한 번도 나오지 않았습니다. Cortex-Debug에서는 나왔지만 색을 바꾸는 제어 문자까지 문자열에 섞여 있었습니다. 이런 화면은 터미널에서 씁니다.

## 5. 명령은 어디에 치나

`view_rgb` 같은 내 명령은 편집기의 디버그 콘솔에서 부릅니다. VS Code에서는 Debug Console이고, nvim-dap에서는 `:lua require('dap').repl.open()`으로 여는 dap-repl 창입니다. 적는 법이 조금씩 다릅니다.

| 편집기 | 치는 법 |
|---|---|
| Cortex-Debug | `view_rgb fb /tmp/out.ppm` |
| `cppdbg` | `-exec view_rgb fb /tmp/out.ppm` |
| GDB DAP | `view_rgb fb /tmp/out.ppm` |

`cppdbg`의 콘솔은 입력을 C 식으로 계산합니다. GDB 명령은 `-exec`나 백틱(`` ` ``)으로 시작해야 [명령으로 넘어갑니다](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/OpenDebugAD7/AD7DebugSession.cs#L3037-L3039).

Cortex-Debug 1.12.1에서는 **큰따옴표가 든 명령이 실패합니다.**

```text
view_rgb fb "/tmp/a b.ppm"
Problem parsing arguments: interpreter-exec console "view_rgb fb "/tmp/a b.ppm""
```

어댑터가 입력을 큰따옴표로 한 번 더 감싸면서 안쪽 따옴표를 그대로 두기 때문입니다. `view_rgb fb '/tmp/a b.ppm'`처럼 작은따옴표를 쓰면 됩니다. `gdb.string_to_argv()`로 인자를 나누는 명령은 두 따옴표를 똑같이 다룹니다.

파일 이름도 절대 경로로 적습니다. 상대 경로는 확장 파일과 마찬가지로 GDB의 현재 폴더에 만들어집니다.

## 증상으로 찾기

| 증상 | 끊긴 곳 | 할 일 |
|---|---|---|
| `.py` 1행에서 `Undefined command`, `Python scripting is not supported` | GDB에 Python이 없음 | 편집기의 GDB 경로를 바꿈 |
| `Undefined command: "view_rgb"`와 `No such file` 경고 | 파일을 못 찾음 | 절대 경로로 바꿈 |
| `Undefined command: "view_rgb"`와 `Python Exception` | 등록 전에 오류가 남 | 그 오류를 고침 |
| `auto-loading has been declined` | safe-path가 막음 | 그 파일 하나만 허용하거나 `-x`로 읽음 |
| 값이 `{...}`이고 콘솔의 `print fb`도 요약이 아님 | printer가 등록되지 않음 | `fbtools.py`를 읽었는지 확인 |
| `print fb`는 요약인데 변수 창만 `{...}` | MI의 pretty-printing이 꺼짐 | `-enable-pretty-printing` |
| 명령과 값은 되는데 멈출 때 조용함 | GDB DAP가 출력을 버림 | `gdb.post_event()` |
| `-batch`에서만 조용함 | 미룬 함수가 불리기 전에 끝남 | 미루지 않고 `report()`를 바로 부름 |
| `Problem parsing arguments` | Cortex-Debug의 큰따옴표 | 작은따옴표 |
| 터미널에서도 안 됨 | 확장 자체 | [Ch 3의 printer 확인](/blog/tools/debugging/gdb-extension/chapter03-pretty-printers) |

## 결과를 파일로 남기기

네 길에서 모두 같은 결과를 낸 것은 `view_rgb`였습니다. 화면에 찍지 않고 PPM 이미지 파일을 만들기 때문입니다. 만든 파일은 이미지 뷰어로 엽니다. 영상 버퍼처럼 **모양이 뜻인 데이터**는 숫자로 봐서는 알 수 없으므로 이 방식이 더 맞기도 합니다.

다음 명령은 `width`, `height`, `data`를 가진 구조체에서 **padding 없는 RGB8** 버퍼만 처리합니다. YUV나 BGR, 줄 끝에 빈 바이트가 있는 영상에는 그대로 쓸 수 없습니다. 크기 상한을 두고, 이미 있는 파일은 덮어쓰지 않게 `"xb"`로 엽니다.

```python title="view-rgb.py"
import gdb

def rgb_layout(width, height):
    if not (1 <= width <= 4096 and 1 <= height <= 4096):
        raise ValueError("dimensions must be 1..4096")
    size = width * height * 3
    if size > 16 * 1024 * 1024:
        raise ValueError("image exceeds 16 MiB")
    return size

class ViewRGB(gdb.Command):
    def __init__(self):
        super().__init__("view_rgb", gdb.COMMAND_DATA)
    def invoke(self, arg, from_tty):
        self.dont_repeat()
        argv = gdb.string_to_argv(arg)
        if len(argv) != 2:
            raise gdb.GdbError("usage: view_rgb EXPR NEW_OUTPUT.ppm")
        try:
            value = gdb.parse_and_eval(argv[0])
            width, height = int(value["width"]), int(value["height"])
            size = rgb_layout(width, height)
            data = value["data"]
            if data.type.strip_typedefs().code != gdb.TYPE_CODE_PTR:
                raise ValueError("data must be a pointer")
            address = int(data)
            bits = data.type.sizeof * 8
            if address <= 0 or address + size > (1 << bits):
                raise ValueError("invalid target address range")
            pixels = bytes(gdb.selected_inferior().read_memory(address, size))
            with open(argv[1], "xb") as output:
                output.write(f"P6\n{width} {height}\n255\n".encode("ascii"))
                output.write(pixels)
        except (gdb.error, ValueError, OSError) as error:
            raise gdb.GdbError(str(error))

ViewRGB()
```

23행에 멈춰 두 번 실행했습니다.

```text
(gdb) view_rgb fb out.ppm
(gdb) view_rgb fb out.ppm
[Errno 17] File exists: 'out.ppm'
$ wc -c out.ppm; file out.ppm
1549 out.ppm
out.ppm: Netpbm image data, size = 32 x 16, rawbits, pixmap
```

1549바이트는 헤더 13바이트와 픽셀 32 × 16 × 3 = 1536바이트의 합입니다. 이 명령이 확인하는 것은 메모리를 읽을 수 있었다는 데까지입니다. 그 버퍼가 정말 RGB8인지는 부르는 사람이 알아야 합니다.

## 편집기마다 확장을 싣는 설정

지금까지의 결과를 설정으로 옮기면 다음과 같습니다. 프로젝트 폴더 `/home/dev/fb`에 `fb.elf`, `view-rgb.py`, `fbtools.py`가 있고, 앞에서 절대 경로로 쓴 `gdbinit`은 `tools/gdbinit`에 두었습니다. `/home/dev/fb`는 각자의 폴더로 바꿉니다.

### Cortex-Debug

```json
{
  "type": "cortex-debug",
  "request": "launch",
  "name": "QEMU",
  "cwd": "${workspaceFolder}",
  "executable": "${workspaceFolder}/fb.elf",
  "servertype": "external",
  "gdbTarget": "localhost:3333",
  "gdbPath": "gdb-multiarch",
  "debuggerArgs": ["-x", "${workspaceFolder}/tools/gdbinit"],
  "overrideLaunchCommands": ["monitor system_reset"]
}
```

`debuggerArgs`는 GDB를 띄울 때 붙는 인자입니다. `external`은 이미 떠 있는 GDB 서버에 붙겠다는 뜻이고, 이때 기본 명령은 OpenOCD식 `monitor reset halt`입니다. QEMU는 그 명령을 모르므로 `overrideLaunchCommands`로 바꿨습니다. 기본 명령에는 펌웨어를 내려받는 `target-download`도 들어 있어서, 이렇게 바꾸면 다운로드도 하지 않습니다. QEMU에는 `-kernel`로 이미 실었으므로 괜찮지만, 보드에는 이 줄을 그대로 옮기지 않습니다. 이 값들을 1.12.1의 어댑터에 직접 보내 확인했습니다. 어댑터는 심벌을 읽으려고 `arm-none-eabi-objdump`와 `nm`도 찾습니다.

<details>
<summary>보드에 붙일 때 쓰는 속성 — J-Link, SVD, RTT, RTOS</summary>

[Cortex-Debug](https://github.com/Marus/cortex-debug)는 J-Link, OpenOCD, ST-LINK, pyOCD, Black Magic Probe의 GDB 서버를 직접 띄울 수 있습니다. SVD(System View Description) 파일을 주면 주변장치 레지스터를 이름으로 보여 주고, 펌웨어의 RTT(Real-Time Transfer) 로그도 받습니다. 다음은 nRF52840을 J-Link로 붙이는 예이고, 하드웨어로는 실행하지 않았습니다.

```json
{
  "type": "cortex-debug",
  "request": "launch",
  "name": "Debug nRF52",
  "executable": "${workspaceFolder}/build/firmware.elf",
  "servertype": "jlink",
  "device": "nRF52840_xxAA",
  "interface": "swd",
  "rtos": "FreeRTOS",
  "svdFile": "${workspaceFolder}/svd/nrf52840.svd",
  "rttConfig": {
    "enabled": true,
    "decoders": [
      {"port": 0, "type": "console", "label": "RTT0"}
    ]
  }
}
```

키는 확장의 `package.json`에 있는 `launch` 스키마에서, 설명은 `debug_attributes.md`에서 확인했습니다.

| 속성 | 설명 |
|------|------|
| `servertype` | GDB 서버 종류. `jlink`, `openocd`, `pyocd`, `pe`, `stlink`, `stutil`, `qemu`, `bmp`, `external` |
| `interface` | 연결 방식(기본 SWD). J-Link·ST-LINK·BMP 프로브에 쓰임 |
| `rtos` | J-Link면 Azure, ChibiOS, embOS, FreeRTOS, NuttX, Zephyr 또는 플러그인 경로. OpenOCD면 `auto`(권장), FreeRTOS, ThreadX 등 |
| `svdFile` | 별도 확장 `mcu-debug.peripheral-viewer`가 제공하는 XPERIPHERALS 창에 쓰임 |
| `rttConfig` | SEGGER RTT 설정. J-Link와 OpenOCD가 지원 |
| `liveWatch.enabled` | Live Watch 켜기. 속성 설명은 OpenOCD에만 적용된다고 적음 |

README는 RTOS 스케줄러가 시작되기 전에 한 줄씩 실행하면 GDB 서버가 불안정해지는 경우가 많다고 경고합니다. 칩 회사가 자체 OpenOCD를 배포하면 그것을 쓰라고도 권합니다. OpenOCD로 STM32F4에 붙는 설정은 [Modern Embedded Recipes 10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)에 있습니다.

</details>

### Neovim의 nvim-dap과 GDB DAP

```lua
local dap = require('dap')
dap.adapters.gdb = {
  type = 'executable',
  command = 'gdb-multiarch',
  args = { '-q', '-x', '/home/dev/fb/tools/gdbinit', '-i=dap' },
}
dap.configurations.c = {
  { name = 'QEMU', type = 'gdb', request = 'attach',
    program = '/home/dev/fb/fb.elf', target = 'localhost:3333' },
}
```

GDB DAP에서 원격 서버에 붙을 때는 `request`가 `launch`가 아니라 `attach`이고, 주소는 `target`에 적습니다. 실행 파일을 다른 컴퓨터에서 빌드했다면 소스를 찾지 못해 `Source missing`이 나옵니다. `args`에 `'-iex', 'directory /home/dev/fb'`를 더합니다.

<details>
<summary>nvim-dap의 창과 키, Telescope 연결</summary>

키 설정과 `lldb-dap` 연결은 [GDB and LLDB Ch 10](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends)에 실행한 설정이 있습니다. 조건부 breakpoint는 `dap.set_breakpoint(vim.fn.input('Condition: '))`를 키에 묶어 겁니다. 실행 중인 프로세스에 붙으려면 `request = 'attach'`인 구성에 `pid = require('dap.utils').pick_process`를 적습니다. 멈출 때 변수 창을 자동으로 열려면 [nvim-dap-ui](https://github.com/rcarriga/nvim-dap-ui) README의 다음 형태를 씁니다. 이 장에서는 실행하지 않았습니다.

```lua
local dapui = require('dapui')
dapui.setup()
dap.listeners.before.attach.dapui_config = function() dapui.open() end
dap.listeners.before.launch.dapui_config = function() dapui.open() end
dap.listeners.before.event_terminated.dapui_config = function() dapui.close() end
dap.listeners.before.event_exited.dapui_config = function() dapui.close() end
```

[telescope-dap.nvim](https://github.com/nvim-telescope/telescope-dap.nvim)을 쓰면 `require('telescope').load_extension('dap')`을 부른 뒤 `:Telescope dap commands`, `configurations`, `list_breakpoints`, `variables`, `frames`로 목록을 찾습니다. breakpoint 목록은 `breakpoints`가 아니라 `list_breakpoints`입니다.

</details>

### VS Code의 cppdbg와 CodeLLDB

`cppdbg`에서 확장을 싣는 곳은 `setupCommands`입니다. 그 안의 두 줄이 차례로 3번과 2번의 해결이고, GDB와 서버 주소도 여기서 정합니다.

```json
{
  "type": "cppdbg",
  "request": "launch",
  "name": "QEMU",
  "program": "${workspaceFolder}/fb.elf",
  "cwd": "${workspaceFolder}",
  "MIMode": "gdb",
  "miDebuggerPath": "/usr/bin/gdb-multiarch",
  "miDebuggerServerAddress": "localhost:3333",
  "setupCommands": [
    {"text": "-enable-pretty-printing", "ignoreFailures": true},
    {"text": "source ${workspaceFolder}/tools/gdbinit"}
  ]
}
```

이 설정은 VS Code에서 실행하지 않았습니다. 키는 [launch.json 레퍼런스](https://code.visualstudio.com/docs/cpp/launch-json-reference)에서, GDB를 띄우고 명령을 보내는 순서는 MIEngine 소스에서 확인했습니다. CodeLLDB는 GDB가 아니라 LLDB를 직접 쓰므로 이 장의 GDB 확장은 싣지 못합니다.

<details>
<summary>launch.json 다섯 구성 — 실행, LLDB, attach, 원격, core dump</summary>

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "GDB launch",
      "type": "cppdbg",
      "request": "launch",
      "program": "${workspaceFolder}/build/my_prog",
      "args": ["arg1"],
      "cwd": "${workspaceFolder}",
      "MIMode": "gdb",
      "setupCommands": [
        {"text": "-enable-pretty-printing", "ignoreFailures": true},
        {"text": "source ${workspaceFolder}/tools/gdbinit"}
      ]
    },
    {
      "name": "LLDB launch",
      "type": "lldb",
      "request": "launch",
      "program": "${workspaceFolder}/build/my_prog"
    },
    {
      "name": "Attach to PID",
      "type": "cppdbg",
      "request": "attach",
      "program": "${workspaceFolder}/build/my_prog",
      "processId": "${command:pickProcess}",
      "MIMode": "gdb"
    },
    {
      "name": "Remote GDB",
      "type": "cppdbg",
      "request": "launch",
      "program": "${workspaceFolder}/build/my_prog",
      "MIMode": "gdb",
      "miDebuggerServerAddress": "192.168.1.20:2345",
      "stopAtEntry": false,
      "cwd": "${workspaceFolder}",
      "setupCommands": [
        {"text": "set sysroot /opt/target-rootfs"}
      ]
    },
    {
      "name": "Core dump",
      "type": "cppdbg",
      "request": "launch",
      "program": "${workspaceFolder}/build/my_prog",
      "coreDumpPath": "/var/crash/core.my_prog.123",
      "MIMode": "gdb"
    }
  ]
}
```

| 키 | 레퍼런스의 설명 |
|----|-----------------|
| `type` | GDB·LLDB면 `cppdbg` (Windows 디버거는 `cppvsdbg`) |
| `MIMode` | 연결할 디버거. `gdb` 또는 `lldb` |
| `setupCommands` | GDB 또는 LLDB를 준비하려고 실행할 명령의 JSON 배열 |
| `processId` | 기본값 `${command:pickProcess}`가 붙을 프로세스 목록을 띄움 |
| `miDebuggerServerAddress` | 원격 디버깅용 디버거 서버(예: gdbserver) 주소 |
| `coreDumpPath` | `launch` 구성에서 분석할 core dump 파일 경로 |

표준 입력이 필요한 프로그램은 `externalConsole`을 봅니다. Linux에서 `true`면 바깥 콘솔을, `false`면 통합 터미널을 씁니다.

VS Code의 breakpoint에는 조건(Expression), 도달 횟수(Hit Count), 다른 breakpoint를 기다리는 조건(Wait for breakpoint)을 붙일 수 있고, 멈추지 않고 메시지만 남기는 Logpoint도 있습니다. 도달 횟수의 문법은 디버거마다 다릅니다. GDB DAP는 이 값을 ignore count로 읽어서 `>= 5`를 문법 오류로 거부합니다([Ch 5](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol)).

기본 키는 `F5` 실행, `F10` step over, `F11`과 `Shift+F11` step into와 out, `F9` breakpoint, `Shift+F5` 끝내기입니다([VS Code 디버깅 문서](https://code.visualstudio.com/docs/editor/debugging)).

</details>

<details>
<summary>Emacs dap-mode와 Vimspector</summary>

둘 다 DAP를 쓰는 편집기 확장이고, 이 장에서는 실행하지 않았습니다. [dap-mode](https://github.com/emacs-lsp/dap-mode)의 Configuration 문서는 `dap-gdb`가 GDB의 내장 DAP(`gdb -i dap`)를 쓴다고 적습니다. 출력을 버리는 쪽은 GDB이므로 이 모듈에서도 4번의 해결이 필요합니다. cpptools를 쓰는 구성은 다음과 같고, `M-x dap-cpptools-setup`으로 어댑터를 받습니다.

```elisp
(dap-auto-configure-mode 1)
(require 'dap-cpptools)
(require 'dap-lldb)

(dap-register-debug-template
 "C++ Launch"
 (list :type "cpptools"
       :request "launch"
       :name "C++ Launch"
       :MIMode "gdb"
       :program (expand-file-name "~/src/my_prog/build/my_prog")))
```

[Vimspector](https://github.com/puremourning/vimspector)는 Python 3.10 이상과 Vim 8.2.4797 이상(huge 빌드) 또는 Neovim 0.8을 요구합니다(README). 설정은 `.vimspector.json`에 따로 두고, `${workspaceFolder}` 대신 `${workspaceRoot}`를 씁니다. `vscode-cpptools`는 `:VimspectorInstall vscode-cpptools`로 설치합니다.

```json title=".vimspector.json"
{
  "configurations": {
    "Launch": {
      "adapter": "vscode-cpptools",
      "configuration": {
        "request": "launch",
        "program": "${workspaceRoot}/build/my_prog",
        "cwd": "${workspaceRoot}",
        "MIMode": "gdb"
      }
    }
  }
}
```

`configuration` 안의 키는 cpptools의 것이므로, 확장을 실으려면 여기에도 `setupCommands`를 넣습니다.

</details>

## 터미널에서 계속 쓴다면

TUI와 cgdb는 콘솔을 그대로 보여 줍니다. 두 곳 모두에서 `report()`의 출력과 printer가 터미널과 똑같이 나왔습니다. 확장을 만드는 동안에는 이쪽이 편합니다. 화면을 고르는 기준은 [GDB and LLDB Ch 10](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends)에 있고, 여기에는 그 장에서 넘긴 목록만 둡니다.

<details>
<summary>TUI 키 전체 목록</summary>

GDB 16.3 매뉴얼 TUI Keys 절의 키입니다. 창 높이는 키가 아니라 `winheight` 명령으로 바꿉니다.

| 키 | 동작 |
|------|------|
| `C-x a` (`C-x C-a`, `C-x A`) | TUI on/off 토글 |
| `C-x 1` | 창 하나짜리 레이아웃 |
| `C-x 2` | 창 둘 이상인 레이아웃, 다시 누르면 다음 조합 |
| `C-x o` | 다음 창으로 포커스 |
| `C-x s` | TUI SingleKey 모드 (`s`=step, `n`=next 등) |
| `PgUp` / `PgDn` | 활성 창 한 페이지 스크롤 |
| `Up` / `Down` / `Left` / `Right` | 활성 창 한 줄·한 칸 스크롤 |
| `C-L` | 화면 다시 그리기 |
| `winheight src +3` / `winheight src -3` | 명령창에서 `src` 창 높이 조절 |

기본 창에는 변수를 펼쳐 보는 창이 없습니다. 매뉴얼의 TUI Windows In Python 절이 설명하는 API로 직접 추가할 수 있습니다.

</details>

<details>
<summary>cgdb 설정 파일</summary>

[cgdb](https://cgdb.github.io/)는 `$CGDB_DIR/cgdbrc`, 없으면 `~/.cgdb/cgdbrc`를 읽습니다. 각 줄을 상태 줄에 친 것처럼 실행합니다(cgdb 0.8.0 매뉴얼).

```text
set winminheight=3
set winsplit=src_big
set syntax=on
```

`winsplit`의 값은 `src_full`, `src_big`, `even`, `gdb_big`, `gdb_full` 다섯 가지입니다. 목록에 없는 `top_big`을 주자 아무 일도 일어나지 않았습니다. 오타가 있어도 알려 주지 않으므로 값을 다시 봅니다. 다른 GDB를 쓰려면 `cgdb -d gdb-multiarch -- fb.elf`처럼 `-d`로 이름을 줍니다.

</details>

<details>
<summary>GEF, pwndbg, PEDA의 요구 사항과 명령</summary>

세 도구는 소스가 없는 실행 파일을 분석하는 보안 쪽에서 나온 GDB 확장입니다. PEDA를 읽혀 본 것 말고는 이 장에서 실행하지 않았고, GEF를 켠 화면은 [GDB and LLDB Ch 10](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends)에 있습니다.

| 도구 | README의 설명과 확인한 것 |
|---|------|
| [GEF](https://github.com/hugsy/gef) | x86/64, ARM, MIPS, PowerPC, SPARC용. GDB 10.0 이상과 Python 3.10 이상이 필요 |
| [pwndbg](https://github.com/pwndbg/pwndbg) | GDB와 LLDB에서 동작. LLDB 쪽은 아직 초기 단계라고 밝힘 |
| [PEDA](https://github.com/longld/peda) | GDB 7.x와 Python 2.6 이상을 요구. Debian 13의 GDB 16.3(Python 3.13)에서는 `No module named 'six.moves'` 오류로 읽히지 않음 |

같은 기능도 명령 이름이 다릅니다. glibc의 bin 목록은 GEF 2026.01에서 `heap bins`입니다. 이 밖에 `context`, `vmmap`, `checksec`, `hexdump`, `memory watch`가 있습니다. gdb-dashboard를 포함해 이런 확장은 모두 정지 이벤트에 출력을 붙이므로 한 번에 하나만 켭니다. GDB DAP에서는 4번과 같은 까닭으로 화면이 사라질 수 있습니다.

</details>

그래프로 자료구조를 그리는 [GNU DDD](https://www.gnu.org/software/ddd/)도 GDB의 프런트엔드입니다. 안정판은 3.5.0인데 Debian 13의 패키지는 3.3.12입니다. GUI라 실행하지 않았습니다.

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. Arm GNU Toolchain 14.2.Rel1과 QEMU 11.2.0에서 확인했습니다.

<details>
<summary>fb.c, fb.ld와 실행 명령</summary>

```c title="fb.c"
/* fb.c: paint moving stripes into a small RGB frame buffer (QEMU mps2-an385) */
#include <stdint.h>

struct image { int width; int height; unsigned char *data; };

static unsigned char pixels[32 * 16 * 3];
struct image fb = { 32, 16, pixels };
volatile uint32_t frame;

static void paint(struct image *img, uint32_t shift)
{
    for (int y = 0; y < img->height; y++)
        for (int x = 0; x < img->width; x++) {
            unsigned char on = ((x + shift) / 8 + y / 8) % 2 ? 230 : 20;
            for (int c = 0; c < 3; c++)
                img->data[(y * img->width + x) * 3 + c] = on;
        }
}

static void show(struct image *img)
{
    (void)img;                      /* a real board starts the LCD transfer here */
    frame++;
}

int main(void)
{
    for (;;) {
        paint(&fb, frame);
        show(&fb);
    }
}

/* ---- minimal startup ---- */
extern uint32_t _estack, _sbss, _ebss, _sdata, _edata, _sidata;
void Reset_Handler(void)
{
    for (uint32_t *s = &_sidata, *d = &_sdata; d < &_edata;) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
    main();
    for (;;) { }
}
static void hang(void) { for (;;) { } }
__attribute__((section(".vectors"), used)) void *const vectors[4] = { &_estack, Reset_Handler, hang, hang };
```

```text title="fb.ld"
ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  _sidata = LOADADDR(.data);
  .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  .bss : { _sbss = .; *(.bss*) . = ALIGN(4); _ebss = .; } > RAM
}
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O0 -g -Wall -Wextra -ffreestanding -nostdlib \
  -T fb.ld fb.c -lgcc -o fb.elf
qemu-system-arm -M mps2-an385 -kernel fb.elf -display none -monitor none -serial none \
  -S -gdb tcp:127.0.0.1:3333 &
gdb-multiarch -q -x "$PWD/tools/gdbinit" -ex 'target remote localhost:3333' \
  -ex 'break show' -ex continue -ex 'print fb' fb.elf
```

연결한 직후의 첫 줄은 `[fbtools] frame 0, bad image 0x0`입니다. `-S`로 멈춰 둔 펌웨어가 아직 `fb`를 RAM에 복사하지 않았기 때문입니다. 23행에 멈춘 뒤에는 `image 32x16, 256 lit`이 나옵니다.

`cppdbg`처럼 GDB를 띄우려면 GDB가 있는 폴더에서 MI로 시작해 명령을 넣습니다.

```bash
cd /usr/bin
printf '%s\n' '-file-exec-and-symbols /home/dev/fb/fb.elf' '-target-select remote localhost:3333' \
  '-break-insert show' '-exec-continue' > /tmp/mi.txt
(cat /tmp/mi.txt; sleep 2; echo '-var-create - @ fb'; echo '-gdb-exit') |
  gdb-multiarch --interpreter=mi -x /home/dev/fb/tools/gdbinit
```

DAP로 묻는 스크립트는 [GDB and LLDB Ch 10의 `askdap.py`](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends#편집기에서만-안-될-때)가 출발점입니다. 원격에 붙으려면 `launch` 대신 `attach`에 `program`과 `target`을 보냅니다.

</details>

## 정리

- 편집기도 GDB를 띄웁니다. 다른 것은 어느 GDB인지, 어느 폴더에서 시작하는지, 무엇을 켜는지, 출력을 누가 받는지입니다.
- 확장은 절대 경로로 싣습니다. `gdbinit` 안의 상대 경로는 경고만 남기고 조용히 빠집니다.
- 변수 창의 `{...}`는 먼저 콘솔의 `print`로 printer가 등록됐는지 봅니다. 등록됐다면 `-enable-pretty-printing`이 답입니다.
- GDB DAP에서 사라진 정지 출력은 `gdb.post_event()`로 되찾습니다.
- 미룬 출력은 `gdb -batch`에서 나오지 않습니다. 쓰는 곳에 따라 바로 찍을지 미룰지 고릅니다.
- 화면에 기대지 않고 파일을 남기는 명령은 어느 길에서나 같습니다.

이 시리즈는 [값과 타입 읽기](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics)에서 시작해 명령, printer, 콜스택, 프로토콜을 거쳐 만든 확장을 편집기에 싣는 데까지 왔습니다. 이 장이 마지막입니다.

## 관련 항목

- [Ch 1: Python API 입문](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics) — `gdb.Value`와 `gdb.Type`으로 값 읽기
- [Ch 2: 커스텀 명령과 이벤트](/blog/tools/debugging/gdb-extension/chapter02-commands-events) — 정지 이벤트, `post_event()`, `-batch`
- [Ch 3: Pretty-Printer](/blog/tools/debugging/gdb-extension/chapter03-pretty-printers) — printer 등록과 어느 printer가 쓰였는지 확인하기
- [Ch 4: FrameDecorator와 Unwinder](/blog/tools/debugging/gdb-extension/chapter04-frame-unwinder) — 콜스택 표시 바꾸기
- [Ch 5: MI와 DAP](/blog/tools/debugging/gdb-extension/chapter05-mi-dap-protocol) — 이 장의 메시지를 하나씩 본 글
- [GDB and LLDB Ch 10: TUI와 프런트엔드](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends) — 어떤 화면을 쓸지 고르기
- [Embedded Debugging Ch 1: RSP](/blog/tools/debugging/embedded/chapter01-rsp-protocol) — GDB와 GDB 서버가 주고받는 말

## 참고 자료

- GDB 16.3: [`dap/startup.py`의 `exec_and_log()`](https://sourceware.org/git/?p=binutils-gdb.git;a=blob;f=gdb/python/lib/gdb/dap/startup.py;hb=refs/tags/gdb-16.3-release#l207), [매뉴얼](https://sourceware.org/gdb/current/onlinedocs/gdb.html/)의 Command Files, Auto-loading safe path, GDB/MI Variable Objects, Debugger Adapter Protocol 절
- Cortex-Debug 1.12.1 배포 파일([Open VSX](https://open-vsx.org/extension/marus25/cortex-debug)) — `dist/debugadapter.js`, `package.json`, `debug_attributes.md`
- MIEngine v1.19.6: [`LocalTransport.cs`](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/MICore/Transports/LocalTransport.cs#L30-L49)(시작 폴더, `.gdbinit`), [`RunInTerminalTransport.cs`](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/MICore/Transports/RunInTerminalTransport.cs)(Linux에서 바로 실행할 때), [`DebuggedProcess.cs`](https://github.com/microsoft/MIEngine/blob/7a111c9fe46107969b4ffa674df059def7124364/src/MIDebugEngine/Engine.Impl/DebuggedProcess.cs#L618-L627)(`setupCommands`의 순서)
- [nvim-dap `doc/dap.txt`](https://github.com/mfussenegger/nvim-dap/blob/0.10.0/doc/dap.txt), [gdb-dashboard v0.17.5](https://github.com/cyrus-and/gdb-dashboard/tree/v0.17.5), [CodeLLDB](https://github.com/vadimcn/codelldb), [DAP 명세](https://microsoft.github.io/debug-adapter-protocol/)
