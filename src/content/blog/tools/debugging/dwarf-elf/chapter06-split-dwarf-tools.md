---
title: "DWARF 도구 생태계 — split-DWARF·dwz·debuginfod·pyelftools"
slug: "tools/debugging/dwarf-elf/chapter06-split-dwarf-tools"
date: 2026-05-23T09:06:00
description: "펌웨어에 -g를 켜자 ELF가 46 KB에서 161 KB로 커졌습니다. 같은 FreeRTOS 빌드에 압축·split-DWARF·-g1·strip을 하나씩 적용해 무엇이 줄고 무엇을 따로 보관해야 하는지 재고, 디버그 파일을 잃어버리지 않는 릴리스 절차를 만듭니다."
tags: [dwarf, split-dwarf, dwz, debuginfod, pyelftools, tools]
series: "DWARF and ELF Internals"
seriesOrder: 6
draft: false
topics: ["tools", "tools/debugging"]
---

센서 펌웨어에 `-g`를 켰더니 ELF 파일이 46,636바이트에서 161,284바이트로 커졌습니다. 보드에 굽는 내용은 1바이트도 늘지 않았고, 늘어난 것은 모두 디버그 정보입니다. 프로젝트가 커지면 이 크기가 링크 시간과 CI 저장소를 차지합니다. 그렇다고 무작정 줄이면 몇 달 뒤 현장에서 온 주소를 소스 줄로 바꾸지 못합니다.

이 장은 같은 펌웨어 하나에 크기를 줄이는 방법을 차례로 적용해 봅니다. 방법마다 *무엇이 줄고, 디버거가 무엇을 못 하게 되고, 무엇을 따로 보관해야 하는지*를 확인하고, 마지막에 릴리스 절차 하나로 묶습니다.

:::tldr
파일이 큰 것만 문제라면 `-gz`로 섹션을 압축하는 것이 가장 간단하고, 디버거가 답하는 내용도 그대로입니다. split-DWARF는 디버그 정보를 없애는 것이 아니라 `.dwo` 파일로 *옮기는* 방법이라, 그 파일을 잃으면 타입과 변수를 볼 수 없습니다. 배포할 때는 strip하기 전에 디버그 파일을 떼어 build-id로 보관합니다.
:::

## 무엇을 고르나

디버그 정보를 줄이는 방법은 여럿이지만 줄여 주는 곳이 서로 다릅니다. 먼저 불편한 곳을 정하고 표에서 고릅니다.

| 불편한 곳 | 방법 | 대신 챙길 것 |
|------|------|------|
| 디버그 파일이 디스크를 많이 쓴다 | `-gz=zlib` | 읽는 도구가 압축 섹션을 풀 수 있는지 |
| 링커가 읽는 양이 많아 링크가 느리다 | split-DWARF | `.dwo`나 `.dwp`를 실행 파일과 함께 보관 |
| 배포하는 파일에 디버그 정보를 넣기 싫다 | 디버그 파일 분리 + build-id | 떼어 낸 `.debug` 파일 |
| 여러 리눅스 바이너리가 같은 타입 정보를 갖고 있다 | dwz | `-m`을 쓰면 공용 파일 |
| 함수 이름과 줄 번호만 있으면 된다 | `-g1` | 변수와 타입은 볼 수 없음 |

이들은 함께 쓸 수 있습니다. 예를 들어 `-gz`로 빌드한 뒤 디버그 파일을 분리해도 됩니다.

## 실험 준비 — FreeRTOS 펌웨어 하나

작은 예제 한 파일로 재면 섹션 헤더와 정렬 때문에 크기 비교가 왜곡됩니다. 그래서 FreeRTOS 커널 V11.2.0에 센서 태스크 하나를 얹은 Cortex-M4F 펌웨어를 씁니다. 컴파일러는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1), LLVM 도구는 Homebrew LLVM 23.1.8, 디버거는 macOS용 GDB 18.1입니다. 보드 없이 ELF 파일만 읽는 실험입니다.

```c title="main.c"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"

struct sample { uint32_t tick; int16_t raw; int16_t celsius_x10; };

static QueueHandle_t samples;

static int16_t to_celsius_x10(int16_t raw)
{
    return (int16_t)((raw * 10) / 16);
}

static void sensor_task(void *arg)
{
    int16_t raw = 400;
    (void)arg;
    for (;;) {
        struct sample s = { xTaskGetTickCount(), raw, to_celsius_x10(raw) };
        xQueueSend(samples, &s, 0);
        raw++;
        vTaskDelay(100);
    }
}

int main(void)
{
    samples = xQueueCreate(8, sizeof(struct sample));
    xTaskCreate(sensor_task, "sensor", configMINIMAL_STACK_SIZE, NULL, 1, NULL);
    vTaskStartScheduler();
    for (;;) { }
}
```

설정은 커널이 주는 템플릿을 가져와 네 줄만 바꿉니다.

```c title="FreeRTOSConfig.h"
#include <examples/template_configuration/FreeRTOSConfig.h>
#undef  configTICK_TYPE_WIDTH_IN_BITS
#define configTICK_TYPE_WIDTH_IN_BITS         TICK_TYPE_WIDTH_32_BITS
#undef  configMAX_SYSCALL_INTERRUPT_PRIORITY
#define configMAX_SYSCALL_INTERRUPT_PRIORITY  0x50
#undef  configCHECK_FOR_STACK_OVERFLOW
#define configCHECK_FOR_STACK_OVERFLOW        0
#undef  configCHECK_HANDLER_INSTALLATION
#define configCHECK_HANDLER_INSTALLATION      0
```

