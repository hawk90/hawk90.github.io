---
title: "BSP Stability Testing — Stress·Soak·Power Cycle 시나리오"
slug: "embedded/bsp/chapter19-stability-testing"
date: 2026-05-18T09:19:00
description: "48시간 시험을 통과한 보드로 무엇을 말할 수 있는지 따집니다. 결함 일곱 가지를 일부러 심어 시험이 찾아내는지 확인하고, 고장을 못 볼 시험을 무효로 가려내고, 고장 0회가 보증하는 범위를 계산합니다."
series: "BSP Development"
seriesOrder: 19
tags: [embedded, bsp, stability, stress, soak, testing]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"시험을 통과했다는 말은 그 시험이 고장을 찾을 수 있을 때만 뜻이 있습니다."** 고장을 일부러 심어 시험부터 시험하고, 통과한 시간으로 말할 수 있는 만큼만 말합니다.

## 어떤 상황에서 쓰나

MyBoard의 출하 후보 이미지를 보드 한 대에 올려 48시간 돌렸습니다. 부하 도구는 모두 오류 없이 끝났고 화면에는 `PASS`가 찍혔습니다. 이렇게 오래 부하를 주며 지켜보는 시험을 soak라고 합니다. 이제 회의에서 두 가지를 묻습니다.

1. **그 시험은 고장이 있었다면 찾아냈을까?**
2. **48시간을 통과했으니 고객에게 무엇을 약속할 수 있나?**

첫 질문의 답을 모르면 둘째 질문은 의미가 없습니다. 연기를 피워 본 적 없는 화재경보기가 48시간 조용했다고 해서 불이 나지 않았다고 말할 수는 없습니다. 그래서 이 글은 보드에 결함을 하나씩 심고, 시험이 그것을 찾는지부터 봅니다.

| 이름 | 심은 결함 | 현장에서 나타나는 모습 |
|---|---|---|
| `race` | 드라이버가 잠금(lock) 없이 카운터를 올림 | 가끔 기록이 몇 개 모자람 |
| `leak` | 드라이버가 이벤트 128개마다 256바이트를 돌려주지 않음 | 며칠 뒤 메모리 부족으로 멈춤 |
| `warn` | 5,000번째 이벤트에서 커널 경고를 한 번 냄 | 겉으로는 정상, 로그에만 흔적 |
| `hang` | 5,000번째 이벤트에서 CPU 하나가 30초 동안 멈춤 | 화면이 가끔 굳음 |
| `disk` | 디스크 쓰기 1,000번에 한 번꼴로 한 바이트를 바꾸고 성공으로 보고 | 설정이나 사진이 깨져 있음 |
| `cell` | 메모리의 한 비트가 1을 유지하지 못함 | 매번 다른 프로그램이 죽음 |
| `save` | 디스크에 닿기 전에 "저장했다"고 알림 | 정전 뒤 마지막 설정이 사라짐 |

앞의 여섯은 계속 돌리는 시험에서, 마지막 `save`는 전원을 끊는 시험에서 다룹니다.

