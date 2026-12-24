---
title: "Ch 19: 고급 기능 — Lane Margining·10-bit Tag·TPH·ACS·L0p"
slug: "embedded/hardware/pcie/chapter19-advanced-features"
date: 2026-05-19T09:19:00
description: "lspci에 보이는 PCIe 선택 기능이 정말 켜져 쓰이는지, 꺼져 있다면 누가 막았는지 ATS·ACS·AtomicOp를 QEMU에서 켜고 막아 보며 가려냅니다."
series: "PCIe Deep Dive"
seriesOrder: 19
tags: [pcie, lane-margining, tph, acs, l0p, advanced]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"`lspci`의 Cap은 할 수 있다는 말이고 Ctl은 켰다는 말이며, 쓰고 있다는 말은 `lspci`에 없습니다."** 켜는 주체는 기능마다 다릅니다. IOMMU 드라이버일 때도, 장치 드라이버일 때도, 펌웨어일 때도 있습니다. 그래서 꺼진 이유는 카드가 아니라 커널 설정, 플랫폼, 카드 위쪽 포트에 있을 때가 많습니다.

새 보드에 네트워크 카드를 꽂았습니다. 데이터시트에는 ATS를 지원해 주소 변환이 빨라진다고 적혀 있고, `lspci -vv`에도 `Address Translation Service (ATS)`가 나옵니다. 그런데 성능은 그대로입니다. **이 기능은 지금 쓰이고 있을까요? 아니라면 누가 막았을까요?**