`build.sh`는 디버그 옵션만 바꿔 가며 같은 파일들을 빌드합니다.

```bash title="build.sh"
#!/bin/sh
# usage: KERNEL=<FreeRTOS-Kernel dir> ./build.sh <output dir> <debug options...>
set -e
out=$1; shift
rm -rf "$out"; mkdir -p "$out"
port=$KERNEL/portable/GCC/ARM_CM4F
for src in main.c "$KERNEL"/tasks.c "$KERNEL"/queue.c "$KERNEL"/list.c "$KERNEL"/timers.c \
           "$port"/port.c "$KERNEL"/portable/MemMang/heap_4.c; do
    arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 "$@" \
        -I. -I"$KERNEL" -I"$KERNEL"/include -I"$port" \
        -c "$src" -o "$out/$(basename "$src" .c).o"
done
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 "$@" \
    --specs=nosys.specs -Wl,--build-id=sha1 "$out"/*.o -o "$out/app.elf" 2>"$out/link.log"
```

`--specs=nosys.specs`는 시스템 호출 자리를 빈 함수로 채워 링크만 되게 합니다. 툴체인의 기본 링커 스크립트를 쓰므로 보드에 구울 파일은 아니고, 디버그 정보를 비교하는 데만 씁니다.

## 디버그 정보는 어디에 쌓이나

옵션을 바꿔 여섯 번 빌드하고 파일 크기를 쟀습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
export KERNEL=$PWD/FreeRTOS-Kernel
sh build.sh none
sh build.sh full  -g
sh build.sh g3    -g3
sh build.sh gz    -g -gz=zlib
sh build.sh split -g -gsplit-dwarf
sh build.sh line  -g1
```

| 빌드 | 오브젝트 합계 | `.dwo` 합계 | `app.elf` | `app.elf` 안의 `.debug_*` 합계 |
|------|------:|------:|------:|------:|
| `none` | 36,060 | — | 46,636 | 0 |
| `full` (`-g`) | 193,852 | — | 161,284 | 116,672 |
| `g3` (`-g3`) | 923,312 | — | 263,652 | 218,969 |
| `gz` (`-gz=zlib`) | 132,744 | — | 96,032 | 51,397 |
| `split` (`-gsplit-dwarf`) | 119,480 | 88,908 | 105,176 | 60,417 |
| `line` (`-g1`) | 84,812 | — | 80,560 | 36,018 |

단위는 바이트입니다. 소스 경로도 디버그 정보에 들어가므로 디렉터리 이름 길이에 따라 값이 조금 달라집니다. 매크로 정의까지 넣는 `-g3`의 오브젝트가 `-g`의 네 배가 넘는 것도 보입니다. `-g3`는 디버거에서 매크로를 펼쳐 볼 일이 있을 때만 켭니다.

**여섯 빌드의 코드는 모두 같습니다.** `objcopy -O binary`로 뽑아 build-id 섹션만 빼고 비교하면 25,804바이트가 전부 일치합니다. 이 펌웨어에서는 디버그 옵션이 코드를 바꾸지 않았습니다. 그래서 릴리스도 `-g`로 빌드하고, 디버그 정보는 배포 직전에 떼어 냅니다. 다른 프로젝트라면 아래 비교를 한 번 돌려 같은지 확인합니다.

```bash
for v in none full g3 gz split line; do
    arm-none-eabi-objcopy -O binary -R .note.gnu.build-id $v/app.elf $v/app.bin
    cmp none/app.bin $v/app.bin && echo "$v: same code"
done
```

`full`에서 무엇이 자리를 차지하는지는 `arm-none-eabi-size -A full/app.elf`로 봅니다. 큰 순서로 네 개만 적었습니다.

| 섹션 | 바이트 | 들어 있는 것 |
|------|------:|------|
| `.debug_info` | 38,875 | 함수·변수·타입의 DIE 트리([2장](/blog/tools/debugging/dwarf-elf/chapter02-dwarf-overview)) |
| `.debug_line` | 35,325 | 주소와 소스 줄의 대응([3장](/blog/tools/debugging/dwarf-elf/chapter03-debug-line)) |
| `.debug_loclists` | 18,780 | 최적화된 변수의 위치 목록([4장](/blog/tools/debugging/dwarf-elf/chapter04-debug-loc)) |
| `.debug_str` | 9,090 | 이름 문자열 |

## 섹션 압축 — 답은 그대로, 파일만 작게

가장 먼저 시도할 방법은 압축입니다. `-gz=zlib`로 빌드하면 컴파일러와 링커가 `.debug_*` 섹션의 내용만 압축합니다.

```text
$ arm-none-eabi-readelf -SW full/app.elf | grep ' .debug_info'
  [16] .debug_info       PROGBITS        00000000 00661d 0097db 00      0   0  1
$ arm-none-eabi-readelf -SW gz/app.elf | grep ' .debug_info'
  [16] .debug_info       PROGBITS        00000000 00a934 005345 00   C  0   0  4