보드는 QEMU의 `virt`(4코어, 메모리 512 MB)이고, PC 역할은 arm64 Debian 13(커널 6.12.122, QEMU 10.0.13)이 맡습니다. PC는 보드를 `board.sh`로만 다룹니다. `up`은 켜기, `run`은 ssh로 명령 실행, `cut`은 전원 차단입니다. 실물 보드로 옮길 때 무엇을 바꾸는지는 [따로](#실물-보드로-옮길-때) 적었습니다. 준비 명령과 전체 파일은 [글 끝](#전체-코드로-재현하기)에 있습니다. 여기 나오는 처리량과 시간은 PC에서 흉내 낸 보드의 값입니다. PC가 다른 일을 하면 느려지기도 하므로 실물의 기준으로 쓸 수 없습니다.

## 흔한 시험은 모두 통과시킨다

많이 쓰는 방법은 부하 도구를 차례로 돌리고 종료 코드(exit code)를 보는 것입니다. 이 글의 `naive.sh`가 그렇게 합니다.

```bash title="naive.sh"
#!/bin/bash
# usage: naive.sh SECONDS    run the usual tools and trust their exit codes
cd "$(dirname "$0")"
./board.sh run "cd /tmp; set -e
stress-ng --cpu 4 --timeout $1
stressapptest -s $1 -M 64
fio --name=t --filename=/dev/mapper/spare --size=8M --bs=4k --direct=1 --rw=randrw --time_based --runtime=$1
evt 4 20000" > naive.log 2>&1 && echo "PASS" || echo "FAIL"
```

`/dev/mapper/spare`는 시험에 쓰려고 붙인 빈 디스크입니다. `evt 4 20000`은 MyBoard의 이벤트 드라이버를 부르는 프로그램입니다. 프로세스 네 개가 이벤트를 20,000개씩 보냅니다. 앞의 여섯 결함을 하나씩 심은 보드에서 도구마다 15초씩 돌리면 결과는 이렇습니다.

```text
$ ./selftest.sh 60 | grep naive
== none: naive.sh PASS
== race: naive.sh PASS
== leak: naive.sh PASS
== warn: naive.sh PASS
== hang: naive.sh PASS
== disk: naive.sh PASS
== cell: naive.sh PASS
```

`none`은 결함이 없는 보드입니다. 좋은 보드와 나쁜 보드 여섯 대가 모두 `PASS`입니다. 나중에 여러 번 더 돌렸을 때도 `cell`을 한 번 찾은 것 말고는 같았습니다. CPU가 30초 동안 멈춘 보드도, 쓴 데이터가 바뀐 보드도 통과했습니다. 시간을 48시간으로 늘려도 종료 코드가 보는 범위는 넓어지지 않습니다.

도구가 틀린 답을 한 것은 아닙니다. 도구마다 보는 것이 정해져 있고, 종료 코드는 그 안에서만 답합니다.

| 도구 | 부하를 주는 곳 | 스스로 확인하는 것 | 말해 주지 않는 것 |
|---|---|---|---|
| `stress-ng --cpu` | CPU | 부하 프로세스가 끝까지 돌았는지. `--verify`를 주면 계산 결과도 | 커널 경고, 다른 드라이버의 오류 |
| `stressapptest` | 메모리와 버스 | 받은 메모리에 쓴 값이 그대로인지 | 받지 못한 메모리, ECC(Error-Correcting Code)가 고친 오류 |
| `memtester` | 메모리 | 받아서 잠근 메모리의 패턴 | 커널과 DMA가 쓰는 메모리 |
| `fio` | 저장 장치 | 읽기와 쓰기가 오류를 돌려주는지 | `--verify`가 없으면 데이터가 맞는지 |
| `iperf3` | 네트워크 | 연결이 끝까지 갔는지 | UDP에서 잃은 패킷. 숫자로만 보여 줌 |

`stressapptest`의 마지막 줄은 `PASS - please verify no corrected errors`입니다. ECC 메모리는 틀린 비트를 고치고 계속 돌아가므로, 고친 횟수는 따로 확인하라는 뜻입니다. `stress-ng --vm-bytes 50%`가 전체가 아니라 그 순간 남아 있는 메모리의 절반만 쓴다는 점은 [Ch 5](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test)에서 확인했습니다.

> ⚠️ 위의 `fio`는 `/dev/mapper/spare`의 내용을 지웁니다. 실물 보드에서는 비어 있는 파티션이나 `/data/fio-test.dat` 같은 새 파일을 `--filename`에 줍니다. 쓰고 있는 파티션의 이름을 넣으면 파일시스템이 사라집니다.

## 판정은 보드 밖에서 한다

시험을 고치기 전에 자리를 정합니다. 보드가 멈추면 보드 안의 감시 프로그램도 함께 멈추고, 재부팅하면 그동안의 기록이 사라집니다. 그래서 부하는 보드에서 돌리고 판정은 PC에서 합니다. `soak.py`가 이 일을 맡고, 결과를 세 가지로 나눕니다.

![고장의 흔적이 하나라도 있으면 실패, 고장은 못 봤지만 시작 전이나 시험 중의 확인이 어긋났으면 무효, 확인이 모두 맞고 흔적도 없으면 통과로 가는 판정 순서](/images/blog/bsp/diagrams/ch19-verdict.svg)

그림은 확인하는 차례이고, 판정은 실패부터 정합니다. 셋째 상자는 보드를 묻습니다. 고장을 하나라도 봤다면 다른 확인이 어긋났더라도 실패입니다. 위의 두 상자는 보드가 아니라 **시험**을 묻습니다. 고장을 보지 못했는데 여기서 어긋났다면, 고장이 있었어도 몰랐을 시험이므로 통과가 아니라 무효입니다.

### 무엇을 보고 고장이라고 하나

확인하는 것은 여덟 가지입니다.

| 확인 | 어디서 읽나 | 잡으려는 것 |
|---|---|---|
| 부하 도구의 종료 코드 | ssh | 도구가 스스로 찾은 오류 |
| 보낸 것과 도착한 것의 수 | 드라이버의 카운터 | 조용히 사라진 데이터 |
| 커널 로그의 오류 | `/dev/kmsg` | 경고, 멈춤, I/O 오류, 메모리 부족 |
| 커널 오염 표시(taint) | `/proc/sys/kernel/tainted` | 로그가 지워져도 남는 경고의 흔적 |
| 부팅 ID | `/proc/sys/kernel/random/boot_id` | 몰래 일어난 재부팅 |
| 회수할 수 없는 slab 메모리 | `/proc/meminfo`의 `SUnreclaim` | 드라이버가 `kmalloc()`으로 받은 메모리의 누수 |
| 표본 사이의 간격 | 1초마다 보내는 `/proc/uptime` | 보드 전체가 멈춘 시간 |
| 메모리 오류 카운터 | EDAC의 `ce_count`, `ue_count` | ECC가 고친 오류와 못 고친 오류 |

커널은 경고를 내거나 믿을 수 없는 모듈을 올리면 `tainted`에 비트를 켜고, 재부팅할 때까지 끄지 않습니다. `boot_id`는 부팅할 때마다 새로 만드는 번호입니다. [Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog#watchdog--자기-reset-메커니즘)의 watchdog을 켜 두면 멈춘 보드가 스스로 재부팅하는데, 이 번호를 비교하지 않으면 고장이 정상으로 돌아온 보드에 가려집니다.

EDAC(Error Detection and Correction)은 메모리 컨트롤러가 센 오류를 `/sys/devices/system/edac/mc/mc0/ce_count` 같은 파일로 보여 주는 커널 기능입니다. 이 QEMU 보드에는 없어서 결과에 `not measured`라고 남습니다. 보지 못한 항목을 0으로 적으면 통과로 읽히므로 따로 적습니다.

로그에서 찾는 문자열은 실제로 커널이 내는 모양에 맞춰야 합니다. 앞으로 볼 `hang`은 `rcu_sched self-detected stall on CPU`를 남깁니다. CPU 하나가 커널 안에서 너무 오래 붙잡혀 있다는 경고입니다. 같은 문제를 다른 CPU가 알아채면 `rcu_sched detected stalls on CPUs/tasks`가 되고, `detected expedited stalls`로 단어가 하나 더 끼기도 합니다. 뒤의 문장만 찾는 감시기는 앞의 것을 놓치므로 `detected (expedited )?stall`로 찾습니다. 맨 앞의 이름도 커널 설정에 따라 달라집니다. arm64의 `defconfig`처럼 선점을 켠 커널은 `rcu_preempt`라고 적습니다. 저장 장치의 오류도 `I/O error`만이 아니라 `critical medium error`로 나올 때가 있습니다. PCIe 오류는 `PCIe Bus Error: severity=...`로 나오고 `Error`의 첫 글자가 대문자라, 대소문자를 가리는 `grep error`로는 잡히지 않습니다.

### 부하를 섞고, 순서를 남긴다

부하 도구를 하나씩 돌리면 드라이버가 바쁠 때 디스크도 바쁜 순간이 오지 않습니다. `soak.py`는 네 부하를 동시에 돌리되, 한 번 도는 길이와 쉬는 시간을 무작위로 바꿉니다. 무작위를 만든 `seed`는 결과에 남기고, `--seed`로 다시 줄 수 있습니다. 같은 값을 주면 길이와 간격이 같아집니다. 다만 CPU들이 부딪치는 순간까지 같아지지는 않습니다.

부하의 정의는 명령과 "일을 했다는 증거"의 쌍입니다.

```python
    "disk": ("kb() { xargs < /sys/block/vdc/stat | awk '{print int($7 / 2)}'; }; a=$(kb); "
             "fio --name=soak --filename=/dev/mapper/spare --size=8M --rw=randwrite --bs=4k "
             "--direct=1 --ioengine=psync --verify=crc32c 2>&1 || exit; "
             "echo the disk took $(($(kb) - a)) KB", r"disk took 8192 KB"),
```

`--verify=crc32c`는 블록마다 체크섬을 넣어 쓰고, 다 쓴 뒤 읽어서 맞춰 봅니다. 마지막 줄은 `fio`의 말을 믿지 않고 디스크의 쓰기 카운터가 8 MB만큼 늘었는지 확인합니다. 왜 필요한지는 [다음 절](#시험을-속여-본다)에서 봅니다.

### 같은 보드를 다시 판정한다

정상 보드와 결함 보드 여섯 대를 60초씩 돌립니다. 이 글에서 실제로 돌린 것은 이런 짧은 시험이고, 48시간 시험은 돌리지 않았습니다. 여기서 확인하는 것은 시험이 고장을 알아보는지이고, 보드가 오래 버티는지는 실물에서 긴 시험으로 확인합니다. `selftest.sh`가 보드를 켜고, 두 시험을 돌리고, 끄는 일을 반복합니다.

| 보드 | `naive.sh` | `soak.py` | `soak.py`가 댄 근거 |
|---|---|---|---|
| 정상 | PASS | PASS | |
| `race` | PASS | **FAIL** | `sent 80000 counted 79958` |
| `leak` | PASS | **FAIL** | `kernel memory grows by 1799 KB per minute` |
| `warn` | PASS | **FAIL** | `new kernel taint 512`와 `WARNING: CPU: 1 PID: 287 at ...` |
| `hang` | PASS | **FAIL** | `rcu: INFO: rcu_sched self-detected stall on CPU` |
| `disk` | PASS | **FAIL** | `crc32c: verify failed at file /dev/mapper/spare offset 1200128` |
| `cell` | PASS | PASS | |

여섯 결함 가운데 다섯을 60초 시험으로 찾았습니다. 하나는 놓쳤습니다. `cell`은 이 실행을 포함해 아홉 번 시험했는데 한 번만 `FAIL`이었습니다. 결함마다 시험이 갖춰야 할 조건이 다르기 때문입니다.

**`race`는 부하의 모양이 찾습니다.** 같은 드라이버에 이벤트를 보내는 방법만 바꿨습니다. `taskset -c 0`은 프로세스를 모두 CPU 0에 묶는 명령입니다.

| 보낸 방법 | 보낸 이벤트 | 잃은 이벤트 | 걸린 시간 |
|---|---|---|---|
| `evt 1 2000000`, 프로세스 하나 | 2,000,000 | 0 | 46초 |
| `taskset -c 0 evt 4 500000`, 네 프로세스가 CPU 하나에 | 2,000,000 | 0 | 46초 |
| `evt 4 20000`, 네 프로세스가 CPU 네 개에. 10번 실행 | 80,000씩 | 259~365 | 1초 안팎 |

두 CPU가 같은 값을 읽고 각자 1을 더해 쓰면 하나가 사라집니다. 부딪칠 상대가 없는 부하는 25배를 보내고도 찾지 못했습니다. 오래 돌리는 것보다 동시에 부르는 것이 먼저입니다. `evt`의 `write()`는 모두 성공했으므로, 보낸 수와 드라이버가 센 수를 비교해야 보입니다.

**`leak`은 기울기가 찾습니다.** 60초 동안에는 메모리가 넉넉하므로 아무 도구도 실패하지 않습니다. 대신 `SUnreclaim`이 늘어나는 속도를 잽니다. 부하를 시작하면 캐시가 차면서 원래 메모리가 늘어나므로, 앞의 3분의 1은 버리고 나머지에 직선을 맞춥니다. 정상 보드에서 여러 번 잰 값은 1분에 −296 KB부터 303 KB까지 흔들렸습니다. 그래서 한계를 그 세 배가 넘는 1,000 KB로 잡았습니다. 이 값은 보드마다 정상일 때를 재서 정합니다. `leak`의 기울기는 부하가 빠를수록 커지므로, 부하를 바꾸면 다시 잽니다.

**1,000 KB는 60초 시험에만 맞는 한계입니다.** 1분에 100 KB씩 새면 512 MB가 사흘 반이면 바닥나지만, 48시간 시험은 이 한계로 통과합니다. 긴 시험의 한계는 제품에서 거꾸로 계산합니다. 남는 메모리가 300 MB이고 30일 동안 재부팅 없이 돌아야 한다면 300 × 1,024 ÷ (30 × 1,440), 곧 1분에 약 7 KB입니다. 정상 보드를 같은 길이로 돌려 흔들림이 이 값보다 작은지 확인하고 `--leak 7`로 줍니다. 드라이버가 `vmalloc()`이나 `alloc_pages()`로 받은 메모리와 프로그램의 누수는 `SUnreclaim`에 나타나지 않으므로, 긴 시험에서는 `MemAvailable`의 기울기도 함께 봅니다.

기울기는 언제 고장 날지도 알려 줍니다. `leak` 보드에 `evt 4 20000`을 계속 보냈습니다. 끝을 빨리 보려고 남은 메모리의 대부분을 임시 파일로 채워 두었습니다. 부팅 뒤 878초에 쓸 수 있는 메모리(`MemAvailable`)는 23,700 KB였고 1초에 126 KB씩 줄고 있었습니다. 나누면 188초 뒤, 곧 1,066초에 바닥납니다. 실제로 커널은 1,067초에 프로그램을 강제로 끝내기 시작했습니다.

```text
[ 1066.939384] evt invoked oom-killer: gfp_mask=0x40cc0(GFP_KERNEL|__GFP_COMP), order=0, oom_score_adj=0
[ 1066.958745] Out of memory: Killed process 242 (dropbear) ...
```

메모리를 먹은 것은 드라이버인데 죽은 것은 ssh 서버입니다. 죽은 프로그램의 이름만 보고는 원인을 찾을 수 없습니다.

**`warn`과 `hang`은 로그가 찾습니다.** 두 경우 모두 부하는 끝까지 성공했습니다. CPU가 넷이라 하나가 30초 멈춰도 나머지 셋이 일을 이어 갔습니다. 흔적은 커널이 남긴 로그와 오염 표시뿐입니다. `hang`은 RCU 경고만 남길 때도 있고, soft lockup까지 잡혀 오염 표시(16384)가 켜질 때도 있습니다. 두 경고는 멈춘 지 20초 남짓 지나야 나옵니다. 그래서 `soak.py`는 부하가 끝난 뒤에도 30초를 더 듣습니다. 잠든 채 깨어나지 않는 작업의 경고(`blocked for more than 120 seconds`)는 기본값이 120초라, 60초 시험으로는 볼 수 없습니다.

**`disk`는 다시 읽어 맞춰야 보입니다.** 가짜 디스크는 데이터를 바꾸고도 성공이라고 답합니다. `naive.sh`의 `fio`도 같은 디스크에 썼지만, 읽은 값이 쓴 값과 같은지 묻지 않았습니다.

**`cell`은 시험한 범위가 문제입니다.** `cells.sh`는 약한 셀의 자리를 32 MB씩 옮기며 `stressapptest`를 3초씩 돌립니다. 셀은 프로그램이 받은 페이지에서만 동작하게 만들었습니다. 시험할 용량을 바꿔 512 MB 가운데 16곳에서 확인했습니다.

| 명령 | 시험한 용량 | 찾은 자리 |
|---|---|---|
| `./cells.sh 64` | 64 MB | 16곳 중 2곳 |
| `./cells.sh 256` | 256 MB | 16곳 중 8곳 |
| `./cells.sh 384` | 384 MB | 16곳 중 10곳 |

찾지 못한 자리에도 약한 셀은 그대로 있었습니다. 어느 자리가 걸리는지는 커널이 그 순간 어떤 메모리를 내주었는지에 따라 달라지고, 다시 돌리면 한두 곳이 바뀝니다. `soak.py`는 `stressapptest`에 64 MB, `stress-ng`에 32 MB만 주므로 대부분 놓칩니다.

이 결함에는 시간보다 용량이 필요합니다. 메모리만 시험하는 단계를 따로 두어 되도록 큰 용량을 주고, Linux가 뜨기 전에 [Ch 5](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test)의 `mtest`로 나머지 자리를 봅니다. 그전까지 `soak.py`의 통과에는 "메모리 전체를 보지는 않았다"는 단서가 붙습니다. 결함을 심어 보지 않았다면 몰랐을 단서입니다.

## 시험을 속여 본다

지금까지는 보드에 고장을 심었습니다. 이제 시험에 고장을 심습니다. 시험 자체가 고장 났을 때 `PASS`가 나오면 안 됩니다. `attack.sh`는 40초짜리 시험을 일곱 가지 방법으로 망가뜨립니다.

| 시험을 망가뜨린 방법 | `soak.py`의 판정 | 근거 |
|---|---|---|
| 시험 전에 이미 고장이 나 있음 | INVALID | `the kernel was already tainted (12800)` |
| 시험 전에 CPU 하나가 멈춘 적이 있음 | INVALID | `the log already had an error: watchdog: BUG: soft lockup ...` |
| `fio`를 실행할 수 없음 | INVALID | `disk did not start: ... Permission denied` |
| 디스크 대신 RAM을 시험함 | INVALID | `disk did no work: the disk took 0 KB` |
| 커널 로그를 읽던 프로그램이 죽음 | INVALID | `the log reader died before the end` |
| 표본을 보내던 프로그램이 죽음 | INVALID | `the sampler died before the end` |
| 시험 도중 보드가 재부팅함 | FAIL | `the board rebooted` |

표에 없는 것도 하나 확인했습니다. `--out /dev/full`을 주어 결과 파일을 쓸 수 없게 하면 역시 `INVALID`입니다. 기록이 남지 않은 통과는 나중에 아무도 확인할 수 없습니다.

눈여겨볼 것은 셋입니다.

**디스크 시험이 RAM을 시험했습니다.** `/dev/mapper/spare`가 없으면 `fio`는 그 이름의 파일을 새로 만듭니다. 기본값이 그렇습니다. `/dev`는 메모리 위의 파일시스템이므로 쓰기도 검증도 빠르게 성공하고, 종료 코드는 0입니다. 디스크 이름을 한 글자 틀린 스크립트가 48시간 동안 RAM만 시험하는 셈입니다. 도구가 아니라 **시험 대상의 카운터**로 확인해야 드러납니다.

**고장이 시험보다 먼저 났습니다.** 커널의 `WARN_ONCE()`는 부팅한 뒤 한 번만 로그를 남깁니다. 시험 전에 이미 났다면 시험하는 동안의 로그는 깨끗합니다. 그래서 시작할 때 `tainted`를 읽고, 깨끗하지 않으면 재부팅부터 합니다. RCU 경고나 I/O 오류는 `tainted`를 켜지 않으므로, 부팅한 뒤 쌓인 로그도 같은 규칙으로 훑습니다. 이 글의 드라이버는 서명 없는 외부 모듈이라 그 두 비트는 항상 켜져 있으므로 빼고 봅니다.

**로그를 읽던 프로그램이 죽었습니다.** 오류 로그가 없는 것과 로그를 읽지 못한 것은 결과가 똑같이 "0줄"입니다. `soak.py`는 시작과 끝에 `soak: end 5f3a...` 같은 표식을 커널 로그에 직접 쓰고, 그 줄이 PC까지 도착하는지 봅니다. 도착하지 않으면 무효입니다.

셸 파이프로 만든 감시기에서도 같은 일이 생깁니다. `dmesg -w | grep 'WARNING:' | while read ...`에서 `grep`은 출력이 파이프면 몇 KB를 모았다가 내보냅니다. 경고가 한 줄뿐이면 `grep`의 버퍼에 남은 채 시험이 끝납니다. 이런 스크립트를 쓴다면 `grep --line-buffered`를 주고, 표식으로 확인합니다.

## 전원을 끊는다

`save` 결함은 아무리 오래 돌려도 나오지 않습니다. 저장한 값은 메모리에 있고, 전원이 있는 한 읽으면 늘 맞기 때문입니다. 전원을 끊어야만 드러납니다.

보드의 `save`는 1씩 커지는 수를 1초에 다섯 번쯤 저장하고, 저장할 때마다 `saved 57`처럼 알립니다. `save sync`는 고친 버전입니다.

```bash title="board/save"
#!/bin/sh
# usage: save [sync]    save a rising number in /data/count, about five times a second
set -e                                    # a failed write or sync must not be reported as saved
cd /data
n=$(cat count 2> /dev/null || echo 0)
while :; do
    n=$((n + 1))
    echo "$n" > count.new
    [ "$1" = sync ] && sync count.new     # contents reach the disk
    mv count.new count
    [ "$1" = sync ] && sync .             # so does the new name
    echo "saved $n"
    sleep 0.2
done
```

판정의 핵심은 **약속을 보드 밖에 적어 두는 것**입니다. `powercut.py`는 PC에 도착한 마지막 `saved N`을 기억하고 전원을 끊습니다. 다시 켠 보드의 값이 N보다 작으면 보드가 지키지 못한 약속입니다. 부팅 ID도 비교합니다. 릴레이가 붙어 버려 전원이 실제로는 끊기지 않았다면, 값이 모두 맞아도 통과가 아니라 무효입니다. 부팅이 되는지만 보는 시험은 이 고장을 놓칩니다.

```text
$ ./powercut.py 5 --seed 1
cut   1: promised 9, found 0, LOST 9
cut   2: promised 27, found 23, LOST 4
cut   3: promised 48, found 44, LOST 4
cut   4: promised 55, found 44, LOST 11
cut   5: promised 63, found 44, LOST 19
FAIL  5 of 5 cuts lost data (seed 1)
```

다섯 번 모두 잃었습니다. 첫 줄에서는 9번 저장했다고 알렸는데 파일이 아예 없었습니다. 숫자는 끊는 순간에 따라 달라집니다. 같은 보드를 다른 방법으로도 시험했습니다.

| 시험 | 결과 |
|---|---|
| `./powercut.py 5` | 5번 중 5번 잃음 |
| `./powercut.py 5 --orderly`, 끊지 않고 정상 종료 | 5번 모두 통과 |
| `./powercut.py 30 --sync`, 고친 프로그램 | 30번 모두 통과 |

새 파일을 쓰고 이름을 바꾸는 방식이라 파일이 깨지지는 않습니다. ext4가 이 방식을 알아보고, 이름을 바꾸는 기록보다 내용을 먼저 디스크에 보내기 때문입니다(`auto_da_alloc`). 하지만 그 기록 자체는 기본 5초마다 한 번 디스크로 갑니다. 그사이에 전원이 나가면 옛 파일이 남습니다. `sync`는 파일 내용과 디렉터리를 바로 내보내고 끝날 때까지 기다립니다. C로 쓴다면 파일과 디렉터리에 각각 `fsync()`를 부르고 반환값을 확인하는 것과 같습니다. 스크립트에서는 `set -e`가 반환값을 확인합니다. 이 줄이 없으면 디스크가 가득 차 쓰기가 실패해도 "저장했다"고 알립니다.

정상 종료를 되풀이하는 시험은 이 결함을 끝까지 찾지 못합니다. 종료하면서 파일시스템을 언마운트할 때 남은 내용이 모두 써지기 때문입니다. "재부팅 1,000회 통과"는 전원 차단에 대해 아무 말도 하지 않습니다.

### 실물 보드의 전원을 끊을 때

QEMU를 강제로 끄면 보드의 메모리는 사라지지만, 보드가 가상 디스크에 넘긴 데이터는 PC에 남습니다. 실물의 SD 카드나 eMMC는 받은 데이터를 자기 안의 휘발성 캐시에 두기도 하고, 커널이 캐시를 비우라고 보내는 명령(flush)이 끝나야 안전합니다. 플래시에 쓰는 도중에 전원이 끊기는 일도 이 실험에는 없습니다. 그래서 `save sync`가 여기서 통과한 것은 프로그램과 파일시스템까지의 증거이고, 저장 장치는 실물로 확인해야 합니다.

방법은 같습니다. `board.sh`의 `cut`과 `up`을 원격 전원 스위치나 릴레이의 끄기, 켜기 명령으로 바꿉니다. 순서와 주의할 점은 다음과 같습니다.

1. 시험용 보드와 버려도 되는 저장 장치를 씁니다.
2. 끊는 시점은 무작위로 바꿉니다. `powercut.py`는 저장을 시작하고 2~7초 사이에만 끊습니다. 부팅 도중에 끊는 시험은 `up`이 끝나기를 기다리지 않고 `cut`을 부르는 반복문으로 따로 더합니다.
3. 켤 때마다 시리얼 로그에서 `EXT4-fs (vdb): recovery complete` 같은 복구 기록을 남기고, 약속한 값과 비교합니다.

> ⚠️ 전원 차단 반복은 저장 장치를 망가뜨릴 수 있는 시험입니다. 고객 데이터가 있는 보드나 하나뿐인 보드로 하지 않습니다. 시험에 쓴 보드는 출하하지 않습니다.

## 통과가 뜻하는 것

이제 이 시험이 무엇을 찾고 무엇을 놓치는지 압니다. 남은 질문은 둘째입니다. 48시간 동안 고장이 0회였다면 무엇을 말할 수 있을까요?

### 결함이 있어도 통과한다

드물게 나는 결함은 시험하는 동안 나지 않을 수도 있습니다. 평균 M시간마다 한 번, 매 순간 같은 확률로 나는 고장이 있다면 T시간 시험을 조용히 지나갈 확률은 이렇습니다.

$$
P(\text{고장 0회}) = e^{-T/M}
$$

식을 믿기 전에 확인합니다. 드라이버에 `rare`라는 결함을 심으면 이벤트를 받을 때마다 3,000분의 1의 확률로 오류를 냅니다. 이벤트 3,000개를 보내는 것이 "M만큼 시험하기"입니다. 길이마다 1,000번씩 두 번 이상 시험하고, 통과한 비율을 합쳐서 냈습니다.

![시험 길이를 결함의 평균 간격으로 나눈 값에 따른 통과 비율. 계산한 곡선 위에 실행해서 얻은 점 네 개가 놓여 있고, 길이가 세 배일 때 4.6퍼센트가 통과한다](/images/blog/bsp/diagrams/ch19-pass-probability.svg)

곡선은 식이고 점은 실행 결과입니다. 결함의 평균 간격만큼 시험하면 결함이 있는 드라이버가 열 번 중 네 번 가까이 통과합니다. 세 배를 돌려야 통과할 확률이 5% 근처로 내려갑니다. 이 길이는 1,000번씩 여섯 번 되풀이했는데 통과가 30번에서 61번까지 흔들렸고, 모두 합치면 6,000번 중 273번(4.6%)입니다. 계산한 값은 5.0%입니다.

### 고장 0회의 한계

이 관계를 거꾸로 씁니다. T시간 동안 고장이 없었다면, M이 T/3보다 짧은 보드가 이렇게 조용할 확률은 5%가 되지 않습니다. 그래서 95% 신뢰 수준으로 M의 아래쪽 한계를 말할 수 있습니다. 평균 고장 간격 M을 흔히 MTBF(Mean Time Between Failures)라고 부릅니다.

$$
\text{MTBF} > \frac{T}{-\ln 0.05} \approx \frac{T}{3}
$$

T는 보드 수와 시간을 곱한 값입니다. NIST의 신뢰성 안내서가 고장이 0회일 때 쓰는 식과 같습니다. `bound.py`에 자기 숫자를 넣으면 계산해 줍니다.

```text
$ python3 bound.py hours 1 48
48 board-hours, 0 failures: with 95 % confidence MTBF > 16.0 hours
$ python3 bound.py hours 10 48
480 board-hours, 0 failures: with 95 % confidence MTBF > 160.2 hours
$ python3 bound.py hours 10 48 1
480 board-hours, 1 failures: with 95 % confidence MTBF > 101.2 hours
$ python3 bound.py plan 8760 30
26243 board-hours without a failure: 30 boards for 875 hours
```

한 대로 48시간을 통과했을 때 95% 신뢰 수준으로 말할 수 있는 것은 "평균 고장 간격이 16시간보다 길다"가 전부입니다. 고장이 한 번 있었다면 같은 480시간으로도 160시간이 101시간으로 줄어듭니다. 보드 1,000대를 하루 종일 켜 두는 고객에게는 하루 1,500번까지의 고장과도 모순되지 않는 결과입니다. 실제로 그만큼 고장 난다는 뜻은 아닙니다. 이 시험만으로는 아니라고 말할 수 없다는 뜻입니다.

반대로 "한 대가 평균 1년에 한 번보다 드물게 고장 난다"고 말하려면 1년인 8,760시간의 약 세 배, 26,243시간이 필요합니다. 한 대로는 3년이고, 30대로는 36일 반입니다. 시험 시간은 이렇게 약속하려는 값에서 거꾸로 정합니다.

전원 차단은 시간이 아니라 횟수로 셉니다.

```text
$ python3 bound.py cuts 30
with 95 % confidence fewer than 9.5 % of the cuts lose data
$ python3 bound.py cuts 59
with 95 % confidence fewer than 5.0 % of the cuts lose data
$ python3 bound.py cuts 299
with 95 % confidence fewer than 1.0 % of the cuts lose data
```

앞에서 `save sync`는 30번을 통과했습니다. 95% 신뢰 수준으로, 데이터를 잃는 차단이 9.5%보다 적다는 데까지만 말할 수 있습니다. 1% 아래라고 말하려면 299번을 끊어야 합니다.

### 숫자가 맞으려면

이 계산은 네 가지를 가정합니다. 하나라도 틀리면 숫자는 뜻을 잃습니다.

| 가정 | 깨지는 예 | 할 일 |
|---|---|---|
| 고장이 매 순간 같은 확률로 난다 | `leak`. 메모리가 바닥나는 순간까지 고장은 0회 | 시간에 따라 변하는 양을 따로 잰다. 일부 보드는 끝까지 오래 돌린다 |
| 시험의 부하가 현장과 같다 | `race`를 프로세스 하나로 시험 | 현장의 사용 방식으로 부하를 만든다 |
| 고장이 나면 알아챈다 | `naive.sh`와 `disk` | 결함을 심어 확인한다 |
| 시험한 보드와 이미지가 출하품과 같다 | 시험 뒤에 고친 이미지를 출하 | 이미지의 해시를 결과에 남긴다 |

첫째 가정 때문에 30대 × 48시간은 한 대 × 1,440시간과 같지 않습니다. 메모리가 100시간 만에 바닥나는 누수는 보드를 몇 대로 늘려도 48시간 안에는 고장을 내지 않습니다.

둘째는 숫자로 보입니다. `race`를 심은 드라이버에 프로세스 하나로 이벤트 200만 개를 보냈을 때 잃은 것은 0개였습니다. 식에 넣으면 "이벤트 약 67만 개에 한 번보다 드물다"가 나옵니다. 네 프로세스로 보내면 220~310개에 하나꼴로 잃습니다. 계산이 틀린 것이 아니라, 계산한 조건이 현장의 조건이 아니었습니다.

고장을 찾아 고쳤다면 시간은 0부터 다시 셉니다. 앞의 시간은 고치기 전 이미지의 기록입니다.

### 시험 계획으로 옮기기

"한 대가 평균 1년에 한 번보다 드물게 고장 나고, 전원을 끊었을 때 데이터를 잃는 일이 1%보다 적다"고 약속하려면 계획은 이렇게 됩니다.

| 정할 것 | 값 | 어디서 나왔나 |
|---|---|---|
| 시험 시간 | 30대 × 875시간, 고장 0회 | `bound.py plan 8760 30` |
| 전원 차단 | 모두 299번, 유실 0회 | `bound.py cuts 299` |
| 누수의 한계 | 남는 메모리 ÷ 재부팅 없이 돌아야 할 시간 | 제품의 요구 |
| 시작하는 조건 | `selftest.sh`가 0으로 끝남 | 시험이 고장을 볼 수 있음 |
| 멈추는 조건 | `FAIL` 하나. 로그를 모으고 원인을 찾음 | 고치면 0부터 다시 셈 |
| 다시 하는 조건 | `INVALID`. 그 시간은 세지 않음 | 고장이 나도 몰랐을 시간 |

`soak.py`는 부하 하나가 실패해도 나머지를 끝까지 돌리고, 커널 로그는 끝난 뒤에 봅니다. 그래서 875시간을 한 번에 돌리지 말고 하루씩 나눠 돌리고 날마다 결과를 봅니다. 사이에 재부팅하지 않아야 천천히 쌓이는 고장을 지우지 않습니다. 고장을 고치지 않고 같은 이미지로 계속하기로 했다면 시간을 늘려야 합니다. 고장이 1회면 같은 약속에 41,557시간이 필요합니다.

## 온도와 EMC

온도와 전자파는 QEMU로 흉내 낼 수 없어서 이 글에서는 실행하지 않았습니다. 조건은 제품에 적용되는 규격에서 가져옵니다. 여기서는 공개된 규격 두 개로, 그 조건이 지금까지 만든 판정과 어떻게 이어지는지만 봅니다.

**온도 사이클(thermal cycling)** 은 뜨거운 상태와 차가운 상태를 오가며 시험합니다. 온도가 바뀌는 동안 재료가 늘고 줄며 힘을 받아, 가만히 두면 보이지 않는 약한 곳이 드러납니다. NASA 고다드 우주센터의 GSFC-STD-7000B는 위성에 실을 장비를 진공 챔버에서 이렇게 시험합니다. 표의 위 세 줄은 장비 하나하나(unit)를 시험할 때의 값입니다. 아래 두 줄은 발사 전까지 채울 값이고, 마지막 350시간은 완성된 탑재체로 채웁니다.

| 항목 | GSFC-STD-7000B의 값 |
|---|---|
| 온도 범위 | 허용 비행 온도(AFT, Allowable Flight Temperature)보다 위아래로 10 °C씩 넓게 |
| 머무는 시간 | 온도가 안정된 뒤 4시간. 예정한 시험이 더 오래 걸리면 늘림 |
| 바뀌는 속도 | 1분에 1.0 °C 이하(권장) |
| 반복 | 발사 전까지 모두 12번 이상 |
| 고장 없이 돌린 시간 | 마지막 350시간. 뜨거운 쪽과 차가운 쪽에서 100시간씩, 진공에서 200시간 이상 포함 |

MyBoard에 이 숫자를 그대로 쓰라는 뜻이 아닙니다. 온도 범위는 부품 데이터시트의 동작 온도 안에서 정합니다. 볼 것은 구조입니다. 온도 조건과 함께 **고장 없이 돌린 시간**을 요구하고, 시험 도중이나 뒤에 하드웨어를 크게 바꾸면 앞의 증명은 무효라고 적습니다. 온도 챔버에서도 판정은 `soak.py`가 그대로 합니다. 온도 센서가 있는 보드라면 결과의 `max_temp_mC`에 칩의 가장 높았던 온도가 남습니다. 이 값에는 칩이 스스로 낸 열이 들어 있고, 가장 낮았던 온도는 남지 않습니다. 챔버가 목표 온도에 도달했는지는 보드에 붙인 온도계와 챔버의 기록으로 확인합니다. 보드가 식히는 속도를 낮추는 동작은 [Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에서 다뤘습니다.

**EMC(Electromagnetic Compatibility, 전자파 적합성)** 시험에는 보드가 내는 전자파를 재는 것과, 밖에서 오는 방해를 견디는지 보는 것이 있습니다. BSP 담당자가 준비할 것은 둘째의 판정입니다. 무선 장비에 쓰는 ETSI EN 301 489-1 V2.2.3은 견딤 시험의 합격 기준을 이렇게 적습니다.

표에는 보드 안에서 볼 수 있는 항목만 옮겼습니다. 계속되는 전자파의 기준에는 의도하지 않은 전파를 내보내지 않아야 한다는 항목이 더 있고, 이것은 시험소의 장비로 봅니다. 건물 밖 선로에 연결하는 포트의 서지(surge, 순간적인 과전압)와 전원의 순간 정전에는 따로 정한 기준이 있습니다.

| 방해의 종류 | 합격 기준 | `soak.py`와 `powercut.py`에서 볼 것 |
|---|---|---|
| 계속되는 전자파 | 시험하는 동안 의도대로 동작하고, 상태와 중요한 저장 데이터가 바뀌지 않음 | 종료 코드, 데이터의 수, 체크섬, 부팅 ID |
| 정전기처럼 순간적인 충격 | 동작 모드가 바뀌거나 중요한 저장 데이터를 잃지 않고, 끝난 뒤 의도대로 동작 | 부팅 ID, 저장한 값, 이어진 부하의 결과 |

시험소에서 화면만 보고 있으면 드라이버가 조용히 잃은 데이터나 잠깐 사이에 끝난 재부팅을 놓칩니다. 부하와 판정을 노트북에 준비해 가면 합격 기준을 기록으로 남길 수 있습니다. 케이블로 연결하는 시리얼과 네트워크도 시험 대상의 일부가 되므로, 어떤 연결로 관찰할지는 시험소와 미리 정합니다.

## 보드에 맞춰 더할 것

### 실물 보드로 옮길 때

`board.sh`의 `up`, `run`, `cut`, `down`을 먼저 바꿉니다. 그다음 `soak.py`의 `LOADS`에서 이 보드의 장치 이름이 적힌 두 줄을 고칩니다.

- `disk`의 `/dev/mapper/spare`와 `/sys/block/vdc/stat`을 시험용 저장 장치의 이름으로 바꿉니다. ⚠️ 이 부하는 그 장치에 바로 씁니다. 파일시스템이 있는 장치를 적으면 내용이 지워집니다. `fio`가 마운트된 장치를 알아보고 멈추기도 하지만 `/etc/mtab`에 같은 이름이 있을 때만 그렇고, 이 글의 보드에서는 막지 못했습니다.
- `evt`는 결함을 심으려고 만든 드라이버라 출하 이미지에 없습니다. 제품의 드라이버에 일을 시키고, 보낸 수와 도착한 수를 비교하는 명령으로 바꿉니다.

`stress-ng`, `stressapptest`, `fio`도 보드에 있어야 합니다. `disk`는 한 번에 8 MB를 씁니다. 1분에 아홉 번이면 48시간에 약 200 GB이므로, eMMC나 SD 카드라면 수명을 얼마나 쓰는지 먼저 계산합니다.

### 네트워크

네트워크가 있는 보드라면 `LOADS`에 `iperf3`를 더합니다. PC에서 `iperf3 -s`를 띄우고 보드에서 다음을 돌립니다. `-c`는 서버 주소, `-t`는 초, `-b`는 보낼 속도, `-u`는 UDP입니다.

```bash
iperf3 -c 192.168.0.10 -t 3600 -b 1G --json > iperf-tcp.json
iperf3 -c 192.168.0.10 -t 600 -b 100M -u
```

종료 코드만 보면 여기서도 속습니다. PC의 루프백 장치에 `tc`로 패킷 손실 5%를 넣고 UDP로 5초 돌린 결과입니다.

```text
[ ID] Interval           Transfer     Bitrate         Jitter    Lost/Total Datagrams
[  5]   0.00-5.00   sec  59.6 MBytes   100 Mbits/sec  0.000 ms  0/1908 (0%)  sender
[  5]   0.00-5.00   sec  56.5 MBytes  94.7 Mbits/sec  0.010 ms  100/1908 (5.2%)  receiver

iperf Done.
exit 0
```

100개를 잃고도 0으로 끝났습니다. `receiver` 줄의 `Lost/Total`을 읽어 한계와 비교해야 합니다.

### 저장 장치

`soak.py`의 `disk`는 데이터가 맞는지만 봅니다. 저장 장치가 느려지는지는 아래 job 파일을 긴 시험의 앞과 뒤에 한 번씩 돌려 비교합니다. `lat` 줄의 `max`는 가장 오래 걸린 요청 하나의 시간입니다. 평균은 그대로인데 이 값만 크게 늘어날 수 있으므로 함께 적습니다. `stonewall`은 앞의 job이 끝난 뒤에 시작하라는 뜻입니다. 없으면 읽기와 쓰기가 동시에 돌아 수치가 섞입니다.

```ini title="random-rw.fio"
[global]
ioengine=libaio
direct=1
runtime=60
time_based
filename=/data/fio-test.dat
size=100M
bs=4k
iodepth=16

[randread]
rw=randread

[randwrite]
stonewall
rw=randwrite
```

### 메모리

[Ch 5](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test)에서 메모리 시험은 용량, 시간, 온도, 속도를 함께 적으라고 했습니다. 시간과 최고 온도는 `soak.json`에 남습니다. 용량은 `LOADS`의 `-M 64`로 정하고, 속도는 부트로더의 로그에서 옮겨 적습니다. 시험할 용량은 제품 프로그램이 쓸 몫을 남기고 가장 크게 잡습니다.

한 가지 패턴을 오래 돌리는 것보다 여러 패턴을 보고 싶을 때는 `memtester`를 씁니다. 받은 메모리를 잠그고 항목을 차례로 확인합니다. 이 글의 보드에서 64 MB 한 바퀴는 이렇게 나왔습니다. 항목마다 나오는 진행 표시는 지웠습니다.

```text
got  64MB (67108864 bytes), trying mlock ...locked.
Loop 1/1:
  Stuck Address       : ok
  Random Value        : ok
  Compare XOR         : ok
  Compare SUB         : ok
  Compare MUL         : ok
  Compare DIV         : ok
  Compare OR          : ok
  Compare AND         : ok
  Sequential Increment: ok
  Solid Bits          : ok
  Block Sequential    : ok
  Checkerboard        : ok
  Bit Spread          : ok
  Bit Flip            : ok
  Walking Ones        : ok
  Walking Zeroes      : ok
  8-bit Writes        : ok
  16-bit Writes       : ok

Done.
real	4m49.235s
```

한 바퀴에 약 5분이 걸렸습니다. QEMU가 CPU를 흉내 내느라 느린 값이므로, 실물 보드에서는 `time memtester 64M 1`로 직접 재고 바퀴 수를 정합니다. `soak.py`에 넣는다면 `board()`의 제한 시간 120초도 함께 늘립니다.

### 멈춘 순간의 기록

시험이 고장을 찾아도 원인이 남지 않으면 고칠 수 없습니다. 시리얼 콘솔은 처음부터 끝까지 PC에 저장합니다. 커널이 패닉(panic)으로 죽으면 ssh는 끊기고, 재부팅 뒤에도 남는 저장소([pstore](https://www.kernel.org/doc/html/v6.12/admin-guide/ramoops.html))를 설정하지 않았다면 마지막 말은 시리얼에만 남습니다. 이 글의 `board.sh`는 `console.log`에 모읍니다. 패닉 뒤에 멈춰 있지 않도록 커널 명령줄에 `panic=5`를 주어 5초 뒤 재부팅하게 했습니다.

메모리 전체가 필요하면 kdump를 씁니다. 커널 명령줄의 `crashkernel=`로 메모리를 떼어 두고, `kexec -p`로 그 자리에 두 번째 커널을 올려 둡니다. 패닉이 나면 두 번째 커널이 죽은 커널의 메모리를 `/proc/vmcore`로 읽어 저장합니다. 커널에는 `CONFIG_KEXEC`, `CONFIG_CRASH_DUMP`, `CONFIG_PROC_VMCORE`가 켜져 있어야 하며, Debian 13의 커널에는 모두 켜져 있습니다. 이 덤프를 열려면 같은 빌드의 `vmlinux`가 필요하므로 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에서 만든 것을 버리지 말고 이미지와 함께 보관합니다. 설정과 분석은 [커널 디버깅 Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn#kdump-셋업)에 있습니다. 그 글의 게스트에서는 kdump가 "저장했다"고 적고 0바이트 파일을 남겼습니다. 여기서도 원칙은 같습니다. 긴 시험을 시작하기 전에 일부러 패닉을 내고 덤프가 열리는지 봅니다.

```bash
echo c > /proc/sysrq-trigger    # crash the kernel on purpose
```

> ⚠️ 이 명령은 커널을 바로 죽입니다. 저장하지 않은 데이터는 사라집니다. 시험용 보드에서만 실행합니다.

## 회귀 감시 자동화

같은 시험을 릴리스마다 돌리면 새로 생긴 고장을 찾을 수 있습니다. CI에서는 짧은 시험부터 긴 시험으로 단계를 나눕니다. 아래는 GitLab CI 설정의 뼈대이고, 실제 파이프라인에서는 실행하지 않았습니다. `flash_target`은 보드에 이미지를 쓰는 명령으로 바꿉니다.

```yaml
stages: [build, smoke, selftest, soak]

default:
  tags: [board-lab]              # the machine that has the board
  artifacts:
    when: always                 # keep the evidence of failures too
    paths: ["*.json", console.log]

smoke:
  stage: smoke
  resource_group: myboard-1      # one job at a time on this board
  script:
    - flash_target "$BUILD_IMG"
    - ./soak.py 60 --image "$BUILD_IMG"

selftest:                        # can the test still see a failure?
  stage: selftest
  resource_group: myboard-1
  script:
    - ./selftest.sh 60

soak:
  stage: soak
  resource_group: myboard-1
  rules:
    - if: $CI_COMMIT_TAG         # release candidates only
  timeout: 60 hours              # one night or one weekend per job; must be longer than SOAK_SECONDS and the cuts
  script:
    - flash_target "$BUILD_IMG"
    - ./soak.py "$SOAK_SECONDS" --leak "$LEAK_KB_PER_MIN" --image "$BUILD_IMG"
    - ./powercut.py "$POWER_CUTS" --sync
```

- `selftest`를 긴 시험 앞에 둡니다. 보드의 설정이나 도구의 버전이 바뀌어 시험이 고장을 못 보게 되었다면, 며칠을 쓰기 전에 알아야 합니다. 시험용 결함이 든 드라이버는 출하 이미지에 넣지 않습니다.
- `selftest.sh`는 정상 보드가 통과하고 결함 다섯 개가 실패해야 0으로 끝납니다. `cell`은 놓칠 수 있다고 아는 결함이라 결과만 남깁니다. 실물 보드에서는 `board.sh`의 `up`이 이름을 받아 시험용 드라이버를 올리게 고칩니다.
- `soak.py`는 실패면 1, 무효면 2로 끝나고 CI는 둘 다 실패로 봅니다. 무효를 "다시 돌리면 되겠지"로 넘기지 않으려면 결과 파일의 `void`에 적힌 이유부터 고칩니다.
- `powercut.py`는 꺼진 보드에서 시작한다고 봅니다. 이 글의 `up`은 보드가 이미 켜져 있으면 실패하므로, 실물용 `up`은 켜져 있는 보드도 받아 주게 씁니다.
- `SOAK_SECONDS`와 `POWER_CUTS`는 `bound.py`로 정합니다. 약속하려는 값에 필요한 시간을 보드 수로 나눈 것입니다.
- 결과에는 시험한 이미지의 SHA-256이 남습니다. [Ch 20](/blog/embedded/bsp/chapter20-production)에서 서명할 이미지의 해시와 비교하면, 시험한 것과 출하하는 것이 같은지 확인할 수 있습니다.

결과 파일은 이렇게 생겼습니다.

```json
{
 "verdict": "PASS",
 "fail": [],
 "void": [],
 "seconds": 60,
 "seed": 79408,
 "rounds": {
  "cpu": 6,
  "mem": 4,
  "disk": 9,
  "evt": 13
 },
 "kernel": "6.12.122+deb13-arm64",
 "leak_kb_per_min": 173,
 "max_silence_s": 2.3,
 "max_temp_mC": "not measured",
 "edac": "not measured",
 "images": {
  "rootfs.img": "72196b8ec0580ccfba6d36edc7c0162e971c154e056cb0b56ef6dd7a41cec52e"
 }
}
```

`--image`는 PC에 있는 파일의 해시를 계산합니다. 이 글의 보드는 그 파일로 바로 부팅하므로 둘이 같습니다. 실물 보드는 이미지를 쓰는 단계에서 다른 파일을 썼을 수 있으므로, 쓴 뒤 다시 읽어 비교하는 [Ch 20](/blog/embedded/bsp/chapter20-production#라인에서-보드마다-기록한다)의 방법을 함께 씁니다.

## 자주 하는 실수

- **부하 도구의 점수로 새 빌드와 옛 빌드를 비교합니다.** `stress-ng`의 `bogo ops`는 부하가 몇 바퀴 돌았는지 센 값이고, 설명서는 성능 비교용으로 만든 것이 아니라고 적습니다. `fio`의 IOPS와 지연 시간은 같은 보드, 같은 조건일 때만 비교합니다. 시험 전과 뒤에 같은 작업을 돌려 최대 지연(`max`)이 늘었는지 보는 데는 쓸모가 있습니다.
- **정상 보드에서 통과하는 것만 보고 시험을 믿습니다.** 아무것도 확인하지 않는 시험도 정상 보드를 통과시킵니다. 결함을 심은 보드에서 실패하는지 봅니다.
- **시간만 늘립니다.** `race`는 부하의 모양을 바꾸기 전까지 나오지 않았고, `save`는 전원을 끊기 전까지 나오지 않았습니다.
- **`memtester`나 `stressapptest`의 통과를 메모리 전체의 합격으로 읽습니다.** 두 도구는 받은 메모리만 봅니다. 부트로더에서 하는 시험과 여러 번의 재부팅을 섞어 범위를 넓히고, ECC가 있으면 `ce_count`를 함께 기록합니다.
- **watchdog이 재부팅한 것을 모릅니다.** watchdog을 끄고 시험하면 멈춘 보드가 사람이 볼 때까지 멈춰 있으므로 켜 두는 것이 맞습니다. 다만 부팅 ID를 비교하지 않으면 열 번 되살아난 보드가 48시간을 버틴 보드로 보입니다.
- **고친 뒤에 남은 시간만 채웁니다.** 고친 이미지는 새 이미지입니다. 처음부터 다시 셉니다.

## 전체 코드로 재현하기

arm64 Debian 13 가상 머신에 빈 디스크 3 GB, 메모리 2 GB, CPU 4개가 있으면 됩니다. 커널 모듈을 만들고 root로 파일시스템을 묶으므로 지워도 되는 가상 머신을 쓰고, 모든 명령은 root로 실행합니다. 아래 명령이 내려받는 양은 92 MB이고, `mkboard.sh`가 보드에 넣을 Debian 패키지를 더 내려받습니다.

```bash
apt-get install --no-install-recommends qemu-system-arm mmdebstrap gcc libc6-dev make \
  linux-headers-$(uname -r) openssh-client kmod e2fsprogs python3
```

`linux-headers-...` 패키지를 찾을 수 없다고 나오면 돌고 있는 커널이 저장소의 것보다 오래된 것입니다. `apt-get install linux-image-arm64`로 커널을 올리고 재부팅한 뒤 다시 실행합니다.

작업 폴더를 만들고 아래 펼침 상자의 파일을 제목에 적힌 경로로 저장합니다. 본문의 `naive.sh`와 `board/save`도 함께 저장합니다.

```bash
mkdir -p ~/lab/board ~/lab/driver
cd ~/lab
```

실행 권한을 주고 보드를 만든 다음, 60초 시험을 한 번 돌려 봅니다.

```bash
chmod +x *.sh *.py
./mkboard.sh
./board.sh up
./soak.py 60 --image rootfs.img
./board.sh cut
```

본문의 실험은 하나씩 따로 돌립니다. 모두 보드를 스스로 켜고 끕니다.

```bash
./selftest.sh 60            # plant six defects, ask both tests: about 25 minutes
./attack.sh                 # sabotage the test: about 12 minutes
./cells.sh 256              # move the weak memory cell, test 256 MB
./powercut.py 5 --seed 1
./powercut.py 5 --orderly --seed 1
./powercut.py 30 --sync --seed 1
python3 bound.py hours 1 48
```

부하의 모양과 통과 비율을 잰 명령은 이렇습니다. `shape.sh`와 `rare.sh`도 아래에 있습니다.

```bash
./shape.sh
./rare.sh 3000              # 1,000 tests of 3,000 events each
```

<details>
<summary>mkboard.sh — 보드의 이미지를 만드는 스크립트</summary>

```bash title="mkboard.sh"
#!/bin/bash
# usage: ./mkboard.sh    make the board: root file system, data disk, ssh key
set -e
cd "$(dirname "$0")"
K=$(uname -r) R=$(mktemp -d); trap 'rm -rf "$R"' EXIT
make -s -C driver; gcc -O2 -static -Wall -o driver/evt driver/evt.c
[ -s key ] || ssh-keygen -q -t ed25519 -N '' -C lab -f key
mmdebstrap --quiet --variant=essential \
    --include=busybox-static,dmsetup,dropbear-bin,fio,kmod,memtester,mount,procps,stress-ng,stressapptest trixie "$R"
rm -rf "$R"/usr/share/{doc,locale,man} "$R"/var/cache/apt "$R"/var/lib/apt/lists/*
mkdir -p "$R/data" "$R/root/.ssh" "$R/lib/modules/$K" "$R/etc/dropbear"
cp key.pub "$R/root/.ssh/authorized_keys"; chmod -R go= "$R/root"
chroot "$R" dropbearkey -t ed25519 -f /etc/dropbear/dropbear_ed25519_host_key > /dev/null 2>&1
for m in virtio_net dm-flakey; do modprobe -S "$K" --show-depends "$m"; done | awk '/^insmod/ {print $2}' |
    xargs -I{} cp --parents {} "$R"
cp "/lib/modules/$K"/modules.{order,builtin,builtin.modinfo} "$R/lib/modules/$K/"; depmod -b "$R" "$K"
cp driver/mybsp-evt.ko "$R/root/"; cp driver/evt "$R/usr/bin/"
install -m 755 board/init "$R/sbin/board-init"
install -m 755 board/save "$R/usr/bin/save"
chown -R 0:0 "$R"
truncate -s 1G rootfs.img; mke2fs -q -F -t ext4 -d "$R" rootfs.img
truncate -s 256M data.img; mke2fs -q -F -t ext4 data.img
truncate -s 128M spare.img
ls -lsh ./*.img
```

</details>

<details>
<summary>board.sh — 보드를 켜고, 명령을 보내고, 전원을 끊는 스크립트. 실물 보드로 옮길 때 가장 먼저 고칠 파일</summary>

```bash title="board.sh"
#!/bin/bash
# usage: board.sh up [BUG] | run COMMAND... | cut | down    the board, played by QEMU
cd "$(dirname "$0")"
SSH=(ssh -q -i key -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=8 root@127.0.0.1)
gone() { while kill -0 "$1" 2> /dev/null; do sleep 0.1; done; rm -f board.pid; }
case $1 in
up)
    qemu-system-aarch64 -M virt -cpu cortex-a72 -smp 4 -m 512 -display none -daemonize -pidfile board.pid \
        -kernel "/boot/vmlinuz-$(uname -r)" -initrd "/boot/initrd.img-$(uname -r)" \
        -append "console=ttyAMA0 root=/dev/vda ro init=/sbin/board-init panic=5 net.ifnames=0 bug=$2" \
        -drive file=rootfs.img,format=raw,if=none,id=a,readonly=on -device virtio-blk-pci,drive=a \
        -drive file=data.img,format=raw,if=none,id=b -device virtio-blk-pci,drive=b \
        -drive file=spare.img,format=raw,if=none,id=c -device virtio-blk-pci,drive=c \
        -netdev user,id=n,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=n,romfile= \
        -chardev file,id=console,path=console.log,append=on -serial chardev:console || exit 1
    for _ in $(seq 60); do "${SSH[@]}" true && exit 0; sleep 1; done
    echo "board.sh: no answer, see console.log" >&2; exit 1 ;;
run) shift; exec "${SSH[@]}" "$@" ;;
cut) pid=$(cat board.pid) && kill -9 "$pid" && gone "$pid" ;;
down) pid=$(cat board.pid)
    "${SSH[@]}" 'busybox killall -q save; sleep 1; umount /data; busybox poweroff -f' 2> /dev/null
    gone "$pid" ;;
esac
```

</details>

<details>
<summary>board/init — 보드의 첫 프로그램</summary>

```bash title="board/init"
#!/bin/sh
# PID 1 of the board. There is no systemd, so it boots in seconds.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root
b=/usr/bin/busybox
mount -t proc proc /proc; mount -t sysfs sysfs /sys
mkdir -p /dev/pts; mount -t devpts devpts /dev/pts
mount -t tmpfs tmpfs /tmp; mount -t tmpfs tmpfs /run
modprobe virtio_net
$b ip link set lo up; $b ip addr add 10.0.2.15/24 dev eth0; $b ip link set eth0 up
mount /dev/vdb /data
bug=$(sed -n 's/.*\bbug=\([a-z]*\).*/\1/p' /proc/cmdline)
insmod /root/mybsp-evt.ko bug="$bug"
table="linear /dev/vdc 0"
# one write in 1000 changes a byte and still reports success
[ "$bug" = disk ] && table="flakey /dev/vdc 0 0 60 2 random_write_corrupt 1000000"
modprobe dm-flakey
DM_DISABLE_UDEV=1 dmsetup create spare --table "0 262144 $table"
echo "board: ready" > /dev/kmsg
dropbear
while :; do sleep 3600; done
```

</details>

<details>
<summary>driver/Makefile — 드라이버 빌드</summary>

```makefile title="driver/Makefile"
obj-m := mybsp-evt.o
all:
	$(MAKE) -C /lib/modules/$(shell uname -r)/build M=$(CURDIR) modules
```

</details>

<details>
<summary>driver/mybsp-evt.c — 결함을 심을 수 있는 이벤트 드라이버</summary>

```c title="driver/mybsp-evt.c"
// SPDX-License-Identifier: GPL-2.0
/* Counts events: write() is one event, read() returns the total.
 * bug= plants a known defect so that a test can prove it would notice. */
#include <linux/delay.h>
#include <linux/fs.h>
#include <linux/highmem.h>
#include <linux/kthread.h>
#include <linux/miscdevice.h>
#include <linux/module.h>
#include <linux/random.h>
#include <linux/slab.h>
#include <linux/spinlock.h>

static char *bug = "";
module_param(bug, charp, 0444);
static unsigned int one_in = 3000;
module_param(one_in, uint, 0644);

static unsigned long cell = 0x58000000;
module_param(cell, ulong, 0644);

static DEFINE_SPINLOCK(evt_lock);
static unsigned long total;

static bool has(const char *name)
{
	return !strcmp(bug, name);
}

static ssize_t evt_write(struct file *f, const char __user *buf, size_t len, loff_t *pos)
{
	unsigned long n;
	void *record;

	if (has("rare") && !get_random_u32_below(one_in))
		return -EIO;
	record = kmalloc(256, GFP_KERNEL);
	if (!record)
		return -ENOMEM;

	if (!has("race"))
		spin_lock(&evt_lock);
	n = READ_ONCE(total) + 1;
	WRITE_ONCE(total, n);
	if (!has("race"))
		spin_unlock(&evt_lock);

	if (!has("leak") || n % 128)
		kfree(record);
	if (has("warn") && n == 5000)
		WARN_ONCE(1, "mybsp-evt: record %lu has no owner\n", n);
	if (has("hang") && n == 5000)
		mdelay(30000);
	return len;
}

static ssize_t evt_read(struct file *f, char __user *buf, size_t len, loff_t *pos)
{
	char text[24];
	int n = scnprintf(text, sizeof(text), "%lu\n", READ_ONCE(total));

	return simple_read_from_buffer(buf, len, pos, text, n);
}

static const struct file_operations evt_fops = {
	.owner = THIS_MODULE,
	.read = evt_read,
	.write = evt_write,
};
static struct miscdevice evt_dev = {
	.minor = MISC_DYNAMIC_MINOR,
	.name = "mybsp-evt",
	.fops = &evt_fops,
};
static struct task_struct *weak;

/* a DRAM cell that cannot keep a 1; only pages of programs are touched */
static int weak_cell(void *unused)
{
	while (!kthread_should_stop()) {
		unsigned long at = READ_ONCE(cell);
		struct page *page = pfn_to_page(PHYS_PFN(at));

		if (PageAnon(page))
			clear_bit(5, page_address(page) + offset_in_page(at));
		usleep_range(200, 400);
	}
	return 0;
}

static int __init evt_init(void)
{
	int err = misc_register(&evt_dev);

	if (!err && has("cell"))
		weak = kthread_run(weak_cell, NULL, "weak_cell");
	return err;
}
module_init(evt_init);

static void __exit evt_exit(void)
{
	if (!IS_ERR_OR_NULL(weak))
		kthread_stop(weak);
	misc_deregister(&evt_dev);
}
module_exit(evt_exit);

MODULE_DESCRIPTION("MyBoard event counter with planted defects");
MODULE_LICENSE("GPL");
```

</details>

<details>
<summary>driver/evt.c — 이벤트를 보내는 프로그램</summary>

```c title="driver/evt.c"
/* usage: evt PROCESSES EVENTS    exit 0 only when every write() was accepted */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char **argv)
{
    int procs = argc > 2 ? atoi(argv[1]) : 1, bad = 0, status;
    long events = argc > 2 ? atol(argv[2]) : 1;

    for (int i = 0; i < procs; i++) {
        if (fork() == 0) {
            int fd = open("/dev/mybsp-evt", O_WRONLY);

            if (fd < 0)
                return 1;
            for (long n = 0; n < events; n++)
                if (write(fd, "", 1) != 1)
                    return 1;
            return 0;
        }
    }
    while (wait(&status) > 0)
        bad += status != 0;
    printf("%ld\n", bad ? -1 : procs * events);
    return bad != 0;
}
```

</details>

<details>
<summary>soak.py — 부하를 주고 판정하는 시험</summary>

```python title="soak.py"
#!/usr/bin/env python3
"""usage: soak.py SECONDS [--seed N] [--image FILE]... [--out FILE]
Load the board and judge the run. Exit 0: PASS, 1: FAIL, 2: INVALID, the run proves nothing."""
import argparse, concurrent.futures, hashlib, json, os, pathlib, random, re
import subprocess, sys, threading, time, traceback

BOARD = [str(pathlib.Path(__file__).resolve().parent / "board.sh"), "run"]
BAD_LOG = re.compile(r"BUG:|WARNING:|Oops|Internal error:|Kernel panic|hard LOCKUP|detected (expedited )?stall|"
                     r"blocked for more than|Out of memory|page allocation failure|UBSAN:|nobody cared|"
                     r"(I/O|critical \w+|protection|timeout) error|EXT4-fs error|Aborting journal|"
                     r"Remounting filesystem|PCIe Bus Error|Hardware Error|EDAC MC\d+: \d+ [CU]E ", re.I)
OWN_MODULE = 1 << 12 | 1 << 13    # taint bits of our unsigned out-of-tree driver
MAX_SILENCE = 15                  # seconds between two samples
SETTLE = 30                       # keep listening after the load; an RCU stall is reported after 21 s
LOADS = {                         # command, and the output that proves it worked
    "cpu": ("cd /tmp && stress-ng --cpu 1 --vm 1 --vm-bytes 32M --verify -t {s}s 2>&1",
            r"passed: 2: cpu \(1\) vm \(1\)"),
    "mem": ("stressapptest -s {s} -M 64 -m 1 2>&1", r"Completed: [1-9][\d.]*M in"),
    "disk": ("kb() { xargs < /sys/block/vdc/stat | awk '{print int($7 / 2)}'; }; a=$(kb); "
             "fio --name=soak --filename=/dev/mapper/spare --size=8M --rw=randwrite --bs=4k "
             "--direct=1 --ioengine=psync --verify=crc32c 2>&1 || exit; "
             "echo the disk took $(($(kb) - a)) KB", r"disk took 8192 KB"),
    "evt": ("a=$(cat /dev/mybsp-evt); n=$(evt 4 20000) || exit; b=$(cat /dev/mybsp-evt); "
            "echo sent $n counted $((b - a))", r"sent \d+ counted \d+"),
}
STATE = r"""cat /proc/sys/kernel/random/boot_id /proc/sys/kernel/tainted; uname -r
cat /sys/devices/system/edac/mc/mc*/[cu]e_count 2> /dev/null | xargs echo"""
SAMPLE = r"""while :; do echo $(cut -d' ' -f1 /proc/uptime) $(sed -n 's/^SUnreclaim: *\([0-9]*\).*/\1/p' \
/proc/meminfo) $(cat /sys/class/thermal/thermal_zone*/temp 2> /dev/null); sleep 1; done"""

fail, void, rounds, log, samples = [], [], {}, [], []


def board(command, timeout=120):
    try:
        return subprocess.run([*BOARD, command], stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(command, 124, "", f"no answer in {timeout} s")


def follow(command, into):
    """Keep COMMAND running on the board and collect its lines."""
    p = subprocess.Popen([*BOARD, command], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         text=True, errors="replace")
    threading.Thread(target=lambda: into.extend((time.monotonic(), s) for s in p.stdout), daemon=True).start()
    return p


def mark(text):
    """Send a line through the kernel log and wait until it comes out at our end."""
    board(f"echo 'soak: {text}' > /dev/kmsg")
    for _ in range(100):
        if any(text in line for _, line in log):
            return True
        time.sleep(0.1)
    return False


def run_load(name, end, rng):
    command, proof = LOADS[name]
    rounds[name] = 0
    while (left := round(end - time.monotonic())) > 0:
        p = board(command.replace("{s}", str(min(rng.randint(5, 15), left))))
        lines = (p.stdout + p.stderr).strip().split("\n")
        last = lines[-1][:90]
        if p.returncode in (126, 127):
            return void.append(f"{name} did not start: {last}")
        if p.returncode:
            last = next((x for x in lines if re.search("failed|error|incident", x, re.I)), last)[:90]
            return fail.append(f"{name} ended with {p.returncode} in round {rounds[name] + 1}: {last}")
        if not re.search(proof, p.stdout):
            return void.append(f"{name} did no work: {last}")
        if name == "evt" and last.split()[1] != last.split()[3]:
            return fail.append(f"evt lost events in round {rounds[name] + 1}: {last}")
        rounds[name] += 1
        time.sleep(rng.random() * 2)


def leak_rate(points):
    """Slope of the unreclaimable slab memory after the warm-up, in KB per minute."""
    points = points[len(points) // 3:]
    mx, my = (sum(c) / len(points) for c in zip(*points))
    return 60 * sum((x - mx) * (y - my) for x, y in points) / sum((x - mx) ** 2 for x, _ in points)


def crashed(*error):
    traceback.print_exception(*error)
    print("INVALID\n  soak.py itself crashed", flush=True)
    os._exit(2)


sys.excepthook = crashed
ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument("seconds", type=int)
ap.add_argument("--seed", type=int, default=random.randrange(10**6))
ap.add_argument("--image", action="append", default=[])
ap.add_argument("--out", default="soak.json")
ap.add_argument("--leak", type=float, default=1000, help="KB per minute; right for 60 s, too loose for days")
a = ap.parse_args()

with open(a.out, "w") as out:
    out.write('{"verdict": "INVALID", "void": ["the run did not finish"]}\n')

# before: is this board able to prove anything?
before = board(STATE).stdout.split("\n")
if len(before) < 4:
    sys.exit(print("INVALID\n  the board does not answer") or 2)
if int(before[1]) & ~OWN_MODULE:
    void.append(f"the kernel was already tainted ({before[1]})")
reader, sampler = follow("cat /dev/kmsg", log), follow(SAMPLE, samples)
token = f"{random.getrandbits(32):08x}"
if not mark(f"start {token}"):
    void.append("the log reader does not see the log")
start = next((i for i, (_, line) in enumerate(log) if f"start {token}" in line), len(log))
if old := next((line for _, line in log[:start] if BAD_LOG.search(line)), None):
    void.append("the log already had an error: " + old.split(";", 1)[-1].strip()[:70])

# during: every load runs in rounds of random length, at random distances
end = time.monotonic() + a.seconds
with concurrent.futures.ThreadPoolExecutor() as pool:
    for job in [pool.submit(run_load, n, end, random.Random(f"{a.seed} {n}")) for n in LOADS]:
        job.result()    # a crash of our own code must not look like a quiet board

# after: did we watch all of it, and what happened?
done = time.monotonic()
time.sleep(SETTLE)
stopped, watched = time.monotonic(), sampler.poll() is None
if not watched:
    void.append("the sampler died before the end")
if not mark(f"end {token}"):
    void.append("the log reader died before the end")
void += [f"{n} never finished a round" for n in LOADS if not (rounds[n] or fail or void)]
after = board(STATE).stdout.split("\n")
reader.kill(), sampler.kill()
if len(after) < 4:
    fail.append("the board stopped answering")
elif after[0] != before[0]:
    fail.append("the board rebooted")
else:
    if new := int(after[1]) & ~int(before[1]):
        fail.append(f"new kernel taint {new}")
    if after[3] != before[3]:
        fail.append(f"memory error counters moved: {before[3]} -> {after[3]}")
for _, line in log[start:]:
    if BAD_LOG.search(line):
        fail.append("kernel log: " + line.split(";", 1)[-1].strip()[:70])
        break
points = [tuple(map(float, s.split()[:2])) for t, s in samples if len(s.split()) > 1 and t < done]
seen = [t for t, _ in samples] + [stopped] * watched    # our clock: the board's may stop with the board
gaps = [y - x for x, y in zip(seen, seen[1:])]
rate = None
if len(points) < 15 or points[-1][0] - points[0][0] < 0.9 * a.seconds:
    void.append(f"only {len(points)} samples")
else:
    rate = round(leak_rate(points))
    if rate > a.leak:
        fail.append(f"kernel memory grows by {rate} KB per minute")
    if max(gaps) > MAX_SILENCE:
        fail.append(f"the board was silent for {max(gaps):.0f} s")
temps = [int(t) for _, s in samples for t in s.split()[2:]]

verdict = "FAIL" if fail else "INVALID" if void else "PASS"
with open(a.out, "w") as out:     # write the record first: a PASS without a record is worth nothing
    json.dump({
        "verdict": verdict, "fail": fail, "void": void, "seconds": a.seconds, "seed": a.seed, "rounds": rounds,
        "kernel": before[2], "leak_kb_per_min": rate, "max_silence_s": round(max(gaps, default=0), 1),
        "max_temp_mC": max(temps, default="not measured"), "edac": before[3] or "not measured",
        "images": {f: hashlib.file_digest(open(f, "rb"), "sha256").hexdigest() for f in a.image},
    }, out, indent=1)
print(verdict)
for text in fail + void:
    print("  " + text)
sys.exit({"PASS": 0, "FAIL": 1, "INVALID": 2}[verdict])
```

</details>

<details>
<summary>selftest.sh — 결함을 하나씩 심고 두 시험에 묻는 스크립트</summary>

```bash title="selftest.sh"
#!/bin/bash
# usage: selftest.sh [SECONDS]    plant one defect at a time and ask both tests about it
# Exit 0 only when soak.py passes the good board and fails the bad ones.
cd "$(dirname "$0")"
wrong=0
for bug in none race leak warn hang disk cell; do
    ./board.sh up $bug || exit
    echo "== $bug: naive.sh $(./naive.sh 15)"
    ./board.sh cut; ./board.sh up $bug || exit
    ./soak.py "${1:-60}" --seed 1 --out "result-$bug.json"; got=$?
    ./board.sh cut
    case $bug in
    none) want=0 ;;
    cell) want=$got ;;     # known gap: soak.py tests too little memory to be sure
    *) want=1 ;;
    esac
    [ $got = $want ] || { echo "selftest: $bug gave $got instead of $want"; wrong=1; }
done
exit $wrong
```

</details>

<details>
<summary>attack.sh — 시험을 망가뜨려 보는 스크립트</summary>

```bash title="attack.sh"
#!/bin/bash
# usage: attack.sh    sabotage soak.py itself; none of these runs may end with PASS
cd "$(dirname "$0")"
try() {     # try NAME BUG BEFORE DURING
    ./board.sh up "$2" || exit
    [ -z "$3" ] || ./board.sh run "$3"
    (sleep 15; [ -z "$4" ] || ./board.sh run "$4" || echo "(sabotage ended with $?)") &
    echo "== $1"; ./soak.py 40 --seed 1 --out attack.json
    wait; ./board.sh cut
}
try "the defect fired before the test" warn "evt 1 6000 > /dev/null" ""
try "a stall before the test" hang "evt 1 6000 > /dev/null" ""
try "a test tool cannot run" "" "mount --bind /dev/null /usr/bin/fio" ""
try "the disk test runs in RAM" "" "rm /dev/mapper/spare" ""
try "the log reader dies" "" "" "pkill -f [/]dev/kmsg"
try "the sampler dies" "" "" "pkill -f [S]Unreclaim"
try "the board resets and comes back" "" "" "busybox reboot -f"
```

</details>

<details>
<summary>cells.sh — 약한 메모리 셀의 자리를 옮겨 보는 스크립트</summary>

```bash title="cells.sh"
#!/bin/bash
# usage: cells.sh [MB]    move one weak memory cell through RAM; does a test of MB megabytes notice it?
cd "$(dirname "$0")"
found=0
for i in $(seq 0 15); do
    at=$((0x40000000 + (32 * i + 16) * 1048576))
    ./board.sh run true 2> /dev/null || { ./board.sh cut 2> /dev/null; ./board.sh up cell || exit; }
    out=$(./board.sh run "echo $at > /sys/module/mybsp_evt/parameters/cell
        stressapptest -s 3 -M ${1:-256} -m 2" 2>&1)
    result=$(grep -o 'Status: [A-Z]*' <<< "$out" || echo 'the connection broke')
    printf '%4d MB  %s\n' $((32 * i + 16)) "$result"
    [ "$result" != 'Status: FAIL' ] || found=$((found + 1))
done
echo "a ${1:-256} MB test found the cell in $found of 16 places"
./board.sh cut
```

</details>

<details>
<summary>shape.sh — 부하의 모양을 바꿔 보는 스크립트</summary>

```bash title="shape.sh"
#!/bin/bash
# usage: shape.sh    the same racy driver under loads of different shape
cd "$(dirname "$0")"
./board.sh up race || exit
./board.sh run 'try() {
    a=$(cat /dev/mybsp-evt); s=$(date +%s); n=$("$@"); b=$(cat /dev/mybsp-evt)
    echo "$*: sent $n, lost $((n - b + a)), $(($(date +%s) - s)) s"
}
try evt 1 2000000
try taskset -c 0 evt 4 500000
for i in $(seq 10); do try evt 4 20000; done'
./board.sh cut
```

</details>

<details>
<summary>powercut.py — 전원을 끊고 약속을 확인하는 시험</summary>

```python title="powercut.py"
#!/usr/bin/env python3
"""usage: powercut.py CUTS [--sync] [--orderly] [--seed N]
Stop the board while it saves a counter. Whatever it reported as saved must be there afterwards.
Exit 0: PASS, 1: FAIL, 2: INVALID."""
import argparse, pathlib, random, subprocess, sys, time

SH = str(pathlib.Path(__file__).resolve().parent / "board.sh")
ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument("cuts", type=int)
ap.add_argument("--sync", action="store_true", help="run the fixed save program")
ap.add_argument("--orderly", action="store_true", help="shut down instead of cutting the power")
ap.add_argument("--seed", type=int, default=random.randrange(10**6))
a = ap.parse_args()
if a.cuts < 1:
    ap.error("a test without a cut proves nothing")
rng = random.Random(a.seed)


def ask(command):
    return subprocess.run([SH, "run", command], capture_output=True, text=True).stdout.strip()


def read_count():
    text = ask("cat /data/count")
    return int(text) if text.isdigit() else 0


subprocess.run([SH, "up"], check=True)
promised, bad = read_count(), 0
for i in range(1, a.cuts + 1):
    boot = ask("cat /proc/sys/kernel/random/boot_id")
    saver = subprocess.Popen([SH, "run", "save sync" if a.sync else "save"], text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    time.sleep(2 + 5 * rng.random())
    subprocess.run([SH, "down" if a.orderly else "cut"])
    # only complete lines count; they reached this PC before the power went away
    lines = [s for s in saver.communicate()[0].split("\n")[:-1] if s.startswith("saved ")]
    if not lines:
        sys.exit(print(f"INVALID  nothing was saved before cut {i}") or 2)
    promised = int(lines[-1].split()[1])
    if subprocess.run([SH, "up"]).returncode:
        sys.exit(print(f"FAIL  the board did not come back after cut {i} (seed {a.seed})") or 1)
    if ask("cat /proc/sys/kernel/random/boot_id") in ("", boot):
        sys.exit(print(f"INVALID  the board never went off at cut {i}") or 2)
    found = read_count()
    lost = max(0, promised - found)
    bad += lost > 0
    print(f"cut {i:3}: promised {promised}, found {found}" + (f", LOST {lost}" if lost else ""), flush=True)
subprocess.run([SH, "down"])
print(f"{'FAIL' if bad else 'PASS'}  {bad} of {a.cuts} cuts lost data (seed {a.seed})")
sys.exit(bad > 0)
```

</details>

<details>
<summary>rare.sh — 드문 결함이 통과하는 비율을 세는 스크립트</summary>

```bash title="rare.sh"
#!/bin/bash
# usage: rare.sh EVENTS    how many of 1000 tests pass although 1 event in 3000 fails?
cd "$(dirname "$0")"
./board.sh up rare || exit
./board.sh run "pass=0
for i in \$(seq 1000); do evt 1 $1 > /dev/null && pass=\$((pass + 1)); done
echo \"$1 events: \$pass of 1000 passed\""
./board.sh cut
```

</details>

<details>
<summary>bound.py — 통과로 말할 수 있는 범위를 계산하는 도구</summary>

```python title="bound.py"
#!/usr/bin/env python3
"""usage: bound.py hours BOARDS HOURS [FAILURES]     what a soak test allows us to say
       bound.py cuts CUTS [FAILURES]              the same for power cuts
       bound.py plan MTBF_HOURS BOARDS            how long to test for a claim"""
import math, sys

CONFIDENCE = 0.95


def solve(tail, low, high):
    """The x where the falling function TAIL reaches 1 - CONFIDENCE."""
    for _ in range(200):
        mid = (low + high) / 2
        low, high = (mid, high) if tail(mid) > 1 - CONFIDENCE else (low, mid)
    return low


def poisson(k):      # largest number of failures to expect after seeing K
    return solve(lambda m: sum(math.exp(-m) * m**i / math.factorial(i) for i in range(k + 1)), 0, 1000)


def binomial(k, n):  # largest probability per try after K failures in N tries
    return solve(lambda p: sum(math.comb(n, i) * p**i * (1 - p)**(n - i) for i in range(k + 1)), 0, 1)


what, *rest = sys.argv[1:] or ["help"]
n = [float(x) for x in rest]
if what == "hours" and len(n) in (2, 3):
    total, k = n[0] * n[1], int(n[2]) if len(n) > 2 else 0
    print(f"{total:.0f} board-hours, {k} failures: with 95 % confidence MTBF > {total / poisson(k):.1f} hours")
elif what == "cuts" and len(n) in (1, 2):
    p = binomial(int(n[1]) if len(n) > 1 else 0, int(n[0]))
    print(f"with 95 % confidence fewer than {100 * p:.1f} % of the cuts lose data")
elif what == "plan" and len(n) == 2:
    total = n[0] * poisson(0)
    print(f"{total:.0f} board-hours without a failure: {n[1]:.0f} boards for {total / n[1]:.0f} hours")
else:
    sys.exit(__doc__)
```

</details>

## 정리

- 시험의 결과는 통과, 실패, 무효 셋입니다. 고장이 있어도 몰랐을 시험을 통과에서 빼는 것이 첫 일입니다.
- 결함을 심어 보면 시험이 못 보는 곳도 알게 됩니다. 이 글의 `soak.py`는 여섯 가운데 다섯을 60초 시험으로 찾고, 메모리의 약한 셀은 대부분 놓쳤습니다.
- 도구의 종료 코드는 도구가 보는 것까지만 답합니다. 데이터의 수, 커널 로그, 오염 표시, 부팅 ID, 메모리 증가를 보드 밖에서 함께 봅니다.
- 결함마다 필요한 조건이 다릅니다. 경쟁 조건에는 부하의 모양, 누수에는 기울기, 저장에는 전원 차단이 필요하고, 시간은 그다음입니다.
- 고장 0회로 말할 수 있는 MTBF는 95% 신뢰 수준에서 시험 시간의 3분의 1입니다. 그 말도 시험의 부하와 이미지가 현장과 같을 때만 맞습니다.

## 다음 편 예고

시험을 통과한 이미지가 생겼습니다. [Ch 20: 양산 환경](/blog/embedded/bsp/chapter20-production)에서는 바로 그 이미지를 다시 만들 수 있게 빌드하고, 서명하고, 보드마다 무엇을 썼는지 기록합니다. 여기서 남긴 결과 파일의 해시는 서명하기 전에 이미지와 비교할 값입니다.

## 근거 자료

- 커널 6.12의 문서: [오염 표시](https://www.kernel.org/doc/html/v6.12/admin-guide/tainted-kernels.html), [soft lockup과 hard lockup](https://www.kernel.org/doc/html/v6.12/admin-guide/lockup-watchdogs.html), [`/dev/kmsg`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/dev-kmsg), [EDAC](https://www.kernel.org/doc/html/v6.12/admin-guide/RAS/main.html), [kdump](https://www.kernel.org/doc/html/v6.12/admin-guide/kdump/kdump.html)
- 로그 문자열: [RCU stall](https://github.com/torvalds/linux/blob/v6.12/kernel/rcu/tree_stall.h), [PCIe 오류](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aer.c), [저장 장치 오류](https://github.com/torvalds/linux/blob/v6.12/block/blk-core.c)
- 저장: ext4의 [`commit`과 `auto_da_alloc`](https://www.kernel.org/doc/html/v6.12/admin-guide/ext4.html), [저장 장치의 휘발성 캐시와 flush](https://www.kernel.org/doc/html/v6.12/block/writeback_cache_control.html), 데이터를 바꾸는 가짜 디스크 [dm-flakey](https://www.kernel.org/doc/html/v6.12/admin-guide/device-mapper/dm-flakey.html)
- 도구: [`stress-ng` 0.19.02 설명서](https://github.com/ColinIanKing/stress-ng/blob/V0.19.02/stress-ng.1), [fio 3.39 HOWTO](https://github.com/axboe/fio/blob/fio-3.39/HOWTO.rst)의 `allow_file_create`와 `verify`, [stressapptest](https://github.com/stressapptest/stressapptest), Debian 13의 `iperf3(1)`
- 통계: NIST/SEMATECH e-Handbook [8.4.5.1](https://www.itl.nist.gov/div898/handbook/apr/section4/apr451.htm)의 고장 0회 공식
- 온도와 EMC: [GSFC-STD-7000B](https://standards.nasa.gov/sites/default/files/standards/GSFC/B/0/gsfc-std-7000b_signature_cycle_04_28_2021_fixed_links.pdf) 2.3.4절과 2.6.3.2절, [ETSI EN 301 489-1 V2.2.3](https://www.etsi.org/deliver/etsi_en/301400_301499/30148901/02.02.03_60/en_30148901v020203p.pdf) 6절과 9절

## 관련 항목

- [Ch 18: OTA와 Field Recovery](/blog/embedded/bsp/chapter18-ota-recovery) — 업데이트하는 도중에 전원이 끊겼을 때 옛 버전으로 돌아오는 구조
- [Ch 14: Thermal과 Watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog) — 멈춘 보드를 재부팅시키는 watchdog과 온도 제한
- [Ch 5: DDR 파라미터](/blog/embedded/bsp/chapter05-ddr-params) — 메모리 타이밍을 정하고 부트로더와 Linux에서 메모리를 시험하기
- [커널 디버깅 Ch 7: panic과 oops](/blog/tools/debugging/kernel/chapter07-panic-oops) — 시험이 로그에서 찾아낸 경고를 한 줄씩 읽는 법
- [PCIe Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 긴 시험에서 쌓이는 AER 오류를 증상부터 추적하기
