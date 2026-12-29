---
title: "Ch 12: Virtualization I — Pass-through·SR-IOV·VFIO·DPDK·SPDK"
slug: "embedded/hardware/pcie/chapter12-virtualization-1"
date: 2026-05-19T09:12:00
description: "PCIe 장치를 가상 머신이나 사용자 프로그램에 넘기기 전에 함께 넘어가는 장치, 인터럽트 격리, reset 범위를 확인합니다. SR-IOV의 VF와 FLR이 없는 장치를 QEMU에서 비교하고, VFIO가 거절한 이유를 커널 로그로 찾습니다."
series: "PCIe Deep Dive"
seriesOrder: 12
tags: [pcie, sr-iov, vfio, dpdk, spdk, virtualization, acs]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **장치를 넘기는 단위는 장치가 아니라 IOMMU group입니다.** 넘기기 전에 세 가지를 봅니다. 무엇이 함께 넘어가는지, 장치가 가짜 인터럽트를 낼 수 없는지, 다시 쓸 때 그 장치만 reset할 수 있는지입니다.

## 어떤 문제를 푸는가

네트워크 카드 하나를 가상 머신 둘이 나눠 써야 합니다. 옆에는 가상 머신에 통째로 주고 싶은 장치도 하나 있습니다. 둘 다 `lspci`에는 멀쩡히 보입니다. **그대로 넘겨도 될까요?**

장치를 넘긴다는 것(pass-through)은 host의 커널 드라이버를 떼고 가상 머신이나 사용자 프로그램이 레지스터를 직접 만지게 하는 일입니다. 커널을 거치지 않으니 빠르지만, 장치는 DMA로 메모리를 직접 읽고 씁니다. 넘겨받은 쪽이 DMA 주소에 아무 값이나 적을 수 있으므로, 그 주소를 막아 줄 하드웨어가 있어야 합니다.

이름 넷을 먼저 구분합니다.

| 이름 | 무엇인가 |
|---|---|
| SR-IOV(Single Root I/O Virtualization) | 장치 하나가 여러 개로 보이게 하는 **하드웨어 기능**. 원래 것을 PF(Physical Function), 만들어 낸 것을 VF(Virtual Function)라고 함 |
| VFIO(Virtual Function I/O) | 장치를 사용자 프로그램에 안전하게 넘기는 **Linux 인터페이스**. VF가 아닌 장치도 넘김 |
| QEMU | VFIO로 받은 장치를 가상 머신에 보여 주는 프로그램 |
| DPDK, SPDK | 받은 장치를 직접 움직이는 네트워크용, 스토리지용 라이브러리 |

실험은 시리즈 VM(QEMU 11.1.3 arm64, Debian 13, 커널 6.12.116)에서 했습니다. 나눠 줄 카드는 igb(`03:00.0`), 통째로 줄 장치는 QEMU의 연습용 장치 `edu`(`06:00.0`)입니다. 커널 소스는 v6.12입니다.

## 카드 하나를 둘로 나눕니다

VF는 PF의 드라이버에게 부탁해 만듭니다. 몇 개까지 되는지 먼저 봅니다.

```bash
pf=0000:03:00.0
cat "/sys/bus/pci/devices/$pf/sriov_totalvfs"
echo 2 > "/sys/bus/pci/devices/$pf/sriov_numvfs"
cat "/sys/bus/pci/devices/$pf/sriov_numvfs"
find "/sys/bus/pci/devices/$pf/" -maxdepth 1 -name 'virtfn*' -type l -exec readlink -f '{}' \;
```

```text
7
2
/sys/devices/pci0000:00/0000:00:05.0/0000:03:10.0
/sys/devices/pci0000:00/0000:00:05.0/0000:03:10.2
```

`03:10.0`과 `03:10.2`가 새로 생겼습니다. 번호가 건너뛰는 이유와 VF의 BAR는 [Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)에 있습니다. `find`의 경로 끝에 있는 `/`는 필요합니다. 이 경로는 symlink라서 `/`가 없으면 `find`가 안으로 들어가지 않습니다.