```

크기 열이 `0097db`(38,875바이트)에서 `005345`(21,317바이트)로 줄고, 플래그 열에 `C`가 생겼습니다. `C`는 이 섹션이 압축되었다는 `SHF_COMPRESSED` 표시입니다. 섹션 앞에는 압축 방식과 원래 크기를 적은 헤더가 붙습니다. ELF의 공통 규격인 gABI(generic Application Binary Interface)가 "Compressed Sections" 절에서 정한 형식입니다. 이름을 `.zdebug_info`로 바꾸던 옛 GNU 방식과는 다릅니다.

GDB는 압축을 풀어 읽으므로 `full`과 `gz`가 같은 답을 합니다. 압축을 풀지 못하는 오래된 도구가 섞여 있다면 넘겨주기 전에 풉니다.

```bash
arm-none-eabi-objcopy --decompress-debug-sections gz/app.elf plain.elf
```

두 가지를 조심합니다. 파일이 아주 작으면 압축 헤더 때문에 이득이 거의 없습니다. 그리고 `-gz=zstd`는 툴체인이 zstd와 함께 빌드되어 있어야 합니다. 이 Arm 툴체인의 링커는 거부했습니다. 컴파일은 조용히 지나가고 링크에서 멈춥니다.

```text
$ sh build.sh zst -g -gz=zstd; cat zst/link.log
.../arm-none-eabi/bin/ld: --compress-debug-sections=zstd: ld is not built with zstd support
collect2: error: ld returned 1 exit status
```

## split-DWARF — 디버그 정보를 `.dwo`로 옮기기

링커는 오브젝트 파일의 디버그 정보도 읽고, 주소를 고치고, 실행 파일로 복사합니다. 그런데 타입이나 변수 이름에는 링크할 때 고칠 주소가 없습니다. split-DWARF는 이런 부분을 `.dwo` 파일로 빼서 링커가 아예 읽지 않게 합니다. DWARF 5 §1.4도 이 형식의 목적을 실행 파일 크기를 줄이고 링크 시간을 개선하는 것으로 적습니다.

![main.c를 컴파일하면 main.o와 main.dwo가 나온다. 링커는 main.o의 코드, skeleton, 줄 표만 app.elf로 옮긴다. main.dwo의 타입과 변수는 링커를 거치지 않고, llvm-dwp가 여러 .dwo를 app.elf.dwp로 모은다. GDB는 app.elf와 app.elf.dwp를 함께 읽는다](/images/blog/tools/diagrams/split-dwarf-flow.svg)

그림의 위쪽 길이 링커가 처리하는 파일이고, 아래쪽 길이 링커를 거치지 않는 파일입니다. 위쪽의 skeleton은 `.dwo`가 어디 있는지 적어 둔 작은 조각이며, 바로 아래 소절에서 봅니다. GDB는 두 길의 끝을 모두 읽어야 `print`에 답할 수 있습니다.

앞의 표에서 링커가 읽는 오브젝트는 193,852바이트에서 119,480바이트로 줄었습니다. 절반도 줄지 않은 것은 `.debug_line`이 `.o`에 그대로 남기 때문입니다. **전체 디버그 정보가 줄어든 것도 아닙니다.** `split/app.elf`(105,176)와 `.dwo`를 하나로 묶은 파일(79,736)을 더하면 184,912바이트로, 나누지 않은 161,284바이트보다 큽니다. 이 펌웨어는 링크가 0.02초도 걸리지 않으므로 split-DWARF를 쓸 이유가 없습니다. 링크를 기다리는 시간이 실제로 문제가 되는 큰 프로젝트에서 씁니다.

### 실행 파일에 남는 것 — skeleton

실행 파일에는 "본체는 저 파일에 있다"고 적은 작은 유닛이 남습니다. 이것을 skeleton 유닛이라고 부릅니다(DWARF 5 §3.1.2).

```text
$ llvm-dwarfdump --debug-info split/app.elf
...
0x0000005a: Compile Unit: length = 0x00000029, format = DWARF32, version = 0x0005, unit_type = DW_UT_skeleton, abbr_offset = 0x002a, addr_size = 0x04, DWO_id = 0x6a4e71418857cd13 (next unit at 0x00000087)

0x0000006e: DW_TAG_skeleton_unit
              DW_AT_ranges	(0x0000000c
                 [0x000085b4, 0x00008600)
                 [0x0000804c, 0x00008088))
              DW_AT_low_pc	(0x00000000)
              DW_AT_stmt_list	(0x00000f26)
              DW_AT_dwo_name	("split/main.dwo")
              DW_AT_comp_dir	("/work")
