---
title: "Ch 12: QEMU CXL 에뮬레이션 — 모델 구성과 게스트 검증"
slug: "embedded/hardware/cxl/chapter12-qemu-emulation"
date: 2026-05-16T09:12:00
description: "QEMU 게스트에서 CXL 메모리가 보이지 않을 때 설정, ACPI 표, 드라이버, region commit 가운데 어디서 멈췄는지 찾고, QEMU에서 통과한 결과 중 실제 장치에서 다시 확인할 것을 가려냅니다."
series: "CXL 4.0 Internals"
seriesOrder: 12
tags: [cxl, qemu, emulation, type-3, dev-workflow]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **게스트에서 CXL 메모리가 안 보이면 QEMU 설정, ACPI 표, 드라이버, region commit 순서로 확인합니다.** 앞의 셋이 정상인데 commit만 실패했다면, QEMU 설정이 아니라 게스트 커널이 CPU 캐시를 비우지 못하는 것이 원인일 수 있습니다. 로그 한 줄로 구별됩니다. 거꾸로 QEMU에서 통과했다고 실제 장치에서도 통과하지는 않습니다. 이 모델은 decoder 설정이 말이 되는지 검사하지 않고 commit을 받아 줍니다.

## 어떤 문제를 푸는가

CXL 드라이버를 공부하거나 고치려는데 CXL 카드가 없습니다. QEMU로 256 MB짜리 메모리 장치 두 대를 만들고 Linux를 부팅했더니, 장치는 목록에 나오는데 쓸 수 있는 메모리는 1바이트도 늘지 않았습니다. 어디가 잘못됐을까요?

의심할 곳은 넷입니다. QEMU에 준 옵션, 펌웨어가 커널에 넘긴 표, 드라이버, 메모리 구간을 켜는 마지막 단계입니다. 이 글은 이 상황 하나를 끝까지 따라가며 두 질문에 답합니다. **어느 단계에서 멈췄는지 어떻게 찾는가**, 그리고 **여기서 얻은 결과를 실제 장치에도 믿고 쓸 수 있는가**입니다.

실행 환경은 Apple Silicon Mac의 QEMU 11.1.3과 Debian 13 arm64 게스트입니다. 게스트 커널은 6.12.118(일부 출력은 6.12.116), `cxl` 명령은 81입니다. QEMU는 TCG(Tiny Code Generator), 곧 하드웨어 가상화 없이 명령을 소프트웨어로 번역해 실행하는 방식으로 돌렸습니다. x86 게스트에서 장치 한 대로 시작해 메모리로 쓰는 데까지 가는 절차는 [Modern Embedded Recipes 11-16](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)에 있습니다.

## 이 판의 모델과 지원 범위

QEMU 11.1.3이 흉내 내는 CXL 부품은 다음과 같습니다. 문제가 생겼을 때 열어 볼 소스도 함께 적었습니다.

| 부품 | QEMU 이름 | 소스 |
|---|---|---|
| host bridge | `pxb-cxl` | `hw/pci-bridge/pci_expander_bridge.c` |
| root port | `cxl-rp` | `hw/pci-bridge/cxl_root_port.c` |
| switch | `cxl-upstream`, `cxl-downstream` | `hw/pci-bridge/cxl_upstream.c`, `cxl_downstream.c` |
| 메모리 장치(Type 3) | `cxl-type3` | `hw/mem/cxl_type3.c` |
| switch의 관리 창구 | `cxl-switch-mailbox-cci` | `hw/cxl/switch-mailbox-cci.c` ([Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric)에서 사용) |
| CXL에 내줄 주소 구간 | `-M cxl-fmw.N.*` | `hw/cxl/cxl-host.c` |
| ACPI 표 | 자동 생성 | `hw/acpi/cxl.c` |