이 장은 이 질문 하나를 따라갑니다. 같은 카드를 조건만 바꿔 여러 번 부팅하면서 기능이 켜지고 꺼지는 것을 보고, 켜졌다는 표시와 쓰인다는 증거를 나눕니다. ATS로 방법을 익힌 다음 ACS와 AtomicOp에서 답이 어떻게 달라지는지 보고, 한 번에 읽어 주는 스크립트를 만듭니다. 나머지 기능은 뒤에서 같은 질문으로 정리합니다. 이 가운데 하나를 찾아왔다면 [TPH](#tph-커널에-코드가-없을-수도-있다), [10-bit Tag](#10-bit-tag-pci-코어가-손대지-않는다), [Lane Margining](#lane-margining-켜는-것이-아니라-재는-것), [L0p](#l0p-아직-볼-곳이-적다)로 바로 가도 됩니다.

ATS·PRI·PASID의 뜻은 [Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에서, ACS와 LTR의 비트 위치는 [Ch 18](/blog/embedded/hardware/pcie/chapter18-register-maps)에서 다뤘습니다.

## 기능 하나가 쓰이기까지

PCIe의 선택 기능은 대개 레지스터 두 개로 나타납니다. **Capability**는 장치가 할 수 있는 일을 적은 읽기 전용 값이고, **Control**은 소프트웨어가 켜고 끄는 값입니다. `lspci -vv`는 이 둘을 `ATSCap`·`ATSCtl`, `ACSCap`·`ACSCtl`처럼 나란히 보여 줍니다. 끝의 `+`는 1, `-`는 0입니다.

![기능 하나가 쓰이기까지의 여섯 단계. 장치에 기능이 있고, 커널에 켜는 코드가 있고, 플랫폼의 IOMMU와 펌웨어가 받쳐 주고, 위쪽 포트가 처리할 수 있어야 enable 비트가 켜진다. 그다음에야 실제로 쓰인다. 가운데 세 관문은 lspci의 Cap 줄에 나오지 않는다](/images/blog/hardware/pcie/diagrams/ch19-gates.svg)

회사 출입증과 비슷합니다. 출입증에 "서버실 출입 가능"이라고 찍혀 있어도(Capability) 보안팀이 등록해 주지 않으면 문이 열리지 않습니다(Control). 등록이 됐다고 해서 실제로 드나들었다는 뜻도 아닙니다. 그것은 출입 기록을 봐야 압니다.

그림에서 회색 칸은 카드의 `lspci`로 볼 수 있는 것이고, 노란 칸은 다른 곳을 봐야 하는 것입니다. 노란 세 관문은 모든 기능에 다 있지는 않고 순서도 정해져 있지 않습니다. 첫 칸도 기능이 있다는 표시만으로는 모자랄 때가 있습니다. 뒤에서 볼 ATS는 드라이버가 카드에 조건을 하나 더 요구합니다. 어느 관문이 있는지가 기능마다 다르고, 그래서 볼 곳도 달라집니다.

### 이 장의 실행 환경

ATS가 켜지는 모습을 보려면 IOMMU도 ATS를 지원해야 합니다. [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM은 Arm이고, QEMU가 흉내 내는 SMMUv3는 하드웨어 가속(`accel=on`) 없이는 ATS를 켤 수 없습니다([`smmuv3.c:2004-2005`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/smmuv3.c#L2004-L2005)). 그래서 ATS와 ACS는 x86 가상 머신에서 봅니다. 디스크 없이 메모리에서 도는 Alpine Linux라 파일 세 개면 됩니다.

```bash
B=https://dl-cdn.alpinelinux.org/alpine/v3.22/releases/x86_64/netboot
curl -O $B/vmlinuz-virt -O $B/initramfs-virt -O $B/modloop-virt     # about 42 MB
python3 -m http.server --bind 127.0.0.1 8000 &                      # serves modloop-virt
```

```bash title="run.sh"
#!/bin/sh
# usage: run.sh "KERNEL ARGS" [IOMMU OPTIONS] [CARD OPTIONS]
IOMMU=intel-iommu,intremap=on,${2:-device-iotlb=on}
exec qemu-system-x86_64 -M q35,kernel-irqchip=split -accel tcg,thread=multi -cpu max -smp 2 -m 2048 \
  -kernel vmlinuz-virt -initrd initramfs-virt \
  -append "console=ttyS0 quiet no_timer_check ip=dhcp modules=loop,squashfs,virtio_net \
alpine_repo=http://dl-cdn.alpinelinux.org/alpine/v3.22/main \
modloop=http://10.0.2.2:8000/modloop-virt $1" \
  -device $IOMMU \
  -nic user,model=virtio-net-pci \
  -netdev user,id=n1,net=10.0.3.0/24,restrict=on -netdev user,id=n2,net=10.0.4.0/24,restrict=on \
  -device pcie-root-port,id=rp1,chassis=1,addr=4.0,multifunction=on \
  -device pcie-root-port,id=rp2,chassis=2,addr=4.1 \
  -device virtio-net-pci,bus=rp1,netdev=n1,disable-legacy=on,iommu_platform=on,ats=on${3:+,$3} \
  -device virtio-net-pci,bus=rp2,netdev=n2,disable-legacy=on,iommu_platform=on \
  -display none -serial ${SERIAL:-mon:stdio}
```

카드는 두 장이고 `ats=on` 하나만 다릅니다. 두 카드는 각각 root port 아래에 있고, 두 root port는 한 자리(00:04)의 function 0과 1입니다. 인자로는 커널 부팅 인자, IOMMU 옵션, 첫 카드의 옵션을 차례로 받습니다. `no_timer_check`는 바쁜 컴퓨터에서 에뮬레이션이 느려 타이머 검사에 실패하는 일을 막습니다.

```bash
sh run.sh "intel_iommu=on"                                    # host
apk add pciutils python3                                      # guest, log in as root
```

QEMU 11.2.0(TCG), 커널 6.12.115, pciutils 3.13.0에서 실행했습니다. 부팅에는 1~3분이 걸렸습니다. 게스트를 끌 때는 `poweroff`를, 멈췄을 때는 Ctrl-A를 누른 뒤 `x`를 씁니다. `http.server`는 스크립트를 게스트로 옮길 때도 씁니다. 게스트에서 `wget http://10.0.2.2:8000/파일이름`이면 됩니다.

> ⚠️ 이 장의 실험은 레지스터를 손으로 바꾸고 커널의 격리 설정도 끕니다. 버려도 되는 가상 머신에서만 하세요. QEMU에서 확인한 것은 켜지는 조건과 순서이고, 성능과는 관계가 없습니다.

## 같은 카드, 여덟 번의 부팅

ATS(Address Translation Services)를 켜면 카드는 IOMMU에 주소 변환을 미리 물어보고, 그 답을 자기 안의 캐시에 적어 두고 쓸 수 있습니다. 매번 전화번호부를 찾는 대신 수첩에 적어 두는 것과 같습니다. 카드가 01:00.0에 잡혔으니 상태를 읽습니다.

```bash
lspci -vv -s 01:00.0 | grep ATS
```

```text
	Capabilities: [100 v1] Address Translation Service (ATS)
		ATSCap:	Invalidate Queue Depth: 00
		ATSCtl:	Enable+, Smallest Translation Unit: 00
```

`Enable+`이니 켜졌습니다. 켠 것은 네트워크 드라이버가 아닙니다. 커널의 **IOMMU 드라이버**가 장치를 주소 변환 표에 연결하면서 `pci_enable_ats()`를 부릅니다([`intel/iommu.c:1275-1286`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/iommu.c#L1275-L1286)).

이제 카드는 그대로 두고 조건을 하나씩 바꿔 부팅합니다.

| 부팅 | `ATSCap` | `ATSCtl` | 막은 곳 |
|------|------|------|------|
| `sh run.sh "intel_iommu=on"` | 있음 | **`Enable+`** | — |
| `sh run.sh ""` | 있음 | `Enable-` | 커널: IOMMU를 쓰지 않음 |
| `sh run.sh "intel_iommu=on pci=noats"` | 있음 | `Enable-` | 커널: 부팅 인자로 금지 |
| `sh run.sh "intel_iommu=on iommu=pt"` | 있음 | `Enable-` | 커널: 이 장치의 주소를 변환하지 않음 |
| `sh run.sh "intel_iommu=on" device-iotlb=off` | 있음 | `Enable-` | 플랫폼: IOMMU가 ATS를 모름 |
| `sh run.sh "intel_iommu=on" device-iotlb=on x-ats-page-aligned=off` | 있음 | `Enable-` | 장치: 드라이버가 요구하는 조건을 못 채움 |
| 시리즈 VM(Arm)의 07:00.0 | 있음 | `Enable-` | 플랫폼: SMMU가 ATS를 모름 |

**카드의 Capability는 일곱 번 모두 있었고, 켜진 것은 한 번뿐입니다.** 처음 여섯 줄은 같은 카드이고, 마지막 줄은 비교하려고 넣은 시리즈 VM의 카드입니다.

게다가 커널은 "이 카드의 ATS를 켜지 않았다"고 카드를 짚어 알려 주지 않습니다. `pci=noats`에서는 `PCIe: ATS is disabled`, `device-iotlb=off`에서는 `DMAR: No ATSR found`가 `dmesg`에 남지만 둘 다 시스템 전체에 대한 말입니다. 카드가 조건을 못 채운 부팅에는 그런 단서도 없었습니다. 이유는 조건 쪽에서 찾아야 합니다.

- **커널.** `cat /proc/cmdline`에서 `intel_iommu=`, `iommu=`, `pci=noats`를 봅니다. `intel_iommu=`이 없을 때 IOMMU를 켤지는 커널 설정 `CONFIG_INTEL_IOMMU_DEFAULT_ON`이 정합니다. 이 Alpine 커널은 꺼져 있지만 배포판마다 다릅니다. `iommu=pt`는 장치 주소를 변환 없이 통과시키는 설정이라 물어볼 변환이 없습니다. 다만 이 결과는 Intel IOMMU(VT-d)의 legacy mode에서 본 것입니다. PASID까지 다루는 새 방식인 scalable mode에서는 `iommu=pt`에서도 켜는 경로가 있습니다([`iommu.c:4553-4573`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/iommu.c#L4553-L4573)).
- **플랫폼.** Intel 시스템에서는 펌웨어가 IOMMU의 구성을 ACPI의 DMAR(DMA Remapping) 표에 적어 줍니다. 그 가운데 ATSR 항목이 ATS를 쓸 수 있는 root port의 목록입니다. `device-iotlb=off`에서는 `dmesg`에 `DMAR: No ATSR found`가 나왔습니다. 켜진 부팅에서는 이 자리에 `DMAR: ATSR flags: 0x1`이 있었습니다. 표가 있어도 카드 위의 root port가 목록에 없으면 켜지 않습니다([`iommu.c:2880-2934`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/iommu.c#L2880-L2934)).
- **장치.** Intel IOMMU 드라이버는 카드가 "요청 주소를 항상 페이지 단위로 맞춘다"고 약속할 때만 ATS를 켭니다. 약속은 ATS Capability의 비트 5이고, pciutils 3.13.0의 `lspci`는 이 비트를 보여 주지 않습니다. `setpci -s 01:00.0 ECAP_ATS+4.w`로 읽습니다. 켜진 부팅에서는 `0020`, 조건을 뺀 부팅에서는 `0000`이었습니다.

### 여덟 번째: 손으로 켜면

커널이 켜 주지 않는다면 enable 비트를 직접 쓰면 될 것 같습니다. `pci=noats`로 부팅한 뒤 써 봤습니다. ATS Capability에서 6바이트 뒤가 Control이고, 맨 위 비트가 Enable입니다.

```bash
setpci -s 01:00.0 ECAP_ATS+6.w=8000
lspci -vv -s 01:00.0 | grep ATSCtl
```

```text
		ATSCtl:	Enable+, Smallest Translation Unit: 00
```

`lspci`만 보면 첫 번째 부팅과 똑같습니다. 이 상태는 다음 절에서 한 번 더 쓰고, 끝나면 `poweroff`로 버립니다. 그런데 두 상태는 전혀 다릅니다.

## 켜졌다는 표시와 쓰인다는 증거

카드가 변환 결과를 수첩에 적어 두고 쓴다면, 커널은 변환을 없앤 뒤 카드에 "수첩에서 지우라"고 알려야 합니다. 알리지 않으면 카드가 이미 다른 용도로 쓰이는 메모리에 낡은 주소로 접근할 수 있습니다. 그래서 **이 지우기 명령이 나가는지가 커널이 카드의 캐시를 관리하고 있다는 증거**입니다.

커널의 Intel IOMMU 드라이버에는 IOMMU에 보내는 명령을 기록하는 추적 지점 `qi_submit`이 있습니다. 다른 회사의 IOMMU에는 이 이름이 없습니다. 아래 스크립트는 카드로 ping을 200번 보내는 동안 나간 명령을 종류별로 셉니다.

```bash title="devtlb.sh"
#!/bin/sh
# usage: devtlb.sh BDF PEER     count IOMMU commands while pinging PEER 200 times
T=/sys/kernel/tracing
E=$T/events/intel_iommu/qi_submit/enable
mount -t tracefs nodev $T 2>/dev/null
IF=$(ls /sys/bus/pci/devices/$1/virtio*/net)
ip link set $IF up
ip addr replace ${2%.*}.15/24 dev $IF
sleep 3
echo > $T/trace
echo 1 > $E
ping -q -c 200 -i 0.02 $2 | grep loss
sleep 1
echo 0 > $E
grep -o 'qi_submit: [a-z_]*' $T/trace | sort | uniq -c
```

```bash
sh devtlb.sh 0000:01:00.0 10.0.3.2      # card with ATS
sh devtlb.sh 0000:02:00.0 10.0.4.2      # card without ATS
```

첫 번째 부팅의 결과입니다. 위가 ATS가 켜진 카드, 아래가 ATS가 없는 카드입니다.

```text
200 packets transmitted, 200 packets received, 0% packet loss
    200 qi_submit: dev_tlb_inv
    200 qi_submit: iotlb_inv
200 packets transmitted, 200 packets received, 0% packet loss
    200 qi_submit: iotlb_inv
```

`iotlb_inv`는 IOMMU 자신의 캐시를 지우는 명령이라 두 카드 모두에 있습니다. `dev_tlb_inv`가 카드의 캐시를 지우라는 명령입니다. ATS가 켜진 카드에서만 더 나갔습니다.

횟수가 ping 수와 같은 것은 간격이 20 ms이기 때문입니다. 이 커널은 지울 것을 모았다가 10 ms 타이머로 한꺼번에 지웁니다(`dmesg`의 `lazy mode`). 간격을 2 ms로 줄이면 ping 50번에 명령은 12번만 나갔습니다. **횟수가 아니라 `dev_tlb_inv`가 있는지를 봅니다.** 스크립트는 시스템 전체의 명령을 셉니다. ATS를 쓰는 장치가 여럿이면 `dev_tlb_inv` 줄의 첫 값에서 비트 32~47이 대상 장치의 번호입니다. `0x10000000003`이면 `0x0100`, 곧 01:00.0입니다.

이제 손으로 켠 여덟 번째에서 같은 스크립트를 돌립니다.

```text
200 packets transmitted, 200 packets received, 0% packet loss
    200 qi_submit: iotlb_inv
```

레지스터는 `Enable+`인데 `dev_tlb_inv`가 하나도 없습니다. 커널은 레지스터를 다시 읽지 않고 자기가 켰을 때 적어 둔 값(`info->ats_enabled`)으로 판단하기 때문입니다([`intel/cache.c:108-123`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/cache.c#L108-L123)). 게다가 이 부팅에서 커널은 IOMMU에 이 카드의 변환 요청을 받으라고 설정하지 않았고([`intel/iommu.c:1675-1678`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/iommu.c#L1675-L1678)), 카드 위 포트의 `TransBlk`(Translation Blocking)를 켜서 이미 변환된 주소도 막아 두었습니다([`pci.c:1058-1060`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L1058-L1060)). 실제 하드웨어에서 카드만 손으로 켜면 IOMMU나 포트가 카드의 요청을 거절할 수 있습니다. 아무도 거절하지 않으면 카드가 낡은 변환을 들고 커널이 회수한 메모리를 건드릴 수 있습니다. **enable 비트는 켜는 절차의 마지막 한 칸이지 스위치가 아닙니다.** 진단할 때는 읽기만 하고, 켜는 일은 커널에 맡깁니다.

이 증거에도 한계가 있습니다. `dev_tlb_inv`는 커널이 카드의 캐시를 관리한다는 뜻이고, 카드가 정말 변환을 물어봤는지는 말해 주지 않습니다. 이 실험의 virtio-net이 그런 경우로 보입니다. QEMU의 virtio-pci 모델은 ATS가 켜지면 표시만 바꾸며([`virtio-pci.c:762-773`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/virtio/virtio-pci.c#L762-L773)), `virtio-pci.c`·`virtio.c`·`virtio-net.c`에서는 변환을 요청하는 함수를 부르는 곳을 찾지 못했습니다. 실물 카드라면 제조사 드라이버의 통계(`ethtool -S` 등)나 IOMMU의 성능 카운터에서 확인해야 합니다. 예를 들어 Arm SMMUv3의 성능 카운터 드라이버에는 변환 요청을 세는 `pcie_ats_trans_rq`가 있습니다([`arm_smmuv3_pmu.c:574-575`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/arm_smmuv3_pmu.c#L574-L575)).

세 단계를 구분해서 말하면 이렇습니다.

| 말 | 근거 | 이 실험에서 |
|------|------|------|
| 지원한다 | Capability | 여덟 번 모두 |
| 켜졌다 | Control | 첫 번째와 여덟 번째 |
| 커널이 카드의 캐시를 관리한다 | `dev_tlb_inv` | 첫 번째만 |

## ACS: 카드가 아니라 포트를 본다

ACS(Access Control Services)는 카드끼리 직접 주고받는 길을 위쪽으로 돌려 IOMMU의 검사를 받게 하는 기능입니다. 길을 돌리는 것은 갈림길에 있는 **포트**이므로 카드의 `lspci`를 아무리 봐도 답이 없습니다. root port 00:04.0을 봅니다.

```bash
lspci -vv -s 00:04.0 | grep -A1 ACSCap
```

```text
		ACSCap:	SrcValid+ TransBlk+ ReqRedir+ CmpltRedir+ UpstreamFwd+ EgressCtrl- DirectTrans+
		ACSCtl:	SrcValid+ TransBlk- ReqRedir+ CmpltRedir+ UpstreamFwd+ EgressCtrl- DirectTrans-
```

ACS를 켜는 것은 PCI 코어이지만, **IOMMU를 쓸 때만** 켭니다([`pci.c:1067-1100`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L1067-L1100)). 앞의 부팅에서 `ACSCtl`도 함께 읽어 두었습니다. `ReqRedir`(요청을 위로 돌리기)과 IOMMU group을 나란히 놓으면 이렇습니다. IOMMU group은 따로 떼어 다룰 수 있는 장치 묶음입니다([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)).

| 부팅 인자 | `ACSCtl` | 두 카드의 group |
|------|------|------|
| `intel_iommu=on` | `ReqRedir+`, `TransBlk-` | 6과 7로 따로 |
| 없음 | 모두 `-` | 없음 |
| `intel_iommu=on pci=noats` | `ReqRedir+`, `TransBlk+` | 6과 7로 따로 |
| `intel_iommu=on pci=disable_acs_redir=pci:1b36:000c` | 모두 `-` | **3 하나로 합쳐짐** |

셋째 줄의 `TransBlk+`는 앞에서 본 차단입니다. ATS를 금지했을 때만 켜집니다. 마지막 줄은 두 root port(ID `1b36:000c`)의 방향 돌리기를 끄고 한 번 더 부팅한 것입니다. `dmesg`와 group이 이렇게 바뀌었습니다.

```text
pci 0000:00:04.0: Configured ACS to 0x0000
pci 0000:00:04.1: Configured ACS to 0x0000
```

```bash
ls /sys/kernel/iommu_groups/3/devices
```

```text
0000:00:04.0  0000:00:04.1  0000:01:00.0  0000:02:00.0
```

카드 두 장이 한 묶음이 됐습니다. 이제 한 장만 가상 머신에 넘기고 다른 한 장을 host에서 계속 쓸 수는 없습니다. 한 자리에 있는 function 0과 1 사이의 길을 위로 돌린다는 보장이 사라졌기 때문입니다. 실제 서버에서 "꽂은 카드 두 장이 왜 같은 group인가"를 물을 때 보는 곳이 바로 카드 위 포트의 `ACSCtl`입니다. 다만 group은 ACS만으로 정해지지 않습니다. 토폴로지, 장치별 예외 처리, 다른 장치의 ID로 요청하는 장치도 영향을 줍니다.

세 가지를 덧붙입니다.

- **IOMMU 없이 부팅하면 커널이 ACS를 켜지 않습니다.** 펌웨어가 켜 두지 않았다면 `ACSCtl`이 모두 `-`입니다. 그렇다고 해서 포트가 ACS를 못 하는 것은 아닙니다. `ACSCap`과 비교하고, 먼저 IOMMU를 켭니다.
- **`disable_acs_redir`는 격리를 푸는 인자입니다.** 커널 문서도 장치 사이의 격리를 없애며 더 많은 장치가 한 group에 들어갈 수 있다고 경고합니다(`kernel-parameters.txt:4636-4644`). 6.12.115에서는 이 인자가 건드리지 않는 비트까지 펌웨어가 남긴 값(이 VM에서는 0)으로 돌아가서 `SrcValid`와 `UpstreamFwd`도 꺼졌습니다. v6.12와는 계산식이 다르므로 결과는 `Configured ACS to` 줄에서 확인합니다. 비트별로 고르려면 `pci=config_acs=`를 씁니다. `ACSCtl`의 일곱 비트를 `0`(끔), `1`(켬), `x`(그대로)로 적습니다.
- **`pcie_acs_override`는 v6.12의 `kernel-parameters.txt`에 없습니다.** 인터넷에서 자주 보이는 이 인자는 메인라인의 것이 아니고, ACS가 없는 포트의 group 표시만 나눈다고 하드웨어에 격리가 생기지는 않습니다.

여기서 확인한 것은 레지스터와 group입니다. 카드끼리 주고받는 패킷이 정말 막히는지는 시험하지 않았습니다. ACS로 위로 돌린 요청이 IOMMU에 도착하는지도 따로 확인할 일입니다([VFIO 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio.rst) 55-65행).

## AtomicOp: 길 위의 한 곳만 빠져도 안 된다

AtomicOp는 장치가 메인 메모리의 값을 읽고 고치고 쓰는 일을 한 번에 끝내는 요청입니다. GPU나 RDMA 카드 드라이버가 씁니다. ATS와 두 가지가 다릅니다.

- **켜는 것이 장치 드라이버입니다.** 드라이버가 `pci_enable_atomic_ops_to_root()`를 불러야 켜집니다. 부르지 않는 드라이버라면 하드웨어가 모두 지원해도 꺼져 있습니다.
- **길 전체가 지원해야 합니다.** 중간 switch의 포트는 이 요청을 넘길 수 있어야 하고(`Routing+`), root port는 드라이버가 쓰려는 크기를 받아서 처리할 수 있어야 합니다(`32bit+`, `64bit+`). switch의 upstream port가 이 요청을 막도록 설정되어 있어도 안 됩니다(`AtomicOpsCtl`의 `EgressBlck+`).

`lspci`의 `AtomicOpsCap`에 있는 크기 표시는 그 장치가 요청을 **받아 처리할 수 있는지**입니다. 카드가 요청을 보낼 수 있는지는 표준 레지스터에 나오지 않습니다. 그래서 카드가 아니라 위쪽을 봅니다.

커널의 판정을 직접 들어 보려고, 이 함수를 한 번 부르고 결과를 찍는 모듈 `askatomic.ko`를 만들었습니다. 시리즈 VM에서 실행했습니다(QEMU 11.2.0, Debian 13, 커널 6.12.122). 이 VM의 07:00.0 카드는 switch의 downstream port 05:01.0, upstream port 04:00.0, root port 00:06.0을 차례로 거치므로 길이 가장 깁니다.

이 VM의 포트는 AtomicOp를 지원하지 않으므로 결과는 실패(`-22`, `-EINVAL`)입니다.

```text
virtio-pci 0000:07:00.0: 64-bit AtomicOp to root: -22, DEVCTL2 0x0000 -> 0x0000
```

지원하는 포트가 늘면 언제 성공하는지도 궁금합니다. 모듈의 `pretend` 인자에 포트를 적으면 그 포트의 Capability를 읽을 때만 지원 비트를 더해 돌려줍니다. 실제 하드웨어가 아니라 **커널의 판정 규칙만 시험하는 방법**입니다.

| 지원한다고 한 포트 | 반환값 |
|------|------|
| 없음 | `-22` |
| 00:06.0 (root port) | `-22` |
| 00:06.0, 04:00.0 | `-22` |
| 00:06.0, 05:01.0 | `-22` |
| 04:00.0, 05:01.0 (switch만) | `-22` |
| 00:06.0, 04:00.0, 05:01.0 | **0** |

세 곳이 모두 지원해야 0이 나왔습니다. 규칙은 [`pci.c:3835-3902`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L3835-L3902)에 있습니다. 보드의 슬롯 하나에서만 AtomicOp가 안 된다면 카드를 의심하기 전에 그 슬롯이 어떤 switch를 거치는지 봅니다. 함수는 어느 포트에서 실패했는지 알려 주지 않습니다.

마지막 줄의 로그에는 볼 것이 하나 더 있습니다.

```text
virtio-pci 0000:07:00.0: 64-bit AtomicOp to root: 0, DEVCTL2 0x0000 -> 0x0000
```

**성공(0)을 돌려줬는데 레지스터는 그대로입니다.** 켜졌다면 비트 6이 1이 되어 `0x0040`이어야 합니다. QEMU의 장치가 이 비트의 쓰기를 받지 않고, 커널은 쓴 뒤 다시 읽지 않습니다. [Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)의 Extended Tag와 같은 모양입니다. 드라이버가 성공했다고 말해도 `lspci`에서 `AtomicOpsCtl: ReqEn+`를 확인해야 합니다.

실패했을 때 로그에 남는 말은 드라이버마다 다릅니다. v6.12의 amdgpu는 `PCIE atomic ops is not supported`를 남기고([`amdgpu_device.c:4239-4245`](https://github.com/torvalds/linux/blob/v6.12/drivers/gpu/drm/amd/amdgpu/amdgpu_device.c#L4239-L4245)), mlx5는 debug 메시지로만 남겨 평소에는 보이지 않습니다([`mlx5/core/main.c:929-932`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/mellanox/mlx5/core/main.c#L929-L932)).

<details>
<summary>askatomic.c — 커널에 AtomicOp를 물어보는 모듈과 실행 방법</summary>

```c title="askatomic.c"
// SPDX-License-Identifier: GPL-2.0
/* Ask the kernel to enable AtomicOps for one function, then undo it. */
#include <linux/module.h>
#include <linux/pci.h>
#include <linux/string.h>

static char *bdf = "";
module_param(bdf, charp, 0);
MODULE_PARM_DESC(bdf, "function that wants to send AtomicOps, e.g. 0000:07:00.0");

static char *pretend = "";
module_param(pretend, charp, 0);
MODULE_PARM_DESC(pretend, "ports whose DEVCAP2 should read as AtomicOp capable (test only)");

#define ATOMIC_BITS (PCI_EXP_DEVCAP2_ATOMIC_ROUTE | \
		     PCI_EXP_DEVCAP2_ATOMIC_COMP32 | PCI_EXP_DEVCAP2_ATOMIC_COMP64)

static struct pci_ops *real_ops, test_ops;

/* Real config read, except that DEVCAP2 of a listed port gains the bits. */
static int test_read(struct pci_bus *bus, unsigned int devfn, int where, int size, u32 *val)
{
	int ret = real_ops->read(bus, devfn, where, size, val);
	struct pci_dev *port;
	char name[16];
	int cap = 0;

	snprintf(name, sizeof(name), "%04x:%02x:%02x.%d", pci_domain_nr(bus), bus->number,
		 PCI_SLOT(devfn), PCI_FUNC(devfn));
	if (ret || size != 4 || !strstr(pretend, name))
		return ret;
	list_for_each_entry(port, &bus->devices, bus_list)
		if (port->devfn == devfn)
			cap = port->pcie_cap;
	if (cap && where == cap + PCI_EXP_DEVCAP2)
		*val |= ATOMIC_BITS;
	return ret;
}

static int __init ask_init(void)
{
	unsigned int domain, bus, slot, fn;
	struct pci_dev *dev;
	struct pci_bus *b;
	u16 before, after;
	int ret;

	if (sscanf(bdf, "%x:%x:%x.%x", &domain, &bus, &slot, &fn) != 4)
		return -EINVAL;
	dev = pci_get_domain_bus_and_slot(domain, bus, PCI_DEVFN(slot, fn));
	if (!dev)
		return -ENODEV;

	real_ops = dev->bus->ops;
	test_ops = *real_ops;
	test_ops.read = test_read;
	if (*pretend)
		for (b = dev->bus; b; b = b->parent)
			pci_bus_set_ops(b, &test_ops);

	pcie_capability_read_word(dev, PCI_EXP_DEVCTL2, &before);
	ret = pci_enable_atomic_ops_to_root(dev, PCI_EXP_DEVCAP2_ATOMIC_COMP64);
	pcie_capability_read_word(dev, PCI_EXP_DEVCTL2, &after);
	pci_info(dev, "64-bit AtomicOp to root: %d, DEVCTL2 %#06x -> %#06x\n", ret, before, after);
	pcie_capability_write_word(dev, PCI_EXP_DEVCTL2, before);

	if (*pretend)
		for (b = dev->bus; b; b = b->parent)
			pci_bus_set_ops(b, real_ops);
	pci_dev_put(dev);
	return -ECANCELED;	/* nothing to keep loaded */
}
module_init(ask_init);
MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("Ask pci_enable_atomic_ops_to_root() about one function");
```

게스트에서 빌드해 넣습니다. 모듈은 물어본 다음 원래 값으로 되돌리고 일부러 로드에 실패하므로 `Operation canceled`가 나오는 것이 정상입니다. `pretend`는 잠깐 config 읽기를 가로채므로 실제 장비에서는 쓰지 않습니다.

```bash
apt-get install -y linux-headers-$(uname -r) gcc make
echo 'obj-m := askatomic.o' > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD
insmod askatomic.ko bdf=0000:07:00.0; dmesg | tail -1
insmod askatomic.ko bdf=0000:07:00.0 pretend=0000:00:06.0,0000:04:00.0,0000:05:01.0; dmesg | tail -1
```

</details>

## 한 번에 읽는 스크립트

기능마다 볼 곳이 다르니 손으로 하면 빠뜨리기 쉽습니다. `pciefeat.py`는 장치와 위쪽 포트의 config space를 읽어 장치의 지원 여부, 켜짐, 경로의 문제를 한 표로 보여 줍니다. 읽기만 하고 아무것도 바꾸지 않습니다.

<details>
<summary>pciefeat.py — 장치와 위쪽 포트의 기능 상태를 읽는 코드</summary>

```python title="pciefeat.py"
#!/usr/bin/env python3
"""Show which optional PCIe features a device has, can use and has turned on.

usage: pciefeat.py BDF [SYSFS_DEVICES_DIR]     run as root, e.g. pciefeat.py 0000:01:00.0
"""
import os
import sys

EXT_ATS, EXT_ACS, EXT_PRI, EXT_TPH, EXT_PASID = 0x0F, 0x0D, 0x13, 0x17, 0x1B
ROOT_PORT, UPSTREAM, DOWNSTREAM = 4, 5, 6
ACS_ISOLATE = 0x1D                # SrcValid, ReqRedir, CmpltRedir, UpstreamFwd


class Function:
    def __init__(self, root, bdf):
        self.bdf = bdf
        self.where = os.path.realpath(os.path.join(root, bdf))
        with open(os.path.join(self.where, "config"), "rb") as f:
            self.raw = f.read()
        if len(self.raw) < 4096:
            sys.exit(f"{bdf}: read only {len(self.raw)} bytes (not root, or not PCIe)")
        self.exp = self.find_cap(0x10)
        self.kind = self.word(self.exp + 2) >> 4 & 0xF if self.exp else None
        version = self.word(self.exp + 2) & 0xF if self.exp else 0
        self.cap2 = self.long(self.exp + 0x24) if version >= 2 else 0
        self.ctl2 = self.word(self.exp + 0x28) if version >= 2 else 0

    def word(self, off):
        return int.from_bytes(self.raw[off:off + 2], "little")

    def long(self, off):
        return int.from_bytes(self.raw[off:off + 4], "little")

    def find_cap(self, wanted):
        pos = self.raw[0x34] & 0xFC if self.word(6) & 0x10 else 0
        for _ in range(48):
            if not pos:
                break
            if self.raw[pos] == wanted:
                return pos
            pos = self.raw[pos + 1] & 0xFC
        return 0

    def find_ext(self, wanted):
        pos = 0x100
        for _ in range(960):
            head = self.long(pos)
            if pos < 0x100 or head in (0, 0xFFFFFFFF):
                break
            if head & 0xFFFF == wanted:
                return pos
            pos = head >> 20 & 0xFFC
        return 0


def path_above(root, dev):
    """Bridges from the device up to its root port, nearest first."""
    above = [n for n in dev.where.split(os.sep)[:-1] if n.count(":") == 2 and "." in n]
    return [Function(root, n) for n in reversed(above)]


def onoff(bit):
    return "on" if bit else "off"


def report(root, bdf):
    dev = Function(root, bdf)
    path = path_above(root, dev)
    top = path[-1] if path and path[-1].kind == ROOT_PORT else None
    rows = []

    pos = dev.find_ext(EXT_ATS)
    note = "" if not pos or dev.word(pos + 4) & 0x20 else "requests not page aligned"
    rows.append(("ATS", "yes" if pos else "no", note or "-",
                 onoff(pos and dev.word(pos + 6) & 0x8000)))
    for name, ident, ctrl in (("PASID", EXT_PASID, 6), ("PRI", EXT_PRI, 4)):
        pos = dev.find_ext(ident)
        rows.append((name, "yes" if pos else "no", "-", onoff(pos and dev.word(pos + ctrl) & 1)))

    # A requester does not advertise AtomicOps, so only the path can be judged.
    bad = [f"{p.bdf} does not route" for p in path
           if p.kind in (UPSTREAM, DOWNSTREAM) and not p.cap2 & 0x40]
    bad += [f"{p.bdf} blocks egress" for p in path if p.kind == UPSTREAM and p.ctl2 & 0x80]
    if top:
        sizes = [size for size, bit in ((32, 0x80), (64, 0x100), (128, 0x200)) if top.cap2 & bit]
        if not sizes:
            bad.append(f"{top.bdf} completes none")
    else:
        bad.append("no root port above")
    rows.append(("AtomicOp", "ask driver", "; ".join(bad) or f"ok, {'/'.join(map(str, sizes))} bit",
                 onoff(dev.ctl2 & 0x40)))

    bad = [f"{p.bdf} lacks LTR" for p in path if not p.cap2 & 0x800]
    bad += [f"{p.bdf} has it off" for p in path if p.cap2 & 0x800 and not p.ctl2 & 0x400]
    rows.append(("LTR", "yes" if dev.cap2 & 0x800 else "no", "; ".join(bad) or "ok",
                 onoff(dev.ctl2 & 0x400)))

    ok = top and top.cap2 & 0x10000
    rows.append(("10-bit Tag", "yes" if dev.cap2 & 0x20000 else "no",
                 "ok" if ok else "root port does not complete", onoff(dev.ctl2 & 0x1000)))

    pos = dev.find_ext(EXT_TPH)
    ok = top and top.cap2 & 0x3000
    rows.append(("TPH", "yes" if pos else "no", "ok" if ok else "root port does not complete",
                 onoff(pos and dev.long(pos + 8) & 0x300)))

    print(f"{bdf} <- " + " <- ".join(p.bdf for p in path))
    print(f"{'feature':<11}{'device':<12}{'enabled':<9}path")
    for name, has, where, state in rows:
        print(f"{name:<11}{has:<12}{state:<9}{where}")

    for port in path:
        pos = port.find_ext(EXT_ACS)
        if not pos:
            text = "no ACS"
        else:
            cap, ctl = port.word(pos + 4), port.word(pos + 6)
            need = ACS_ISOLATE & cap      # a bit missing from cap is not controllable
            text = f"cap {cap:#04x}, ctl {ctl:#04x}, isolation {onoff(ctl & need == need)}"
        print(f"ACS at {port.bdf}: {text}")
    group = os.path.join(dev.where, "iommu_group")
    if os.path.isdir(group):
        members = sorted(os.listdir(os.path.join(group, "devices")))
        print(f"IOMMU group {os.path.basename(os.path.realpath(group))}: {' '.join(members)}")
    else:
        print("IOMMU group: none (no IOMMU in use)")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    report(sys.argv[2] if len(sys.argv) == 3 else "/sys/bus/pci/devices", sys.argv[1])
```

</details>

root로 실행합니다. 시리즈 VM에서 switch 아래에 있는 카드입니다.

```bash
python3 pciefeat.py 0000:07:00.0
```

```text
0000:07:00.0 <- 0000:05:01.0 <- 0000:04:00.0 <- 0000:00:06.0
feature    device      enabled  path
ATS        yes         off      -
PASID      no          off      -
PRI        no          off      -
AtomicOp   ask driver  off      0000:05:01.0 does not route; 0000:04:00.0 does not route; 0000:00:06.0 completes none
LTR        no          off      0000:05:01.0 lacks LTR; 0000:04:00.0 lacks LTR; 0000:00:06.0 lacks LTR
10-bit Tag no          off      root port does not complete
TPH        no          off      root port does not complete
ACS at 0000:05:01.0: no ACS
ACS at 0000:04:00.0: no ACS
ACS at 0000:00:06.0: cap 0x5f, ctl 0x1d, isolation on
IOMMU group 7: 0000:05:01.0 0000:07:00.0
```

이렇게 읽습니다. ATS는 장치에 있는데 꺼져 있으니 커널과 플랫폼 쪽을 봅니다. AtomicOp는 길의 세 곳이 모두 막혀 있습니다. 바로 위 포트에 ACS가 없어서 카드가 그 포트와 한 group이 됐습니다. 04:00.0에도 ACS가 없지만 이쪽은 문제가 아닙니다. 커널은 root port와 downstream port에만 ACS를 꼭 요구하고, function이 하나뿐인 upstream port나 카드는 없어도 격리된 것으로 봅니다([`pci_acs_enabled()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L3604-L3666)).

`path`가 `-`인 기능은 이 스크립트가 config space만으로 경로를 판정할 수 없는 것입니다. `isolation`은 IOMMU group을 나눌 때 커널이 요구하는 네 비트가 켜졌는지이고, `ACSCap`에 없는 비트는 커널처럼 요구하지 않습니다([`pci.c:3567-3586`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L3567-L3586)).

## 나머지 기능은 누가 켜나

같은 질문을 다른 기능에 던지면 이렇게 정리됩니다. 앞에서 실행하지 않은 줄은 v6.12(TPH는 v6.13)의 소스에서 읽은 것입니다.

| 기능 | 켜는 주체 | 위쪽에 필요한 것 | 꺼져 있을 때 먼저 볼 곳 |
|------|------|------|------|
| ATS | IOMMU 드라이버 | IOMMU의 ATS 지원 | 부팅 인자, `dmesg`의 DMAR·SMMU 줄 |
| PASID, PRI | IOMMU 드라이버 | IOMMU의 지원 | 위와 같음, 커널 설정 |
| ACS | PCI 코어, IOMMU를 쓸 때 | 포트마다 ACS | 포트의 `ACSCtl`, IOMMU group |
| AtomicOp | 장치 드라이버 | switch의 Routing, root port의 처리 | 경로의 모든 포트, 드라이버 로그 |
| LTR | PCI 코어, 또는 펌웨어 | 경로의 모든 포트에 LTR | `dmesg`의 `_OSC`(펌웨어와의 역할 협상) 줄 |
| TPH | 장치 드라이버(v6.13부터) | root port의 처리 | 커널 버전, `CONFIG_PCIE_TPH` |
| 10-bit Tag | PCI 코어는 켜지 않음 | 요청을 받는 쪽의 지원 | `DevCtl2`, 펌웨어 설정 |

### LTR: 펌웨어가 허락하지 않으면

LTR(Latency Tolerance Reporting)은 장치가 견딜 수 있는 지연을 알려 깊은 절전에 쓰이는 기능입니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space), [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)). PCI 코어가 root port부터 차례로 켜며, 위 포트에서 켜지지 않았으면 아래 장치도 켜지 않습니다([`aspm.c:1148-1202`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L1148-L1202)). 그런데 ACPI 시스템에서는 펌웨어가 먼저 허락해야 합니다. 이 장의 x86 VM은 거절했습니다.

```text
acpi PNP0A08:00: _OSC: platform does not support [PCIeHotplug LTR]
```

`_OSC`는 운영체제와 펌웨어가 어떤 기능을 누가 맡을지 정하는 절차입니다. 이 줄에 이름이 있으면 카드와 포트가 모두 지원해도 커널은 LTR을 새로 켜지 않습니다. 펌웨어가 이미 켜 둔 것은 그대로 씁니다. 이때는 드라이버가 아니라 BIOS 설정이나 펌웨어 담당자에게 물어야 합니다.

### TPH: 커널에 코드가 없을 수도 있다

TPH(TLP Processing Hints)는 DMA로 쓰는 데이터에 "이 데이터는 저 CPU가 곧 쓴다"는 힌트를 붙이는 기능입니다. 힌트 값을 Steering Tag라고 합니다. 받은 패킷을 곧바로 처리할 CPU의 캐시 가까이에 두려는 것이지만, 힌트일 뿐이라 데이터가 놓일 곳을 보장하지는 않습니다.

v6.12에는 `drivers/pci/tph.c`가 없습니다. 이 커널에서는 카드와 root port가 지원해도 이 경로로 켤 수 없습니다. v6.13부터 `CONFIG_PCIE_TPH`를 켠 커널에서 장치 드라이버가 `pcie_enable_tph()`를 부르면, 커널이 장치와 root port의 지원을 비교해 켭니다([`tph.c:410-463`](https://github.com/torvalds/linux/blob/v6.13/drivers/pci/tph.c#L410-L463)). 이때 장치 드라이버는 세 방식 중 하나를 고릅니다.

- **No ST Mode**: Steering Tag 없이 힌트만 보냅니다.
- **Interrupt Vector Mode**: 인터럽트 vector마다 Steering Tag를 둡니다. v7.3의 bnxt 드라이버가 씁니다([`bnxt.c:11989`](https://github.com/torvalds/linux/blob/v7.3/drivers/net/ethernet/broadcom/bnxt/bnxt.c#L11989)).
- **Device Specific Mode**: 장치가 정한 방식으로 고릅니다.

장치가 지원하지 않는 방식을 고르면 실패하므로 반환값을 확인합니다. Steering Tag 값은 플랫폼마다 달라서 ACPI의 `_DSM`으로 얻습니다([커널 TPH 문서](https://docs.kernel.org/PCI/tph.html)). 새 커널인데도 꺼져 있다면 부팅 인자 `pci=notph`도 봅니다. 이 절은 소스와 문서로 확인했고 TPH 장치로 실행하지는 않았습니다.

### 10-bit Tag: PCI 코어가 손대지 않는다

Tag는 답을 기다리는 요청을 구분하는 번호입니다. 8비트면 256개, 10비트면 1024개의 값이 생겨 더 많은 읽기를 동시에 걸어 둘 수 있습니다. 실제로 쓸 수 있는 개수는 컨트롤러가 정하며 [Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)에 예가 있습니다.

v6.12의 `pci_regs.h`에는 10-bit Tag의 이름이 없고, v7.3의 같은 파일과 `probe.c`·`pci.c`에서도 찾지 못했습니다. PCI 코어가 켜는 것은 8비트 Extended Tag까지입니다. 그래서 `lspci`의 `DevCtl2`에 `10BitTagReq+`가 보인다면 PCI 코어가 아니라 펌웨어나 장치 드라이버가 직접 켠 것입니다. `10BitTagReq`는 지원을 적는 `DevCap2`에도 같은 이름으로 나오므로 어느 줄인지 먼저 확인합니다. 요청을 받는 쪽의 지원은 root port `DevCap2`의 `10BitTagComp`입니다. 꺼져 있다고 커널 인자를 찾을 필요는 없습니다. 동시 요청 수가 정말 부족한지부터 [Ch 17](/blog/embedded/hardware/pcie/chapter17-performance)의 계산으로 확인합니다.

### Lane Margining: 켜는 것이 아니라 재는 것

수신기가 신호 여유를 스스로 재는 기능입니다. 16 GT/s 이상을 지원하는 포트에는 반드시 있고, 신호를 중간에서 다시 보내는 retimer도 포함됩니다. 켜 두는 기능이 아니라 필요할 때 `pcilmr`로 재는 기능입니다. 측정 장비를 붙이지 않고, 링크가 L0로 동작하는 동안 잴 수 있습니다. 시간 방향의 여유는 항상 잴 수 있고, 전압 방향은 16 GT/s에서 선택, 32 GT/s부터 필수입니다. pciutils 3.13.0의 `pcilmr`은 16 GT/s와 32 GT/s 링크를 지원합니다([`pcilmr.man`](https://github.com/pciutils/pciutils/blob/v3.13.0/pcilmr.man)).

```bash
pcilmr --scan
```

```text
Links with Lane Margining at the Receiver capabilities:
Links not found or you don't have enough privileges.
```

이 VM에는 Lane Margining Capability를 가진 장치가 없고, 장치가 연결된 링크도 모두 2.5 GT/s입니다. 실제 장비에서 이 문장이 나오면 네 가지를 봅니다. root로 실행했는지, 포트에 이 Capability가 있는지, **지금** 링크가 16 GT/s나 32 GT/s로 동작하는지, 장치가 D0 상태인지입니다. 지원하는 카드라도 링크가 8 GT/s로 잡혔으면 잴 수 없으므로 [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)의 순서로 속도부터 봅니다.

`--scan`은 찾기만 하지만 실제 측정은 레지스터를 바꿉니다. 재는 동안 양쪽 포트의 ASPM을 끄고 하드웨어가 스스로 속도와 폭을 바꾸지 못하게 한 뒤, 끝나면 되돌립니다. 서비스 중인 장비라면 이 점을 알고 실행합니다.

### L0p: 아직 볼 곳이 적다

L0p는 링크를 끊지 않고 일부 lane만 쉬게 하는 절전 상태입니다. [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)의 L1에서는 링크 전체가 쉬지만, L0p에서는 남은 lane으로 데이터가 계속 흐릅니다. 최소 한 lane은 살아 있습니다([Synopsys의 PCIe 6.0 설계 글](https://www.synopsys.com/articles/pcie-6-designs.html), [PCI-SIG의 L0p 문답](https://pcisig.com/blog/pcie%C2%AE-60-specification-webinar-qa-leveling-l0p)). Flit Mode에서 쓰는 기능이므로([PCI-SIG의 6.0 설명](https://pcisig.com/blog/pci-express%C2%AE-60-specification-functionality-updates-%E2%80%93-part-2)), 링크가 Flit Mode인지가 첫 관문입니다. Flit Mode는 [Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)에서 다뤘습니다.

v7.3의 `pci_regs.h`에는 Flit Mode의 비트는 있지만 L0p라는 이름은 없습니다. 이 표준 헤더의 이름만으로는 L0p가 켜졌는지 알 수 없으니 컨트롤러 문서의 상태 레지스터를 찾아야 합니다. 이 VM에는 Flit Mode 링크가 없어 확인하지 못했습니다.

## 증상에서 시작하기

| 증상 | 먼저 볼 것 | 다음 행동 |
|------|------|------|
| ATS 지원 카드인데 `ATSCtl: Enable-` | `/proc/cmdline`, `dmesg \| grep -i dmar`(Intel) | IOMMU를 켜고, `No ATSR found`면 펌웨어 설정을 봄 |
| `ATSCtl: Enable+`인데 효과가 없음 | `qi_submit`의 `dev_tlb_inv`, 카드의 통계 | (Intel) 트래픽을 흘려도 `dev_tlb_inv`가 없고 `iotlb_inv`만 있으면 누가 비트를 직접 썼는지 찾음 |
| 카드 두 장이 한 IOMMU group | 두 카드 위 포트의 `ACSCap`·`ACSCtl` | `ACSCap`이 없으면 다른 슬롯, 있으면 부팅 인자 확인 |
| 드라이버가 AtomicOp를 못 쓴다고 함 | `pciefeat.py`의 AtomicOp 줄 | 막힌 포트가 switch면 root port에 바로 연결된 슬롯으로 옮김 |
| 유휴 전력이 안 내려가고 `LTR-` | `dmesg \| grep _OSC` | `platform does not support [LTR]`이면 BIOS 설정 |
| 새 카드의 TPH가 안 켜짐 | `uname -r`, `CONFIG_PCIE_TPH` | v6.13 이상인지, 드라이버가 부르는지 확인 |

표에 없는 기능도 순서는 같습니다. Capability를 보고, Control을 보고, 켜는 코드가 어디 있는지 커널에서 찾고, 그 코드가 요구하는 조건을 위쪽 포트와 `dmesg`에서 확인합니다.

## 자주 하는 실수

### "`lspci`에 나오니 쓰고 있다"

이름이 나오는 것은 Capability가 있다는 뜻입니다. 앞의 표에서 카드는 일곱 번 모두 ATS를 보여 줬지만 켜진 것은 한 번이었습니다. `Cap` 줄 말고 `Ctl` 줄을 봅니다.

### "꺼져 있으니 `setpci`로 켜자"

`Enable+`는 만들 수 있지만 커널은 모릅니다. ATS라면 카드의 캐시를 지우라는 명령이 나가지 않습니다. 커널이 켜지 않은 이유를 찾아 없애는 것이 맞는 순서입니다.

### "카드가 지원하는데 안 되니 카드 불량이다"

AtomicOp는 길에 있는 포트 하나만 지원하지 않아도 실패하고, ACS는 처음부터 포트의 기능입니다. 카드를 바꾸기 전에 위쪽 포트를 봅니다.

### "드라이버가 성공했다고 했다"

반환값 0은 커널의 검사를 통과해 레지스터에 썼다는 뜻입니다. 장치가 그 값을 받았는지는 다시 읽어야 압니다.

## 정리

- Capability는 지원, Control은 켜짐입니다. 쓰이는지는 커널 추적이나 장치의 통계로 따로 확인합니다.
- ATS는 IOMMU 드라이버가 켭니다. 이 장의 실험에서는 부팅 인자, IOMMU의 지원, 장치의 약속 중 하나만 빠져도 꺼져 있었고, 어느 카드가 왜 꺼졌는지 알려 주는 로그는 없었습니다.
- ACS는 포트의 기능이고 IOMMU를 쓸 때 켜집니다. 끄면 IOMMU group이 합쳐집니다.
- AtomicOp는 장치 드라이버가 켜며 switch와 root port가 모두 지원해야 합니다.
- LTR은 펌웨어가, TPH는 커널 버전이 막을 수 있습니다. 10-bit Tag는 PCI 코어가 켜지 않고, Lane Margining은 켜는 것이 아니라 재는 것입니다.

이 장으로 PCIe Deep Dive 시리즈를 마칩니다. 막히는 증상이 있으면 [Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting)의 시나리오에서 출발하면 필요한 장으로 이어집니다.

## 관련 항목

- [Ch 6: Power Management](/blog/embedded/hardware/pcie/chapter06-power-management) — LTR이 쓰이는 L1 PM Substates, L0p와 비교할 L0s·L1
- [Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — ATS·PRI·PASID의 역할과 IOMMU group
- [Ch 12: Virtualization I](/blog/embedded/hardware/pcie/chapter12-virtualization-1) — group 단위로 장치를 VFIO에 넘기는 방법과 거절되는 조건
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 커널은 켰다는데 레지스터가 그대로인 다른 사례
- [CXL Internals Ch 7: CXL.cache](/blog/embedded/hardware/cxl/chapter07-cxl-cache) — AtomicOps로 충분한 경우와 그렇지 않은 경우
- [Ch 18: Register Maps](/blog/embedded/hardware/pcie/chapter18-register-maps) — ACS와 LTR의 비트 위치

## 참고 자료

- Linux v6.12: [`ats.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/ats.c), [`intel/iommu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/intel/iommu.c), [`arm-smmu-v3.c:2515-2528`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/arm/arm-smmu-v3/arm-smmu-v3.c#L2515-L2528) — ATS를 켜는 조건
- Linux v6.12: [`iommu.c:1512-1573`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/iommu.c#L1512-L1573) — IOMMU group을 나누는 규칙
- Linux v6.12: [`kernel-parameters.txt`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt) — `noats`, `disable_acs_redir`, `config_acs`
- Linux 6.12.115: [`pci.c`의 `__pci_config_acs()`](https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/drivers/pci/pci.c?h=v6.12.115#n957) — ACS 부팅 인자의 계산
- Linux v7.3: [`pci_regs.h`](https://github.com/torvalds/linux/blob/v7.3/include/uapi/linux/pci_regs.h) — 10-bit Tag와 L0p 이름이 없음을 확인
- [Linux Kernel: TPH Support](https://docs.kernel.org/PCI/tph.html) — Steering Tag를 얻고 쓰는 API
- pciutils v3.13.0: [`pcilmr.man`](https://github.com/pciutils/pciutils/blob/v3.13.0/pcilmr.man) — 측정 조건과 바꾸는 설정
- PCI-SIG: [L0p 문답](https://pcisig.com/blog/pcie%C2%AE-60-specification-webinar-qa-leveling-l0p), [PCIe 6.0 기능 설명 2부](https://pcisig.com/blog/pci-express%C2%AE-60-specification-functionality-updates-%E2%80%93-part-2) — 공개 글

## 시리즈 자료 출처 안내

이 글의 소스 인용은 따로 적은 곳을 빼면 Linux v6.12, QEMU 11.2.0, pciutils 3.13.0 기준입니다. PCI Express Base Specification 본문은 인용하지 않으며, 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
