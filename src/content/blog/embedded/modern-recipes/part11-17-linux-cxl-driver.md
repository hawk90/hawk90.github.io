---
title: "Linux CXL 드라이버 분석 — cxl_pci·cxl_core·region·DAX"
slug: "embedded/modern-recipes/part11-17-linux-cxl-driver"
date: 2026-06-18T09:03:00
description: "CXL 메모리 카드가 lspci에는 보이는데 용량이 늘지 않을 때, 어느 층에서 멈췄는지 찾고 나중에 뺄 수 있게 올리는 방법."
series: "Modern Embedded Recipes"
seriesOrder: 152
tags: [recipes, linux, cxl, kernel-driver, dax, sysfs]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **카드가 `lspci`에 보이는데 메모리가 늘지 않으면, PCI부터 NUMA 노드까지 다섯 층 가운데 처음으로 비어 있는 층을 찾습니다.** 나중에 뺄 메모리라면 region을 만들기 전에 online 정책도 정해야 합니다.

## 카드는 보이는데 free는 그대로입니다

서버에 CXL 메모리 카드를 꽂았습니다. `lspci`에는 나오는데 `free -h`의 총량은 그대로입니다. 오류 메시지도 없습니다.

카드가 메모리가 되기까지 커널은 객체를 차례로 만듭니다. 앞의 객체가 없으면 뒤의 것은 만들어지지 않을 뿐이라, 오류 대신 빈 디렉터리만 남기 쉽습니다. 그래서 오류를 찾기보다 어디까지 만들어졌는지를 봅니다.

![CXL 메모리가 만들어지는 다섯 층. PCI 장치에서 mem0이, 펌웨어의 CEDT 표에서 root0과 port1이 나온다. 둘이 만나 endpoint2가 되고, region0과 dax0.0을 거쳐 NUMA 노드 1이 된다](/images/blog/modern-recipes/diagrams/part11-17-cxl-layers.svg)

그림에서 볼 것은 출발점이 둘이라는 점입니다. 카드 쪽이 멀쩡해도 펌웨어 표가 없으면 3층에서 멈춥니다. 그림의 이름은 다음과 같습니다.

| 이름 | 뜻 |
|---|---|
| CEDT(CXL Early Discovery Table) | 펌웨어가 주는 ACPI 표. CXL 메모리에 쓸 주소 범위가 들어 있음 |
| decoder | 어떤 주소 범위를 어디로 보낼지 정하는 설정. root, port, 장치에 각각 있음 |
| DPA(Device Physical Address) | 카드 안에서의 주소 |
| region | 세 곳의 decoder를 같은 주소 범위로 묶은 것. 이때부터 CPU가 접근할 수 있음 |
| DAX(Direct Access) 장치 | region을 커널에 메모리로 넘기는 통로. `dax0.0`처럼 보임 |
| NUMA(Non-Uniform Memory Access) 노드 | CPU에서의 거리가 다른 메모리를 커널이 나눠 관리하는 단위. CXL 메모리는 CPU가 없는 노드로 나타남 |

이 글의 터미널 출력은 [11-16](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)의 QEMU 11.1.3 가상 머신(VM)에서 얻었습니다. Debian 13 x86_64, 커널 6.12.116, `cxl` 81입니다. 카드가 하나라서 이름이 짧습니다. 서버에서는 숫자가 다릅니다.

## 처음으로 비어 있는 층을 찾습니다

다섯 층을 1층부터 확인하는 스크립트입니다. 읽기만 하므로 운영 중인 서버에서도 돌릴 수 있습니다. root로 실행합니다.

