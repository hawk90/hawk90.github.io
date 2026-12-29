---
title: "CXL 디바이스 트러블슈팅 — RAS 이벤트·Poison List·Media Error 추적"
slug: "tools/debugging/embedded/chapter09-cxl-device-troubleshoot"
date: 2026-06-18T09:02:00
description: "CXL 디바이스가 오류를 냈는데 로그가 비어 있을 때, 기록이 어디에서 사라졌는지 찾습니다. 펌웨어의 제어권, 인터럽트, tracepoint, cxl monitor를 차례로 확인하고, 읽기만 하는 스크립트로 막힌 곳을 짚습니다."
series: "Embedded Debugging"
seriesOrder: 9
tags: [cxl, ras, poison, media-error, debugging, mailbox]
draft: false
topics: ["tools", "tools/debugging"]
---

![CXL 오류 기록이 지나는 길. Event Log에서 인터럽트, 드라이버, tracepoint를 거쳐 cxl monitor로 간다. 펌웨어 제어권, 인터럽트 없음, 듣는 쪽 없음, 출력 위치의 네 곳에서 끊길 수 있다. Poison List는 시키면 읽어 tracepoint로 간다](/images/blog/debugging/embedded/diagrams/ch09-event-path.svg)

:::tldr
**로그가 비었다는 것은 오류가 없다는 뜻이 아닙니다.** 로그가 통째로 비었다면 볼 곳은 네 군데입니다. 부팅 로그의 `_OSC` 줄, `/proc/interrupts`, tracing의 `events/cxl/enable`과 `tracing_on`, `cxl monitor`의 출력 위치를 이 순서로 봅니다. 먼저 막힌 곳을 고치기 전에는 그 뒤를 봐도 소용이 없습니다.
:::

## 어떤 상황인가

[Ch 8](/blog/tools/debugging/embedded/chapter08-cxl-link-debug)의 네 질문은 모두 통과했습니다. 링크가 올라왔고 `mem0`도 보입니다. 그런데 이 메모리를 쓰는 프로그램이 가끔 죽습니다. 디바이스 제조사는 내부 기록에 메모리 오류가 있다고 합니다. 서버의 `cxl monitor` 로그는 비어 있습니다.

제조사 말이 틀렸을까요, 아니면 기록이 오다가 사라졌을까요? 이 장은 **기록이 오는 길**을 디바이스에서 로그 파일까지 따라갑니다. 받은 기록이 무슨 뜻이고 무엇이 급한지는 [CXL 4.0 Internals Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)에서 다룹니다.

출력은 QEMU 11.1.3의 CXL 메모리 디바이스에 오류를 넣어 받았습니다. 게스트는 Debian 13.7 arm64(커널 6.12.116), 도구는 cxl-cli 81과 bpftrace 0.23.2입니다. 오류는 QEMU를 밖에서 조종하는 통로인 QMP(QEMU Machine Protocol)와 Linux의 debugfs로 넣었습니다. 커널 소스는 v6.12를 봅니다.

## 끊기지 않았을 때의 모습

먼저 정상을 봅니다. 디바이스는 오류를 자기 안의 **Event Log**에 적고 인터럽트를 겁니다. 드라이버의 [인터럽트 스레드](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c)가 mailbox로 기록을 읽습니다. mailbox는 host가 디바이스의 레지스터에 명령을 쓰고 답을 받는 관리 통로입니다. 드라이버는 읽은 기록을 tracepoint로 넘깁니다. tracepoint는 커널에 미리 박아 둔 기록 지점으로, 켜 둔 사람이 있을 때만 버퍼에 남습니다.

QMP로 메모리 오류 하나를 넣자 커널 trace에 이렇게 남았습니다. 줄 끝은 줄였습니다.

```text
 irq/60-0000:0d:-655     [001] .N...   208.424024: cxl_general_media: memdev=mem0 host=0000:0d:00.0 serial=5 log=Informational : time=1794816409283840244 uuid=fbcd0a77-c260-417f-85a9-088b1621eba6 len=128 flags='0x1' handle=1 related_handle=0 maint_op_class=0 : dpa=1000 dpa_flags='' descriptor='UNCORRECTABLE_EVENT|THRESHOLD_EVENT' type='0x3' transaction_type='0xc0' channel=0 rank=0 device=0 comp_id
```