...
$ llvm-dwarfdump --debug-info split/main.dwo | grep -m1 -o 'DWO_id = .*[0-9a-f] '
DWO_id = 0x6a4e71418857cd13
```

디버거는 `DW_AT_comp_dir`(컴파일한 디렉터리)와 `DW_AT_dwo_name`을 이어 붙인 경로에서 `.dwo`를 찾고, 양쪽의 `DWO_id`가 같은지 봅니다.

### 빌드한 PC에서만 되는 이유

`DW_AT_comp_dir`은 빌드한 PC의 절대 경로입니다. 그래서 `app.elf`만 다른 디렉터리로 옮겨도 *같은 PC에서는* 디버깅이 됩니다. 다른 PC로 복사하면 그 경로가 없습니다. `main.dwo`를 치워서 그 상황을 만들었습니다.

```text
$ gdb -q -nx -batch -ex 'ptype struct sample' split/app.elf
...
warning: Could not find DWO CU split/main.dwo(0x6a4e71418857cd13) referenced by CU at offset 0x5a [in module .../split/app.elf]
DWARF Error: unexpected tag 'DW_TAG_skeleton_unit' at offset 0x5a
No struct type named sample.
```

`-g` 빌드에서는 `struct sample`의 세 필드를 보여 주던 명령입니다. `info line sensor_task`도 답하지 못합니다. 줄 표는 실행 파일에 남아 있어서 `llvm-symbolizer --obj=split/app.elf 0x85be`는 `.dwo` 없이도 `main.c:19:29`를 답합니다. 하지만 `arm-none-eabi-addr2line`은 `.dwo`가 제자리에 있어도 `main.c:?`라고 답합니다. split 빌드의 주소는 `llvm-symbolizer`로 풉니다.

`.dwo`가 *있는데도* 같은 메시지가 나올 때가 있습니다. `main.c`를 고쳐 다시 컴파일하면 같은 이름의 `main.dwo`가 덮어써집니다. 이때 전에 링크해 둔 `app.elf`를 열면 `DWO_id`가 달라 GDB는 똑같이 `Could not find DWO CU`라고 합니다. 경로에 파일이 있으면 그 파일의 `DWO_id`를 메시지에 나온 값과 비교합니다. 다르면 나중에 빌드한 `.dwo`이고, 그 실행 파일을 만든 빌드의 `.dwo`를 찾아야 합니다.

### `.dwp`로 묶어 보관하기

파일마다 생기는 `.dwo`를 하나씩 챙기기는 어려우므로 `dwp` 도구로 묶습니다. `-e`를 주면 실행 파일의 skeleton이 가리키는 `.dwo`를 모두 찾아 넣습니다.

```bash
llvm-dwp -e split/app.elf -o split/app.elf.dwp
```

`.dwo`가 하나라도 없으면 `No such file or directory`를 내고 1로 끝나므로, 링크 바로 뒤에 실행하면 빠진 파일을 그 자리에서 알 수 있습니다. `.dwp` 안에는 `DWO_id`로 조각을 찾는 색인(`.debug_cu_index`)이 있습니다.

이름도 정해져 있습니다. GDB는 **실행 파일 이름 뒤에 `.dwp`를 붙인 파일**을 옆에서 찾습니다. `app.elf`라면 `app.elf.dwp`입니다. `.dwo`를 모두 치우고 `app.elf`와 `app.elf.dwp`만 둔 디렉터리에서는 `ptype struct sample`이 정상으로 나왔고, 같은 파일을 `other.dwp`로 바꾸자 앞의 오류로 돌아갔습니다.

## `-g1` — 이름과 줄 번호만 남기기

현장에서 온 주소를 함수와 줄 번호로 바꾸기만 하면 된다면 변수와 타입을 처음부터 만들지 않아도 됩니다. GCC에서는 `-g1`, clang에서는 `-gline-tables-only`입니다. 같은 질문을 세 빌드에 던졌습니다.

| 질문 | `none` | `line` (`-g1`) | `full` (`-g`) |
|------|------|------|------|
| `info line sensor_task` | 줄 정보 없음 | `main.c` 15행 | `main.c` 16행 |
| `ptype struct sample` | 모름 | 모름 | 세 필드 |
| `info scope sensor_task` | 변수 없음 | 변수 없음 | `arg`, `raw`의 위치 |

함수 크기 집계도 `-g1`로 됩니다. 반면 `print raw`가 필요한 순간이 오면 되돌릴 방법이 없으므로, 저장 공간이 넉넉하면 `-g`로 빌드해 디버그 파일을 따로 두는 편이 낫습니다. 첫 줄의 행 번호가 하나 다른 것은 `-g`가 함수 첫 명령을 `raw = 400`이 있는 줄로, `-g1`은 함수를 여는 줄로 적었기 때문입니다.

## dwz — 같은 타입을 한 번만 저장하기

헤더에 정의한 구조체는 그 헤더를 include한 파일마다 같은 DIE로 반복됩니다. [dwz](https://sourceware.org/dwz/)는 링크가 끝난 파일에서 이런 중복을 찾아 한 번만 남기고, 나머지 자리는 그 사본을 가리키게 바꿉니다.

이 절은 Debian 13 arm64 가상 머신(GCC 14.2, dwz 0.15)에서 실행한 결과입니다. 헤더 하나를 다섯 파일이 include합니다.

```c title="big.h"
struct big { int a; long b; char name[16]; double d; };
static inline int big_sum(const struct big *p) { return p->a + (int)p->b; }
```

```c title="u1.c"
#include "big.h"
int u1(const void *v) { const struct big *p = v; return big_sum(p) + 1; }
```

`u2.c`부터 `u4.c`까지는 함수 이름과 더하는 상수만 다릅니다.

```c title="bigmain.c"
#include "big.h"
int u1(const void *), u2(const void *), u3(const void *), u4(const void *);
static struct big buf = {1, 2, "", 0};
int main(void) { return (u1(&buf) + u2(&buf) + u3(&buf) + u4(&buf)) & 1; }
```

```bash
gcc -g -O0 bigmain.c u1.c u2.c u3.c u4.c -o shared
cp shared shared.orig
dwz shared
readelf -SW shared.orig shared | grep -E 'debug_(info|abbrev) '
```

| | dwz 전 | dwz 후 |
|------|------:|------:|
| `.debug_info` | 1,367 | 811 |
| `.debug_abbrev` | 1,099 | 328 |
| `struct big`의 DIE 수 | 5 | 1 |
| 파일 전체 | 75,072 | 73,744 |

줄어든 자리에는 다음과 같은 참조가 생깁니다. 공통 부분이 `DW_TAG_partial_unit`으로 빠지고, 각 파일의 유닛이 `DW_TAG_imported_unit`으로 그것을 가져옵니다(DWARF 5 부록 E.1).

```text
 <0><c>: Abbrev Number: 3 (DW_TAG_partial_unit)