```sh title="cxl_where.sh"
#!/bin/sh
# Print the first missing layer between the PCI slot and usable memory.
# Read only. Run as root: /proc/iomem hides addresses from other users.
# SYS and IOMEM can point to copies for testing.
S=${SYS:-/sys}
IOMEM=${IOMEM:-/proc/iomem}
C=$S/bus/cxl/devices

ok()   { echo "$1 ok    $2"; }
stop() { echo "$1 STOP  $2"; exit 1; }
is_ram() {                         # is any "System RAM" inside region $1?
    lo=$(($(cat "$1/resource")))
    hi=$((lo + $(cat "$1/size") - 1))
    while IFS=' -' read -r a b _ name; do
        case $name in "System RAM"*) ;; *) continue ;; esac
        [ $((0x$a)) -le "$hi" ] && [ $((0x$b)) -ge "$lo" ] && return 0
    done < "$IOMEM"
    return 1
}
first() {                          # first existing path, or nothing
    for p in "$@"; do
        [ -e "$p" ] && echo "$p" && return
    done
}

dev=
for c in "$S"/bus/pci/devices/*/class; do
    [ "$(cat "$c" 2>/dev/null)" = 0x050210 ] && dev=${c%/class} && break
done
[ -n "$dev" ] || stop 1 "no PCI function with class 0x050210"
ok 1 "${dev##*/}"

[ -L "$dev/driver" ] || stop 2 "no driver on ${dev##*/}"
mem=$(first "$C"/mem*)
[ -n "$mem" ] || stop 2 "driver bound, but no memN"
ok 2 "${mem##*/}"

root=$(first "$C"/root*)
[ -n "$root" ] || stop 3 "no rootN: cxl_acpi or the CEDT table"
ep=$(first "$C"/endpoint*)
[ -n "$ep" ] || stop 3 "no endpointN: see dmesg for the failed probe"
ok 3 "${root##*/} ${ep##*/}"

reg=$(first "$C"/region*)
[ -n "$reg" ] || stop 4 "no regionN: not created yet"
[ "$(cat "$reg/commit")" = 1 ] || stop 4 "${reg##*/} is not committed"
[ -L "$reg/driver" ] || stop 4 "${reg##*/} is committed but not bound"
ok 4 "${reg##*/}"

dax=$(first "$reg"/dax_region*/dax[0-9]*)
if [ -z "$dax" ]; then
    is_ram "$reg" || stop 5 "no daxN.M under ${reg##*/}"
    ok 5 "${reg##*/} is already System RAM (set up by the firmware)"
    exit 0
fi
drv=$(basename "$(readlink "$dax/driver")")
[ "$drv" = kmem ] || stop 5 "${dax##*/} driver is '$drv', not kmem"
n=$(cat "$dax/target_node")
on=0; mov=0
for m in "$S/devices/system/node/node$n"/memory*; do
    [ "$(cat "$m/state" 2>/dev/null)" = online ] || continue
    on=$((on + 1))
    [ "$(cat "$m/valid_zones")" = Movable ] && mov=$((mov + 1))
done
[ "$on" -gt 0 ] || stop 5 "node$n has no online memory block"
ok 5 "${dax##*/} node$n: $on blocks online, $mov movable"
```

region까지는 만들었는데 메모리가 online되지 않은 상태를 흉내 낸 가짜 `/sys`에서는 이렇게 멈춥니다.

```text
$ sh cxl_where.sh
1 ok    0000:0d:00.0
2 ok    mem0
3 ok    root0 endpoint2
4 ok    region0
5 STOP  node1 has no online memory block
```

가짜 `/sys`로 열세 가지 상태를 만들어 멈추는 자리를 확인했고, 실제 카드에서는 돌려 보지 않았습니다. 층마다 이름이 가장 앞선 객체 하나만 보므로, 카드가 여러 장이면 `cxl list -v`로 카드마다 확인합니다.

BIOS가 카드의 주소 범위를 처음부터 일반 메모리로 넘긴 서버에서는 dax 장치가 없는 것이 정상입니다. 스크립트는 `/proc/iomem`을 보고 이 경우를 `already System RAM`으로 구분합니다. root가 아니면 `/proc/iomem`의 주소가 0으로 가려져 `no daxN.M`으로 잘못 멈춥니다.

`STOP`이 나온 층의 절로 갑니다. 그 층의 재료는 바로 앞 층이 만듭니다.

## 1층과 2층: 카드에 드라이버가 붙었는가

1층에서 멈추면 Linux의 CXL 드라이버를 볼 차례가 아닙니다. 슬롯, 전원, BIOS의 CXL 설정부터 봅니다. 보인다면 이런 모습입니다.

```text
$ lspci -nn | grep -i cxl
0d:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
$ lspci -vvv -s 0d:00.0 | grep -A3 "Designated Vendor-Specific"
	Capabilities: [100 v1] Designated Vendor-Specific: Vendor=1e98 ID=0000 Rev=3 Len=60: CXL
		PCIe DVSEC for CXL Devices
		CXLCap:	Cache- IO+ Mem+ MemHWInit+ HDMCount 1 Viral-
```

