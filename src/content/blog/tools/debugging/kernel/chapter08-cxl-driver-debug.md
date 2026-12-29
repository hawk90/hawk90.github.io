---
title: "CXL 커널 드라이버 디버깅 — ftrace·bpftrace·drgn 활용"
slug: "tools/debugging/kernel/chapter08-cxl-driver-debug"
date: 2026-06-18T09:03:00
description: "CXL 장치는 lspci에 보이는데 mem0이 생기지 않습니다. 드라이버를 다시 붙여 보고, bind의 오류 번호와 ftrace, dynamic debug, bpftrace로 probe가 포기한 함수를 찾는 순서를 정리합니다."
series: "Kernel Debugging"
seriesOrder: 8
tags: [cxl, kernel-debugging, ftrace, bpftrace, drgn, cxl-core]
draft: false
topics: ["tools", "tools/debugging"]
---

Ch 7까지는 커널 디버깅 도구를 하나씩 봤습니다. 이 장에서는 그 도구들을 드라이버 하나에 모아 씁니다. 대상은 CXL(Compute Express Link) 메모리 장치를 다루는 `cxl_pci`입니다. PCIe 슬롯에 꽂아 메모리를 늘리는 장치이고, 드라이버가 제대로 붙으면 `/sys/bus/cxl/devices/mem0`이 생깁니다.

그런데 `lspci`에는 장치가 보이는데 `mem0`이 없습니다. dmesg를 뒤져도 오류가 없습니다. **드라이버의 어느 함수가 포기했는지 어떻게 찾고, 도구 넷 가운데 무엇부터 켤까요?**

:::tldr
드라이버를 떼었다 다시 붙이면 드라이버의 초기화 함수(probe)를 원하는 때에 다시 돌릴 수 있습니다. 이때 `echo` 명령이 돌려준 오류가 첫 단서입니다. ftrace로 어디까지 갔는지, dynamic debug와 bpftrace로 왜 멈췄는지 봅니다.
:::

## 도구보다 먼저 — 다시 붙여 봅니다

부팅 때의 실패는 이미 지나갔습니다. 다행히 PCI 드라이버는 손으로 떼고 붙일 수 있습니다. 다시 붙이면 커널이 드라이버의 **probe** 함수를 부릅니다. 장치를 맡을 수 있는지 확인하고 초기화하는 함수입니다.

아래 명령은 `sudo -i`로 연 root 셸에서 실행합니다. `sudo echo ... > 파일`은 파일을 여는 쪽이 일반 사용자의 셸이라 권한 오류가 납니다. `0000:0d:00.0`은 `lspci -D`에 나온 장치 주소입니다.

```bash
D=0000:0d:00.0
echo "$D" > /sys/bus/pci/drivers/cxl_pci/unbind     # skip this line if the driver is not bound
echo "$D" > /sys/bus/pci/drivers/cxl_pci/bind
```