...
 <0><9b>: Abbrev Number: 3 (DW_TAG_compile_unit)
 <1><b6>: Abbrev Number: 2 (DW_TAG_imported_unit)
    <b7>   DW_AT_import      : <0xc>	[Abbrev Number: 3 (DW_TAG_partial_unit)]
```

여러 바이너리가 같은 타입을 쓰면 `dwz -m common.debug a.so b.so`로 공통 부분을 공용 파일 하나에 뺍니다. 각 파일은 `.gnu_debugaltlink` 섹션으로 공용 파일을 가리키므로 이 파일도 함께 배포해야 합니다. Debian의 `ls` 디버그 파일이 그 예로, `/usr/lib/debug/.dwz/aarch64-linux-gnu/coreutils.debug`를 가리킵니다.

## 릴리스할 때 — 떼어 내고 build-id로 보관하기

배포하는 파일에서는 디버그 정보를 빼고, 떼어 낸 것은 나중에 찾을 수 있게 둡니다. 문제는 "이 펌웨어에 맞는 디버그 파일이 무엇인가"입니다. 파일 이름은 바뀌고 버전 문자열은 겹칩니다. 그래서 링커가 출력 내용으로 계산해 넣는 build-id를 이름표로 씁니다. 디버그 정보도 이 계산에 들어가므로, 코드가 같아도 다른 디렉터리에서 빌드하면 build-id가 달라집니다. 나중에 같은 소스를 다시 빌드해서 디버그 파일을 만들 생각은 하지 않는 것이 좋습니다.

`release.sh`는 디버그 파일을 build-id 디렉터리에 넣고, strip한 사본을 따로 만듭니다. 원본은 건드리지 않습니다.

```bash title="release.sh"
#!/bin/sh
# usage: ./release.sh <app.elf> <symbol dir>    writes <app>.stripped and fills <symbol dir>
set -e
elf=$1; store=$2
id=$(arm-none-eabi-readelf -n "$elf" | awk '/Build ID/ {print $3}')
[ -n "$id" ] || { echo "$elf has no build-id: link with -Wl,--build-id=sha1" >&2; exit 1; }
arm-none-eabi-readelf -SW "$elf" | grep -q ' \.debug_info ' || {
    echo "$elf has no .debug_info: wrong file, or already stripped" >&2; exit 1; }