CXL.cache를 쓰는 Type 1과 Type 2 장치의 모델은 없습니다. [QEMU 문서](https://gitlab.com/qemu-project/qemu/-/blob/v11.1.3/docs/system/devices/cxl.rst)는 일관성 프로토콜을 흉내 내지 않는다고 밝힙니다.

`cxl-type3`에는 이 글에서 켜지 않은 속성도 있습니다. 이름만 보고 기능 전체가 있다고 생각하기 쉬우므로 뜻과 다루는 곳을 정리해 둡니다.

| 속성 | 뜻 | 다루는 곳 |
|---|---|---|
| `x-256b-flit`, `hdm-db` | 256B flit으로 협상됐다고 표시, HDM-DB 메모리로 표시 | [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format), [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model) |
| `volatile-dc-memdev`, `num-dc-regions` | 용량을 실행 중에 늘리고 줄이는 장치(DCD, Dynamic Capacity Device) | [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric) |
| `x-speed`, `x-width` | 링크 속도와 폭의 표시값 | [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features) |

## 이 시리즈의 구성: switch 아래 Type 3 두 대

이 글의 게스트는 아래 스크립트로 띄웁니다. 다른 장도 이 스크립트에서 몇 줄만 바꿔 씁니다. switch 하나에 휘발성 메모리 장치와 영속(persistent) 메모리 장치를 하나씩 답니다.

디스크는 `CXL_GUEST_DISK`로 지정합니다. 원본 이미지를 직접 쓰지 말고, 그 이미지를 바탕으로 만든 버려도 되는 qcow2 overlay를 줍니다. `CXL_LAB`은 영속 메모리의 내용과 LSA(Label Storage Area, 영속 메모리의 구획 정보를 적는 공간)가 파일로 남는 디렉터리입니다.

```bash title="qemu-cxl-switch.sh"
set -e
: "${CXL_GUEST_DISK:?set the disposable qcow2 path}"
: "${CXL_LAB:?set a dedicated run directory}"
mkdir -p "$CXL_LAB"
exec qemu-system-aarch64 -nographic -monitor none -nic none \
  -M virt,gic-version=3,cxl=on \
  -m 2g,maxmem=8g,slots=4 -smp 4 -accel tcg -cpu max \
  -bios /opt/homebrew/share/qemu/edk2-aarch64-code.fd \
  -qmp "unix:$CXL_LAB/qmp.sock,server=on,wait=off" \
  -drive "if=none,id=os,format=qcow2,file=$CXL_GUEST_DISK" \
  -device virtio-blk-pci,drive=os \
  -object memory-backend-ram,id=vmem0,share=on,size=256M \
  -object memory-backend-file,id=pmem1,share=on,mem-path="$CXL_LAB/pmem1.raw",size=256M \
  -object memory-backend-file,id=lsa1,share=on,mem-path="$CXL_LAB/lsa1.raw",size=1M \
  -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
  -device cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2 \
  -device cxl-upstream,bus=rp0,id=us0 \
  -device cxl-downstream,port=0,bus=us0,id=dsp0,chassis=0,slot=4 \
  -device cxl-downstream,port=1,bus=us0,id=dsp1,chassis=0,slot=5 \
  -device cxl-type3,bus=dsp0,volatile-memdev=vmem0,id=cxl-vmem0,sn=0x10 \
  -device cxl-type3,bus=dsp1,persistent-memdev=pmem1,lsa=lsa1,id=cxl-pmem1,sn=0x11 \
  -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G "$@"
```

`-bios` 경로는 Homebrew로 설치한 위치이므로 다른 환경에서는 바꿉니다. macOS의 하드웨어 가상화인 HVF(Hypervisor.framework)로 바꾸는 것은 권하지 않습니다. CXL을 켠 arm64 게스트가 150초 동안 펌웨어 출력조차 내지 않은 [기록](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation#처음-세울-때-걸리는-함정)이 있습니다.

부품 하나에 이름이 셋 생깁니다. 스크립트의 `id`, 게스트의 PCI 주소, Linux CXL 드라이버가 붙이는 이름입니다. 로그를 읽을 때 자주 헷갈리므로 그림에 함께 적었습니다.

![host bridge cxl.1에서 root port rp0, switch upstream us0을 지나 downstream dsp0과 dsp1로 갈라지고, 각각 Type 3 장치 0f:00.0(mem0, volatile)과 10:00.0(mem1, persistent)에 닿는 구성. host bridge는 port1, switch는 port2](/images/blog/cxl/diagrams/ch12-topology.svg)

`bus_nr=12`가 16진수로 버스 `0c`가 되고, 그 아래로 번호가 하나씩 붙습니다. `lspci -nn`에서 switch는 `19e5:a128`과 `19e5:a129`, Type 3는 `8086:0d93`으로 나옵니다. QEMU가 정한 번호일 뿐 그 회사의 제품이 있다는 뜻은 아닙니다.

## 어디서 멈췄는지 찾는 순서

앞 단계가 실패하면 뒤 단계는 볼 필요가 없습니다. 위에서부터 내려가며 처음 어긋난 줄부터 살핍니다.

| 단계 | 확인하는 명령 | 정상이면 | 아니면 의심할 곳 |
|---|---|---|---|
| 1. QEMU 시작 | 실행 자체 | 게스트가 부팅함 | 오류 문구가 가리키는 옵션 |
| 2. ACPI 표 | `acpidump -n CEDT -b`, `iasl -d cedt.dat` | host bridge와 주소 구간이 하나씩 나옴 | `cxl=on`, `cxl-fmw` |
| 3. PCI와 드라이버 | `lspci -nn`, `ls /sys/bus/cxl/devices/` | 장치 두 대와 `mem0`, `mem1` | `cxl_pci` 등 CXL 모듈 |
| 4. 연결 구조 | `cxl list -vvv` | `mem0`과 `mem1`이 `port2` 아래에 있음 | `-device`의 `bus=` 지정 |
| 5. region commit | `cxl create-region -m -d decoder0.0 -t ram mem0` | region이 켜짐 | 커널 로그의 캐시 동기화 오류 |

### 1단계: QEMU가 시작을 거부합니다

잘못된 옵션은 게스트가 뜨기 전에 걸러집니다. 위 스크립트에서 한 군데씩 바꿔, 빈 디스크와 `-S`(CPU를 멈춘 채 시작)로 실행한 결과입니다.

| 바꾼 것 | 오류 문구(종료 코드 1) |
|---|---|
| `cxl=on`을 `cxl=off`로 | `CXL host bridges present, but cxl=off` |
| 주소 구간을 257 MB로 | `Size of a CXL fixed memory window must be a multiple of 256MiB` |
| host bridge 두 개에 같은 `bus_nr=12` | `Bus 12 is already in use` |
| Type 3에 `x-speed=128` | `Parameter 'x-speed' does not accept value '128'` |

마지막 줄은 오타가 아니라 모델의 한계입니다. 이 판이 아는 링크 속도는 64 GT/s까지입니다(`qapi/common.json:118-119`).

### 2단계: 펌웨어가 넘긴 표를 봅니다

커널은 CXL host bridge가 어디 있고 어느 주소를 CXL에 써도 되는지를 ACPI의 CEDT(CXL Early Discovery Table)에서 읽습니다. QEMU가 표를 만들고 게스트의 펌웨어가 설치합니다.

게스트에서 표를 풀면 `Associated host bridge : 0000000C`가 나옵니다. `0C`는 스크립트의 `bus_nr=12`입니다. QEMU가 host bridge의 번호로 버스 번호를 그대로 쓰기 때문입니다(`hw/acpi/cxl.c:118-119`). 주소 구간은 `0x10000000000`(1 TB)에서 시작하는 4 GB로, `cxl-fmw.0.size=4G`와 같습니다. 이처럼 스크립트의 값이 표에 그대로 보이면 이 단계는 통과입니다.

이 4 GB는 주소를 비워 둔 것이지 메모리가 아닙니다. 장치 용량은 합쳐서 512 MB입니다. 표의 각 필드는 [Bootloader Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)에서 바이트 단위로 풉니다.

## Guest Linux에서 확인한 것

3단계부터는 게스트 안의 일입니다. PCI 장치 두 대에 `cxl_pci` 드라이버가 붙고 `mem0`과 `mem1`이 생겼습니다. 용량은 `mem0`이 `ram_size`, `mem1`이 `pmem_size`로 나옵니다. 스크립트의 `volatile-memdev`와 `persistent-memdev`를 드라이버가 구분했다는 뜻입니다. 오래된 예제의 `memdev=`는 영속 메모리로 취급되므로 휘발성 메모리를 원하면 쓰지 않습니다.

4단계의 `cxl list -vvv`에서 연결 구조만 남기면 다음과 같습니다. 위 그림과 맞춰 봅니다.

```json
"ports:root0":[ { "port":"port1", "host":"pci0000:0c", "depth":1, "nr_dports":1,
  "ports:port1":[ { "port":"port2", "host":"0000:0d:00.0", "depth":2, "nr_dports":2,
    "dports":[ { "dport":"0000:0e:00.0", "id":0 }, { "dport":"0000:0e:01.0", "id":1 } ],
    "endpoints:port2":[
      { "endpoint":"endpoint4", "host":"mem1", "parent_dport":"0000:0e:01.0", "depth":3 },
      { "endpoint":"endpoint3", "host":"mem0", "parent_dport":"0000:0e:00.0", "depth":3 } ] } ] } ]
```

`mem0`이 `0e:00.0` 아래에, `mem1`이 `0e:01.0` 아래에 있으니 여기까지도 정상입니다. 그런데 이때 모든 decoder는 꺼져 있고 늘어난 메모리는 0입니다. 장치를 찾은 것과 그 메모리에 주소를 준 것은 다른 일이기 때문입니다.

### 5단계: region commit에서 멈춥니다

CPU가 주소로 장치 메모리를 읽으려면 길목마다 있는 HDM decoder(주소를 장치에 나누어 주는 레지스터)를 켜야 합니다. Linux에서는 region을 만들고 commit하는 일입니다. [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)의 순서대로 `mem0`에 256 MB region을 만들자 설정값은 모두 채워졌지만 commit이 실패했습니다. 원인은 `cxl` 명령의 출력이 아니라 `dmesg | tail`에 있습니다.

```text
cxl region0: Failed to synchronize CPU cache state
```

돌아온 오류는 `-ENXIO`, 화면에는 `No such device or address`로 나옵니다. 이 번호만으로는 원인을 알 수 없습니다. 장치를 다 지정하지 않은 region을 commit해도 같은 오류가 나기 때문입니다. 이때는 커널 로그가 남지 않으므로(`drivers/cxl/core/region.c:375-379`) 위의 로그가 있는지로 구별합니다. 장치가 없다는 말처럼 들려서 QEMU 옵션을 다시 뒤지기 쉽지만 장치는 멀쩡합니다. 드라이버는 region을 켜기 전에 CPU 캐시를 비웁니다. 같은 주소에 연결된 내용이 바뀌면 캐시에 남은 예전 값이 틀린 값이 되기 때문입니다. v6.12에서 이 기능을 갖춘 아키텍처는 x86뿐이라(`arch/x86/Kconfig:76`), arm64 커널은 decoder를 켜기 전에 돌아섭니다(`drivers/cxl/core/region.c:226-243`).

처음의 질문에 답이 나왔습니다. QEMU 설정, ACPI 표, 드라이버 연결은 모두 정상이고, 멈춘 곳은 게스트 커널의 안전장치입니다. 다음 단계로 넘어가는 길은 목적에 따라 다릅니다.

| 방법 | 언제 |
|---|---|
| `CONFIG_CXL_REGION_INVALIDATION_TEST=y`로 커널을 다시 빌드 | arm64 게스트에서 region 이후의 코드를 봐야 할 때. 캐시를 비우지 않고 넘어가는 시험용 옵션이라 버려도 되는 게스트에서만 씀 |
| x86 게스트를 TCG로 띄우고 `-cpu max,-hypervisor`로 hypervisor bit를 숨김 | 커널을 다시 빌드하고 싶지 않을 때. [11-16](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)에서 NUMA node로 올리는 데까지 성공 |

새 커널로 올리는 것만으로는 풀리지 않습니다. Linux 7.4의 arm64에는 캐시를 비우는 공통 틀이 들어왔지만, 그 일을 할 하드웨어의 드라이버가 등록되어야 동작합니다. 소스의 주석은 VM처럼 캐시를 비울 수 없는 기계에는 등록할 것이 없어 검사가 늘 거짓이 된다고 적습니다([`lib/cache_maint.c` 130~131행](https://github.com/torvalds/linux/blob/v7.4/lib/cache_maint.c#L127-L137)).

x86도 VM이면 막힐 수 있습니다. v6.12의 [Kconfig 도움말](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/Kconfig#L131-L144)은 캐시를 통째로 비우는 `wbinvd` 명령을 가상화하지 않은 x86에서만 쓴다고 설명합니다. 실제 서버에서 되는 일이 VM에서만 막히는 경우이므로, 이 실패를 근거로 "이 장치로는 region을 만들 수 없다"고 결론 내리면 안 됩니다.

## 오류는 일부러 넣어야 나옵니다

드라이버의 오류 처리 코드는 오류가 나야 실행됩니다. 실제 장치에서 메모리 오류를 원하는 때에 내기는 어렵지만, QEMU에서는 명령 하나로 됩니다. 스크립트가 연 `qmp.sock`에 QMP(QEMU Machine Protocol) 명령을 JSON으로 보냅니다. Mac의 다른 터미널에서 `nc -U "$CXL_LAB/qmp.sock"`로 연결하고 JSON을 한 줄씩 붙여 넣습니다. 먼저 `qmp_capabilities`를 보내야 다른 명령을 받습니다. 다음은 `mem0`의 `0x1000`부터 128바이트가 손상됐다고 표시하는 명령입니다.

```json
{"execute": "qmp_capabilities"}
{"execute": "cxl-inject-poison", "arguments": {"path": "/machine/peripheral/cxl-vmem0", "start": 4096, "length": 128}}
```

`path`의 끝은 스크립트의 `id`입니다. 시작 주소와 길이는 64의 배수여야 합니다. 이 시리즈에서 쓴 명령과 게스트에서 본 결과는 다음과 같습니다.

| 명령 | 게스트에서 보인 것 |
|---|---|
| `cxl-inject-poison` | `cxl list -L`의 `media_errors`에 `"source":"Internal"` |
| `cxl-inject-general-media-event` | trace event `cxl_general_media` |
| `cxl-inject-dram-event` | trace event `cxl_dram` |
| `cxl-inject-correctable-error` | AER mask를 푼 뒤 `CorrIntErr`와 `cxl_aer_correctable_error` |
| `cxl-inject-uncorrectable-errors` | AER mask를 푼 뒤 frozen, slot reset, resume |

아래 두 명령은 그냥 넣으면 로그에 아무것도 나오지 않습니다. 이 구성의 게스트에서는 해당 오류의 보고가 mask에 막혀 있기 때문입니다. mask를 푸는 방법과 복구 로그는 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에, 각 이벤트를 읽는 법은 [Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)와 [메모리 진단 Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

장치가 지원하지 않는 명령도 있습니다. `cxl list -H`에 건강 정보가 비어 나오는 것은 드라이버의 버그가 아니라, 이 모델이 Get Health Info 명령을 구현하지 않아서입니다.

## QEMU에서 통과한 것을 어디까지 믿을까

이제 두 번째 질문입니다. region을 만드는 코드를 고쳐서 QEMU에서 성공했다면 실제 카드에서도 될까요?

QEMU가 겉모습만 흉내 내는 것은 아닙니다. 주소가 어느 장치의 몇 번지로 가는지를 게스트가 쓴 decoder 값으로 정합니다. 다만 정하는 때가 둘로 나뉩니다. 이 글처럼 장치 하나가 구간 전체를 맡으면, commit할 때 경로를 한 번 확인하고 그 구간을 장치 메모리에 곧바로 연결합니다(`hw/cxl/cxl-host.c:317-323`). 이후의 읽기와 쓰기에서는 decoder를 다시 보지 않습니다. 여러 장치가 주소를 번갈아 맡는 interleave 구간이면 접근할 때마다 host bridge, switch, 장치의 decoder로 계산합니다(`hw/cxl/cxl-host.c:165-262`, `hw/mem/cxl_type3.c:1159-1228`).

그러나 장치라면 검사할 것을 모델은 그냥 넘깁니다. 장치 쪽 commit 함수에는 decoder 설정이 가능한 값인지 검사하라는 TODO가 남아 있고, 바로 다음 두 줄이 오류 bit를 지우고 성공 bit를 켭니다(`hw/mem/cxl_type3.c:428-430`). host bridge와 switch도 검사 없이 성공으로 답합니다(`hw/cxl/cxl-component-utils.c:138-140`). **장치가 commit을 거절했을 때 되돌리는 코드는 이 모델로 시험할 수 없습니다.** 거절이 일어나지 않기 때문입니다.

쓰기만 해 보고 성공으로 판단하는 것도 위험합니다. 주소를 맡은 장치를 찾지 못했을 때 읽기는 오류가 되지만, 쓰기는 조용히 사라지고 성공으로 끝납니다(`hw/cxl/cxl-host.c:474-495`). 그래서 쓴 값을 다시 읽어 봐야 합니다.

그런데 주소 하나에 쓰고 읽어서 같은 값이 나왔다고 주소 계산이 맞는 것은 아닙니다. 쓸 때와 읽을 때 **똑같이 틀린 곳**으로 가도 값은 같습니다. interleave 구간의 주소 계산은 다음 순서로 확인합니다.

1. 메모리 장치를 모두 `memory-backend-file`로 만듭니다. 스크립트에서는 영속 메모리만 `pmem1.raw` 파일로 남습니다.
2. 구간 전체에 64 B마다 서로 다른 값(예를 들면 그 주소)을 쓰고, 다 쓴 뒤에 처음부터 다시 읽습니다. 두 주소가 한 곳으로 겹쳤다면 여기서 드러납니다.
3. Mac에서 `xxd -s <장치 안의 주소> -l 16 "$CXL_LAB/pmem1.raw"`처럼 파일을 열어, 값이 예상한 장치의 예상한 위치에 있는지 봅니다. 간격을 모든 decoder에 똑같이 잘못 적은 경우는 2번을 통과하고 여기서만 드러납니다.

확인하려는 일에 맞춰 정리하면 다음과 같습니다.

| 확인하려는 것 | QEMU 결과 | 이유와 다음 할 일 |
|---|---|---|
| ACPI 표 해석, 드라이버 연결, 명령 처리 순서 | 쓸 수 있음 | 게스트의 커널 코드가 그대로 실행됨 |
| interleave 주소 계산 | 장치 쪽 파일의 예상한 위치에 값이 있으면 쓸 수 있음 | 모델이 decoder 값으로 계산함. 쓰고 다시 읽는 것만으로는 부족함 |
| 오류 이벤트의 해석 | 형식까지만 | 실제 장치가 언제 어떤 값을 내는지는 장치 문서로 확인 |
| 잘못된 decoder 설정을 장치가 거절하는지 | 쓸 수 없음 | 모델이 검사하지 않음 |
| 캐시를 비우는 코드가 빠졌는지 | 쓸 수 없음 | 캐시를 흉내 내지 않아 빠져도 티가 나지 않음([Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)) |
| 링크 협상, 지연, 대역폭 | 쓸 수 없음 | 링크가 없음. 속도와 폭은 표시값 |

판단 기준은 하나입니다. **커널이 무엇을 하는지는 QEMU로 보고, 장치가 어떻게 답하는지는 실제 장치로 봅니다.**

### 드라이버의 분기만 보려면 cxl_test를 씁니다

커널 소스의 `tools/testing/cxl/`에는 CXL 드라이버를 가짜 함수와 함께 다시 빌드해, QEMU의 CXL 장치 없이 커널 안에 가짜 구성을 만드는 모듈이 있습니다. 실제 PCI 열거와 레지스터를 거치지 않는 대신, 장치의 답을 코드로 정할 수 있습니다. PCI 열거나 ACPI 표가 궁금하면 QEMU, 드라이버의 분기 하나가 궁금하면 `cxl_test`가 맞습니다. 이 시리즈에서는 `cxl_test`를 실행하지 않았으며, 빌드와 적재 명령은 [11-16](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation#커널-모듈을-고쳐-가며-쓰기)에 있습니다.

## 정리

- CXL 메모리가 안 보이면 QEMU 시작, CEDT, 드라이버, 연결 구조, region commit을 차례로 보고 처음 어긋난 곳부터 살핍니다.
- `mem0`이 보여도 늘어난 메모리는 아직 0입니다. region을 commit해야 주소가 생깁니다.
- `No such device or address`와 `Failed to synchronize CPU cache state`가 함께 나오면 장치가 아니라 게스트 커널의 캐시 처리에서 멈춘 것입니다. 로그 없이 오류만 나오면 region 설정이 덜 된 것부터 의심합니다. arm64 VM에서는 7.4까지 커널을 올려도 풀리지 않습니다.
- QEMU는 decoder 설정을 검사하지 않고, 갈 곳 없는 쓰기를 조용히 버립니다. 쓴 값은 다시 읽고, 주소 계산은 장치 쪽 파일까지 열어 확인합니다.
- 장치가 거절하는 경우, 캐시, 링크, 성능은 실제 장치에서 다시 확인합니다.

다음 [Ch 13: Switching·Fabric Manager](/blog/embedded/hardware/cxl/chapter13-switching-fabric)에서는 이 구성의 메모리 장치를 DCD로 바꾸고, 관리 소프트웨어가 메모리를 붙였다고 답한 뒤 host가 언제부터 쓸 수 있는지 확인합니다.

## 관련 항목

- [Ch 11: Linux CXL 드라이버](/blog/embedded/hardware/cxl/chapter11-linux-driver) — region commit이 멈춘 자리의 코드와 오류 복구 로그
- [Modern Embedded Recipes 11-16: QEMU CXL Type 3 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation) — x86 게스트에서 System RAM으로 올리는 데까지의 절차
- [Kernel Debugging Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug) — 드라이버가 어디까지 진행했는지 추적하는 방법

## 시리즈 자료 출처 안내

- [QEMU v11.1.3 CXL 문서](https://gitlab.com/qemu-project/qemu/-/blob/v11.1.3/docs/system/devices/cxl.rst) — 지원 범위, `memdev`의 폐기 예정
- QEMU v11.1.3 소스: [`hw/cxl/cxl-host.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/cxl/cxl-host.c), [`hw/mem/cxl_type3.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c), [`hw/cxl/cxl-component-utils.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/cxl/cxl-component-utils.c), [`hw/acpi/cxl.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/acpi/cxl.c), [`qapi/cxl.json`](https://github.com/qemu/qemu/blob/v11.1.3/qapi/cxl.json)
- Linux v6.12 [`drivers/cxl/core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L243)와 `tools/testing/cxl/`, Linux v7.4 `lib/cache_maint.c`

시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
