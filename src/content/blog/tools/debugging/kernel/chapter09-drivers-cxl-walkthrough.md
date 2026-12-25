---
title: "drivers/cxl 코드 분석 — 진입점부터 sysfs까지"
slug: "tools/debugging/kernel/chapter09-drivers-cxl-walkthrough"
date: 2026-06-18T09:04:00
description: "CXL 메모리가 PCI에는 보이는데 mem0·endpoint·region 중 무언가가 없을 때, 그 객체를 만드는 함수와 멈춘 줄을 v6.12 소스와 실제 trace로 찾습니다."
series: "Kernel Debugging"
seriesOrder: 9
tags: [cxl, kernel-source, drivers, sysfs, cxl-core, code-walkthrough]
draft: false
topics: ["tools", "tools/debugging"]
---

`lspci`에는 CXL 메모리 장치가 보이는데 메모리 용량은 그대로입니다. `/sys/bus/cxl/devices/`를 열어 보니 `mem0`만 있고 `endpoint`가 없거나, `region0`까지 있는데 NUMA 노드의 크기가 0입니다. 커널은 이 중간 상태를 대부분 오류로 알리지 않습니다.

이 글은 그 디렉터리에 있는 이름 하나하나를 **어느 함수가 만드는지** Linux v6.12 소스에서 찾고, 필요한 것을 일부러 빼서 그 함수가 어느 줄에서 멈추는지 확인합니다. 지금 증상을 겪고 있다면 [증상에서 함수로](#증상에서-함수로) 표를 먼저 보고, 해당하는 실험으로 돌아오면 됩니다. ftrace와 dynamic debug를 켜는 방법은 [Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)에서 다뤘으므로 여기서는 쓰기만 합니다.

## 한눈에 보는 구조

먼저 자주 나오는 이름을 풀어 둡니다.

| 이름 | 뜻 |
|---|---|
| CEDT(CXL Early Discovery Table) | 펌웨어가 넘겨주는 ACPI 표. CXL 호스트 브리지와 CXL 메모리에 쓸 주소 창을 적어 둠 |
| HPA(Host Physical Address) | CPU가 쓰는 물리 주소 |
| DPA(Device Physical Address) | 메모리 장치 안의 주소 |
| HDM(Host-managed Device Memory) decoder | "이 HPA 범위는 저쪽으로 보낸다"를 정하는 레지스터 묶음. 호스트 브리지·스위치·장치에 각각 있음 |
| port | 커널이 호스트 브리지나 스위치 하나를 나타내는 객체. 장치 쪽 끝은 `endpoint`라는 이름을 씀 |
| root | CXL 트리의 맨 위 port. `root0`이고, 그 `decoder0.0`은 CXL 메모리에 쓸 주소 창을 나타냄 |
| dport(downstream port) | port에서 장치 쪽으로 나가는 출구. 루트 포트나 스위치의 아래쪽 포트 |
| region | 여러 port의 decoder가 같은 HPA 범위를 가리키도록 묶은 것 |
| target | region에 참여하는 endpoint decoder |
| interleave | 주소를 일정 크기(granularity)로 잘라 장치 여러 개(ways)에 번갈아 보내는 것. 장치가 하나면 ways는 1 |
| commit | 정한 값을 decoder 레지스터에 쓰고 켜는 것 |

실험은 QEMU로 띄운 arm64 가상 머신(커널 6.12.122)에서 했고 실제 CXL 장치는 쓰지 않았습니다. 호스트 브리지 아래에 스위치 하나, 그 아래에 256 MB 메모리 장치 하나가 있습니다. Ch 8의 구성에 스위치를 더한 것이라 `endpoint2`가 여기서는 `endpoint3`입니다. 이때 커널이 만드는 객체와 만드는 모듈은 다음과 같습니다.

![CXL 객체를 만드는 모듈. cxl_acpi는 펌웨어 표와 호스트 브리지를 보고 root0과 port1을, cxl_mem은 스위치와 메모리 장치를 보고 port2와 endpoint3을, cxl_pci는 메모리 장치를 보고 mem0을 만든다](/images/blog/debugging/kernel/diagrams/ch09-who-creates-what.svg)

한 모듈이 전부 만들지 않습니다. 그림의 오른쪽은 port를 등록하는 모듈입니다. `decoder1.0`부터 `decoder3.0`까지는 등록된 port에 `cxl_port` 드라이버가 붙으면서 생깁니다. `cxl_pci`는 장치 자신만 알고, `cxl_acpi`는 플랫폼 쪽만 압니다. 둘 사이를 잇는 일은 `cxl_mem`이 합니다. 그래서 하나가 빠지면 오류로 끝나지 않고 **일부만 있는 상태**로 남습니다.

| 객체 | 만드는 함수 (v6.12) | 필요한 것 |
|---|---|---|
| `mem0`, `/dev/cxl/mem0` | `cxl_pci_probe()` → `devm_cxl_add_memdev()` (`core/memdev.c:1020`) | mailbox(장치에 명령을 보내는 레지스터) 응답 |
| `root0`, `decoder0.0`, `port1` | `cxl_acpi_probe()` (`acpi.c:816`) | CEDT |
| `port2` | `cxl_mem_probe()` → `add_port_attach_ep()` (`core/port.c:1542`) | 위쪽 port가 이미 있음 |
| `endpoint3` | `cxl_mem_probe()` → `devm_cxl_add_endpoint()` (`mem.c:48`) | root까지 이어진 port |
| `decoder1.0`, `2.0`, `3.0` | `cxl_port_probe()` → `devm_cxl_enumerate_decoders()` 등 (`port.c:146`) | port에 드라이버가 붙음 |
| `region0` | `devm_cxl_add_region()` (`core/region.c:2459`) | 사용자의 sysfs 쓰기, 또는 이미 commit된 decoder |
| `dax_region0` | `cxl_region_probe()` (`core/region.c:3387`) | commit된 region |

경로는 모두 `drivers/cxl/` 아래입니다. 숫자는 port 번호이므로 시스템마다 다릅니다.

## 모듈을 하나씩 올려 보기

평소에는 udev가 `cxl_pci`·`cxl_mem`·`cxl_acpi`·`cxl_pmem`을 한꺼번에 올려서 순서가 보이지 않습니다. 그래서 `/etc/modprobe.d/`의 파일에 모듈마다 `blacklist cxl_pci`처럼 한 줄씩 넣어 자동 적재를 막고 하나씩 올렸습니다. `cxl_core`와 `cxl_port`는 이 Debian 커널에 내장되어 있어 올릴 필요가 없습니다. 모듈로 빌드한 배포판이라면 아래 명령보다 `modprobe cxl_core`를 먼저 실행합니다. 볼 것은 dynamic debug 세 줄이면 충분합니다.

```bash
echo 'func cxl_bus_probe +p'            > /proc/dynamic_debug/control
echo 'func devm_cxl_enumerate_ports +p' > /proc/dynamic_debug/control
echo 'func add_port_attach_ep +p'       > /proc/dynamic_debug/control
```

첫 줄이 특히 쓸모 있습니다. CXL 버스에 등록된 드라이버의 probe는 모두 `cxl_bus_probe()`(`core/port.c:2068`)를 지나고, 이 함수는 결과를 `probe: %d`로 찍습니다. 한 줄만 켜 두면 **어떤 객체의 probe가 어떤 값으로 끝났는지** 전부 보입니다.

### cxl_pci만 있을 때

```text
# modprobe cxl_pci
# ls /sys/bus/cxl/devices
mem0
```

`mem0`과 `/dev/cxl/mem0`이 생겼습니다. 호스트 브리지도 root도 없는데 생긴 이유는 `cxl_pci_probe()`가 PCI 장치 하나만 보고 일하기 때문입니다. 이 상태에서도 장치에 mailbox 명령을 보낼 수 있지만, 메모리로 쓸 길은 아직 없습니다. 따라서 `mem0`이 보인다는 것은 **장치가 응답한다**는 뜻이지 메모리가 연결됐다는 뜻이 아닙니다.

### cxl_mem을 더했을 때

```text
# modprobe cxl_mem
cxl_mem mem0: scan: iter: mem0 dport_dev: 0000:0e:00.0 parent: 0000:0d:00.0
cxl_mem mem0: scan: iter: 0000:0e:00.0 dport_dev: 0000:0c:00.0 parent: pci0000:0c
cxl_mem mem0: 0000:0c:00.0 is a root dport
cxl_mem mem0: probe: -6
```

`cxl_mem_probe()`는 `mem0`에서 출발해 PCI 계층을 위로 올라가며 이미 등록된 port를 찾습니다. 맡은 함수는 `devm_cxl_enumerate_ports()`(`core/port.c:1611`)입니다. 스위치(`0000:0d:00.0`)를 지나 루트 포트(`0000:0c:00.0`)까지 갔지만 port가 하나도 없었고, 더 올라갈 곳이 없자 `add_port_attach_ep()`가 `-ENXIO`(-6)를 돌려줬습니다.

소스는 이 실패를 예상합니다. 해당 분기의 주석은 "fail for now to be re-probed after platform driver attaches"입니다(`core/port.c:1552~1559`). 플랫폼 드라이버가 붙은 뒤 다시 시도하라고 일부러 물러난 것입니다. 메시지는 `dev_dbg`라서 dynamic debug를 켜지 않으면 dmesg에 아무것도 남지 않습니다.

### cxl_acpi를 더했을 때

```text
# modprobe cxl_acpi
cxl_port port1: probe: 0
 pci0000:0c: host supports CXL
cxl_mem mem0: scan: iter: mem0 dport_dev: 0000:0e:00.0 parent: 0000:0d:00.0
cxl_port port2: probe: 0
cxl_mem mem0: add to new port port2:0000:0d:00.0
cxl_mem mem0: scan: iter: mem0 dport_dev: 0000:0e:00.0 parent: 0000:0d:00.0
cxl_mem mem0: found already registered port port2:0000:0d:00.0
cxl_mem mem0: scan: iter: 0000:0e:00.0 dport_dev: 0000:0c:00.0 parent: pci0000:0c
cxl_mem mem0: found already registered port port1:pci0000:0c
cxl_port endpoint3: probe: 0
cxl_mem mem0: probe: 0
```

`cxl_acpi`만 올렸는데 `mem0`의 probe가 다시 돌아 이번에는 0으로 끝났습니다. `cxl_acpi_probe()`가 마지막에 `cxl_bus_rescan()`(`acpi.c:889`)을 부르기 때문입니다. 주석은 "In case PCI is scanned before ACPI re-trigger memdev attach"입니다. function_graph로 보면 두 번째 시도가 다른 스레드에서 도는 것까지 보입니다(시간 열과 반복 호출은 뺐습니다).

```text
modprob-941   |  cxl_acpi_probe [cxl_acpi]() {
modprob-941   |    devm_cxl_add_port();            # root0
modprob-941   |    cxl_parse_cfmws [cxl_acpi]();   # decoder0.0
modprob-941   |    devm_cxl_add_port() {           # port1
modprob-941   |      cxl_bus_probe() {
modprob-941   |        cxl_port_probe();
modprob-941   |    cxl_bus_rescan();
kworker-13    |  cxl_rescan_attach() {
kworker-13    |    cxl_bus_probe() {
kworker-13    |      cxl_mem_probe [cxl_mem]() {
kworker-13    |        devm_cxl_enumerate_ports() {
kworker-13    |          add_port_attach_ep() {
kworker-13    |            devm_cxl_add_port() {   # port2
kworker-13    |              cxl_bus_probe() {
kworker-13    |                cxl_port_probe() {
kworker-13    |                  devm_cxl_enumerate_decoders();
kworker-13    |        devm_cxl_add_port() {       # endpoint3
kworker-13    |          cxl_bus_probe() {
kworker-13    |            cxl_port_probe() {
kworker-13    |              devm_cxl_enumerate_decoders();
```

`#` 뒤는 설명으로 덧붙인 것이고 닫는 괄호 줄은 뺐습니다. port를 등록하면 그 자리에서 `cxl_port` 드라이버가 붙어 decoder까지 만든다는 것도 여기서 드러납니다. `devm_cxl_add_port()` 안쪽에 `cxl_port_probe()`가 들어 있습니다.

실무에서 얻을 결론은 두 가지입니다. `cxl_acpi`를 나중에 올려도 결국 연결되므로 모듈 순서를 의심할 필요는 없습니다. 그리고 `mem0`만 있고 `root0`이 없다면 볼 곳은 메모리 장치가 아니라 `cxl_acpi`와 CEDT입니다.

### 이미 붙은 port를 떼었을 때

모듈은 그대로인데 중간의 port 하나가 드라이버를 잃는 경우도 있습니다. `port1`만 떼어 봤습니다.

> ⚠️ 이 명령은 CXL 메모리를 쓰지 않는 가상 머신에서만 실행합니다. region이 살아 있을 때 port를 떼면 커널이 그 아래 decoder를 초기화합니다. 같은 가상 머신에서 System RAM으로 쓰던 중에 떼어 보니 명령은 성공으로 끝났지만, 그 메모리를 다음에 읽은 프로세스가 `synchronous external abort`로 죽었습니다. 운영 서버에서는 `driver` 링크를 읽기만 합니다.

```text
# echo port1 > /sys/bus/cxl/drivers/cxl_port/unbind      (dmesg 출력 없음)
# ls /sys/bus/cxl/devices
decoder0.0  mem0  nvdimm-bridge0  port1  root0
# echo mem0 > /sys/bus/cxl/drivers/cxl_mem/bind
write error: No such device or address
cxl_mem mem0: 0000:0c:00.0 is a root dport
cxl_mem mem0: probe: -6
```

region이 없는 상태라 `port1`의 decoder와 아래쪽의 `port2`, `endpoint3`가 메시지 하나 없이 한꺼번에 사라졌습니다. `mem0`을 다시 붙여 보면 앞에서 본 것과 똑같은 `is a root dport`가 나옵니다(`scan:` 두 줄은 뺐습니다). 메시지는 같아도 이번에는 `cxl_acpi`가 올라와 있고 `port1` 객체도 있습니다. 눈에 띄는 차이는 `port1` 디렉터리에 `driver` 링크가 없고 `decoder1.0`이 사라졌다는 점입니다. 그래서 이 메시지를 보면 모듈 목록과 함께 **port마다 드라이버가 붙었는지**도 확인합니다.

```bash
ls -d /sys/bus/cxl/devices/port*/driver
```

복구할 때도 주의할 점이 있습니다. `port1`을 다시 bind해도 `mem0`은 저절로 돌아오지 않았습니다. `cxl_bus_rescan()`은 `cxl_acpi`의 probe가 부르는 것이라 port를 손으로 붙일 때는 돌지 않습니다. `mem0`까지 직접 bind하자 `port2`와 `endpoint3`가 다시 생겼습니다.

```bash
echo port1 > /sys/bus/cxl/drivers/cxl_port/bind
echo mem0  > /sys/bus/cxl/drivers/cxl_mem/bind
```

## probe 흐름 추적

앞 절의 출발점인 `mem0`조차 없다면 `cxl_pci_probe()`(`pci.c:810`)가 중간에 끝난 것입니다. 이 함수의 단계는 실패했을 때의 태도에 따라 둘로 나뉩니다.

| 순서 | 함수 | 실패하면 |
|---|---|---|
| 1 | `pcim_enable_device()`, `cxl_memdev_state_create()` | probe 실패 |
| 2 | `pci_find_dvsec_capability()` | **계속.** `Device DVSEC not present, skip CXL.mem init` |
| 3 | `cxl_pci_setup_regs(…MEMDEV…)`, `cxl_map_device_regs()` | probe 실패 |
| 4 | `cxl_pci_setup_regs(…COMPONENT…)`, RAS 레지스터 매핑 | **계속.** `No component registers` |
| 5 | `cxl_pci_type3_init_mailbox()` | probe 실패 |
| 6 | `cxl_await_media_ready()` | **계속.** `Media not active` |
| 7 | `cxl_pci_setup_mailbox()`, `cxl_enumerate_cmds()`, `cxl_set_timestamp()`, `cxl_poison_state_init()`, `cxl_dev_state_identify()` | probe 실패 |
| 8 | `cxl_mem_create_range_info()`, `devm_cxl_add_memdev()` | probe 실패. 성공하면 `mem0` 등장 |
| 9 | `devm_cxl_setup_fw_upload()`, `devm_cxl_sanitize_setup_notifier()` | probe 실패. 이미 만든 `mem0`도 사라짐 |
| 10 | PMU(Performance Monitoring Unit) 등록 | **계속.** `dev_dbg`만 남김 |
| 11 | `cxl_event_config()` | probe 실패. 이미 만든 `mem0`도 사라짐 |
| 12 | `cxl_pci_ras_unmask()` | `dev_dbg`를 남김. v6.12는 이 반환값을 그대로 돌려주므로 오류면 probe 실패 |

DVSEC(Designated Vendor-Specific Extended Capability)은 PCI 설정 공간에서 CXL 장치임을 알리는 항목이고, RAS(Reliability, Availability, Serviceability) 레지스터는 오류를 기록합니다.

"계속"이라고 적은 네 단계 가운데 2·4·6번이 까다롭습니다. `mem0`은 생기지만 문제는 다음 드라이버에서 드러나기 때문입니다. 예를 들어 6번에서 미디어가 준비되지 않으면 `media_ready`가 거짓으로 남고, `cxl_mem_probe()`는 첫 검사에서 `-EBUSY`로 끝납니다(`mem.c:116`). `mem0`이 있는데 `probe: -16`이 보이면 먼저 `cxl_pci`가 남긴 `Media not active`를 찾습니다. 그 메시지가 없다면 앞선 분리 작업이 아직 끝나지 않은 경우입니다(`mem.c:127`). 이 두 `-EBUSY`는 재현하지 않고 소스에서 읽은 내용입니다.

5번과 7번은 mailbox 응답을 기다리는 단계입니다. 기다리는 한도는 세 가지입니다.

| 기다리는 것 | 한도 | 위치 |
|---|---|---|
| 초기화 때 mailbox ready | 모듈 파라미터 `mbox_ready_timeout`, 기본 60초 | `pci.c:53~55` |
| 명령마다 doorbell이 내려가기 | `CXL_MAILBOX_TIMEOUT_MS`. 값이 `(2 * HZ)`라 이름과 달리 jiffies로 2초 | `pci.c:42`, `56~75` |
| background 명령의 완료 | 명령마다 정한 `poll_interval_ms` × `poll_count` | `pci.c:320~331` |

명령은 `mbox_mutex`로 하나씩만 나가므로(`pci.c:382`) 앞의 명령이 오래 걸리면 뒤의 명령도 기다립니다. sanitize는 예외로 따로 돌고, 사용자 공간이 `poll(2)`로 완료를 기다립니다(`pci.c:298~314`). `cxl_internal_send_cmd()`가 반환값을 바꾸는 규칙과 PCI 오류 복구(`cxl_error_detected()`)는 [CXL Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서 실제 오류를 넣어 확인했습니다.

성공했을 때의 실제 호출 순서는 [Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)에 있습니다.

## region이 생기는 첫 번째 길 — sysfs 쓰기

port와 endpoint가 다 있어도 메모리는 아직 쓸 수 없습니다. decoder가 비어 있기 때문입니다. `cxl create-region`은 sysfs에 값을 차례로 써서 decoder를 채웁니다. 순서를 일부러 어겨 가며 직접 써 보고, 반환값과 그 값을 만든 줄을 적었습니다.

> ⚠️ 13번은 커널 WARNING과 호출 스택을 남기고 커널을 tainted로 표시합니다. `panic_on_warn`을 켠 시스템은 여기서 panic하므로 실험용 가상 머신에서만 해 봅니다.

| 순서 | 쓰기 | 결과 | 멈춘 곳 (`core/region.c`) |
|---|---|---|---|
| 1 | `region0` → `decoder0.0/create_ram_region` | 성공 | |
| 2 | `0x10000000` → `region0/size` | `ENXIO` | 632행. `interleave_ways`·`granularity`가 비어 있음. **메시지 없음** |
| 3 | `interleave_ways`에 1, `interleave_granularity`에 256 | 성공 | |
| 4 | `0x10000000` → `region0/size` | 성공 | |
| 5 | `decoder3.0` → `region0/target0` | `EINVAL` | 1892행. `decoder3.0/mode`를 아직 정하지 않아 region의 `ram`과 다름. `region mode: 1 mismatch: 0` |
| 6 | `ram` → `decoder3.0/mode` | 성공 | |
| 7 | `decoder3.0` → `region0/target0` | `ENXIO` | 1935행. `missing DPA allocation.` |
| 8 | `0x8000000` → `decoder3.0/dpa_size` | `EINVAL` | `core/port.c:253`. 256 MB 배수가 아님. **메시지 없음** |
| 9 | `0x10000000` → `decoder3.0/dpa_size` | 성공 | |
| 10 | `1` → `region0/commit` | `ENXIO` | 376행. target이 아직 없음. **메시지 없음** |
| 11 | `region0` → `drivers/cxl_region/bind` | `ENXIO` | 3399행. `config state: 1` |
| 12 | `decoder3.0` → `region0/target0` | 성공 | |
| 13 | `1` → `region0/commit` | `ENXIO` | 235행. `Failed to synchronize CPU cache state` |

`ENXIO`가 난 다섯 번은 셸에 모두 `No such device or address`로만 나옵니다. 그런데 원인은 다섯 가지이고 고칠 방법도 다릅니다. 그래서 errno만으로 원인을 추측하지 말고 다음 한 줄을 켠 뒤 다시 써 봅니다.

```bash
echo 'file drivers/cxl/core/region.c +p' > /proc/dynamic_debug/control
```

메시지가 없는 줄도 있으므로, 그때는 region의 상태 값을 봅니다. 11번처럼 bind를 시도하면 `config state: N`이 찍힙니다. N은 `enum cxl_config_state`(`cxl.h:469`)의 순서입니다.

| N | 이름 | 뜻 | 다음에 할 일 |
|---|---|---|---|
| 0 | `IDLE` | 막 만들어짐 | interleave 설정, `size` |
| 1 | `INTERLEAVE_ACTIVE` | HPA 범위를 잡음 | `targetN`에 endpoint decoder 연결 |
| 2 | `ACTIVE` | target이 모두 연결됨 | `commit` |
| 3 | `RESET_PENDING` | commit을 되돌리는 중 | 끝나기를 기다림 |
| 4 | `COMMIT` | decoder 레지스터에 반영됨 | `cxl_region`에 bind |

1번 직후에도 `config state: 0`과 `probe: -6`이 찍힙니다. region 객체를 버스에 등록하는 순간 드라이버가 한 번 붙어 보기 때문이며 정상입니다. 이 -6까지 오류로 세면 엉뚱한 곳을 보게 됩니다.

13번은 설정 실수가 아닙니다. `commit_store()`는 decoder를 건드리기 전에 CPU 캐시를 비우려 하는데, v6.12의 arm64는 그 기능을 제공하지 않습니다. 실험이 끝나면 region을 지우고 DPA를 돌려놓습니다.

```bash
echo region0 > /sys/bus/cxl/devices/decoder0.0/delete_region
echo 0       > /sys/bus/cxl/devices/decoder3.0/dpa_size
```

arm64에서 막히는 자세한 이유는 [CXL Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에, x86 게스트에서 commit이 성공한 기록은 [Modern Embedded Recipes 11-17](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver)에 있습니다.

### commit이 하는 일

캐시 단계를 지나면 `cxl_region_decode_commit()`(307행)이 endpoint에서 root 쪽으로 올라가며 port마다 `cxl_decoder_commit()`(`core/hdm.c:627`)을 부릅니다. 레지스터가 없는 통과용(passthrough) decoder는 건너뜁니다. 레지스터 쓰기는 줄인 발췌입니다.

```c title="drivers/cxl/core/hdm.c (v6.12)"
static int cxl_decoder_commit(struct cxl_decoder *cxld)
{
	/* ... declarations elided ... */
	if (cxld->flags & CXL_DECODER_F_ENABLE)
		return 0;

	if (cxl_num_decoders_committed(port) != id) {
		dev_dbg(&port->dev,
			"%s: out of order commit, expected decoder%d.%d\n",
			dev_name(&cxld->dev), port->id,
			cxl_num_decoders_committed(port));
		return -EBUSY;
	}

	/* ... -EBUSY for an endpoint decoder while sanitize is active ... */

	down_read(&cxl_dpa_rwsem);
	/* ... write CTRL, BASE, SIZE, then targets (switch) or skip (endpoint) ... */
	writel(ctrl, hdm + CXL_HDM_DECODER0_CTRL_OFFSET(id));
	up_read(&cxl_dpa_rwsem);

	port->commit_end++;
	rc = cxld_await_commit(hdm, cxld->id);
	if (rc) {
		dev_dbg(&port->dev, "%s: error %d committing decoder\n",
			dev_name(&cxld->dev), rc);
		cxld->reset(cxld);
		return rc;
	}
	cxld->flags |= CXL_DECODER_F_ENABLE;

	return 0;
}
```

errno 세 개가 서로 다른 상황을 가리킵니다.

- `-EBUSY`는 레지스터를 쓰기 **전**에 나옵니다. 한 port의 decoder는 번호 순서대로만 commit할 수 있고, 장치가 데이터를 지우는 중(sanitize)이면 거절합니다.
- `-EIO`는 하드웨어가 Commit Error 비트를 세웠다는 뜻입니다. 값은 썼지만 장치가 받아들이지 않았습니다.
- `-ETIMEDOUT`은 Committed 비트가 서지 않은 경우입니다. `cxld_await_commit()`(607행)은 1 ms씩 쉬며 20번 확인합니다. `fsleep()`은 더 오래 잘 수 있으므로 정확히 20 ms는 아닙니다.

어느 쪽이든 실패하면 `cxl_region_decode_commit()`이 이미 끝낸 decoder까지 되돌립니다. 다만 v6.12에서는 실패한 decoder 자신의 `commit_end`가 내려가지 않아, 같은 decoder를 다시 commit하면 `-EBUSY`가 나올 수 있습니다(`core/hdm.c:702`, 760행). 이번 arm64 실험은 캐시 단계에서 멈춰 이 함수까지 가지 않았으므로, 이 문단과 세 errno는 소스에서 읽은 내용입니다.

## region이 생기는 두 번째 길 — 펌웨어가 채운 decoder

사용자가 아무것도 쓰지 않았는데 부팅 직후 `region0`이 있는 시스템도 있습니다. 펌웨어가 decoder를 미리 commit해 두면, 커널은 endpoint를 등록하면서 그 값을 읽어 region을 **거꾸로 조립**합니다. 진입점은 `cxl_endpoint_port_probe()` 끝의 `discover_region()`(`port.c:33`)이고, 실제 일은 `cxl_add_to_region()`(`core/region.c:3303`)이 합니다.

이 경로는 `commit_store()`를 지나지 않습니다. 이미 commit된 값을 받아들일 뿐이라 캐시 단계도 없습니다. 그래서 arm64에서도 끝까지 갈 수 있을 것이라 보고, 모듈을 올리기 전에 decoder 레지스터를 직접 commit해 펌웨어를 흉내 냈습니다.

> ⚠️ 아래의 `precommit.py`는 `/dev/mem`과 PCI 레지스터에 직접 씁니다. 버려도 되는 가상 머신에서, CXL 모듈을 모두 내린 상태로만 실행합니다. 실제 서버에서 사용 중인 decoder를 바꾸면 메모리 내용을 잃거나 시스템이 멈출 수 있습니다.

### 한 단이 빠지면

처음에는 스위치와 장치의 decoder만 채웠습니다. 결과는 어중간했습니다.

```text
cxl_acpi ACPI0017:00: decoder0.0: created region0
cxl_pci 0000:0f:00.0: mem0:decoder3.0: construct_region region0 res: [mem 0x10000000000-0x1000fffffff flags 0x200] iw: 1 ig: 256
pcieport 0000:0d:00.0: failed to find decoder mapping 0x10000000000-0x1000fffffff
cxl region0: region sort failed
cxl_port endpoint3: probe: 0
cxl_mem mem0: probe: 0
cxl_region region0: config state: 1
cxl_region region0: probe: -6
```

`region0`이 생겼고 크기도 256 MB인데 `commit`은 0이고 노드 1의 메모리도 0입니다. 그런데 `endpoint3`와 `mem0`의 probe는 0, 곧 성공입니다. `cxl_add_to_region()`이 `attach_target()`의 반환값을 확인하지 않고 지나가기 때문입니다(3345행).

멈춘 곳은 `find_pos_and_ways()`(1741행)입니다. region 안에서 장치의 자리를 계산하려고 port를 하나씩 올라가는데, 호스트 브리지와 스위치의 decoder가 **같은 HPA 범위**를 가져야 합니다. root decoder만은 그 범위를 포함하면 됩니다(1736~1738행). `port1`에는 그런 decoder가 없었습니다. 이 구성의 호스트 브리지는 루트 포트가 하나이고 HDM decoder 레지스터가 없어서, 커널이 범위가 빈 통과용 decoder를 대신 등록했기 때문입니다(`port.c:83~85`).

로그의 `0000:0d:00.0`은 스위치(`port2`)지만 문제는 그 위의 `port1`입니다. 이 메시지는 decoder가 빠진 port가 아니라 **바로 아래** port의 장치를 찍습니다. 어느 단이 비었는지는 `grep . /sys/bus/cxl/devices/decoder*/{start,size}`로 견줍니다.

### 모든 단이 맞으면

QEMU의 `pxb-cxl` 장치에 `hdm_for_passthrough=true`를 주면 루트 포트가 하나여도 호스트 브리지에 HDM decoder가 생깁니다. 이번에는 세 곳을 모두 채웠습니다.

```text
# python3 precommit.py bridge 0000:0d:00.0 0000:0f:00.0
bridge decoder0 committed = 1
0000:0d:00.0 decoder0 committed = 1
0000:0f:00.0 decoder0 committed = 1
# modprobe cxl_pci; modprobe cxl_mem; modprobe cxl_acpi
```

endpoint probe 안에서 region이 완성되고, 이어서 udev가 올린 모듈이 메모리를 붙입니다.

```text
kworker-53    |  cxl_port_probe() {                    # endpoint3
kworker-53    |    devm_cxl_enumerate_decoders();
kworker-53    |    discover_region() {
kworker-53    |      cxl_add_to_region() {
kworker-53    |        cxl_bus_probe() {
kworker-53    |          cxl_region_probe();           # state 0, -6
kworker-53    |        cxl_region_attach();
kworker-53    |        cxl_bus_probe() {
kworker-53    |          cxl_region_probe();           # state 4, 0
(udev-w-573   |  cxl_bus_probe() {
(udev-w-573   |    cxl_dax_region_probe [dax_cxl]();
(udev-w-571   |  dev_dax_kmem_probe [kmem]() {
(udev-w-571   |    add_memory_driver_managed();
```

```text
# cat /sys/bus/cxl/devices/region0/commit
1
# grep -h MemTotal /sys/devices/system/node/node*/meminfo
Node 0 MemTotal:        2010076 kB
Node 1 MemTotal:         262144 kB
# grep -A3 'CXL Window' /proc/iomem
10000000000-100ffffffff : CXL Window 0
  10000000000-1000fffffff : region0
    10000000000-1000fffffff : dax0.0
      10000000000-1000fffffff : System RAM (kmem)
```

노드 1에 256 MB가 생겼습니다. `/proc/iomem`의 네 줄은 등록한 코드가 다릅니다. 창은 `cxl_acpi`가, `region0`은 region 코드가 HPA를 잡을 때, `dax0.0`과 `System RAM (kmem)`은 둘 다 `dev_dax_kmem_probe()`(`dax/kmem.c:139`, 170행)가 등록합니다.

그래서 **`region0`에서 끝나 있어도 어디서 멈췄는지는 알 수 없습니다.** 앞의 실패 실험에서도 `commit`이 0인데 `region0` 줄은 있었습니다. 먼저 `region0/commit`을 보고, 1이면 `/sys/bus/dax/devices/dax0.0`이 있는지, 그 `driver` 링크가 `kmem`인지 확인합니다.

region 뒤의 단계는 `drivers/dax/`에 있습니다.

| 순서 | 위치 (v6.12) | 하는 일 |
|---|---|---|
| 1 | `cxl/core/region.c:3156` | `devm_cxl_add_dax_region()`이 `dax_region0` 등록. 이미 System RAM인 범위면 `cxl_region_probe()`가 부르지 않음 |
| 2 | `dax/cxl.c:9` | `cxl_dax_region_probe()`가 `dax0.0` 생성. 시작 주소로 NUMA 노드를 정함 |
| 3 | `dax/kmem.c:68` | `dev_dax_kmem_probe()`가 메모리 계층(tier)을 정하고 `add_memory_driver_managed()`(170행)로 추가 |

<details>
<summary>실험에 쓴 precommit.py</summary>

모듈을 모두 내린 상태에서만 실행합니다. `/dev/mem`과 PCI BAR에 직접 쓰므로 버려도 되는 가상 머신에서만 돌려야 합니다. 레지스터 위치는 `drivers/cxl/cxl.h:29~69`의 매크로와 같습니다.

```python title="precommit.py"
import ctypes, mmap, os, struct, sys
# act as platform firmware: commit HDM decoder 0 before the drivers load
MB = 1 << 20

def cedt():                               # window base (CFMWS), host bridge registers (CHBS)
    d, o, win, chbs = open("/sys/firmware/acpi/tables/CEDT", "rb").read(), 36, 0, 0
    while o < len(d):
        kind, _, length = struct.unpack_from("<BBH", d, o)
        if kind == 0: chbs = struct.unpack_from("<Q", d, o + 16)[0]
        if kind == 1: win = struct.unpack_from("<Q", d, o + 8)[0]
        o += length
    return win, chbs

def commit(name, path, offset, base, size):
    fd = os.open(path, os.O_RDWR | os.O_SYNC)
    r = (ctypes.c_uint32 * 0x4000).from_buffer(mmap.mmap(fd, 0x10000, offset=offset))
    cm = 0x1000 // 4                      # CXL_CM_OFFSET
    hdm = next(cm + (r[cm + i] >> 20) // 4 for i in range(1, (r[cm] >> 24) + 1)
               if r[cm + i] & 0xffff == 5)   # CXL_CM_CAP_CAP_ID_HDM
    r[hdm + 1] |= 2                       # CXL_HDM_DECODER_ENABLE
    r[hdm + 4], r[hdm + 5] = base & 0xffffffff, base >> 32
    r[hdm + 6], r[hdm + 7] = size & 0xffffffff, size >> 32
    r[hdm + 9] = r[hdm + 10] = 0          # switch: target port 0, device: skip 0
    r[hdm + 8] = 1 << 12 | 1 << 9         # HOSTONLY | COMMIT
    print(name, "decoder0 committed =", r[hdm + 8] >> 10 & 1)

win, chbs = cedt()
for name in sys.argv[1:]:
    if name == "bridge":
        commit(name, "/dev/mem", chbs, win, 256 * MB)
        continue
    dev = f"/sys/bus/pci/devices/{name}"
    if open(f"{dev}/enable").read().strip() == "0":
        with open(f"{dev}/enable", "w") as f: f.write("1")
    commit(name, f"{dev}/resource0", 0, win, 256 * MB)
```

</details>

## 증상에서 함수로

지금까지의 내용을 찾아보기 쉽게 모았습니다. 표의 `probe:` 값은 dynamic debug를 켠 **뒤에** 실행된 probe만 남깁니다. 부팅 때 이미 실패했다면 켠 다음 `mem0`을 다시 붙여 실패를 재현합니다.

```bash
echo 'func cxl_bus_probe +p' > /proc/dynamic_debug/control
echo mem0 > /sys/bus/cxl/drivers/cxl_mem/bind
dmesg | tail
```

| 보이는 상태 | 먼저 볼 함수 | 확인할 것 |
|---|---|---|
| `mem0`이 없음 | `cxl_pci_probe()` | `lspci -k`에 `Kernel driver in use: cxl_pci`가 있는지. 없으면 모듈 적재와 dmesg의 `cxl_pci`, `timeout awaiting mailbox ready`, `mailbox timeout` |
| `mem0`만 있고 `root0`이 없음 | `cxl_acpi_probe()` | 모듈 적재, `/sys/firmware/acpi/tables/CEDT` |
| `root0`은 있고 `endpointN`이 없음 | `cxl_mem_probe()` | `probe:` 값. -6이면 port의 `driver` 링크, -16이면 `Media not active` |
| `portN`의 `driver` 링크가 없음 | `cxl_port_probe()` | `Failed to map HDM decoder capability` |
| region 쓰기가 `ENXIO` | `core/region.c` | dynamic debug 메시지, 없으면 `config state` |
| `endpointN`은 있고 `regionN`이 없음 | 아직 부른 함수 없음 | 고장이 아니라 region을 만들지 않은 상태. `cxl create-region`을 실행. 펌웨어가 만들어 주는 시스템이라면 `cxl_add_to_region()`의 `no CXL window for range` |
| `region0`은 있는데 `commit`이 0 | `commit_store()` 또는 `find_pos_and_ways()` | `Failed to synchronize CPU cache state`, `failed to find decoder mapping` |
| commit이 `EBUSY` | `cxl_decoder_commit()` | `out of order commit`, 진행 중인 sanitize |
| `commit`은 1인데 노드가 비어 있음 | `cxl_region_probe()` 뒤 | `/sys/bus/dax/devices/dax0.0`이 있는지, `driver` 링크가 `kmem`인지 |

## 소스에서 찾아볼 곳

직접 파일을 열 때 쓰는 지도입니다.

| 모듈 | 파일 | 등록하는 버스 | 맡은 일 |
|---|---|---|---|
| `cxl_core` | `core/*.c` | CXL 버스 자체를 만듦 | port·decoder·region·memdev 객체, mailbox 공통부 |
| `cxl_port` | `port.c:211` | CXL | port와 endpoint의 decoder 열거 |
| `cxl_acpi` | `acpi.c:914` | platform | CEDT 해석, root와 호스트 브리지 등록 |
| `cxl_mem` | `mem.c:251` | CXL | memdev를 root까지 연결 |
| `cxl_pmem` | `pmem.c`, `security.c` | CXL | 비휘발 메모리와 보안 명령 |
| `cxl_pci` | `pci.c:1070` | PCI | 레지스터·mailbox·memdev 생성 |

`core/` 안에서는 객체 관계가 `port.c`, decoder 레지스터가 `hdm.c`, region이 `region.c`, 문자 장치가 `memdev.c`, mailbox 명령이 `mbox.c`, 레지스터 탐색이 `regs.c`, DVSEC와 오류 처리가 `pci.c`, 장치 성능 표(CDAT)가 `cdat.c`, tracepoint가 `trace.c`에 있습니다. 6.12 안정판의 나중 버전에서는 오류 처리가 `core/ras.c`로 옮겨졌으니 파일 이름보다 함수 이름으로 찾는 편이 낫습니다.

커널에 내장할 때는 `drivers/cxl/Makefile`에 적힌 `core` → `port` → `acpi` → `pmem`·`mem` → `pci` 순서로 초기화합니다. 앞에서 본 재시도 구조가 있어 이 순서가 어긋나도 결국 연결되지만, 이 순서면 첫 시도에 붙습니다. `cxl_acpi`는 `MODULE_SOFTDEP("pre: cxl_port")`(`acpi.c:932`)로 `cxl_port`를 먼저 부르고, `module_init()` 대신 `subsys_initcall()`을 씁니다. 주석이 밝힌 이유는 `dax_hmem`이 'Soft Reserved'로 표시된 CXL 범위를 가져가기 전에 올라오기 위해서입니다.

drgn이나 crash로 상태를 읽을 때 쓰는 구조체는 다음과 같습니다.

| 구조체 | 위치 | 디버깅할 때 볼 멤버 |
|---|---|---|
| `cxl_port` | `cxl.h:604` | `dports`, `endpoints`, `regions`, `nr_dports`, `commit_end` |
| `cxl_decoder` | `cxl.h:352` | `hpa_range`, `interleave_ways`, `interleave_granularity`, `region`, `flags` |
| `cxl_endpoint_decoder` | `cxl.h:409` | `dpa_res`, `skip`, `mode`, `state`, `pos` |
| `cxl_root_decoder` | `cxl.h:449` | `res`, `region_id`, `range_lock`, `qos_class` |
| `cxl_region` | `cxl.h:528` | `id`, `mode`, `type`, `flags`, `params` |
| `cxl_region_params` | `cxl.h:489` | `state`, `res`, `targets[]`, `nr_targets` |
| `cxl_memdev` | `cxlmem.h:49` | `cxlds`, `endpoint` |
| `cxl_dev_state` | `cxlmem.h:432` | `ram_res`, `pmem_res`, `dpa_res`, `media_ready`, `serial` |
| `cxl_mailbox` | `include/cxl/mailbox.h:18` | `payload_size`, `mbox_mutex`, `mbox_send()` |

### 코드를 고칠 때 — 두 잠금의 순서

region 코드를 읽으면 `cxl_region_rwsem`과 `cxl_dpa_rwsem`이 함께 나옵니다(`core/core.h:92~93`). 지키는 대상이 다릅니다.

- `cxl_region_rwsem`은 region의 설정과 상태, 그리고 어떤 decoder가 commit됐는지를 지킵니다.
- `cxl_dpa_rwsem`은 장치 안의 용량(DPA)을 어느 decoder가 가졌는지를 지킵니다.

둘로 나눈 덕분에 `decoder3.0/dpa_size`에 쓰는 일은 region 잠금 없이 끝납니다. 반면 `target0`에 쓰는 일은 region을 바꾸면서 DPA가 할당됐는지도 읽어야 하므로 둘 다 필요합니다. `attach_target()`(2110행)은 region 잠금을 쓰기로 잡은 뒤 DPA 잠금을 읽기로 잡습니다.

v6.12에서 둘을 함께 잡는 곳은 모두 **region 먼저, DPA 나중**입니다(`core/region.c:2117~2123`, `core/mbox.c:882~883`, `core/memdev.c:231~235` 등, commit 경로의 `core/region.c:365` → `core/hdm.c:666`). 새 코드가 DPA 잠금을 쥔 채 region 잠금을 기다리면, 반대 순서로 잡은 스레드와 서로를 기다리는 교착 상태가 될 수 있습니다. region 쪽 함수에는 `lockdep_assert_held_write(&cxl_region_rwsem)`이 `region.c`에 6곳, `hdm.c`에 1곳 있지만, lockdep을 켠 디버그 커널에서만 검사합니다.

## 정리

- `mem0`은 장치가 응답한다는 뜻이고, `endpointN`이 있어야 호스트까지 이어진 것입니다. 만드는 모듈이 달라서 한쪽만 있을 수 있습니다.
- `cxl_bus_probe()`의 dynamic debug 한 줄이 CXL 객체 전체의 probe 결과를 보여 줍니다. 다만 모든 -6이 고장은 아닙니다. 플랫폼 드라이버를 기다리는 -6과 막 만든 region의 -6은 정상입니다.
- region 쓰기의 `ENXIO`는 이 실험에서만 다섯 가지 원인으로 나왔습니다. errno가 아니라 메시지와 `config state`로 구분합니다.
- 펌웨어가 만든 region은 호스트 브리지와 스위치마다 같은 범위의 decoder가 있고, root decoder의 창이 그 범위를 포함해야 완성됩니다. 실패해도 endpoint probe는 성공으로 끝납니다.
- `/proc/iomem`에 `region0`만 보이면 commit 전일 수도, kmem이 붙지 않은 것일 수도 있습니다. `region0/commit`과 `dax0.0`의 `driver` 링크로 가릅니다.

## 다음 장 예고

Kernel Debugging 시리즈의 CXL 이야기는 여기까지입니다. 살아 있는 시스템이 아니라 죽은 뒤의 메모리 덤프에서 같은 구조체를 읽는 방법은 [Postmortem Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)로, 연결은 됐는데 메모리 내용이 의심스러운 경우는 [Memory Diagnostics Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)으로 이어집니다.

## 소스 기준과 실행 범위

파일과 줄 번호는 모두 Linux **v6.12**(kernel.org `linux-6.12.tar.xz`)입니다. 실행은 QEMU 11.2.0(TCG)의 Debian 13 arm64 게스트, 커널 6.12.122+deb13-arm64에서 했습니다. 두 버전의 `mem.c`와 `port.c`는 같고, `pci.c`·`acpi.c`·`cxl.h`와 `core/`의 여러 파일은 안정판 수정이 들어가 줄 번호와 일부 함수가 다릅니다. 예를 들어 6.12.122의 `cxl_pci_probe()`는 `cxl_event_config()`를 PMU 등록보다 먼저 부르고, `cxl_decoder_commit()`은 `commit_end`를 commit이 성공한 뒤에 올립니다. `cxl_root_decoder`의 `range_lock`은 `regions_lock`으로 바뀌었습니다. 본문에서 멈춘 줄로 든 분기는 두 버전에 모두 있습니다.

CXL 장치는 다음 옵션으로 붙였고, 두 번째 펌웨어 실험에서만 `pxb-cxl`에 `hdm_for_passthrough=true`를 더했습니다.

```bash
-M virt,gic-version=3,cxl=on -m 2g,maxmem=8g,slots=4 -smp 2 -accel tcg -cpu max \
-object memory-backend-ram,id=vm0,share=on,size=256M \
-device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
-device cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2 \
-device cxl-upstream,port=8,bus=rp0,id=us0,addr=0.0,multifunction=on \
-device cxl-downstream,port=0,bus=us0,id=dp0,chassis=0,slot=4 \
-device cxl-downstream,port=1,bus=us0,id=dp1,chassis=0,slot=5 \
-device cxl-type3,bus=dp0,volatile-memdev=vm0,id=t0,sn=0x10 \
-M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G
```

실제 CXL 하드웨어는 쓰지 않았고, 펌웨어가 만든 region도 스크립트로 흉내 낸 것입니다. trace의 시간은 TCG 에뮬레이션 값이라 싣지 않았습니다.

## 관련 항목

- [Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug) — 이 글에서 쓴 ftrace·dynamic debug·drgn을 켜는 방법
- [CXL Ch 11: Linux drivers/cxl 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver) — mailbox 반환값, 캐시 무효화, 오류 복구
- [Modern Embedded Recipes 11-17: Linux CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) — 소스 없이 명령만으로 층을 좁히는 절차, x86에서 commit 성공
- [Modern Embedded Recipes 11-16: QEMU CXL 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation) — 실험용 가상 머신 만들기
- [Linux v6.12 CXL sysfs ABI 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl) — 각 sysfs 파일의 공식 설명