맨 앞의 `irq/60-0000:0d:`는 이 줄을 남긴 스레드입니다. 60번 인터럽트를 받은 스레드가 처리했으니, 디바이스에서 드라이버까지는 끊기지 않았습니다. `type`과 `transaction_type`이 이름이 아니라 숫자인 것은 커널이 모르는 값을 일부러 넣었기 때문입니다.

## 첫째 — 펌웨어가 가져가는가

오류 기록은 펌웨어(BIOS)와 OS 가운데 한쪽만 처리합니다. 부팅할 때 둘은 ACPI의 `_OSC`라는 절차로 누가 맡을지 정합니다. OS가 맡았다면 부팅 로그에 이 줄이 있습니다.

```text
[    1.161007] acpi ACPI0016:00: _OSC: OS now controls [CXLMemErrorReporting]
```

`ACPI0016`이 CXL host bridge입니다. 둘 이상이면 줄도 그만큼 있어야 합니다. 이 줄이 없고 `platform does not support`나 `platform retains control` 같은 다른 `_OSC` 줄만 있다면 OS가 맡지 못한 것입니다.

그때 드라이버는 이벤트 설정을 건너뛰고 [**아무 말 없이** 돌아갑니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L755-L760). 디바이스는 정상으로 등록되고 오류 메시지도 없습니다. 이 서버에서는 OS의 도구를 고쳐도 소용이 없습니다. 펌웨어의 이벤트 로그나 서버 관리 컨트롤러(BMC)의 로그를 봅니다. 펌웨어가 기록을 ACPI의 오류 보고 형식으로 OS에 다시 넘겨주면 커널은 [같은 tracepoint로 내보내므로](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L1025-L1058), 그런 서버라면 `cxl monitor`에도 나옵니다.

반대로 약속이 어긋난 펌웨어도 있습니다. `_OSC`로는 OS에 넘겼는데 디바이스의 인터럽트 설정은 펌웨어 앞으로 남아 있으면, 드라이버는 `FW still in control of Event Logs despite _OSC settings`를 남기고 등록을 포기합니다. 이때는 로그가 빈 것이 아니라 `mem0`이 아예 없습니다.

## 둘째 — 인터럽트가 오는가

OS가 맡았는데 인터럽트를 쓸 수 없으면 dmesg에 `No interrupt support, disable event processing.`이 남습니다. 주기적으로 물어보는 대안은 v6.12에 없습니다. 디바이스에 기록이 쌓여도 드라이버는 읽으러 가지 않습니다.

이 줄이 없으면 횟수를 봅니다.

```bash
grep 0000:0d:00.0 /proc/interrupts
```

CPU별 숫자가 모두 0이면 디바이스가 부팅 뒤 한 번도 신호하지 않은 것입니다. 오류가 없던 디바이스도 0이므로 이것만으로 고장은 아닙니다. 제조사의 기록에 이번 부팅 뒤의 오류가 있는데도 0일 때 막힌 곳이 됩니다. 그때는 디바이스의 펌웨어가 오류를 기록만 하고 알리지 않는지 제조사에 묻습니다. arm64에서는 CPU별 숫자 뒤에 인터럽트 번호가 한 칸 더 나오므로, CPU 수만큼만 셉니다. 0이 아니라고 해서 이벤트가 왔다고 단정하지는 않습니다. mailbox의 완료 인터럽트도 같은 이름으로 셉니다.

## 셋째 — 듣는 사람이 있는가

가장 놓치기 쉬운 곳입니다. 드라이버는 기록을 읽어 tracepoint로 넘긴 다음 디바이스에서 [**지웁니다**](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L1019-L1033). 듣는 사람이 있는지는 확인하지 않습니다. 켜 둔 trace 버퍼가 하나도 없었다면 기록은 디바이스에도, 커널에도 남지 않습니다. 나중에 `cxl monitor`를 켜도 돌아오지 않습니다.