`-s`에는 카드의 주소를 줍니다. 이 VM에서 `0c:00.0`은 카드 위의 root port입니다. `Mem+`가 메모리 기능이 있다는 표시입니다. 이 정보는 DVSEC(Designated Vendor-Specific Extended Capability)라는 PCI 설정 영역에 있습니다. 드라이버가 이것을 찾지 못하면 `Device DVSEC not present, skip CXL.mem init` 경고를 남기고 메모리 초기화만 건너뜁니다.

2층은 `cxl_pci`가 맡습니다. `mem0`이 없으면 모듈부터 봅니다.

```text
$ lsmod | grep -E '^cxl' | awk '{print $1}'
cxl_acpi
cxl_mem
cxl_pci
cxl_pmem
```

`cxl_core`와 `cxl_port`가 없다고 빠진 것은 아닙니다. Debian 6.12는 둘을 커널에 넣어 빌드하므로 `lsmod`에 나오지 않습니다. `grep CXL /boot/config-$(uname -r)`에서 `=y`인지 봅니다. 모듈이 맞물리는 순서는 `modprobe`가 처리하므로 손으로 맞추지 않아도 됩니다.

드라이버는 붙었는데 `mem0`이 없다면 `dmesg | grep cxl_pci`를 봅니다. `mailbox timeout`은 카드의 펌웨어가 명령에 답하지 않았다는 뜻입니다. mailbox는 드라이버가 카드에 명령을 보내는 레지스터이고, 드라이버는 답을 약 2초 기다립니다. `mem0`이 있는데 `cxl list -H`가 멈춘 듯 늦을 때도 같은 메시지를 찾아봅니다.

## 3층: 카드와 펌웨어 표가 만났는가

정상이면 `root0`, `port1`, `endpoint2`가 모두 있습니다.

```text
$ ls /sys/bus/cxl/devices/
decoder0.0  decoder1.0  decoder2.0  decoder2.1  decoder2.2  decoder2.3  endpoint2  mem0  nvdimm-bridge0  port1  root0
```

`root0`이 없으면 펌웨어 쪽입니다. `/sys/firmware/acpi/tables/CEDT`가 있는지 보고, 없으면 BIOS 설정과 버전을 확인합니다. 표가 있는데도 `root0`이 없으면 `cxl_acpi` 모듈을 봅니다.

`root0`은 있는데 `endpoint2`가 없으면 둘을 잇다가 실패한 것입니다. VM에서 region을 만든 뒤 QEMU는 켜 둔 채 Linux만 다시 부팅하자 이 상태가 됐습니다.

```text
cxl_pci 0000:0d:00.0: Range register decodes outside platform defined CXL ranges.
cxl_mem mem0: endpoint2 failed probe
```

카드의 레지스터에 적힌 주소 범위가 CEDT의 범위 밖이라는 뜻입니다. QEMU의 카드가 앞선 부팅의 값을 그대로 들고 있었고, QEMU를 껐다 켜자 정상으로 돌아왔습니다. 실제 서버에서 같은 메시지가 나오면 재부팅 대신 전원을 완전히 껐다 켜 봅니다. 그래도 나오면 BIOS가 카드에 쓴 값과 CEDT가 어긋난 것이므로 서버 제조사에 두 줄을 함께 보냅니다.

메시지만으로 모자라면 [Kernel Debugging Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)의 방법으로 디버그 메시지를 켜고 드라이버를 다시 붙입니다. 다시 붙이는 동안 카드의 메모리는 쓸 수 없습니다.

## 4층: region은 직접 만들어야 할 수 있습니다