rest=${id#??}
dir=$store/.build-id/${id%"$rest"}
mkdir -p "$dir"
arm-none-eabi-objcopy --only-keep-debug "$elf" "$dir/$rest.debug"
arm-none-eabi-strip --strip-debug -o "$elf.stripped" "$elf"
echo "$id"
```

```text
$ sh release.sh full/app.elf symbols
4d8649912565313183323589e69aafb0dfb64ccd
$ mkdir ship && mv full/app.elf.stripped ship/fw.elf
$ gdb -q -nx -batch -iex "set debug-file-directory $PWD/symbols" \
      -ex 'ptype struct sample' ship/fw.elf
type = struct sample {
    uint32_t tick;
    int16_t raw;
    int16_t celsius_x10;
}
```

배포 파일은 42,924바이트이고, 보관소에는 139,576바이트짜리 `symbols/.build-id/4d/8649…4ccd.debug`가 생겼습니다. 파일 이름을 `fw.elf`로 바꿨는데도 GDB는 build-id로 짝을 찾았습니다. `debug-file-directory`는 파일을 열기 *전에* 정해야 하므로 `-ex`가 아니라 `-iex`를 씁니다.

순서를 지켜야 합니다. strip을 먼저 하면 떼어 낼 디버그 정보가 없습니다. 그래도 `objcopy --only-keep-debug`는 오류 없이 빈껍데기 파일을 만들기 때문에, 스크립트는 `.debug_info`가 있는지부터 확인합니다. strip한 파일을 넣으면 `has no .debug_info`를 내고 1로 끝납니다.

> ⚠️ `release.sh`는 split-DWARF 빌드의 `.dwo`를 챙기지 않습니다. split 빌드라면 링크 직후 `.dwp`를 만들고, 배포한 파일을 열 때 `fw.elf.dwp`처럼 실행 파일 이름에 맞춰 옆에 둡니다.

### 펌웨어에 `--build-id`를 켜기 전에 볼 것

build-id는 디버그 섹션이 아니라 *보드에 함께 올라가는* 섹션(`.note.gnu.build-id`, 36바이트)에 들어갑니다. 직접 쓴 링커 스크립트에 이 섹션의 자리가 없으면 링커가 알아서 자리를 정합니다. 벡터 테이블을 플래시 맨 앞에 두는 흔한 스크립트에 `-Wl,--build-id=sha1`만 추가해 보았습니다.

```c title="vectors.c"
__attribute__((section(".isr_vector"), used))
const unsigned vectors[2] = { 0x20020000, 1 };
int counter = 3;
int main(void) { for (;;) counter++; }
```

```ld title="flash.ld"
MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
SECTIONS {
  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
  .text : { *(.text*) *(.rodata*) } > FLASH
  .data : { *(.data*) } > RAM AT > FLASH
  .bss : { *(.bss*) *(COMMON) } > RAM
}
```

```text
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -nostdlib -e main -T flash.ld \
      -Wl,--build-id=sha1 vectors.c -o moved.elf
$ arm-none-eabi-readelf -SW moved.elf
...
  [ 1] .note.gnu.build-id NOTE            08000000 001000 000024 00   A  0   0  4
  [ 2] .isr_vector       PROGBITS        08000024 001024 000008 00   A  0   0  4
...
```

> ⚠️ build-id가 플래시 첫 주소 `0x08000000`을 차지하고 벡터 테이블은 `0x08000024`로 밀렸습니다. Cortex-M은 플래시 첫머리에서 초기 스택 포인터와 리셋 주소를 읽으므로 이 펌웨어는 부팅하지 못합니다. 링커는 경고를 내지 않습니다.

자리는 링커 버전과 스크립트에 따라 달라집니다. 위 결과는 Arm GNU Toolchain 14.2.Rel1의 ld 2.43.1에서 나왔습니다. 같은 파일을 Homebrew의 ld 2.47로 링크하면 벡터 테이블은 제자리에 있고 build-id가 `.text` 뒤에 놓입니다. 2.43.1에서 `MEMORY`의 RAM을 FLASH보다 먼저 적으면 또 다릅니다. 벡터 테이블은 `0x08000000`에 그대로 있지만 build-id가 RAM 주소 `0x20000000`에 놓입니다. 이때 `objcopy -O binary`는 플래시와 RAM 사이의 빈 주소를 모두 채워 402,653,220바이트짜리 `.bin`을 만듭니다.

그래서 자리를 링커에 맡기지 않습니다. `.isr_vector` 바로 뒤에 자리를 정해 주면 위의 세 경우 모두 벡터 테이블이 `0x08000000`에, build-id가 그 뒤 `0x08000008`에 놓입니다.

```ld
  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
  .note.gnu.build-id : { KEEP(*(.note.gnu.build-id)) } > FLASH
```

옵션을 추가하거나 툴체인을 바꾼 뒤에는 `readelf -SW`에서 `.isr_vector`와 `.note.gnu.build-id`의 주소를 둘 다 보고, `.bin`의 크기도 확인하고 굽습니다.

### 여러 사람이 받아야 하면 debuginfod

디버그 파일을 각자 복사하지 않고 build-id로 내려받게 해 주는 서버가 debuginfod입니다. Debian의 공개 서버에서 `ls`의 디버그 파일을 받은 예입니다.

```text
$ export DEBUGINFOD_URLS=https://debuginfod.debian.net
$ debuginfod-find debuginfo /usr/bin/ls
/root/.cache/debuginfod_client/87a7eadc711cd002f7b00ba923179e5713498159/debuginfo
```

받은 경로의 디렉터리 이름이 `ls`의 build-id입니다. 자체 빌드는 `debuginfod -F -d index.sqlite /opt/builds`처럼 사내 서버를 띄워 색인합니다. 두 가지는 미리 알아 둡니다. debuginfod가 build-id로 내주는 것은 디버그 파일·실행 파일·소스이고 `.dwp`는 아닙니다. 또 GDB가 debuginfod 지원 없이 빌드되어 있을 수 있습니다. 이 장의 macOS용 GDB가 그런 경우로, `Support for debuginfod is not compiled into GDB.`라고 답했습니다. 서버 운영, 캐시, batch 모드에서 켜는 방법은 [포스트모템 4장](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation)에 있습니다.

## 직접 읽기 — pyelftools로 함수 크기 재기

`readelf` 출력은 눈으로 보기에는 좋지만, "어느 함수가 플래시를 많이 쓰나" 같은 집계는 직접 읽는 편이 빠릅니다. pyelftools는 ELF와 DWARF를 읽는 Python 라이브러리입니다(`pip install pyelftools`, 여기서는 0.32).

함수는 `DW_TAG_subprogram` DIE입니다. 시작 주소는 `DW_AT_low_pc`에 있습니다. `DW_AT_high_pc`는 이름과 달리 끝 주소가 아니라 *길이*일 수 있어서, 값의 형식(form)이 상수인지 보고 나눕니다.

```python title="func-size.py"
import sys
from elftools.dwarf.descriptions import describe_form_class
from elftools.elf.elffile import ELFFile


def name_of(die):
    """Follow the origin links until a DIE that carries the name."""
    while "DW_AT_name" not in die.attributes:
        for link in ("DW_AT_abstract_origin", "DW_AT_specification"):
            if link in die.attributes:
                die = die.get_DIE_from_attribute(link)
                break
        else:
            return "?"
    return die.attributes["DW_AT_name"].value.decode()


def size_of(die):
    low, high = die.attributes["DW_AT_low_pc"], die.attributes["DW_AT_high_pc"]
    if describe_form_class(high.form) == "constant":
        return high.value               # length, not an address
    return high.value - low.value


with open(sys.argv[1], "rb") as stream:
    units = list(ELFFile(stream).get_dwarf_info().iter_CUs())
    if not units:
        sys.exit("no DWARF in this file")
    if any(cu.get_top_DIE().tag == "DW_TAG_skeleton_unit" for cu in units):
        sys.exit("skeleton units only: the function DIEs are in the .dwo/.dwp files")
    sizes, borrowed, scattered = [], 0, 0
    for cu in units:
        for die in cu.iter_DIEs():
            if die.tag != "DW_TAG_subprogram":
                continue
            if "DW_AT_ranges" in die.attributes:
                scattered += 1
            elif "DW_AT_low_pc" in die.attributes:
                sizes.append((size_of(die), name_of(die)))
                borrowed += "DW_AT_name" not in die.attributes

for size, name in sorted(sizes, reverse=True)[:8]:
    print(f"{size:6} {name}")
print(f"{len(sizes)} functions, {borrowed} named through another DIE, {scattered} in several ranges")
```

```text
$ python3 func-size.py full/app.elf
   532 prvTimerTask
   412 pvPortMalloc
   400 xQueueSemaphoreTake
   386 xQueueGenericSend
   370 xQueueReceive
   366 xQueuePeek
   364 xTaskGenericNotifyFromISR
   348 xTaskIncrementTick
138 functions, 15 named through another DIE, 0 in several ranges
```

138개 모두 심벌 테이블의 크기(`arm-none-eabi-nm -S`)와 일치했습니다. 마지막 줄의 15개는 자기 DIE에 이름이 없는 함수입니다. 어딘가에 인라인된 함수는 이름과 타입을 적은 DIE 하나와, 실제 코드가 있는 곳의 주소를 적은 DIE로 나뉩니다. 주소 쪽 DIE에는 이름 대신 `DW_AT_abstract_origin`이라는 링크만 있습니다. `name_of`가 이 링크를 따라가지 않으면 **15개 함수가 조용히 빠지고**, 1위 `prvTimerTask`부터 표에서 사라집니다.

스크립트가 멈추는 두 경우도 확인했습니다. 디버그 정보가 없는 `none/app.elf`는 `no DWARF in this file`, split 빌드는 `skeleton units only`로 끝납니다. 이 검사가 없으면 둘 다 "함수 0개"라는 그럴듯한 결과가 나옵니다. 라이브러리 함수는 다른 문제입니다. C 라이브러리의 `_malloc_r`은 1,432바이트로 이 펌웨어에서 가장 큰 함수지만, 라이브러리가 디버그 정보 없이 빌드되어 DWARF에는 없습니다. 플래시 전체를 따질 때는 `nm`이나 [맵 파일](/blog/tools/debugging/embedded/chapter05-elf-map)을 봅니다.

같은 방법으로 호출 관계(`DW_TAG_call_site`)나 전역 변수 주소(`DW_OP_addr`)도 뽑을 수 있습니다. 다만 호출 관계에는 함수 포인터와 인터럽트로 들어오는 길이 빠집니다. 그래서 "호출한 곳이 안 보인다"는 결과는 지워도 된다는 뜻이 아니라 살펴볼 후보라는 뜻입니다. 위치 식을 읽는 예제는 [4장](/blog/tools/debugging/dwarf-elf/chapter04-debug-loc), CFI를 읽는 예제는 [5장](/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame)에 있습니다.

## llvm-dwarfdump로 찾고 검사하기

스크립트를 쓰기 전에 `llvm-dwarfdump`로 되는지 먼저 봅니다. Arm용으로 빌드한 파일도 그대로 읽습니다.

| 알고 싶은 것 | 명령 |
|------|------|
| 이 주소가 어느 함수의 몇 번째 줄인가 | `llvm-dwarfdump --lookup=0x85be app.elf` |
| 이 이름의 DIE | `llvm-dwarfdump --name=sensor_task app.elf` |
| 원시 바이트까지 | `llvm-dwarfdump -v app.elf` |
| 변수 위치를 얼마나 알 수 있나 | `llvm-dwarfdump --statistics app.elf` |
| 형식 오류 | `llvm-dwarfdump --verify app.elf` |

이름으로 찾을 때 `--find`는 피합니다. `--find`는 `.debug_names` 같은 색인 섹션만 뒤지는데, GCC가 만든 이 파일에는 색인이 없어서 있는 함수도 못 찾고 아무 말 없이 끝납니다.

`--verify`도 그대로 CI의 합격 조건으로 쓰기는 어렵습니다. 문제없이 디버깅되는 `full/app.elf`에서 다음과 같이 1로 끝났습니다.

```text
$ llvm-dwarfdump --verify full/app.elf | tail -4
error: Aggregated error counts:
error: Call site nested entry within inlined subroutine occurred 94 time(s).
error: Subprogram with call site entry has no DW_AT_call attribute occurred 1 time(s).
Errors detected.
```

반대로 split 빌드는 `No errors.`였지만, 실행 파일의 skeleton만 검사하고 `.dwo`는 열지 않은 결과입니다. 툴체인을 올릴 때 이전 버전의 오류 종류와 개수를 기록해 두고, 새로 생긴 종류가 있는지 비교하는 용도로 씁니다.

## 디버그 정보가 안 보일 때

디버거의 메시지는 비슷한데 원인이 다른 경우가 있습니다. 가운데 열의 확인을 먼저 합니다.

| 증상 | 확인할 것 | 원인과 조치 |
|------|------|------|
| `Could not find DWO CU` | 메시지의 경로에 `.dwo`가 있는가 | 없으면 `.dwp`를 실행 파일 옆에 둔다. 있으면 `DWO_id`가 다른 새 빌드이므로 원래 빌드의 것을 찾는다 |
| `does not match … (CRC mismatch)` | `.gnu_debuglink`가 가리키는 파일 | 이름만 같은 다른 빌드의 디버그 파일이다 |
| 아무 경고 없이 `No struct type named` | `readelf -SW`에 `.debug_info`가 있는가 | 없으면 strip된 파일이므로 build-id로 디버그 파일을 찾는다. 있으면 `-g1` 빌드인지 본다 |
| 도구가 `.debug_info`를 못 읽는다 | 플래그 열의 `C` | `objcopy --decompress-debug-sections`로 풀어서 준다 |

두 번째 줄은 build-id 대신 파일 이름으로 짝을 짓는 `objcopy --add-gnu-debuglink` 방식에서 나옵니다. 이 방식은 이름과 CRC32를 실행 파일에 적습니다.

## macOS — `.dSYM`

macOS의 실행 파일에는 DWARF가 들어가지 않습니다. DWARF는 `.o`에 남고, `dsymutil`이 그것을 모아 `.dSYM` 번들을 만듭니다. 한 줄로 컴파일과 링크를 함께 하면(`clang -g tools.c -o tool`) clang이 임시 `.o`를 지우기 전에 `dsymutil`을 불러 줍니다. 나눠 빌드하면 직접 불러야 하며, 이때 `.o`가 남아 있어야 합니다. 이미 지웠다면 `unable to open object file` 경고와 함께 내용 없는 번들이 생깁니다.

```bash
clang -g -c tools.c -o tools.o
clang tools.o -o tool
dsymutil tool
llvm-dwarfdump tool.dSYM/Contents/Resources/DWARF/tool
```

pyelftools는 ELF만 읽으므로 이 파일은 열지 못합니다. 윈도우의 PDB는 DWARF를 담은 파일이 아니라 별도의 디버그 형식입니다.

## 정리

- 디버그 정보를 붙여도 이 펌웨어의 코드는 1바이트도 바뀌지 않았습니다. 릴리스도 `-g`로 빌드하고 배포 직전에 떼어 냅니다.
- 용량이 문제면 `-gz=zlib`부터 씁니다. split-DWARF는 링크 입력을 줄이는 방법이고, 합계는 오히려 커질 수 있습니다.
- split 빌드는 `.dwp`까지 있어야 완성입니다. 빌드한 PC에서 열리는 것만으로는 확인이 되지 않으므로, `.dwo`가 없는 다른 PC에서 열어 봅니다.
- 펌웨어에 `--build-id`를 켜면 링커 스크립트에 자리를 정해 주고, 벡터 테이블과 build-id의 주소를 함께 확인합니다.
- 직접 만든 도구는 "함수 0개" 같은 결과를 성공으로 내지 않게 합니다.

## 시리즈 정리

- [1장](/blog/tools/debugging/dwarf-elf/chapter01-elf-overview)은 ELF 파일을 섹션과 세그먼트 두 관점에서 읽었습니다.
- [2장](/blog/tools/debugging/dwarf-elf/chapter02-dwarf-overview)은 함수·변수·타입을 담은 DIE 트리를 봤습니다.
- [3장](/blog/tools/debugging/dwarf-elf/chapter03-debug-line)은 주소와 소스 줄을 잇는 줄 표를 풀었습니다.
- [4장](/blog/tools/debugging/dwarf-elf/chapter04-debug-loc)은 변수가 지금 어디에 있는지 적은 위치 식을 계산했습니다.
- [5장](/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame)은 스택을 거슬러 올라가는 CFI를 읽었습니다.
- 이 장은 그 데이터를 줄이고, 옮기고, 다시 찾는 방법을 다뤘습니다.

시리즈는 DWARF 5(2017-02-13)를 기준으로 했습니다. 2026-12-01에 [dwarfstd.org](https://dwarfstd.org/)는 다음 판인 Version 6을 작업 중이라고 적고 있었습니다.

## 관련 항목

- [포스트모템 4장: debuginfod와 minidump](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation) — 보관한 디버그 파일로 core dump를 자동 분석하는 흐름
- [GDB와 LLDB 1장](/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install) — 이 데이터를 읽는 디버거를 처음부터 익힐 때
- [GDB와 LLDB 12장: DWARF](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) — 디버거의 답이 어느 표에서 오는지, 답이 이상할 때 어느 표를 보는지
- [Embedded Debugging 5장: ELF와 맵 파일](/blog/tools/debugging/embedded/chapter05-elf-map) — 라이브러리까지 포함한 플래시 사용량
- [DWARF 5 표준](https://dwarfstd.org/doc/DWARF5.pdf) — split 형식은 3.1.2절과 7.3절
- [pyelftools](https://github.com/eliben/pyelftools) — 예제 스크립트 모음이 `examples/`에 있습니다
- [llvm-dwp](https://llvm.org/docs/CommandGuide/llvm-dwp.html) — `.dwp`를 만드는 도구의 옵션
- [dwz](https://sourceware.org/dwz/) — 중복 제거 도구의 배포 페이지