```bash
cd /sys/kernel/tracing
grep . events/cxl/enable tracing_on
grep . instances/*/events/cxl/enable instances/*/tracing_on
pgrep -a cxl
```

`enable`에서 `1`은 모두 켬, `X`는 일부만 켬, `0`은 꺼짐입니다. `cxl monitor`는 `cxl_monitor`라는 별도 instance(독립된 trace 버퍼)를 만들어 쓰므로 `instances/` 쪽에서 봅니다. instance가 하나도 없으면 파일을 찾지 못했다는 오류가 나옵니다.

`enable`이 `1`인 것만으로는 부족합니다. 같은 자리의 `tracing_on`도 `1`이어야 버퍼에 남고, 버퍼를 파일로 옮기는 `cxl monitor`도 살아 있어야 합니다. ndctl v81의 도구는 끝날 때 instance를 지우지 않으므로([`monitor.c`](https://github.com/pmem/ndctl/blob/v81/cxl/monitor.c#L130-L137), [`json.c`](https://github.com/pmem/ndctl/blob/v81/cxl/json.c#L721-L753)) 죽은 뒤의 흔적과 헷갈리기 쉽습니다. 다음은 소스에서 읽은 것이고 실행해 보지는 않았습니다.

| 남은 instance | `enable` | `tracing_on` | 뜻 |
|---|---|---|---|
| `cxl_monitor`, 프로세스 있음 | `1` | `1` | 듣고 있음 |
| `cxl_monitor`, 프로세스 없음 | `1` | `1` | 신호를 받고 죽음. 버퍼에는 계속 남지만 파일로 옮기는 프로그램이 없음. `instances/cxl_monitor/trace`를 읽음 |
| `cxl_monitor`, 프로세스 없음 | `1` | `0` | 오류로 스스로 끝남. 아무것도 남지 않음 |
| `cxl list` | `X` | `0` | `cxl list -L`이 쓰고 남긴 것. 듣는 쪽이 아님 |

드라이버가 디바이스를 붙이는 순간에도 쌓여 있던 기록을 모두 읽고 지웁니다. 재부팅해서 증상을 다시 보려는 순간 지난 기록이 사라질 수 있습니다. 부팅 초기의 기록까지 남기는 방법은 [CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance#event-log)에 있습니다.

## 넷째 — 다른 곳에 적히고 있는가

듣고 있는데도 파일이 비었다면 출력 쪽입니다. 두 가지를 직접 겪었습니다.

**표준 오류로 나옵니다.** 문서의 `standard`는 표준 출력처럼 읽히지만, 81판은 이벤트를 [표준 오류로 냅니다](https://github.com/pmem/ndctl/blob/v81/util/log.c). `cxl monitor > events.json`은 빈 파일을 만듭니다. `--log=`로 파일을 정합니다.

**데몬이 시작한 직후 죽습니다.** `cxl monitor --daemon`의 로그는 이 두 줄이 전부였습니다.

```text
[1794816406.155104849] [744] cxl monitor daemon started.
[1794816406.168690740] [744] tracefs_instance_file_open() err: -1
```

첫 줄만 보면 성공입니다. 둘째 줄은 `cxl_monitor` instance의 `trace_pipe`를 열지 못했다는 말입니다. 이 파일은 [한 번에 한 프로그램만 열 수 있습니다](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace.c). 배포판의 `cxl-monitor.service`가 이미 돌고 있는데 하나를 더 띄우면 같은 오류가 납니다. 이 실험이 그 경우였는지는 확인하지 못했으므로, 같은 줄을 봤다면 `systemctl status cxl-monitor`부터 확인합니다. 이미 돌고 있다면 기록은 그쪽 journal에 있습니다.

포그라운드로 돌리자 한 줄씩 나왔습니다. `...`는 줄인 항목입니다. `log`가 1이면 Warning 로그입니다.

```text
{"system":"cxl","event":"cxl_general_media","timestamp":249011110000,"memdev":"mem0","host":"0000:0d:00.0","log":1,"hdr_uuid":"fbcd0a77-c260-417f-85a9-088b1621eba6","serial":5,"hdr_flags":1,...,"dpa":8192,"descriptor":1,"type":0,"transaction_type":1,...}
{"system":"cxl","event":"cxl_poison","timestamp":351928082000,"memdev":"mem0","host":"0000:0d:00.0","serial":5,"trace_type":1,...,"dpa":8192,"dpa_length":64,...,"source":0,"flags":0}
```

한두 건뿐이면 trace 버퍼에서 기다리고 있을 수도 있습니다. 버퍼의 `buffer_percent`가 기본 50이라 [절반쯤 차야 읽는 쪽을 깨우기](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/ftrace.rst) 때문입니다. `instances/cxl_monitor/trace`를 `cat`으로 읽으면 꺼내지 않고 남은 것을 볼 수 있습니다. 값을 0으로 바꾼 실험은 [CXL Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver#관측-명령-모음)에 있습니다.

## 네 곳을 한 번에 확인합니다

[글 끝의 스크립트](#전체-코드)는 위의 순서대로 읽기만 합니다. `owner`는 첫째, `driver`와 `signal`은 둘째, `recorder`는 셋째, `reader`는 버퍼를 비워 가는 `cxl monitor` 프로세스입니다. 부팅부터의 로그를 파일로 넘깁니다. 로그가 돌아서 앞이 잘렸다면 `owner`가 `UNKNOWN`으로 나옵니다.

```bash
sudo journalctl -k -b > boot.txt
sudo python3 cxl_event_path.py boot.txt
```

실제 고장 난 서버는 없으므로, 이 게스트의 디바이스 이름과 `_OSC` 줄로 만든 **모형 디렉터리**에서 시험했습니다. 듣는 쪽이 없는 상태는 이렇게 나옵니다.

```text
ok      owner     ACPI0016:00: OS
ok      signal    mem0: 3 interrupts (may include mailbox)
STOP    recorder  no buffer keeps cxl events: records are read, cleared and lost
```

처음의 상황이 이것이라면 제조사의 말도 맞고 로그가 빈 것도 맞습니다. 상태를 하나씩 바꾸면 멈추는 곳도 바뀝니다. **맨 위의 `STOP`부터** 고칩니다. `CHECK`는 고장이 아니라 다른 사실과 맞춰 봐야 한다는 표시입니다.

| 모형에서 바꾼 것 | 먼저 볼 줄 | 다음에 할 일 |
|---|---|---|
| `_OSC`가 `platform retains control`로 끝남 | `STOP owner` | 펌웨어·BMC 로그를 봄 |
| dmesg에 `No interrupt support` | `STOP driver` | MSI/MSI-X를 왜 못 받았는지 봄 |
| dmesg에 `FW still in control`, `mem0` 없음 | `STOP driver` | 펌웨어 업데이트, 제조사 문의 |
| 인터럽트 횟수 0 | `CHECK signal` | 디바이스 기록에 부팅 뒤의 오류가 있으면 제조사에 문의 |
| 켜진 버퍼가 없음. `cxl list` instance만 남은 때도 같음 | `STOP recorder` | `cxl monitor`를 켜고 재현 |
| `cxl_monitor` 버퍼는 켜졌는데 프로세스가 없음 | `CHECK reader` | `instances/cxl_monitor/trace`를 읽어 둔 뒤 `cxl monitor`를 다시 켬 |
| 버퍼도 켜졌고 프로세스도 있음 | 없음 | 출력 위치와 `buffer_percent`를 봄 |

이 스크립트가 모두 `ok`라고 해도 지금 길이 열려 있다는 뜻일 뿐입니다. 어제 닫혀 있던 동안 사라진 기록은 알려 주지 못합니다. host bridge가 여럿이면 어느 디바이스가 어느 bridge 아래인지도 따로 맞춰야 합니다. 일부만 빠졌다면 `cxl_overflow`가 있는지 봅니다. 디바이스의 Event Log가 넘쳐 기록을 버렸다는 표시입니다([CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance#event-log)).

프로그램이 죽은 이유는 이 길 밖에서도 찾습니다. CPU가 깨진 줄을 읽으면 그 오류는 Event Log가 아니라 [CPU의 오류 보고](/blog/embedded/hardware/cxl/chapter15-ras-performance#오류-하나가-남기는-흔적)로 나옵니다. 죽은 시각의 커널 로그를 함께 봅니다.

## Poison List로 뒤쪽 절반을 시험합니다

**Poison List**는 디바이스가 "깨졌다"고 표시한 주소의 목록입니다. Event Log와 달리 인터럽트를 기다리지 않고 시키면 읽어 오고, 읽어도 지워지지 않습니다. 그래서 길의 뒤쪽, 곧 **tracepoint에서 로그 파일까지**를 따로 시험하는 데 쓸 수 있습니다. Event Log를 읽는 일은 이 시험에 들어가지 않습니다.

```bash
cxl list -m mem0 -L -u
```

`cxl list -L`은 드라이버에 목록 조회를 시키고 그 결과를 trace에서 받아 보여 줍니다. 두 곳에 poison을 넣고 실행한 결과입니다.

```text
{
  "memdev":"mem0",
  ...
  "media_errors":[
    {
      "offset":"0x2000",
      "length":64,
      "source":"Injected"
    },
    {
      "offset":"0x1000",
      "length":64,
      "source":"Internal"
    }
  ]
}
```

조회할 때마다 켜져 있는 다른 trace 버퍼에도 항목마다 한 줄이 남습니다. 아래는 `cxl list` 대신 셸에서 `echo 1 > /sys/bus/cxl/devices/mem0/trigger_poison_list`로 조회만 시켰을 때의 줄입니다.

```text
            bash-757     [000] .....   222.969116: cxl_poison: memdev=mem0 host=0000:0d:00.0 serial=5 trace_type=List region= region_uuid=00000000-0000-0000-0000-000000000000 hpa=0xffffffffffffffff dpa=0x1000 dpa_length=0x40 source=Internal flags= overflow_time=0
```

앞의 스레드 이름이 `irq/60`이 아니라 `bash`입니다. 명령을 친 셸이 직접 읽어 온 것입니다. `hpa`가 모두 `f`인 것은 이 주소가 아직 CPU 주소에 연결되지 않았기 때문입니다. 결과는 이렇게 가릅니다.

| `cxl list -L` | `cxl monitor`의 `cxl_poison` | 판단 |
|---|---|---|
| 있음 | 나옴 | tracepoint부터 로그 파일까지는 정상. 그 앞(펌웨어, 인터럽트, Event Log 읽기)을 봄 |
| 있음 | 안 나옴 | tracepoint 뒤가 막힘. 셋째와 넷째를 봄 |
| 비어 있음 | 안 나옴 | **판단할 수 없음.** 목록이 비면 trace에 남길 것도 없음 |

`trigger_poison_list` 파일이 없으면 디바이스가 이 목록을 지원하지 않는 것입니다.

### 시험용 디바이스에서만 넣어 봅니다

> ⚠️ 여기부터는 데이터를 망가뜨립니다. poison을 넣은 주소는 읽을 수 없게 되고, 지우면 64 B가 0으로 바뀝니다. 쓰고 있는 메모리나 실제 서버에서 하지 않습니다. 아래는 region에 묶이지 않은 QEMU 디바이스에서 했습니다.

```bash
echo 0x2000 > /sys/kernel/debug/cxl/mem0/inject_poison
echo 0x1000 > /sys/kernel/debug/cxl/mem0/clear_poison
```

앞의 출력에서 `0x2000`은 이 debugfs로, `0x1000`은 QMP의 `cxl-inject-poison`으로 넣은 것입니다. 둘 다 사람이 넣었는데 `source`가 다릅니다. debugfs는 드라이버가 디바이스에 주입 명령을 보내므로 `Injected`이고, QMP는 QEMU가 목록에 [직접 `Internal`로 적습니다](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L1529). 시험 스크립트가 `Injected`만 거르면 QMP로 넣은 것을 놓칩니다.

`clear_poison`에 `0x1000`을 쓰자 그 항목만 목록에서 사라졌습니다. 고쳐진 것이 아니라 그 자리가 0으로 바뀐 것입니다([CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance#목록에서-지우는-것은-복구가-아닙니다)). ndctl 문서 기준으로 84판부터는 `cxl inject-media-poison`과 `cxl clear-media-poison` 명령이 있습니다.

v6.12의 ABI 문서는 `clear_poison`의 경로를 `/sys/kernel/debug/memX/`로 적지만, 드라이버는 `inject_poison`과 같은 `/sys/kernel/debug/cxl/memX/`에 만듭니다.

## 항목이 없는 것과 값이 0인 것

디바이스의 건강 상태는 `cxl list -H`로 봅니다. 그런데 QEMU 11.1.3의 디바이스에서는 `health` 항목이 통째로 없고 오류 메시지도 없습니다. 상태를 묻는 mailbox 명령(`0x4200`)을 만들지 않았기 때문입니다. 감시 스크립트가 `health`의 값만 찾는다면 이 디바이스를 "이상 없음"으로 적을 수 있습니다. **항목이 없으면 "모름"으로 적습니다.** 거절된 명령까지 보이는 출력은 [Memory Diagnostics Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

## 링크에서 난 오류는 다른 길로 옵니다

QMP로 `cxl-inject-correctable-error`와 `cxl-inject-uncorrectable-errors`를 넣었을 때는 둘 다 성공(`{"return": {}}`)을 돌려줬지만, trace에도 dmesg에도 아무것도 없었습니다. 같은 때 넣은 메모리 오류는 trace에 남았으니 위의 길이 막힌 것은 아닙니다.

이 오류들은 Event Log가 아니라 PCIe의 AER(Advanced Error Reporting)로 오기 때문입니다. 같은 계열의 커널을 쓴 [CXL Ch 11의 실험](/blog/embedded/hardware/cxl/chapter11-linux-driver#ras와-재시도-aer에서-cxlmem-재시작까지)에서는 디바이스의 상태 비트가 켜졌는데도 AER의 internal error가 가려져(mask) 있어 신호가 나가지 않았고, mask를 풀자 로그가 나왔습니다. 이 장의 게스트에서는 mask를 읽어 두지 않았지만 증상은 같습니다. 실제 서버에서는 `lspci -vv`의 정정하지 못한 오류는 `UESta`와 `UEMsk`를, 정정된 오류는 `CESta`와 `CEMsk`를 나란히 봅니다. 상태는 `+`인데 mask도 `+`이면 난 오류가 보고되지 않은 것입니다.

## bpftrace로 세어 보기

`cxl monitor`를 믿을 수 없을 때는 tracepoint에 직접 붙어 횟수만 셉니다. root로 실행하고 40초 안에 재현합니다.

```c
// cxl-serial.bt: count CXL trace events per device serial
tracepoint:cxl:cxl_aer_uncorrectable_error { @ue[args.serial] = count(); }
tracepoint:cxl:cxl_aer_correctable_error   { @ce[args.serial] = count(); }
tracepoint:cxl:cxl_general_media           { @gm[args.serial] = count(); }
interval:s:40 { exit(); }
```

메모리 오류 하나와 correctable error 하나를 넣은 결과입니다.

```text
Attaching 4 probes...

@gm[5]: 1
```

serial 5의 메모리 오류는 셌고, 앞 절에서 본 대로 `@ce`는 비었습니다. bpftrace는 tracepoint에 스스로 붙으므로, 여기서 세어졌다는 것은 **디바이스에서 tracepoint까지** 왔다는 뜻뿐입니다. 그런데도 `cxl monitor`에 없다면 그 뒤인 셋째나 넷째를 봅니다. 키를 `memdev` 이름으로 하지 않은 데는 이유가 있습니다. bpftrace 0.23.2에서 `@gm[str(args.memdev)]`의 키는 빈 문자열이 됐고, `str()` 없이 쓰면 `-68170803908192` 같은 숫자가 나왔습니다. 디바이스가 여럿이면 `cxl list`의 `serial`과 맞춰 봅니다.

## 자주 만나는 함정

앞의 두 줄은 증상이 겹칩니다. 화면에는 나오는데 파일만 비었다면 둘째 줄입니다.

| 증상 | 원인과 가르는 방법 |
|------|------|
| `cxl monitor`에 아무것도 안 나옴 | 네 곳 모두 같은 증상을 냄. 부팅 로그의 `_OSC`부터 차례로 확인 |
| `cxl monitor > 파일`이 빔 | 이벤트가 표준 오류로 나옴. `--log=`를 씀 |
| 데몬 로그에 `tracefs_instance_file_open() err: -1` | `trace_pipe`를 못 엶. 이미 도는 `cxl monitor`가 있는지 확인 |
| 재부팅했더니 기록이 없음 | 드라이버가 붙으면서 읽고 지움. 부팅 초기의 trace가 필요 |
| `cxl list -H`에 `health`가 없음 | 디바이스가 지원하지 않음. 정상이라는 뜻이 아님 |
| `trigger_poison_list`가 없음 | 디바이스가 Poison List를 지원하지 않음 |
| 링크 오류를 넣었는데 조용함 | AER의 mask를 확인. Event Log의 길과 다름 |
| bpftrace에서 `memdev` 키가 비거나 숫자 | 0.23.2에서 문자열을 꺼내지 못함. `serial`을 씀 |

## 정리

- 기록은 Event Log, 드라이버, tracepoint, `cxl monitor`를 차례로 지나고, 어디서 끊겨도 증상은 "로그가 비었다" 하나입니다.
- 펌웨어가 맡은 서버에서는 드라이버가 말없이 물러납니다. `_OSC` 줄을 가장 먼저 봅니다.
- 드라이버는 듣는 사람이 없어도 기록을 읽고 지웁니다. 문제가 나기 전에 `cxl monitor`를 켜 둡니다.
- Poison List는 시키면 읽히므로, 항목이 하나라도 있으면 tracepoint부터 로그 파일까지를 시험할 수 있습니다. 그 앞의 Event Log 읽기는 시험하지 못합니다.
- 빈 로그를 보고할 때는 "오류 없음"이 아니라 어디까지 확인했는지를 함께 적습니다.

## 다음 장 예고

Embedded Debugging 시리즈에서 CXL을 다루는 장은 여기까지입니다. 드라이버가 디바이스를 붙이다 멈추면 [Kernel Debugging Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)로 이어서 봅니다.

## 전체 코드

둘째 인자는 시험할 때 쓰는 모형 디렉터리입니다. 실제 시스템에서는 생략합니다.

```python title="cxl_event_path.py"
#!/usr/bin/env python3
# cxl_event_path.py - find where CXL event records stop. Reads only, changes nothing.
# usage: cxl_event_path.py DMESG_FILE [ROOT]
import re
import sys
from pathlib import Path

boot = Path(sys.argv[1]).read_text()
root = Path(sys.argv[2] if len(sys.argv) > 2 else "/")
trace = root / "sys/kernel/tracing"
RECORDS = ["cxl_general_media", "cxl_dram", "cxl_memory_module", "cxl_generic_event"]

def report(state, gate, why):
    print(f"{state:7} {gate:9} {why}")

def read(path):
    try:
        return path.read_text().strip()
    except OSError as error:
        return f"cannot read ({error.strerror})"

# 1. who handles CXL errors: the _OSC result of each host bridge
owner = {}
for bridge, text in re.findall(r"acpi (ACPI0016:\w+): _OSC: (.*)", boot):
    owner[bridge] = (owner.get(bridge, False) or
                     "OS now controls [CXLMemErrorReporting]" in text)
if not owner:
    report("UNKNOWN", "owner", "no _OSC result in this log: use the log from boot")
for bridge, by_os in sorted(owner.items()):
    report("ok" if by_os else "STOP", "owner",
           f"{bridge}: " + ("OS" if by_os else "not given to the OS, look at firmware logs"))

# 2-3. did the driver set up events, and did the device ever signal
if "FW still in control of Event Logs" in boot:
    report("STOP", "driver", "firmware kept the interrupt policy: the probe failed")
devices = sorted((root / "sys/bus/cxl/devices").glob("mem*"))
if not devices:
    report("STOP", "driver", "no memdev: check the link and registration first")
irqs = read(root / "proc/interrupts").splitlines()
cpus = len(irqs[0].split()) if irqs and "CPU" in irqs[0] else 0    # columns with counts
if devices and not cpus:
    report("UNKNOWN", "signal", f"/proc/interrupts: {irqs[0] if irqs else 'empty'}")
for mem in devices:
    host = mem.resolve().parent.name           # .../0000:0d:00.0/mem0
    if re.search(re.escape(host) + r": No interrupt support", boot):
        report("STOP", "driver", f"{mem.name}: no interrupt, event handling is off")
        continue
    if not cpus:
        continue
    rows = [r.split() for r in irqs if re.search(re.escape(host) + r"\b", r)]
    count = sum(int(w) for row in rows for w in row[1:1 + cpus] if w.isdigit())
    if not rows:
        report("STOP", "signal", f"{mem.name}: no interrupt line for {host}")
    elif count == 0:
        report("CHECK", "signal", f"{mem.name}: 0 interrupts, normal if no error since boot")
    else:
        report("ok", "signal", f"{mem.name}: {count} interrupts (may include mailbox)")

# 4. is anyone recording when the driver passes the records on
def recording(place):
    """True: the buffer keeps every Event Log record. None: cannot tell."""
    values = [read(place / "tracing_on")]
    values += [read(place / f"events/cxl/{name}/enable") for name in RECORDS]
    if any("cannot read" in value for value in values):
        return None
    return values[0] == "1" and all(value.startswith("1") for value in values[1:])

def monitors():
    """Process ids of running `cxl monitor` commands."""
    for path in root.glob("proc/[0-9]*/cmdline"):
        words = read(path).split("\0")
        if Path(words[0]).name == "cxl" and "monitor" in words[1:2]:
            yield path.parent.name

places = {"top": trace, **{p.name: p for p in sorted(trace.glob("instances/*"))}}
states = {name: recording(place) for name, place in places.items()}
on = [name for name, state in states.items() if state]
running = sorted(monitors())
if None in states.values():
    bad = [name for name, state in states.items() if state is None]
    report("UNKNOWN", "recorder", "cannot read the trace settings of: " + ", ".join(bad))
if on:
    report("ok", "recorder", "records are kept in the buffer of: " + ", ".join(on))
elif None not in states.values():
    report("STOP", "recorder", "no buffer keeps cxl events: records are read, cleared and lost")
if running:
    percent = read(trace / "instances/cxl_monitor/buffer_percent")
    report("ok", "reader", f"cxl monitor runs (pid {', '.join(running)}), "
           f"buffer_percent={percent}: few records may wait")
elif on:
    report("CHECK", "reader", "no cxl monitor process: read the trace file of that buffer")
```

## 관련 항목

- [CXL 4.0 Internals Ch 15: RAS·Performance·Compliance](/blog/embedded/hardware/cxl/chapter15-ras-performance) — 받은 기록 가운데 무엇이 급한지 가르는 방법
- [Memory Diagnostics Ch 6: CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — region을 만든 게스트에서 같은 오류에 CPU 주소까지 붙는 모습
- [Postmortem Debugging Ch 5: CXL 디바이스 Core Dump 분석](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem) — 디바이스가 빠진 뒤 커널에 남는 것

## 공식 자료

- Linux v6.12 [`drivers/cxl/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c), [`core/mbox.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c), [`drivers/acpi/pci_root.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/pci_root.c), [`kernel/trace/trace.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace.c)
- Linux ABI 문서 [`sysfs-bus-cxl`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl), [`debugfs-cxl`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/debugfs-cxl) — `trigger_poison_list`, `inject_poison`, `clear_poison`
- ndctl v81 [`cxl/monitor.c`](https://github.com/pmem/ndctl/blob/v81/cxl/monitor.c), [`cxl-list` 문서](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt)
- QEMU v11.1.3 [`qapi/cxl.json`](https://github.com/qemu/qemu/blob/v11.1.3/qapi/cxl.json), [`cxl-mailbox-utils.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/cxl/cxl-mailbox-utils.c)