> ⚠️ 그 장치의 메모리를 **쓰고 있는 시스템에서는 unbind하지 않습니다.** 드라이버를 떼면 주소를 이어 주던 설정도 함께 사라질 수 있습니다. [Ch 9](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#이미-붙은-port를-떼었을-때)에서 비슷하게 port를 떼었더니, 그 메모리를 읽던 프로세스가 죽었습니다. `cxl list -R`에 region이 없는지 먼저 확인합니다.

결과는 셋 중 하나이고, 어느 쪽이냐에 따라 켤 도구가 다릅니다.

![bind의 세 가지 결말. 성공이면 mem0 다음 단계를 drgn과 Ch 9로 본다. 오류로 끝나면 ftrace, dynamic debug, bpftrace로 포기한 곳을 찾는다. 명령이 돌아오지 않으면 다른 터미널에서 trace를 읽어 무엇을 기다리는지 본다](/images/blog/debugging/kernel/diagrams/ch08-three-endings.svg)

### 셸의 오류 메시지가 첫 단서입니다

`bind`에 쓰면 커널은 probe를 그 자리에서 실행하고, probe의 오류를 [`echo`에 그대로 돌려줍니다](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L1122-L1136). 그래서 셸에 나온 문장이 곧 오류 번호입니다.

| 셸의 메시지 | 번호 | `cxl_pci`에서 나오는 경우 | dmesg |
|---|---|---|---|
| `No such device` | -19 `ENODEV` | 주소를 잘못 씀, class가 `0502`/`10`이 아님, 레지스터 위치 목록에 장치 레지스터가 없음 | 조용함 |
| `No such file or directory` | -2 `ENOENT` | 장치가 준 로그 목록에 지원 명령 목록이 없음, `mem0`의 sysfs 항목을 못 찾음 | `probe with driver cxl_pci failed with error -2` |
| `No such device or address` | -6 `ENXIO` | 레지스터 위치 목록 자체가 없음, 장치가 명령에 오류로 답함 | 조용함 |
| `No such device or address` | -6 `ENXIO` | 찾아간 곳에 상태, 메일박스, 메모리 장치 레지스터 가운데 빠진 것이 있음. 메일박스가 256바이트보다 작음 | `registers not found: ...`, `Mailbox is too small` |
| `Connection timed out` | -110 `ETIMEDOUT` | 메일박스가 준비되지 않거나 답하지 않음 | `timeout awaiting mailbox ready`, `mailbox timeout` |
| `Device or resource busy` | -16 `EBUSY` | 이미 드라이버가 붙어 있음, 메일박스가 사용 중, 펌웨어가 이벤트 기록을 쥐고 있음 | 첫 경우만 조용함 |

**dmesg가 조용한 이유**도 여기에 있습니다. probe가 실패했을 때 기록을 남기는 곳은 둘입니다. 하나는 모든 드라이버를 부르는 커널의 공통 코드입니다. 실패하면 `failed with error`를 남기지만, [`ENODEV`와 `ENXIO`는 "내 장치가 아니다"로 보고](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L581-L598) 디버그 메시지로만 적습니다. 다른 하나는 `cxl_pci` 자신인데, 위의 표처럼 직접 말하는 실패도 있고 말없이 번호만 돌려주는 실패도 있습니다. CXL 장치의 오류 응답은 대부분 `ENXIO`로 바뀌므로 가장 궁금한 실패가 조용히 지나갑니다. dmesg에 아무것도 없다고 probe가 불리지 않은 것은 아닙니다.

`EBUSY`의 첫 경우도 조심합니다. 이미 붙어 있어서 거절된 것이라 probe는 돌지도 않았습니다. unbind를 빠뜨렸는지 봅니다.

같은 오류 번호가 여러 곳에서 나오므로 번호만으로 함수를 정할 수는 없습니다. 이제 어디까지 갔는지 봅니다.

## 실습 환경 — QEMU CXL Type 3 장치

아래 출력은 앞 장들과 같은 Debian 13.7 arm64 게스트(커널 `6.12.116+deb13-arm64`)에 QEMU 11.1.3의 가상 CXL 메모리 장치를 달아 얻었습니다. Type 3은 메모리만 제공하는 CXL 장치를 부르는 말입니다. `...`에는 [Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn)의 디스크와 커널 옵션이 들어갑니다. 소프트웨어 에뮬레이션(TCG)이라 시간 값은 실제 장치보다 훨씬 큽니다.

```bash
qemu-system-aarch64 -M virt,gic-version=3,cxl=on -m 4g,maxmem=8g,slots=4 -smp 4 -cpu max ... \
  -object memory-backend-ram,id=vmem0,share=on,size=256M \
  -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
  -device cxl-rp,port=0,bus=cxl.1,id=root_port13,chassis=0,slot=2 \
  -device cxl-type3,bus=root_port13,volatile-memdev=vmem0,id=cxl-vmem0 \
  -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G
```

이 장치는 고장 나지 않았으므로 출력은 모두 **성공한 probe**입니다. 성공한 모습을 알아야 실패한 것과 비교할 수 있습니다. 정상일 때는 이렇게 보입니다(`cxl`은 ndctl 81의 명령).

```text
$ lspci -nn | grep 0502
0d:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
$ cxl list -M -D -u
[
  {
    "memdevs":[
      {
        "memdev":"mem0",
        "ram_size":"256.00 MiB (268.44 MB)",
        "serial":"0",
        "host":"0000:0d:00.0",
        "firmware_version":"BWFW VERSION 00"
      }
    ]
  },
  ...
]
```

실패의 모습은 v6.12 소스와, 성공한 기록에서 뒤를 지워 만든 파일로 설명합니다.

## ftrace — 어디까지 갔나

[Ch 3](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints)의 `function_graph`를 `cxl_pci_probe` 아래 2단계로 제한합니다.

```bash
T=/sys/kernel/tracing
echo "$D" > /sys/bus/pci/drivers/cxl_pci/unbind     # mem0, endpoint2 and others go away
echo function_graph > $T/current_tracer
echo cxl_pci_probe > $T/set_graph_function
echo 2 > $T/max_graph_depth
echo 1 > $T/options/funcgraph-tail                  # write the name after every closing brace
echo 1 > $T/tracing_on
echo "$D" > /sys/bus/pci/drivers/cxl_pci/bind       # runs the probe again
sleep 3
echo 0 > $T/tracing_on
cat $T/trace
```

```text
 2)               |  cxl_pci_probe [cxl_pci]() {
 2) + 70.000 us   |    pci_find_host_bridge();
 2) ! 734.000 us  |    pcim_enable_device();
 2) ! 275.000 us  |    pci_set_master();
 2) + 53.000 us   |    cxl_memdev_state_create();
 2) ! 251.000 us  |    pci_get_dsn();
 2) + 78.000 us   |    pci_find_dvsec_capability();
 2) # 1139.000 us |    cxl_pci_setup_regs [cxl_pci]();
 2) ! 707.000 us  |    cxl_map_device_regs();
 2) ! 303.000 us  |    cxl_pci_setup_regs [cxl_pci]();
 2) ! 136.000 us  |    cxl_map_component_regs();
 2) + 27.000 us   |    cxl_mailbox_init();
 2) ! 158.000 us  |    cxl_await_media_ready();
 2) * 11463.00 us |    pci_alloc_irq_vectors();
 2) + 37.000 us   |    cxl_pci_mbox_wait_for_doorbell [cxl_pci]();
 2) + 14.000 us   |    init_timer_key();
 2) + 83.000 us   |    pci_irq_vector();
 2) + 14.000 us   |    devm_kmalloc();
 2) # 5442.000 us |    devm_request_threaded_irq();
 2) # 1293.000 us |    cxl_enumerate_cmds();
 2) + 78.000 us   |    cxl_set_timestamp();
 2) + 57.000 us   |    cxl_poison_state_init();
 2) + 95.000 us   |    cxl_dev_state_identify();
 2) ! 129.000 us  |    cxl_mem_create_range_info();
 2) * 51562.00 us |    devm_cxl_add_memdev();
 2) # 2264.000 us |    devm_cxl_setup_fw_upload();
 2) + 83.000 us   |    devm_cxl_sanitize_setup_notifier();
 2) ! 186.000 us  |    cxl_count_regblock();
 2)               |    cxl_event_config [cxl_pci]() {
 3) * 17302.00 us |    } /* cxl_event_config [cxl_pci] */
 3) + 32.000 us   |    pcie_aer_is_native();
 3) + 87.000 us   |    pcie_capability_read_word();
 3) ! 833.000 us  |    pci_save_state();
 3) * 96555.00 us |  } /* cxl_pci_probe [cxl_pci] */
```

이 기록은 `funcgraph-tail`을 켜지 않고 얻은 것입니다. 끄면 닫는 줄에 `}`만 나오는 것이 보통이고, 여기서는 도중에 CPU가 2번에서 3번으로 바뀌어 [커널이 이름을 붙였습니다](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace_functions_graph.c#L1055-L1062). 이 옵션을 켜면 언제나 이름이 나옵니다.

전체 96.6 ms 가운데 `devm_cxl_add_memdev()`가 51.6 ms로 가장 깁니다. 이 함수가 `mem0`을 만듭니다. 그 위에서 끝나면 `mem0`은 생기지 않고, 아래에서 실패하면 생겼다가 사라집니다.

### 끊긴 모양 두 가지

실패한 trace에서는 **마지막 줄**을 봅니다.

- **probe를 닫는 `}`가 있는데 중간 단계가 없다.** 첫 줄의 `cxl_pci_probe`와 같은 깊이에 있는 `}`입니다. 어떤 함수가 오류를 돌려줘서 probe가 일찍 끝났습니다. 마지막에 보이는 함수나 바로 그다음 일이 후보입니다.
- **probe를 닫는 `}`가 없다.** 아직 안에 있습니다. 마지막 줄이 `;`가 아니라 `{`로 끝나면 그 함수에서 기다리는 중입니다. 이때는 `echo`가 돌아오지 않으므로 **다른 터미널에서** `trace`를 읽습니다.

두 번째 모양을 보고 바로 "멈췄다"고 하지 않습니다. `cxl_await_media_ready()`는 메모리가 준비되기를 기본 60초까지 기다립니다. 메일박스가 준비되기를 기다리는 한도도 60초입니다([`pci.c` 53~55행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L53-L55)). 1분은 기다려 보고 판단합니다.

눈으로 한 줄씩 맞춰 보는 대신 [글 끝의 `probe_trace.py`](#전체-코드)에 맡길 수 있습니다. 소스의 단계를 순서대로 찾아 처음 빠진 곳을 알려 줍니다. 위 trace를 `probe.txt`로 저장하고, 뒤를 지운 파일 두 개를 만들어 비교합니다.

```bash
sed '/init_timer_key/,/pci_save_state/d' probe.txt > early.txt               # gave up early
sed '/cxl_await_media_ready/q' probe.txt | sed '$s/();/() {/' > stuck.txt    # still waiting
for f in probe early stuck; do echo "== $f"; python3 probe_trace.py $f.txt; done
```

```text
== probe
steps seen 19 of 19, probe returned: yes
last step  cxl_event_config (events)
last call  pci_save_state
=> every step ran. An error can still come from the last one; check the bind result
== early
steps seen 10 of 19, probe returned: yes
last step  cxl_pci_mbox_wait_for_doorbell (mailbox idle)
last call  cxl_pci_mbox_wait_for_doorbell
first gap  cxl_enumerate_cmds (command 0x0400, 0x0401)
=> gave up between the last step and the gap
== stuck
steps seen 9 of 19, probe returned: no
last step  cxl_await_media_ready (wait for the media, up to 60 s)
last call  cxl_await_media_ready, not closed
first gap  cxl_pci_mbox_wait_for_doorbell (mailbox idle)
=> still inside, or the trace was cut. Look again before you decide
```

`early`라면 메일박스가 비기를 기다리는 단계와 첫 명령 사이에서 포기했습니다. 소스에서 그 사이를 보면 `cxl_pci_setup_mailbox()`이고, 기다리다 실패했다면 `timeout awaiting mailbox idle`이 dmesg에 있을 것입니다. `stuck`이라면 메모리 준비를 기다리는 중입니다. 이 함수는 실패해도 probe가 계속되므로, 60초 뒤에는 `mem0`이 생기고 `Media not active`가 남습니다.

### 소스의 함수가 trace에 없을 때

방금 말한 `cxl_pci_setup_mailbox()`는 trace에 없습니다. `cxl_pci_type3_init_mailbox()`, `cxl_alloc_irq_vectors()`, `cxl_pci_ras_unmask()`도 그렇습니다. 모두 `pci.c` 안에서만 쓰는 `static` 함수라 컴파일러가 `cxl_pci_probe()` 안에 합쳐 넣었습니다(인라인). 그 함수들이 부른 `cxl_mailbox_init()`이나 `pci_alloc_irq_vectors()`가 대신 한 단계 위로 올라와 보입니다.

추적할 수 있는 이름인지는 미리 확인합니다. 없는 이름을 `set_graph_function`에 쓰면 거절됩니다.

```text
$ grep -E '^(cxl_pci_probe|cxl_mem_probe|cxl_port_probe|cxl_acpi_probe|cxl_internal_send_cmd|cxl_pci_mbox_send|cxl_decoder_commit)( |$)' \
    /sys/kernel/tracing/available_filter_functions
cxl_internal_send_cmd
cxl_decoder_commit
cxl_port_probe
cxl_acpi_probe [cxl_acpi]
cxl_pci_probe [cxl_pci]
cxl_pci_mbox_send [cxl_pci]
cxl_mem_probe [cxl_mem]
```

꼬리표가 붙은 것은 모듈에 있는 함수이고, 없는 것은 커널에 내장된 함수입니다. CXL 드라이버는 `cxl_core`를 바탕으로 `cxl_port`, `cxl_acpi`, `cxl_mem`, `cxl_pmem`, `cxl_pci`로 나뉘는데, 이 Debian 커널에는 앞의 둘이 내장되어 있어 `lsmod`에도 나오지 않습니다. 컴파일러와 설정이 바뀌면 인라인되는 함수도 달라집니다. 그래서 `probe_trace.py`는 `static`이 아닌 이름을 주로 봅니다.

### 반환값까지 보고 싶다면

v6.12에는 `function_graph`가 반환값을 함께 찍는 [기능](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/Kconfig#L233-L244)이 있습니다. 켜져 있으면 어느 함수가 `-6`을 돌려줬는지 바로 보입니다. 커널을 빌드할 때 고르는 것이라 먼저 파일이 있는지 봅니다. 이 장의 게스트에서는 쓸 수 없었습니다. Debian 13의 arm64용 6.12 커널 설정에는 `CONFIG_FUNCTION_GRAPH_RETVAL`이 꺼져 있습니다(패키지 `linux-config-6.12` 6.12.117-1로 확인). 파일이 없으면 뒤에 나올 bpftrace의 `kretprobe`로 의심 가는 함수 하나의 반환값을 봅니다.

```bash
ls $T/options/funcgraph-retval && echo 1 > $T/options/funcgraph-retval
```

## dynamic debug — 왜 그렇게 판단했나

함수를 찾았으면 이유를 봅니다. `drivers/cxl`에는 평소 꺼져 있는 디버그 메시지가 많습니다. 이 커널의 `/proc/dynamic_debug/control`에는 `cxl`이 들어간 줄이 187개 있었습니다. [Ch 2](/blog/tools/debugging/kernel/chapter02-printk-dmesg)의 방법으로 켜고 다시 붙입니다.

```text
# echo 'module cxl_pci +p' > /proc/dynamic_debug/control
# echo 'module cxl_core +p' > /proc/dynamic_debug/control
# echo 0000:0d:00.0 > /sys/bus/pci/drivers/cxl_pci/unbind
# echo 0000:0d:00.0 > /sys/bus/pci/drivers/cxl_pci/bind
# dmesg
[  172.356073] cxl_mem mem0: disconnect mem0 from port1
[  172.360904] cxl_pci 0000:0d:00.0: Mapped CXL Memory Device resource 0x0000000010210000
[  172.361063] cxl_pci 0000:0d:00.0: found Status capability (0x80)
[  172.361155] cxl_pci 0000:0d:00.0: found Mailbox capability (0x88)
[  172.361195] cxl_pci 0000:0d:00.0: found Memory Device capability (0x8a8)
...
[  172.361653] cxl_pci 0000:0d:00.0: found HDM decoder capability (0x128)
[  172.361728] cxl_pci 0000:0d:00.0: Set up component registers
[  172.363422] cxl_pci 0000:0d:00.0: Doorbell wait took 0ms
[  172.363468] cxl_pci 0000:0d:00.0: Mailbox payload sized 2048
[  172.364894] cxl_pci 0000:0d:00.0: Mailbox interrupts enabled
[  172.364974] cxl_pci 0000:0d:00.0: Sending command: 0x0400
...
[  172.365181] cxl_pci 0000:0d:00.0: Opcode 0x0005 unsupported by driver
...
[  172.365432] cxl_pci 0000:0d:00.0: Opcode 0x4000 enabled
...
[  172.365800] cxl_pci 0000:0d:00.0: Sending command: 0x4000
[  172.365818] cxl_pci 0000:0d:00.0: Doorbell wait took 0ms
[  172.365857] cxl_pci 0000:0d:00.0: DPA(ram): [mem 0x00000000-0x0fffffff flags 0x200]
[  172.366070] cxl_pci 0000:0d:00.0: DPA(pmem): no capacity
[  172.367331] cxl_mem mem0: scan: iter: mem0 dport_dev: 0000:0c:00.0 parent: pci0000:0c
[  172.367407] cxl_mem mem0: found already registered port port1:pci0000:0c
...
# echo 'module cxl_pci =_' > /proc/dynamic_debug/control
# echo 'module cxl_core =_' > /proc/dynamic_debug/control
```

조용한 실패도 여기서는 말을 합니다. 찾을 줄은 셋입니다.

| 줄 | 알 수 있는 것 |
|---|---|
| `found Mailbox capability` | 메일박스 레지스터를 찾았음. 없으면 `registers not found: mbox`라는 오류가 [dmesg에 남고](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/regs.c#L437-L447) `ENXIO` |
| `Sending command: 0x....` 다음에 `Doorbell wait took` | 장치가 명령에 답함. doorbell은 "명령을 넣었다"고 장치에 알리는 비트이고, 장치가 끝나면 내림 |
| `Mailbox operation had an error: ...` | 답은 했지만 내용이 오류. 이유가 문장으로 나옴 |

위에는 셋째 줄이 없습니다. 정상 장치이기 때문입니다. 조용한 `ENXIO`를 만났다면 가장 먼저 찾을 줄입니다.

`unsupported by driver`는 고장이 아닙니다. 사용자 프로그램이 쓰도록 열어 둔 명령 표에 없다는 뜻입니다([`mbox.c` 725~755행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L725-L755)). 드라이버가 못 보낸다는 뜻도 아닙니다. 생략한 줄에 `0x0301`과 `0x0100`도 이렇게 찍혔는데, 바로 다음에 볼 bpftrace에는 드라이버가 그 명령을 보내는 모습이 나옵니다.

나머지 줄에서는 용량도 확인합니다. DPA(Device Physical Address, 장치 안에서 센 주소)가 0부터 `0x0fffffff`까지이니 RAM 256 MB이고, 전원을 꺼도 남는 메모리(pmem)는 없습니다.

## bpftrace — 어느 명령이 실패했나

장치와는 **메일박스**로 이야기합니다. 레지스터에 명령 번호(opcode)를 쓰고 답을 기다리는 방식입니다. 커널이 보내는 명령은 [`cxl_internal_send_cmd()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L244)를 지나므로 여기에 **kprobe**(함수가 불릴 때 끼어드는 추적 지점)를 걸면 전부 보입니다. 드라이버의 probe와는 이름만 비슷합니다. 구조체의 모양은 커널에 든 타입 정보(BTF)에서 확인합니다.

```text
# bpftrace -lv 'struct cxl_mbox_cmd'
struct cxl_mbox_cmd {
	u16 opcode;
	void *payload_in;
	void *payload_out;
	size_t size_in;
	size_t size_out;
	size_t min_out;
	int poll_count;
	int poll_interval_ms;
	u16 return_code;
};
```

들어갈 때 명령 번호를 적어 두고, 나올 때 반환값과 함께 찍습니다. `mbox.bt`로 저장해 `bpftrace mbox.bt`로 켠 뒤 다른 터미널에서 다시 붙입니다.

```c
kprobe:cxl_internal_send_cmd {
  @op[tid] = ((struct cxl_mbox_cmd *)arg1)->opcode;
  @seen[tid] = 1;
}
kretprobe:cxl_internal_send_cmd /@seen[tid]/ {
  printf("%-8s opcode=0x%04x ret=%d\n", comm, @op[tid], retval);
  delete(@op[tid]);
  delete(@seen[tid]);
}
```

```text
Attaching 2 probes...
bash     opcode=0x0400 ret=0
bash     opcode=0x0401 ret=0
bash     opcode=0x0301 ret=0
bash     opcode=0x4000 ret=0
bash     opcode=0x0102 ret=0
bash     opcode=0x0103 ret=0
bash     opcode=0x0102 ret=0
bash     opcode=0x0100 ret=0
bash     opcode=0x0100 ret=0
bash     opcode=0x0100 ret=0
bash     opcode=0x0100 ret=0
```

| 번호 | 하는 일 | 실패하면 |
|---|---|---|
| `0x0400`, `0x0401` | 지원하는 명령 목록을 읽음 | probe 실패 |
| `0x0301` | 장치의 시각을 맞춤 | "지원하지 않음"이라는 답이면 넘어가고, 다른 오류면 probe 실패 |
| `0x4000` | Identify. 용량과 펌웨어 버전을 물음 | probe 실패 |
| `0x0102`, `0x0103` | 이벤트를 어떻게 알릴지 읽고 정함 | probe 실패, `mem0`도 사라짐 |
| `0x0100` | 쌓인 이벤트를 읽음. 종류가 넷이라 네 번 | 기록만 못 읽음 |

이름은 [`cxlmem.h` 519~543행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxlmem.h#L519-L543)에 있습니다. `comm`이 `bash`인 것은 `bind`에 쓴 셸이 직접 probe를 실행했기 때문입니다. 앞에서 셸이 오류를 받는 이유와 같습니다.

명령이 많은 시스템에서는 실패만 찍습니다. 앞 스크립트의 `kretprobe` 부분을 아래로 바꿉니다. 이 게스트에서는 한 줄도 나오지 않았습니다. 반환값은 32비트 `int`이고 64비트 레지스터의 위쪽에는 무엇이 있을지 보장이 없으므로 `(int32)`로 잘라 비교합니다.

```c
kretprobe:cxl_internal_send_cmd {
  if (@seen[tid] && (int32)retval < 0) {
    printf("opcode=0x%04x ret=%d\n", @op[tid], retval);
  }
  delete(@op[tid]);
  delete(@seen[tid]);
}
```

### `ret`이 말해 주지 않는 것

**`ret=-6` 하나에 서로 다른 이유가 스무 가지 넘게 들어 있습니다.** 장치는 "지원하지 않는 명령", "내부 오류", "지금은 바쁨"을 구별해 답하는데, 커널이 [대부분 `ENXIO`로 바꾸기](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxlmem.h#L148-L179) 때문입니다. 이유를 알려면 앞 절의 `Mailbox operation had an error:`를 함께 켭니다.

**사용자 프로그램의 명령은 보이지 않습니다.** `cxl` 명령이 보내는 것은 [`handle_mailbox_cmd_from_user()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L609)가 처리하고 이 함수를 거치지 않습니다. 양쪽을 다 보려면 한 단계 아래의 `cxl_pci_mbox_send`에 kprobe를 겁니다. 다만 그 함수의 반환값 0은 **"답을 받았다"**이지 "성공했다"가 아닙니다. 장치가 오류로 답해도 [0을 돌려줍니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L345-L349).

**`-110`은 누구의 잘못인지 알려 주지 않습니다.** 명령마다 2초를 기다리고 끝내는데, 장치의 펌웨어가 멈췄을 수도 있고 링크가 끊겼을 수도 있습니다. 먼저 `lspci -vv`로 장치의 설정이 여전히 읽히는지 봅니다. 링크가 끊긴 장치를 읽으면 모든 비트가 1로 나오는 것이 보통입니다. 그러면 dmesg의 `device state` 뒤에 `fatal`과 `firmware-halt`가 [둘 다 붙으므로](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L79-L89) 펌웨어 고장으로 잘못 읽게 됩니다. 설정이 제대로 읽힌다면 그때 이 두 단어로 펌웨어의 상태를 판단합니다.

## drgn — 다 붙었는데도 이상할 때

`bind`가 성공하고 `mem0`도 있는데 메모리가 늘지 않았다면 `cxl_pci`의 일은 끝난 것입니다. 이제 추적할 함수가 아니라 **지금의 상태**를 봅니다. drgn은 돌고 있는 커널의 구조체를 Python으로 읽습니다.

```python title="cxl_objects.py"
from drgn import container_of
from drgn.helpers.linux.device import bus_for_each_dev, dev_name

for dev in bus_for_each_dev(prog["cxl_bus_type"].address_of_()):
    tname = dev.type.name.string_() if dev.type else b""
    line = [dev_name(dev).decode(), tname.decode()]
    if tname in (b"cxl_port", b"cxl_endpoint"):
        port = container_of(dev, "struct cxl_port", "dev")
        line += ["nr_dports", str(port.nr_dports.value_()), "commit_end", str(port.commit_end.value_())]
    elif tname == b"cxl_region":
        cxlr = container_of(dev, "struct cxl_region", "dev")
        line += ["interleave_ways", str(cxlr.params.interleave_ways.value_()),
                 "state", cxlr.params.state.format_(type_name=False)]
    print(" ".join(line))
```

```bash
drgn cxl_objects.py
```

```text
root0 cxl_port nr_dports 1 commit_end -1
decoder0.0 cxl_decoder_root
port1 cxl_port nr_dports 1 commit_end -1
decoder1.0 cxl_decoder_switch
nvdimm-bridge0 cxl_nvdimm_bridge
mem0 cxl_memdev
endpoint2 cxl_port nr_dports 0 commit_end -1
decoder2.0 cxl_decoder_endpoint
decoder2.1 cxl_decoder_endpoint
decoder2.2 cxl_decoder_endpoint
decoder2.3 cxl_decoder_endpoint
```

`commit_end`는 port에서 마지막으로 켜진 decoder의 번호입니다. decoder는 CPU의 주소를 장치로 보내 주는 레지스터 묶음이고, 켜는 일을 commit이라고 합니다. 셋 다 -1이니 **켜진 decoder가 하나도 없습니다.**

그렇다고 곧바로 region을 만들 차례인 것은 아닙니다. 먼저 `mem0`과 함께 **`endpoint2` 같은 `endpointN`이 있는지** 봅니다. 없으면 CPU에서 장치까지 이어지는 port가 다 만들어지지 않은 것입니다.

| `mem0`은 있는데 `endpointN`이 없음 | 남는 기록 |
|---|---|
| `root0`이 없음. `cxl_acpi`가 붙지 않아 맨 위의 port를 못 찾음 | [디버그 메시지만](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/port.c#L1551-L1560) `... is a root dport`. `module cxl_core +p`로 켜야 보임 |
| 메모리가 준비되지 않음 | `Media not active`. `cxl_mem` 드라이버는 `EBUSY`로 끝남 |
| endpoint의 드라이버가 실패함 | [`endpoint2 failed probe`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/mem.c#L77-L81) |

위 출력에는 `root0`과 `endpoint2`가 모두 있습니다. 드라이버가 실패한 것이 아니라 메모리를 연결하는 일을 아직 하지 않은 상태입니다. 다음 할 일은 region을 만드는 것이고, [Ch 9](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#region이-생기는-첫-번째-길--sysfs-쓰기)에서 이어집니다.

이 스크립트에는 drgn 0.3.0을 썼습니다. Debian 패키지의 0.0.31에는 `bus_for_each_dev`가 없어 `ImportError`가 납니다. 구조체의 필드도 커널 버전에 따라 바뀌므로 `AttributeError`가 나면 그 커널의 `cxl.h`와 비교합니다. 장치가 이미 죽어 덤프만 남았다면 [Postmortem Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)의 방법을 씁니다.

## 증상에서 도구로

지금까지의 내용을 증상별로 모았습니다. 위에서부터 자기 상황과 맞는 줄을 찾습니다.

| 증상 | 먼저 볼 것 | 이유 |
|---|---|---|
| `mem0`이 없고 dmesg도 조용함 | 다시 bind하고 셸의 오류 | 커널의 공통 코드는 `ENODEV`와 `ENXIO`를 기록하지 않음 |
| trace에 `cxl_pci_probe`가 아예 없음 | `lspci -nn`의 class, `lsmod` | [`0502`/`10`만 받음](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L954-L958). 이미 붙어 있어 `EBUSY`였을 수도 있음 |
| `bind`가 돌아오지 않음 | 다른 터미널에서 `trace`의 마지막 줄 | 60초까지는 정상적인 기다림 |
| trace에 소스의 함수가 없음 | `available_filter_functions` | 인라인됨. 그 함수가 부른 함수로 짐작 |
| bpftrace에 `cxl` 명령이 안 잡힘 | `cxl_pci_mbox_send`에 kprobe | 사용자 명령은 다른 길 |
| `ret=-6`인데 이유를 모름 | `module cxl_pci +p` | 장치의 대답이 문장으로 나옴 |
| `Device DVSEC not present` | 이 줄만으로 결론 내지 않음 | 경고하고 [계속 진행함](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L840-L844) |
| `mem0`은 있는데 `endpointN`이 없음 | dmesg의 `Media not active`, `failed probe`, `root0`이 있는지 | port가 다 만들어지지 않음 |
| `endpointN`까지 있고 메모리는 그대로 | drgn의 `commit_end`, `cxl list -R` | region을 아직 만들지 않음 |
| 쓰던 중 `mem0`의 드라이버가 떨어짐 | dmesg의 AER 줄 | AER(Advanced Error Reporting)은 PCIe의 오류 보고. 고칠 수 없는 오류면 [드라이버를 떼고 리셋을 요청함](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L921) |

조사가 끝나면 켠 것을 끕니다. tracer와 디버그 메시지는 재부팅할 때까지 남습니다.

```bash
echo nop > $T/current_tracer
echo > $T/set_graph_function
echo 0 > $T/max_graph_depth
echo 0 > $T/options/funcgraph-tail
echo 1 > $T/tracing_on                              # the script above left it at 0
echo 'module cxl_pci =_' > /proc/dynamic_debug/control
echo 'module cxl_core =_' > /proc/dynamic_debug/control
```

## 정리

- probe는 `unbind`와 `bind`로 다시 돌릴 수 있습니다. 그 메모리를 쓰고 있지 않을 때만 합니다.
- `echo`의 오류가 probe의 오류입니다. `ENODEV`와 `ENXIO`는 드라이버가 직접 적지 않으면 dmesg에 남지 않습니다.
- ftrace는 **어디까지**를 알려 줍니다. probe를 닫는 `}`가 있는데 단계가 빠졌으면 포기한 것이고, `}`가 없으면 아직 안에 있습니다.
- dynamic debug는 **왜**를, bpftrace는 **어느 명령**인지를 알려 줍니다. `ret=-6`만으로는 이유를 모릅니다.
- `mem0`이 생겼다면 `endpointN`이 있는지 먼저 봅니다. 있고 `commit_end`가 모두 -1이면 region을 만들 차례입니다.

## 다음 장 예고

[Ch 9: drivers/cxl 코드 분석](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough)에서는 `mem0` 다음에 생기는 객체들을 어느 함수가 만드는지 찾고, 하나씩 빼서 어디서 멈추는지 봅니다.

## 전체 코드

<details>
<summary>probe_trace.py — cxl_pci_probe()가 어디까지 갔는지 판정하기</summary>

단계의 순서와 실패했을 때의 동작은 v6.12의 `cxl_pci_probe()`를 옮긴 것입니다. 다른 버전에서는 `STEPS`를 그 소스에 맞춥니다. trace를 `probe.txt`로 저장할 때는 `cxl_pci_probe`가 시작하는 줄부터 끝나는 줄까지 한 번만 담습니다.

```python title="probe_trace.py"
#!/usr/bin/env python3
"""Say how far cxl_pci_probe() got. usage: python3 probe_trace.py TRACE

TRACE is the function_graph output of cxl_pci_probe with max_graph_depth 2.
"""
import re
import sys

# visible call, does a failure end the probe?, what the step is for (v6.12 drivers/cxl/pci.c:810)
STEPS = [
    ("pcim_enable_device", True, "PCI enable"),
    ("cxl_memdev_state_create", True, "driver state"),
    ("pci_find_dvsec_capability", False, "Device DVSEC"),
    ("cxl_pci_setup_regs", True, "find device registers"),
    ("cxl_map_device_regs", True, "map device registers"),
    ("cxl_pci_setup_regs", False, "find component registers"),
    ("cxl_map_component_regs", False, "map RAS registers"),
    ("cxl_mailbox_init", True, "mailbox object"),
    ("cxl_await_media_ready", False, "wait for the media, up to 60 s"),
    ("cxl_pci_mbox_wait_for_doorbell", True, "mailbox idle"),
    ("cxl_enumerate_cmds", True, "command 0x0400, 0x0401"),
    ("cxl_set_timestamp", True, "command 0x0301"),
    ("cxl_poison_state_init", True, "poison list buffer"),
    ("cxl_dev_state_identify", True, "command 0x4000"),
    ("cxl_mem_create_range_info", True, "capacity"),
    ("devm_cxl_add_memdev", True, "creates memN"),
    ("devm_cxl_setup_fw_upload", True, "firmware upload"),
    ("devm_cxl_sanitize_setup_notifier", True, "sanitize"),
    ("cxl_event_config", True, "events"),
]
LINE = re.compile(r"\|\s+(\w+)(?: \[\w+\])?\(\)(;| \{)")

def main(path):
    calls, finished = [], False
    for line in open(path):
        found = LINE.search(line)
        if re.search(r"\|  \}", line):                 # "|  }" closes the probe
            finished = True
        elif re.search(r"\|    \}", line) and calls:   # "|    }" closes the step opened last
            calls[-1] = (calls[-1][0], True)
        elif found and found[1] != "cxl_pci_probe":
            calls.append((found[1], found[2] == ";"))
    names, at, last, missing = [c[0] for c in calls], 0, None, []
    for step in STEPS:
        if step[0] in names[at:]:
            at = names.index(step[0], at) + 1
            last = step
        else:
            missing.append(step)
    if not calls:
        return print("no cxl_pci_probe in this trace: the driver was never called")
    print(f"steps seen {len(STEPS) - len(missing)} of {len(STEPS)}, probe returned: {'yes' if finished else 'no'}")
    print(f"last step  {last[0] if last else 'none'} ({last[2] if last else '-'})")
    print(f"last call  {names[-1]}{'' if calls[-1][1] else ', not closed'}")
    if missing:
        print(f"first gap  {missing[0][0]} ({missing[0][2]})")
    if finished and not missing:
        print("=> every step ran. An error can still come from the last one; check the bind result")
    elif finished:
        print("=> gave up between the last step and the gap")
    else:
        print("=> still inside, or the trace was cut. Look again before you decide")

main(sys.argv[1])
```

</details>

## 소스 기준과 실행 범위

- 소스는 Linux v6.12의 `drivers/cxl/pci.c`, `mem.c`, `cxlmem.h`, `core/mbox.c`, `core/memdev.c`, `core/pci.c`, `core/port.c`, `core/regs.c`, `drivers/base/dd.c`, `kernel/trace/trace_functions_graph.c`입니다.
- ftrace, dynamic debug, bpftrace, drgn의 출력은 QEMU의 가상 장치에서 얻었습니다. 실제 CXL 장치에서는 실행하지 않았습니다. `funcgraph-tail`을 켠 명령은 이 게스트에서 다시 돌리지 않았습니다.
- timeout, 장치의 오류 응답, AER은 일으키지 못했습니다. 이 경우의 메시지와 오류 번호는 소스에서 읽은 것입니다.

## 관련 항목

- [Ch 3: ftrace와 tracepoints 활용](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints): `function_graph`의 열과 기호를 읽는 법
- [Ch 4: eBPF·bpftrace로 커널 디버깅](/blog/tools/debugging/kernel/chapter04-ebpf-kernel): kprobe와 kretprobe를 짝지어 쓰는 법
- [CXL Ch 6: CXL.io](/blog/embedded/hardware/cxl/chapter06-cxl-io): 장치의 레지스터 위치를 직접 읽어 `ENODEV`의 원인 찾기
- [Modern Embedded Recipes 11-17: Linux CXL 드라이버 분석](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver): 드라이버 전체의 짧은 지도
- [Embedded Debugging Ch 9: CXL 디바이스 트러블슈팅](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot): 오류가 났는데 이벤트 로그가 비었을 때 막힌 곳 찾기