`endpoint2`까지 있고 region이 없다면 고장이 아닐 때가 많습니다. BIOS가 region을 만들어 두지 않은 서버에서는 관리자가 만듭니다. **나중에 뺄 메모리라면 이 명령을 치기 전에 [online 정책](#뺄-메모리는-만들기-전에-정합니다)부터 정합니다.**

```bash
cxl create-region -m -d decoder0.0 -t ram mem0
```

성공하면 `created 1 region`이 나오고 `commit`이 1이 됩니다. commit은 정한 주소 범위를 decoder에 쓰고 켜는 단계입니다. 실패하면 errno와 `dmesg` 끝을 함께 봅니다.

| 실패 | 뜻 | 할 일 |
|---|---|---|
| commit에서 `No such device or address`, dmesg에 `Failed to synchronize CPU cache state` | 커널이 이 CPU의 캐시를 비울 수 없음. VM에서 흔함 | [11-16의 해결법](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation#부팅-후-3분-검증) |
| commit에서 `Device or resource busy` | decoder를 번호 순서대로 켜지 않았거나, 카드가 내용을 지우는 중(sanitize) | 앞 번호의 region부터 만듦. 지우기가 끝나길 기다림 |
| `region0`은 있는데 `commit`이 0 | 만들다가 멈춘 것이 남음 | `cxl destroy-region region0` 뒤에 다시 만듦 |

`cxl`이 하는 일은 `/sys`에 값을 쓰는 것입니다. 어느 값에서 거부되는지 알아야 할 때는 손으로 한 단계씩 밟습니다.

<details>
<summary>sysfs로 region을 한 단계씩 만들기</summary>

root 셸에서 실행합니다. 크기 `0x10000000`은 256 MB입니다.

```bash
cd /sys/bus/cxl/devices
# The root decoder names the next region; write that name back.
cat decoder0.0/create_ram_region
echo region0 > decoder0.0/create_ram_region

# Reserve device memory (DPA) on the endpoint decoder first.
echo ram        > decoder2.0/mode
echo 0x10000000 > decoder2.0/dpa_size

# Interleave, then size, then target, then commit, then bind.
echo 1          > region0/interleave_ways
echo 256        > region0/interleave_granularity
echo 0x10000000 > region0/size
echo decoder2.0 > region0/target0
echo 1          > region0/commit
echo region0    > /sys/bus/cxl/drivers/cxl_region/bind
```

interleave는 주소를 잘라 여러 카드에 번갈아 보내는 것입니다. 카드가 하나면 `interleave_ways`는 1입니다. 실수하기 쉬운 곳은 셋입니다.

- **크기는 숫자로만 씁니다.** `echo 256M > size`는 `Invalid argument`입니다. `dpa_size`도 `256M`을 받지 않고, 값은 256 MB의 배수여야 합니다. interleave를 정하기 전에 `size`를 쓰면 `No such device or address`가 나옵니다.
- **`target0`에는 decoder 이름을 씁니다.** `mem0`을 쓰면 `Invalid argument`입니다.
- **commit이 끝이 아닙니다.** 마지막 bind까지 해야 `dax0.0`과 노드 1(256 MB)이 나타납니다.

commit 전에 멈췄다면 만든 것을 지우고 다시 시작합니다.

```bash
echo region0 > decoder0.0/delete_region
echo 0       > decoder2.0/dpa_size
```

`commit`은 되돌릴 수 있습니다. VM에서 1, 0, 1을 차례로 쓰자 그대로 바뀌었습니다. 0을 쓰면 region의 드라이버가 떨어지므로, 쓰고 있는 메모리에는 하지 않습니다.

</details>

값마다 어떤 커널 함수가 거부하는지는 [Kernel Debugging Ch 9](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#증상에서-함수로)의 표에 있습니다.

## 5층: 노드가 아니라 크기를 봅니다

`numactl --hardware`에 노드 1이 보인다고 끝난 것은 아닙니다. 펌웨어가 노드를 미리 알려 주면 region이 없어도 `size: 0 MB`인 노드가 보일 수 있습니다. 크기가 0보다 커야 합니다.

크기가 0이면 `daxctl list`의 `mode`를 먼저 봅니다.

| `daxctl list` | 뜻 | 할 일 |
|---|---|---|
| `"mode":"devdax"` | 프로그램이 `/dev/dax0.0`으로 직접 쓰는 상태 | `daxctl reconfigure-device -m system-ram dax0.0` |
| `"mode":"system-ram"`, online된 블록 0 | 커널에 넘겼지만 켜지 않음 | `daxctl online-memory dax0.0` |
| `"mode":"system-ram"`, online됨 | 이미 메모리 | 명령이 필요 없음 |
| 출력 없음 | dax 장치가 없음 | BIOS가 일반 메모리로 넘겼다면 정상. 아니면 region의 bind와 `dax_cxl` 모듈 확인 |

VM에서는 세 번째였습니다. region을 만들자마자 커널이 메모리를 켰습니다.

> **함정.** `reconfigure-device`가 `kernel policy will auto-online memory, aborting`으로 거부해도 끝났다고 읽지 않습니다. `daxctl`은 장치의 상태가 아니라 커널의 online 정책만 보고 멈춥니다. 정책이 `online`이나 `online_movable`이면 아직 `devdax`인 장치에도 같은 메시지가 나옵니다. 위 표처럼 `mode`와 online된 블록을 보고 판단합니다. 아직 `devdax`라면 다음 절에서 정책을 정한 뒤 `--force`를 붙여 다시 실행합니다.

BIOS가 넘긴 범위인지 눈으로 볼 때는 `sudo cat /proc/iomem`에서 CXL 범위 안에 `System RAM`이 있는지 찾습니다.

## 뺄 메모리는 만들기 전에 정합니다

여기까지 오면 메모리는 늘었습니다. 문제는 카드를 빼거나 region을 다시 나누려 할 때 나타납니다. VM에서 순서대로 내렸더니 이렇게 실패했습니다.

```text
$ cxl disable-region region0
libdaxctl: offline_one_memblock: dax0.0: Failed to offline /sys/devices/system/node/node1/memory338/state: Device or resource busy
cxl region: cmd_disable_region: disabled 0 regions
$ cxl destroy-region region0
cxl region: destroy_region: region0 active. Disable it or use --force
```

`daxctl list`에는 `"movable":false`가 있었습니다. 커널이 이 메모리를 보통 영역(zone)에 넣었다는 뜻입니다. 보통 영역에는 페이지 테이블이나 `kmalloc()`처럼 옮길 수 없는 데이터가 들어갈 수 있고, 하나라도 들어가면 그 블록은 끌 수 없습니다. 커널 문서도 `ZONE_MOVABLE`이 아니면 끌 수 있다는 보장이 전혀 없다고 적습니다.

그래서 켜지기 전에 정합니다. 지금 정책을 먼저 적어 두고, region을 만들기 전에 바꿉니다.

```bash
cat /sys/devices/system/memory/auto_online_blocks     # write this value down
echo online_movable > /sys/devices/system/memory/auto_online_blocks
cxl create-region -m -d decoder0.0 -t ram mem0
grep . /sys/devices/system/node/node1/memory*/valid_zones
```

마지막 줄의 출력이 모두 `Movable`이어야 합니다. 앞의 스크립트에서는 `movable` 숫자가 online 숫자와 같아야 합니다. 부팅할 때부터 적용하려면 커널 명령줄에 `memhp_default_state=online_movable`을 넣습니다. 이 설정은 CXL만이 아니라 나중에 추가되는 모든 메모리에 적용됩니다. 되돌리려면 적어 둔 값을 같은 파일에 씁니다. VM의 원래 값은 `online`이었습니다. 이미 켜진 메모리는 바뀌지 않습니다.

정책이 `offline`인 서버는 다릅니다. 커널이 켜지 않으므로 `daxctl`로 켜고, 이때는 movable이 기본값입니다. 정책을 바꿀 필요가 없습니다.

[HBM·GDDR 심화 Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem#붙인-뒤-확인할-명령)의 VM에서는 `daxctl reconfigure-device --mode=devdax --force dax0.0`으로 메모리를 비워 봤습니다. 기본 정책에서는 실패했고, `online_movable`에서는 성공했습니다. 아래의 `cxl disable-region`은 이 정책으로 다시 시험하지 않았습니다.

`online_movable`이어도 항상 바로 꺼지지는 않습니다. 옮길 데이터를 받을 자리가 다른 노드에 없으면 커널은 실패로 끝내지 않고 계속 다시 시도합니다. 큰 페이지(huge page)를 풀 메모리가 모자라도 실패할 수 있습니다. 명령이 돌아오지 않으면 다른 노드의 여유부터 봅니다.

대가도 있습니다. 커널 자신의 데이터는 `ZONE_MOVABLE`에 들어가지 못합니다. CXL이 DRAM보다 훨씬 크면 `free`에는 여유가 있는데 커널이 쓸 메모리가 모자랄 수 있습니다. 커널 문서는 movable과 나머지의 비가 3:1이나 4:1까지는 대개 괜찮다고 적습니다. DRAM 64 GB에 CXL 256 GB를 붙이면 4:1입니다. 뺄 일이 없는 카드라면 기본 정책으로 두는 편이 단순합니다.

### 내리는 순서

메모리를 쓰는 서비스를 멈추고, 다른 노드에 여유가 있는지 본 뒤에 내립니다. 카드를 pmem region으로 만들어 파일 시스템을 올려 두었다면 `umount`를 먼저 합니다.

```bash
numactl --hardware
cxl disable-region region0 && cxl destroy-region region0
```

> ⚠️ `disable-region`이 실패했을 때 `--force`로 밀지 않습니다. `cxl` 문서에 따르면 끄지 못한 주소 공간을 잃고, 재부팅해야 되찾습니다. 이미 보통 영역으로 올라가 끌 수 없다면 online 정책을 바꾸고 재부팅하는 쪽이 안전합니다.

## 올라온 뒤의 오류는 카드에 묻습니다

용량은 맞는데 오류가 의심되면 이 층들이 아니라 카드의 상태를 봅니다. `cxl list -H -m mem0`이 카드에 묻고, `cxl monitor`가 오류 이벤트를 보여 줍니다. QEMU의 카드는 상태 항목 없이 이름과 크기만 돌려줬습니다. 항목이 없다고 정상으로 읽지 않습니다. 이벤트를 읽는 법은 [Memory Debugging Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

## 정리

| 처음 비어 있는 것 | 층 | 먼저 볼 곳 |
|---|---|---|
| `lspci`의 0502 장치 | 1 | 슬롯, 전원, BIOS |
| `mem0` | 2 | `cxl_pci` 모듈, dmesg의 mailbox |
| `root0` | 3 | CEDT, `cxl_acpi` 모듈 |
| `endpoint2` | 3 | dmesg의 `failed probe` 바로 윗줄 |
| `region0`, 또는 `commit`이 0 | 4 | 만들었는지, errno와 dmesg |
| `dax0.0` | 5 | `/proc/iomem`의 `System RAM`, region의 bind |
| 노드의 크기 | 5 | `daxctl list`의 `mode` |

- 오류 메시지를 찾기보다 처음으로 비어 있는 층을 찾습니다.
- `endpoint2`까지는 커널이 만들고, region은 BIOS나 관리자가 만듭니다. region이 없는 것은 고장이 아니라 아직 만들지 않은 상태일 수 있습니다.
- 나중에 뺄 메모리라면 region을 만들기 전에 `online_movable`로 정합니다. 켜진 뒤에는 늦을 수 있습니다.

이 글이 Modern Embedded Recipes의 마지막 글입니다. 각 층에서 커널 코드가 하는 일은 [CXL 4.0 Internals Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서 이어집니다.

## 참고 자료

- [Linux v6.12 `drivers/cxl/`](https://github.com/torvalds/linux/tree/v6.12/drivers/cxl) — `pci.c`(2층), `core/pci.c`와 `mem.c`(3층의 메시지), `core/region.c`와 `core/hdm.c`(4층)
- [Linux v6.12 `drivers/dax/`](https://github.com/torvalds/linux/tree/v6.12/drivers/dax) — `cxl.c`와 `kmem.c`(5층)
- [Linux v6.12 sysfs-bus-cxl](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl) — region 파일의 뜻과 쓰는 순서
- [Linux v6.12 Memory Hot(Un)Plug](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/memory-hotplug.rst) — `auto_online_blocks`, `ZONE_MOVABLE`의 비율, 끄기가 실패하는 경우
- [ndctl v81 `daxctl reconfigure-device`](https://github.com/pmem/ndctl/blob/v81/Documentation/daxctl/daxctl-reconfigure-device.txt)와 [`daxctl/device.c`](https://github.com/pmem/ndctl/blob/v81/daxctl/device.c) — movable 기본값과 정책 검사
- [ndctl v81 `cxl disable-region`](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-disable-region.txt) — `--force`의 결과

## 관련 항목

- [11-15 PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) — CXL이 PCIe 위에서 무엇을 더하는지
- [11-16 QEMU CXL Type 3 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation) — 카드 없이 이 글을 따라 해 볼 환경
- [CXL 4.0 Internals Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver) — 각 층의 커널 코드
- [Kernel Debugging Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug) — ftrace와 디버그 메시지로 probe를 추적하는 법
- [Kernel Debugging Ch 9: drivers/cxl 코드 분석](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough) — 증상에서 함수를 찾는 표
- [Bootloader Internals Ch 35: EFI·UEFI에서 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init) — CEDT를 만드는 펌웨어 쪽