한도 7은 카드가 광고하는 8보다 하나 적습니다. igb 드라이버가 낮춘 값입니다. 이보다 큰 수를 쓰면 커널이 거절합니다. VF가 이미 있을 때 다른 수로 바꾸는 것도 `EBUSY`로 거절되므로, 0을 써서 모두 지운 뒤 다시 만듭니다. `no driver bound to device`가 나오면 PF에 드라이버가 없는 것입니다. **VF를 쓰는 동안 PF의 드라이버는 host에 남아 있어야 합니다.**

이제 넘길 수 있는지 볼 두 가지를 확인합니다.

```bash
cd /sys/bus/pci/devices
for d in 0000:03:10.0 0000:03:10.2; do
  echo "${d#0000:} group=$(basename "$(readlink $d/iommu_group)")" \
       "reset_method=$(cat $d/reset_method) physfn=$(basename "$(readlink $d/physfn)")"
done
```

```text
03:10.0 group=13 reset_method=flr physfn=0000:03:00.0
03:10.2 group=14 reset_method=flr physfn=0000:03:00.0
```

VF 둘은 group이 다르고 각자 `flr`(Function Level Reset)로 혼자 reset됩니다. group과 reset만 보면 하나씩 다른 가상 머신에 줄 수 있습니다. 남은 조건인 인터럽트 격리는 [뒤에서](#왜-인터럽트까지-보나) 봅니다. 그리고 완전히 남남은 아닙니다. 큐와 대역폭은 PF의 드라이버가 나눠 주므로, 한쪽이 몰아 쓸 때 다른 쪽이 얼마나 느려지는지는 카드의 설정과 측정으로 확인합니다.

## 무엇이 함께 넘어가나 — IOMMU group

IOMMU는 장치가 내는 DMA 주소를 검사하고 바꾸는 하드웨어입니다. 그런데 IOMMU까지 가지 않고 장치끼리 바로 주고받을 수 있는 자리라면 검사할 수 없습니다. 이렇게 서로 떼어 놓을 수 없는 장치를 커널은 **IOMMU group** 하나로 묶고, VFIO는 이 group 단위로 소유권을 줍니다([VFIO 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio.rst)).

![왼쪽은 group 6 안에 switch port 05:00.0과 edu 06:00.0이 함께 있고 reset도 port에서 일어난다. 오른쪽은 igb PF가 group 12, VF 둘이 group 13과 14로 따로 있고 VF마다 혼자 reset된다](/images/blog/hardware/pcie/diagrams/ch12-group-reset.svg)

`edu`의 group 6에는 바로 위의 switch port도 들어 있습니다. 이 port에는 장치끼리의 통신을 IOMMU 쪽으로 돌려보내는 ACS(Access Control Services)가 없기 때문입니다([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)).

group에 다른 장치가 있다고 모두 문제는 아닙니다. 따질 것은 **그 장치의 드라이버가 host에서 DMA를 쓰고 있는가**입니다.

| 같은 group의 이웃 | 넘길 수 있나 |
|---|---|
| switch나 root port의 `pcieport` | 예. DMA를 스스로 관리한다고 [커널에 표시한](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/portdrv.c#L797) 드라이버 |
| 드라이버가 없음, `vfio-pci`, `pci-stub` | 예. 다만 host는 그 장치도 못 씀 |
| 그 밖의 드라이버(NIC, 디스크, 사운드) | 아니요. 그 장치도 host에서 떼야 함 |

셋째 경우에는 group의 상태가 `viable=0`이 되고, 다음 단계에서 `Operation not permitted`로 막힙니다. 거꾸로 VFIO가 group을 가진 동안에는 이웃 장치에 보통의 드라이버를 붙일 수 없습니다. 소유자가 다르면 커널이 [`EBUSY`로 거절합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/iommu.c#L3105-L3131).

이웃을 뗄 수 없다면 장치를 ACS가 있는 port 아래의 다른 slot으로 옮깁니다. 검사를 없애는 커널 패치를 쓰면 group은 나뉘어 보이지만, 장치끼리 바로 통하는 길은 그대로 남습니다.

## VFIO에 넘기는 순서

장치를 `vfio-pci`에 붙입니다. `driver_override`는 "이 장치에는 이 드라이버만"이라는 표시입니다. 화면을 그리는 GPU나 host의 디스크, SSH가 지나는 NIC에 하면 접속이 끊기므로 어디에 쓰이는 장치인지 먼저 확인합니다.

```bash
B=0000:06:00.0
modprobe vfio-pci
echo vfio-pci > /sys/bus/pci/devices/$B/driver_override
[ -e /sys/bus/pci/devices/$B/driver ] && echo $B > /sys/bus/pci/devices/$B/driver/unbind
echo $B > /sys/bus/pci/drivers_probe
```

`/dev/vfio/6`이 생깁니다. 숫자는 group 번호입니다. QEMU에는 명령줄에 `-device vfio-pci,host=0000:06:00.0`을 더해 넘깁니다([QEMU v11.1.3 소스의 안내문](https://github.com/qemu/qemu/blob/v11.1.3/hw/vfio/pci.c#L3586-L3588)). 이 글에서는 이 옵션으로 가상 머신을 띄우지 않고, 그 안에서 일어나는 일을 작은 프로그램으로 따라갑니다. 프로그램은 container(주소 표 하나를 나눠 쓰는 묶음), group, 장치의 순서로 엽니다.

| 순서 | 호출 | 막히면 의심할 것 |
|------|------|------|
| 1 | `/dev/vfio/vfio`를 열고 `VFIO_CHECK_EXTENSION` | 모듈이 없음 |
| 2 | `/dev/vfio/6`을 열고 `VFIO_GROUP_GET_STATUS` | group의 이웃을 host가 씀(`viable=0`) |
| 3 | `VFIO_GROUP_SET_CONTAINER`, `VFIO_SET_IOMMU` | 인터럽트 격리가 없음 |
| 4 | `VFIO_GROUP_GET_DEVICE_FD` | 장치를 켜지 못함. 이때 reset도 시도함 |
| 5 | `VFIO_DEVICE_GET_REGION_INFO` 뒤 BAR를 `mmap` | 이 BAR는 `mmap`을 허용하지 않음 |
| 6 | `VFIO_IOMMU_MAP_DMA` | 잠글 수 있는 메모리 한도, 겹치는 주소 |

이 순서로 `edu`를 움직이는 작은 프로그램을 짰습니다. 같은 순서를 밟는 전체 코드는 [Ch 13의 `tiny_vmm.c`](/blog/embedded/hardware/pcie/chapter13-virtualization-2#실제-장치를-넘기면-호스트의-표가-맡는다)에 있습니다. 처음 실행한 결과입니다.

```text
API version 0, TYPE1v2 1
group 6 viable=1
SET_IOMMU failed: Operation not permitted
rc=1
vfio_iommu_type1_attach_group: No interrupt remapping support.  Use the module param "allow_unsafe_interrupts" to enable VFIO IOMMU support on this platform
```

마지막 줄은 커널 로그입니다. group은 문제가 없었는데 3번에서 막혔습니다. 같은 `Operation not permitted`라도 `viable=0`이면 이웃 때문이고, `viable=1`에 이 로그가 있으면 인터럽트 때문입니다.

### 왜 인터럽트까지 보나

MSI 인터럽트는 전선이 아니라 **메모리 쓰기**입니다. 장치가 정해진 주소(doorbell)에 번호를 쓰면 CPU에 인터럽트가 걸립니다([Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)). 그러니 장치를 넘겨받은 쪽은 DMA의 목적지를 doorbell로 적고 아무 번호나 써 볼 수 있습니다. 그 번호를 낼 자격이 있는 장치인지 하드웨어가 확인하지 않으면, 가상 머신이 host의 다른 장치인 척 인터럽트를 겁니다.

이 확인을 해 주는 것이 x86에서는 IOMMU의 interrupt remapping, Arm 서버에서는 GICv3의 ITS입니다. 이 VM의 GICv2m에는 없어서 커널이 [거절했습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/vfio_iommu_type1.c#L2248-L2254). 실제 서버에서 이 메시지를 만났다면 우회하기 전에 원인을 찾습니다. x86은 부팅 로그에 `Enabled IRQ remapping`(Intel)이나 `Interrupt remapping enabled`(AMD)가 있어야 합니다. 없으면 BIOS의 VT-d·AMD-Vi 설정과 커널의 `intremap=off` 옵션을 봅니다.

메시지가 알려 주는 `allow_unsafe_interrupts`는 이 확인을 **끄는** 옵션입니다. 이 실험은 혼자 쓰는 VM이라 잠시 켜고, 끝난 뒤 되돌렸습니다. 다른 사람의 프로그램이 도는 서버에서는 켜지 않습니다.

```bash
echo 1 > /sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts   # test VM only
echo 0 > /sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts   # after the test
```

```text
API version 0, TYPE1v2 1
group 6 viable=1
BAR0 region: size 0x100000 offset 0x0 flags 0x7
MSI irq count 1
edu id via mmap: 0x010000ed
mapped vaddr 0xffffa063f000 at iova 0x100000
userspace DMA round trip through IOVA 0x100000: ok
unmapped 4096 bytes
rc=0
```

`0x010000ed`는 프로그램이 커널 드라이버 없이 BAR에서 직접 읽은 장치의 ID입니다. 그다음 자기 메모리 4 KB를 `0x100000`이라는 주소로 등록하고, 장치에 그 숫자를 적어 DMA를 왕복시켰습니다. IOVA는 이렇게 장치가 쓰는 주소입니다. 커널 드라이버라면 커널이 골라 주지만 여기서는 프로그램이 정합니다. 등록하지 않은 주소로 가는 DMA는 IOMMU가 막습니다. 가상 머신에서 이 주소를 어떻게 정하는지는 [Ch 13](/blog/embedded/hardware/pcie/chapter13-virtualization-2)에서 다룹니다.

## 다시 쓸 때 깨끗한가 — reset의 범위

앞 사용자의 설정이나 돌던 DMA가 장치에 남아 있으면 안 됩니다. 그래서 `vfio-pci`는 장치를 열 때 [reset을 시도합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/pci/vfio_pci_core.c#L484-L491). `edu`를 열자 이런 로그가 남았습니다.

```text
pcieport 0000:05:00.0: unlocked secondary bus reset via: pciehp_reset_slot+0x90/0x178
pcieport 0000:05:00.0: pciehp: Timeout on hotplug command 0x03f1 (issued 1052 msec ago)
```

`edu`에는 FLR이 없습니다. 그래서 커널은 위 port에서 아래쪽 bus 전체를 reset했습니다. 둘째 줄의 시간 초과가 왜 났는지는 확인하지 못했습니다. 이 bus에는 `edu`뿐이라 괜찮았는데, 이웃이 있으면 어떻게 될까요?

**열 때는 이웃까지 reset하지 않습니다.** 같은 bus에 다른 function이 있으면 커널은 [bus reset을 거절합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L4993-L5010). 그리고 **장치는 그대로 열립니다.** reset이 안 됐다는 이유로 열기가 실패하지는 않습니다.

**닫을 때는 다릅니다.** 혼자 reset하지 못한 장치가 남아 있으면 커널이 [bus 전체의 reset을 한 번 더 시도합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/pci/vfio_pci_core.c#L2522-L2558). 조건은 둘입니다. 영향을 받는 장치가 **모두 `vfio-pci` 같은 VFIO 드라이버에 붙어 있고**, 그 가운데 열려 있는 것이 더 없어야 합니다. 이웃이 `pci-stub`에 붙어 있거나 드라이버가 없으면 group은 `viable=1`이어도 이 reset은 하지 않습니다.

그래서 두 번째로 시작한 가상 머신에서만 장치가 이상하다면 이웃의 드라이버부터 봅니다. 이웃이 `vfio-pci`가 아니었다면 앞 사용자의 상태가 남아 있을 수 있습니다.

QEMU 같은 프로그램은 `VFIO_DEVICE_PCI_HOT_RESET`으로 bus 전체의 reset을 따로 요청할 수 있습니다. 이때 커널은 영향을 받는 장치를 **모두 가지고 있는지** 확인합니다. 그래서 기능이 둘인 카드는 둘 다 같은 가상 머신에 주는 편이 낫습니다.

`reset_method` 파일이 `bus`라고 해서 언제나 되는 것도 아닙니다. 커널은 이 목록을 장치를 찾은 순간에 만드는데, 첫 function을 찾았을 때는 [아직 이웃이 등록되기 전입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/probe.c). 반대로 둘째 function은 이웃이 이미 있을 때 만들어지므로 `bus`가 빠지고, 다른 방법도 없으면 `reset_method` 파일 자체가 없습니다. 그래도 둘을 함께 넘기면 bus reset은 될 수 있습니다. 그러니 파일의 내용보다 **같은 bus에 다른 장치가 있는지**를 먼저 봅니다.

| `reset_method` | 같은 bus의 이웃 | 판단 |
|---|---|---|
| `flr`, `af_flr`, `pm` 등이 있음 | 상관없음 | 혼자 reset됨 |
| `bus`뿐 | 없음 | bus 전체를 reset해도 이 장치뿐 |
| `bus`뿐이거나 파일이 없음 | 있음 | 열 때 reset되지 않을 수 있음. 이웃도 `vfio-pci`에 붙여 함께 넘김. 모두 닫히면 bus가 reset됨 |
| 파일이 없거나 비어 있음 | 없음 | 상태가 남음. 재사용하려면 전원을 껐다 켜야 할 수 있음 |

group과 reset은 다른 질문입니다. group은 "DMA를 떼어 놓을 수 있는가", reset은 "상태를 떼어 놓을 수 있는가"입니다. 하나가 괜찮다고 다른 하나도 괜찮은 것은 아닙니다.

## 넘기기 전에 한 번에 확인합니다

[글 끝의 `vfio_check.py`](#전체-코드)는 위의 질문을 sysfs에서 읽기만 해 답합니다.

```bash
python3 vfio_check.py 0000:03:10.0
```

실험한 VM의 값으로 만든 모형 디렉터리에서 돌린 결과입니다. 앞이 VF, 뒤가 `edu`입니다.

```text
note  VF     its PF 0000:03:00.0 must keep its driver
ok    group  13, with: nothing
ok    reset  alone, first method: flr
later irq    decided at VFIO_SET_IOMMU, see dmesg
driver now: igbvf
```

```text
ok    group  6, with: 0000:05:00.0
ok    reset  through the bus, nothing else is on it
later irq    decided at VFIO_SET_IOMMU, see dmesg
driver now: none
```

실제로 자주 만나는 것은 기능이 둘인 카드입니다. USB와 사운드가 한 카드에 있고 FLR이 없는 모형을 만들어 넣었습니다.

```text
STOP  group  still used by the host: 0000:08:00.1 (snd_hda_intel)
STOP  reset  not alone, the bus is shared with 0000:08:00.1
later irq    decided at VFIO_SET_IOMMU, see dmesg
driver now: xhci_hcd
```

둘째 function도 `vfio-pci`에 붙이고 같은 가상 머신에 주면 첫 `STOP`은 풀립니다. 둘째 `STOP`은 혼자서는 reset되지 않는다는 뜻이라 그대로 남습니다. 둘을 함께 넘겼다면 모두 닫힐 때, 또는 프로그램이 hot reset을 부를 때 bus가 함께 reset됩니다.

`vfio-pci`가 아예 [받아 주지 않는 장치](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/pci/vfio_pci_core.c#L2134-L2165)도 `STOP`으로 나옵니다. switch나 bridge, 그리고 VF가 켜져 있는 PF입니다. IOMMU 없이 쓰는 모드에서 만든 group(`vfio-noiommu`)도 막아 주는 것이 없으므로 `STOP`입니다.

`irq`가 늘 `later`인 것은 이 성질을 알려 주는 sysfs 파일이 없기 때문입니다. 커널이 3번 순서에서 판정합니다. 이 스크립트는 장치가 지금 쓰이고 있는지도 모릅니다. 마지막 줄의 드라이버를 보고 디스크인지 네트워크인지 직접 확인합니다.

### 되돌리기

```bash
B=0000:06:00.0
echo $B > /sys/bus/pci/devices/$B/driver/unbind
echo > /sys/bus/pci/devices/$B/driver_override      # empty line clears it
echo $B > /sys/bus/pci/drivers_probe
echo 0 > /sys/bus/pci/devices/0000:03:00.0/sriov_numvfs   # removes the VFs
```

장치를 쓰는 프로그램을 먼저 끝냅니다. `driver_override`를 지우지 않으면 원래 드라이버가 다시 붙지 않습니다.

## DPDK·SPDK는 어디에 있나

둘은 VFIO로 받은 장치를 커널 대신 직접 움직이는 라이브러리입니다. DPDK(Data Plane Development Kit)는 네트워크 카드, SPDK(Storage Performance Development Kit)는 NVMe 같은 저장 장치에 씁니다. 인터럽트를 기다리지 않고 CPU가 계속 물어보는(polling) 방식이라 지연은 줄지만, 할 일이 없을 때도 CPU 코어를 씁니다. 이 VM에서는 실행하지 않았습니다.

넘기는 조건은 위와 같습니다. [DPDK 문서](https://doc.dpdk.org/guides/linux_gsg/linux_drivers.html)도 `vfio-pci`를 권합니다. 예외는 둘입니다.

- **커널 드라이버를 떼지 않는 카드.** 커널 드라이버와 나눠 쓰는 방식(bifurcated)의 카드는 `vfio-pci`에 붙이면 안 됩니다. 카드별 문서를 먼저 봅니다.
- **IOMMU가 없는 기계.** `enable_unsafe_noiommu_mode`로 쓸 수는 있지만 DMA를 막아 주는 것이 없습니다. 문서도 안전하지 않다고 경고합니다. 프로그램의 주소 실수 하나가 커널 메모리를 덮을 수 있습니다.

### SR-IOV도 pass-through도 맞지 않을 때

VF가 없는 장치를 나누는 방법으로 [mdev](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio-mediated-device.rst)(mediated device)가 있습니다. 장치의 커널 드라이버가 직접 자원을 나눠 VFIO 장치처럼 보여 줍니다. 드라이버가 지원해야 합니다.

vfio-user는 이름은 비슷하지만 방향이 다릅니다. 실제 장치를 넘기는 것이 아니라, QEMU 밖의 다른 프로그램이 PCI 장치를 **흉내 내** 가상 머신에 줍니다. QEMU 문서는 SPDK의 가상 NVMe 컨트롤러를 예로 듭니다.

## 자주 하는 실수

| 생각 | 실제로는 |
|---|---|
| "`vfio-pci`가 붙었으니 넘길 수 있다" | 붙는 것은 준비일 뿐. `VFIO_SET_IOMMU`까지 성공해야 함 |
| "group에 port가 있으니 안 된다" | `pcieport`는 막지 않음. DMA를 쓰는 드라이버가 막음 |
| "`allow_unsafe_interrupts`는 호환성 옵션이다" | 가짜 인터럽트를 막는 확인을 끄는 옵션 |
| "FLR이 없으면 이웃까지 reset된다" | 열 때는 하지 않음. 닫을 때 이웃도 모두 `vfio-pci`에 있고 쓰이지 않으면 함께 reset됨 |
| "VF를 줬으니 PF는 상관없다" | PF의 드라이버를 떼면 VF도 사라짐([Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)) |

## 정리

- 처음의 카드는 VF 둘로 나눠 주면 됩니다. VF마다 group과 FLR이 따로 있었습니다. 인터럽트 격리는 VF에도 똑같이 필요하므로, 이 VM처럼 격리가 없는 곳에서는 VF도 `VFIO_SET_IOMMU`에서 막힙니다.
- `edu`는 group에 port가 함께 있지만 `pcieport`라 막지 않았고, bus에 혼자라 reset도 됐습니다. 막은 것은 인터럽트 격리였습니다.
- `viable=0`이면 이웃을, `viable=1`인데 `SET_IOMMU`가 실패하면 `dmesg`의 interrupt remapping을 봅니다.
- `bus` reset뿐인데 이웃이 있으면 장치가 reset 없이 열릴 수 있습니다. 이웃도 `vfio-pci`에 붙여 두면 모두 닫힐 때 reset됩니다.
- 시험이 끝나면 `allow_unsafe_interrupts`, `driver_override`, `sriov_numvfs`를 되돌립니다.

## 다음 편

[Ch 13: Virtualization II — vIOMMU·Scalable IOV·VirtIO·IDE·TDISP](/blog/embedded/hardware/pcie/chapter13-virtualization-2)에서는 가상 머신 안의 드라이버가 적은 주소가 실제 메모리까지 가는 길을 손으로 따라갑니다.

## 전체 코드

둘째 인자는 시험용 모형 디렉터리입니다. 실제 시스템에서는 생략합니다.

```python title="vfio_check.py"
#!/usr/bin/env python3
# vfio_check.py - can this PCI function be handed over alone? Reads sysfs only.
# usage: vfio_check.py 0000:03:10.0 [ROOT]
import sys
from pathlib import Path

bdf = sys.argv[1]
root = Path(sys.argv[2] if len(sys.argv) > 2 else "/")
devices = root / "sys/bus/pci/devices"
dev = devices / bdf
# These drivers do not claim the DMA of the group (driver_managed_dma).
HARMLESS = {"none", "pcieport", "pci-stub", "vfio-pci"}

def driver(name):
    link = devices / name / "driver"
    return link.resolve().name if link.exists() else "none"

def report(state, topic, text):
    print(f"{state:5} {topic:6} {text}")

if not dev.exists():
    sys.exit(f"no such device: {bdf}")
if (dev / "physfn").exists():
    report("note", "VF", f"its PF {(dev / 'physfn').resolve().name} must keep its driver")
vfs = dev / "sriov_numvfs"
if vfs.exists() and int(vfs.read_text()) > 0:
    report("STOP", "PF", "its VFs are on: vfio-pci refuses it")
config = dev / "config"                    # byte 0x0e: header type, 0 is an ordinary device
if not config.exists():
    report("STOP", "type", "cannot read the config space")
elif config.read_bytes()[0x0e] & 0x7f:
    report("STOP", "type", "a bridge: hand over the device below it")

# 1. what goes along with it
group = dev / "iommu_group"
name = group / "name"
if name.exists() and name.read_text().strip() == "vfio-noiommu":
    report("STOP", "group", "vfio-noiommu: no IOMMU protects memory from this device")
elif group.exists():
    others = sorted(p.name for p in (group / "devices").iterdir() if p.name != bdf)
    busy = [f"{o} ({driver(o)})" for o in others if driver(o) not in HARMLESS]
    if busy:
        report("STOP", "group", "still used by the host: " + ", ".join(busy))
    else:
        report("ok", "group", f"{group.resolve().name}, with: " + (", ".join(others) or "nothing"))
else:
    report("STOP", "group", "none: no IOMMU protects memory from this device")

# 2. what a reset touches
path = dev / "reset_method"
methods = path.read_text().split() if path.exists() else []
bus = bdf.rsplit(":", 1)[0]
neighbours = sorted(p.name for p in devices.iterdir()
                    if p.name != bdf and p.name.rsplit(":", 1)[0] == bus)
if any(m not in ("bus", "cxl_bus") for m in methods):
    report("ok", "reset", "alone, first method: " + methods[0])
elif methods and not neighbours:
    report("ok", "reset", "through the bus, nothing else is on it")
elif neighbours:                           # a later function often has no reset_method file
    report("STOP", "reset", "not alone, the bus is shared with " + ", ".join(neighbours))
else:
    report("STOP", "reset", "no method: old state stays in the device")

# 3. the interrupt check happens when VFIO attaches the group
unsafe = root / "sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts"
if unsafe.exists() and unsafe.read_text().strip() == "Y":
    report("STOP", "irq", "allow_unsafe_interrupts is on: the check is disabled")
else:
    report("later", "irq", "decided at VFIO_SET_IOMMU, see dmesg")
print(f"driver now: {driver(bdf)}")
```

## 관련 항목

- [Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — group이 만들어지는 이유와 IOMMU가 막는 모습
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 성공했다고 나오는데 실제로는 아닌 경우
- [Modern Embedded Recipes 11-03: PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 넘겨받은 장치의 BAR를 사용자 프로그램에서 다루기

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12 기준이고, vfio-user의 설명은 QEMU 11.1.3의 `docs/system/devices/vfio-user.rst`를 따랐습니다. 실험 프로그램은 Debian 13 게스트에서 gcc 14.2.0으로 빌드해 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)의 시리즈 VM에서 실행했습니다. 자료 정책도 그곳에 있습니다.
