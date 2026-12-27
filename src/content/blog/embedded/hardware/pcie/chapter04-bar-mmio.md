---
title: "Ch 4: BAR & MMIO — Device 자원의 호스트 주소 매핑"
slug: "embedded/hardware/pcie/chapter04-bar-mmio"
date: 2026-05-19T09:04:00
description: "BAR 레지스터에서 읽은 값과 lspci가 보여 주는 주소가 다를 때 어느 쪽이 맞는지 가립니다. BAR의 크기 재기, host bridge의 주소 변환, ROM과 SR-IOV VF처럼 원래 다른 경우, 장치가 초기화돼 어긋난 경우를 나눕니다."
series: "PCIe Deep Dive"
seriesOrder: 4
tags: [pcie, bar, mmio, rebar, sr-iov]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **`lspci`의 주소는 커널이 적어 둔 장부이고, BAR 레지스터의 값은 장치가 실제로 응답하는 주소입니다.** 둘은 원래 다르게 보이는 경우가 있습니다. 종류 비트가 섞였거나, host bridge가 주소를 바꾸거나, 꺼진 ROM이거나, SR-IOV의 VF인 경우입니다. 커널이 자리를 주지 못한 BAR와, 드물지만 BAR 대신 다른 곳에 주소를 적는 장치도 다르게 보입니다. 이 가운데 어느 것도 아니면 장치가 커널 모르게 초기화됐는지 의심합니다.

## 어떤 문제를 푸는가

레지스터를 읽었더니 전부 `0xffffffff`입니다. 주소가 틀렸나 싶어 장치의 BAR(Base Address Register)를 직접 읽어 `lspci`와 비교합니다. 그런데 멀쩡히 동작하는 장치에서도 둘이 잘 맞지 않습니다. 아래는 모두 시리즈 VM에서 아무 문제가 없던 장치입니다.

| 장치 | 레지스터에서 읽은 값 | `lspci`가 보여 준 주소 |
|---|---|---|
| `edu`의 BAR0 | `0x10600000` | `10600000` |
| NVMe의 BAR0 | `0x10000004` | `10000000` |
| e1000e의 BAR2 | `0x00002001` | `2000` |
| e1000e의 ROM BAR | `0xfffc0000` | `10200000` |
| igb VF의 BAR0 | `0x00000000` | `8000400000` |

그대로 같은 것은 첫 줄뿐입니다. 어떤 차이가 정상이고 어떤 차이가 고장일까요? 이 글은 BAR 값이 `lspci`에 나오기까지의 길을 따라가며 줄마다 이유를 찾고, 마지막에 `0xffffffff`를 만났을 때 확인할 순서로 돌아옵니다.

VM은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM(QEMU 11.1.3 virt, Debian 13, 커널 6.12.116)입니다. 소스는 Linux v6.12와 pciutils 3.13.0에서 확인했습니다. 매핑한 주소를 드라이버에서 읽고 쓰는 코드는 [Modern Recipes의 PCIe BAR 매핑 분석](/blog/embedded/modern-recipes/part11-03-pcie-bar)에 있습니다.

## BAR의 비트: 주소에 종류가 섞여 있습니다

장치는 레지스터나 메모리를 CPU의 주소 공간에 내놓습니다. CPU가 그 주소를 읽고 쓰면 장치에 닿는 방식을 MMIO(Memory-Mapped I/O)라고 합니다. BAR는 장치가 "이만큼의 주소가 필요하다"고 알리고, 소프트웨어가 "그럼 여기를 써라"고 시작 주소를 적는 레지스터입니다. Type 0 header의 0x10~0x24에 여섯 칸이 있습니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)).

시작 주소는 크기의 배수여야 하므로 아래쪽 비트는 늘 0입니다. 그 자리에 종류를 적습니다(`include/uapi/linux/pci_regs.h:102-113`).

| 비트 | 값 |
|------|------|
| bit 0 | 0 = memory, 1 = I/O |
| bit 2:1 (memory) | 00 = 32-bit, 10 = 64-bit. 01은 1 MB 아래만 쓰던 옛 방식 |
| bit 3 (memory) | 1 = prefetchable |

memory BAR는 아래 4비트를, I/O BAR는 아래 2비트를 지워야 주소입니다. 그래서 NVMe의 `0x10000004`는 "64-bit memory, 주소 `0x10000000`"이고, e1000e의 `0x00002001`은 "I/O 포트 `0x2000`"입니다. **표의 둘째와 셋째 줄은 같은 주소를 다르게 적은 것입니다.**

64-bit BAR는 이웃한 두 칸을 씁니다. NVMe의 BAR1은 레지스터 하나가 아니라 BAR0 주소의 위쪽 32비트이고, `lspci`에도 `Region 1`이 나오지 않습니다.

```bash
setpci -s 01:00.0 BASE_ADDRESS_0 BASE_ADDRESS_1
```

```text
10000004
00000000
```

위쪽이 0이니 이 주소는 4 GB 아래입니다. 위쪽을 읽지 않고 BAR0만 보면 4 GB 위에 놓인 장치에서 틀린 주소를 얻습니다.

prefetchable은 "읽어도 상태가 바뀌지 않는다"는 장치의 약속입니다. 읽으면 비워지는 FIFO나 읽으면 지워지는 상태 레지스터가 있는 영역은 이 비트를 켜면 안 됩니다. 이 비트가 켜졌다고 일반 메모리처럼 캐시에 담아도 된다는 뜻은 아닙니다. `pci_iomap()`은 이 비트와 상관없이 캐시를 쓰지 않는 매핑을 만듭니다(`drivers/pci/iomap.c`).

## 크기는 1을 써 보고 압니다

크기는 레지스터에 적혀 있지 않습니다. 장치는 크기보다 작은 자리의 주소 비트를 0으로 고정해 둡니다. 그래서 BAR에 모두 1을 쓰고 다시 읽으면 바꿀 수 있는 비트만 1로 돌아옵니다. **종류 비트를 지운 뒤 가장 낮은 1의 자릿값이 크기입니다.**

> ⚠️ 드라이버가 쓰는 장치에서는 하지 않습니다. BAR가 바뀐 동안 그 장치로 가는 읽기와 쓰기는 모두 실패하거나 엉뚱한 곳에 닿습니다. `COMMAND`의 아래 두 비트가 0이 아니면 멈춥니다.

시리즈 VM의 `edu`(06:00.0)에는 드라이버가 없고 주소 응답도 꺼져 있습니다. root로 원래 값을 적어 두고, 1을 쓰고, 읽고, 되돌립니다.

```bash
setpci -s 06:00.0 COMMAND BASE_ADDRESS_0     # stop here unless COMMAND is 0000
old=$(setpci -s 06:00.0 BASE_ADDRESS_0)
setpci -s 06:00.0 BASE_ADDRESS_0=ffffffff
echo "sized=$(setpci -s 06:00.0 BASE_ADDRESS_0)"
setpci -s 06:00.0 BASE_ADDRESS_0=$old
echo "restored=$(setpci -s 06:00.0 BASE_ADDRESS_0)"
```

```text
0000
10600000
sized=fff00000
restored=10600000
```

`0xfff00000`에서 가장 낮은 1은 bit 20이고 자릿값은 `0x00100000`, 곧 1 MB입니다. `lspci`의 `[size=1M]`과 같습니다. 이 계산을 짧은 스크립트로 옮기면 여러 장치의 값을 한눈에 볼 수 있습니다. 장치는 건드리지 않고 숫자만 풀이합니다.

```python title="bar_decode.py"
"""bar_decode.py BAR SIZED [BAR_HIGH SIZED_HIGH]: explain values read with setpci."""
import sys

raw = [int(a, 16) for a in sys.argv[1:]]
if len(raw) not in (2, 4):
    sys.exit(__doc__)
bar, sized = raw[:2]
if sized == 0:
    sys.exit("not implemented")
if sized == 0xffffffff:
    sys.exit("no answer from the device")

if sized & 1:
    kind, low = "I/O", 0x3
elif sized & 0x6 == 0x4:
    kind, low = "64-bit memory", 0xf
    if len(raw) != 4:
        sys.exit("64-bit BAR: also give the next slot")
    bar |= raw[2] << 32
    sized |= raw[3] << 32
else:
    kind, low = "32-bit memory", 0xf
if not sized & 1 and sized & 0x8:
    kind += ", prefetchable"

mask = sized & ~low
size = mask & -mask                       # lowest bit the device lets us change
text = f"{size >> 10} KB" if size >= 1024 else f"{size} bytes"
print(f"{kind}: bus address {bar & ~low:#x}, size {size:#x} ({text})")
```

NVMe의 응답 `ffffc004`, `ffffffff`는 같은 QEMU 장치를 U-Boot에서 잰 값입니다([Bootloader Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)).

```text
$ python3 bar_decode.py 10600000 fff00000
32-bit memory: bus address 0x10600000, size 0x100000 (1024 KB)
$ python3 bar_decode.py 10000004 ffffc004 00000000 ffffffff
64-bit memory: bus address 0x10000000, size 0x4000 (16 KB)
$ python3 bar_decode.py 00000000 00000000
not implemented
```

부팅할 때는 커널이 같은 일을 합니다. `__pci_read_base()`는 먼저 장치의 주소 응답을 끄고, 재고, 되돌립니다(`drivers/pci/probe.c:176-319`). 직접 잴 일은 거의 없습니다. 크기만 궁금하면 `lspci -v`의 `[size=]`를 봅니다.

## Resource Enumeration — 누가 주소를 정하나

크기를 알았으니 놓을 자리를 정합니다. 시리즈 VM에서는 UEFI가 먼저 배치하고 Linux가 부팅하면서 다시 정했습니다. 언제 다시 정하는지는 [Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)에서 봅니다. 결과는 `/proc/iomem`에 bridge의 주소 범위(window), 장치의 BAR, 드라이버 순서로 겹쳐 나옵니다.

```text
  10000000-101fffff : PCI Bus 0000:01
    10000000-10003fff : 0000:01:00.0
      10000000-10003fff : nvme
  10200000-103fffff : PCI Bus 0000:02
    10200000-1023ffff : 0000:02:00.0
    10240000-1025ffff : 0000:02:00.0
      10240000-1025ffff : e1000e
```

가장 안쪽 이름은 드라이버가 그 범위를 쓰겠다고 등록했다는 표시입니다. 이 줄이 없으면 드라이버가 붙지 않았거나, 등록하지 않는 드라이버입니다.

스크립트에서 읽을 때는 sysfs의 `resource` 파일이 편합니다. 한 줄이 한 자원이고 시작, 끝, 종류를 적습니다. 0번부터 5번 줄이 BAR, 6번이 ROM, 7번부터 12번이 VF BAR입니다. NVMe의 0번 줄은 이렇습니다.

```text
0x0000000010000000 0x0000000010003fff 0x0000000000140204
```

마지막 값의 `0x200`은 memory, `0x100000`은 64-bit, `0x40000`은 크기에 맞춰 정렬한다는 뜻입니다. 아래의 `4`는 BAR의 종류 비트입니다(`include/linux/ioport.h`).

자리를 고를 때 커널이 지키는 규칙은 세 가지입니다.

- **시작 주소는 크기의 배수입니다.** 128 KB BAR는 128 KB 경계에만 놓입니다.
- **위쪽 bridge의 window 안에 들어가야 합니다.** window 밖의 주소는 장치까지 전달되지 않습니다.
- **32-bit BAR는 PCI 버스 주소로 4 GB 아래에 둡니다.** 위쪽 주소를 적을 자리가 없습니다. BAR에 적히는 것은 버스 주소이고, 다음 절에서 보듯 CPU가 쓰는 주소는 4 GB 위일 수도 있습니다.

NVMe는 64-bit BAR인데 왜 4 GB 아래에 있을까요? bridge의 non-prefetchable window 레지스터는 32비트 주소만 담습니다. 커널은 non-prefetchable BAR를 prefetchable window에 넣지 않습니다(`drivers/pci/bus.c:200-204`). 그래서 **bridge 뒤에 있는 non-prefetchable BAR는 64-bit여도 버스 주소로 4 GB 아래에 놓입니다.** 큰 메모리를 내놓는 장치를 FPGA로 만든다면, 읽기에 부작용이 없는 영역은 64-bit prefetchable로 광고해야 4 GB 위의 넓은 공간을 쓸 수 있습니다. 같은 VM에서 virtio-net의 64-bit prefetchable BAR4는 `0x8000900000`에 놓였습니다. 이것은 bridge window에서 오는 제한이므로, bus 0에 바로 붙은 장치에는 해당하지 않습니다.

들어갈 자리가 없으면 커널 로그에 `can't assign; no space`가 남고, 그 BAR는 쓸 수 없습니다. 이번에는 비는 쪽이 장부입니다. 커널이 장부의 항목을 지우면(`setup-bus.c:197-202`) `lspci`에서 그 `Region` 줄이 사라집니다. 항목은 남고 주소만 없으면 주소 자리에 `<unassigned>`나 `<ignored>`가 나옵니다. `<ignored>`는 레지스터에 펌웨어가 쓴 값이 남아 있지만 커널은 그 주소를 쓰지 않는다는 뜻입니다(`lspci.c`의 `show_bases()`). 꽂아 둔 카드와 나중에 꽂은 카드의 차이는 [Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations#주소가-모자라-멈추는-경우)에 있습니다.

자리를 고를 필요가 없는 장치도 있습니다. 주소가 고정된 장치는 BAR 대신 Enhanced Allocation이라는 capability에 주소를 적을 수 있습니다. 커널은 그 주소를 장부에 옮기고(`pci.c:3297-3410`) BAR에는 쓰지 않습니다. 그래서 BAR가 0인데 `lspci`에는 주소가 있어도 정상입니다. `lspci`의 그 줄에는 `[enhanced]`가, 부팅 로그에는 `from Enhanced Allocation`이 붙습니다. 시리즈 VM에는 이런 장치가 없습니다.

## host bridge가 주소를 바꾸기도 합니다

지금까지의 VM에서는 BAR에 적힌 주소와 CPU가 쓰는 주소가 같았습니다. 언제나 그렇지는 않습니다. BAR의 값은 PCI 버스에서 쓰는 주소이고, CPU가 읽고 쓰는 것은 물리 주소입니다. 그 사이에 있는 host bridge가 일정한 값을 더하거나 뺄 수 있습니다. 임베디드 SoC에서 자주 만나는 구성입니다.

Raspberry Pi 4의 SoC인 BCM2711이 그렇습니다. Linux v6.12의 device tree는 이렇게 적습니다(`arch/arm/boot/dts/broadcom/bcm2711.dtsi:577-578`).

```text
ranges = <0x02000000 0x0 0xf8000000 0x6 0x00000000
	  0x0 0x04000000>;
```

차례로 종류(32-bit memory), PCI 버스 주소 `0xf8000000`, CPU 주소 `0x600000000`, 크기 64 MB입니다. 버스 주소에 `0x600000000 - 0xf8000000 = 0x508000000`을 더하면 CPU 주소입니다. 첫 자리에 놓인 장치라면 BAR에는 `0xf8000000`이, `lspci`에는 `600000000`이 나옵니다. 보드에서 읽은 값이 아니라 위의 `ranges`로 계산한 값입니다. CPU 주소는 24 GB 위치인데 버스 주소는 4 GB 아래이므로, 앞 절의 규칙을 어긴 것이 아닙니다.

![장치 레지스터 하나를 가리키는 세 주소. 드라이버의 커널 가상 주소는 매핑을 거쳐 CPU 물리 주소 0x600000000이 되고, host bridge를 지나면 PCI 버스 주소 0xf8000000이 된다. lspci와 /proc/iomem은 물리 주소를, setpci와 lspci -b는 버스 주소를 보여 준다](/images/blog/hardware/pcie/diagrams/ch04-one-register.svg)

그림의 아랫줄이 도구를 고르는 기준입니다. 커널은 BAR를 읽자마자 CPU 주소로 바꿔 장부에 적고(`probe.c:285-298`), `lspci`는 그 장부를 읽습니다. `lspci -b`는 장부 대신 레지스터의 주소를 보여 줍니다. 자신의 보드에 변환이 있는지는 부팅 로그의 `root bus resource` 줄로 압니다. 줄 끝에 `(bus address [...])`가 붙어 있으면 그 window에 변환이 있습니다. 없으면 두 주소가 같습니다(`probe.c:1033-1048`).

드라이버는 이 차이를 신경 쓰지 않아도 됩니다. `pci_resource_start()`와 `pci_iomap()`이 이미 CPU 주소를 씁니다. **틀리는 것은 `setpci`로 읽은 BAR 값을 `ioremap()`이나 `/dev/mem`에 그대로 넣을 때입니다.**

## 꺼진 ROM은 장부에만 자리가 있습니다

Expansion ROM BAR(Type 0 header의 0x30)는 부팅용 코드가 든 ROM을 내놓는 자리입니다. bit 0이 1이어야 켜집니다.

첫 표에서 e1000e의 ROM은 레지스터가 `0xfffc0000`, `lspci`가 `10200000`이었습니다. bit 0이 0이라 꺼져 있고, `lspci`에도 `[disabled]`가 붙습니다. 커널은 나중에 켤 때를 위해 자리를 잡아 두지만, 꺼진 ROM의 레지스터에는 쓰지 않습니다(`drivers/pci/setup-res.c:72-90`). 그래서 레지스터에는 누군가 전에 남긴 값이 그대로 있습니다. 이 차이는 고장이 아닙니다. sysfs의 `rom` 파일에 1을 쓰고 읽으면 커널이 그때 주소를 써 넣고 ROM을 켭니다(`drivers/pci/rom.c`).

## SR-IOV의 VF는 BAR가 비어 있습니다

SR-IOV(Single Root I/O Virtualization)는 장치 하나를 여러 개처럼 보이게 하는 기능입니다. 원래의 function을 PF(Physical Function), 만들어 낸 function을 VF(Virtual Function)라고 합니다. 가상 머신에 VF를 하나씩 나눠 주는 용도이고 [Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)에서 다룹니다.

VF의 BAR는 늘 0으로 읽힙니다. 커널도 VF에서는 BAR를 읽지 않습니다(`probe.c:323-330`). 주소는 PF가 대신 갖고 있습니다. PF의 SR-IOV capability 안에 VF BAR가 있고, 커널은 거기에 VF 전체의 몫을 한 덩어리로 잡습니다. igb(82576 모델)에서 VF 두 개를 켰습니다.

```bash
echo 2 > /sys/bus/pci/devices/0000:03:00.0/sriov_numvfs
lspci -vv -s 03:10.0 | grep Region
lspci -vv -s 03:10.2 | grep Region
```

```text
	Region 0: Memory at 8000400000 (64-bit, prefetchable) [virtual] [size=16K]
	Region 3: Memory at 8000420000 (64-bit, prefetchable) [virtual] [size=16K]
	Region 0: Memory at 8000404000 (64-bit, prefetchable) [virtual] [size=16K]
	Region 3: Memory at 8000424000 (64-bit, prefetchable) [virtual] [size=16K]
```

![PF가 잡은 VF BAR0 덩어리 128 KB. 16 KB씩 여덟 칸이고 0x8000400000부터 VF0, 0x8000404000부터 VF1이 쓴다. 나머지 여섯 칸은 비어 있다](/images/blog/hardware/pcie/diagrams/ch04-vf-bar.svg)

VF n의 BAR0는 `0x8000400000 + n × 16 KB`입니다. VF의 장치 주소가 늘어나는 간격과 혼동하기 쉽습니다. 이 장치의 VF는 `03:10.0`, `03:10.2`로 2씩 건너뛰지만(VF Stride), BAR의 주소는 VF BAR의 크기만큼 건너뜁니다. 여덟 칸은 capability의 `Total VFs: 8`에서 나왔고, VF를 하나도 켜지 않아도 잡아 둡니다. sysfs의 `sriov_totalvfs`는 7입니다. igb 드라이버가 상한을 7로 낮췄기 때문입니다(`igb_main.c`의 `pci_sriov_set_totalvfs(pdev, 7)`). 실험이 끝나면 `sriov_numvfs`에 0을 써서 VF를 지웁니다.

`[virtual]`은 "장부에는 주소가 있는데 레지스터는 0"이라는 표시입니다(`lspci.c:425-441`). VF에는 늘 붙으므로 정상입니다. `Expansion ROM` 줄에 `[disabled]`와 함께 붙은 것도 정상입니다. 앞 절의 꺼진 ROM인데 레지스터에 남은 값이 0일 뿐입니다(`lspci.c`의 `show_rom()`). VF가 아닌 장치의 `Region` 줄에 붙어 있다면 다음 절의 경우를 의심합니다.

거꾸로 `[virtual]`이 없다고 정상이라는 뜻은 아닙니다. 64-bit나 prefetchable BAR는 초기화된 뒤에도 종류 비트가 남아 0이 아니므로 이 표시가 붙지 않습니다. 그래서 레지스터를 직접 봅니다.

## `0xffffffff`가 읽힐 때 보는 순서

커널은 부팅 때 장부를 만들고, 그 뒤로 레지스터가 바뀌었는지 계속 확인하지 않습니다. 장치가 커널 모르게 초기화되면 BAR와 Command는 지워지는데 `lspci`에는 옛 주소가 그대로 나옵니다. 커널이 스스로 초기화할 때는 값을 저장했다가 되돌립니다. FPGA를 다시 굽거나 장치의 리셋 핀을 직접 당기면 되돌려 줄 쪽이 없습니다.

`lspci`의 주소가 그럴듯하다고 넘어가지 말고, 다음 순서로 레지스터를 봅니다. VF에는 이 순서를 쓰지 않습니다. VF는 정상일 때도 BAR가 0이고 `VENDOR_ID`가 `ffff`이므로 PF에서 확인합니다.

```bash
BDF=06:00.0                                  # your device
setpci -s $BDF VENDOR_ID COMMAND BASE_ADDRESS_0
lspci -s $BDF -v
lspci -b -s $BDF -v
cat /sys/bus/pci/devices/0000:$BDF/power_state
```

| 본 것 | 뜻 | 할 일 |
|---|---|---|
| `VENDOR_ID`가 `ffff` | config 읽기부터 실패. 장치나 link가 없음 | [Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)의 `pciehp` 로그 |
| `COMMAND`의 bit 1이 0, BAR에는 주소가 있음 | 주소 응답이 꺼짐 | 드라이버의 `pci_enable_device()`. 드라이버 없이 읽었다면 BAR의 주소가 맞는지 본 뒤 `setpci -s $BDF COMMAND=0002:0002`로 켬 |
| `lspci`에 그 `Region` 줄이 없거나 `<unassigned>`, `<ignored>`가 있음 | 커널이 자리를 주지 못함 | `dmesg`의 `can't assign` |
| `lspci`에는 주소가 있는데 BAR는 0이거나 종류 비트만 남음. `[enhanced]`는 없음 | 장치가 초기화됨 | 드라이버를 내리고 장치를 remove, rescan([Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)) |
| BAR에 주소가 있고 `lspci -b`는 `lspci`와 다름 | 변환이 있는 보드면 정상 | 차이가 `root bus resource`의 두 주소 차이와 같은지 계산 |
| 주소는 모두 맞는데 `power_state`가 `D3hot`이거나 `lspci -vv`에 `Status: D3` | 저전력 상태. config에는 답하지만 memory 공간은 꺼짐([Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management#d3hot을-직접-만들어-보기)) | 드라이버가 장치를 깨운 뒤에 읽는지 확인 |
| 모두 맞고 `D0` | 주소는 문제가 아님 | 위쪽 port의 `Memory behind bridge`에 이 주소가 드는지, 읽은 offset에 레지스터가 있는지, 장치의 클록과 전원 |

장치가 초기화됐을 때는 BAR만 `setpci`로 되돌리는 것으로 끝내지 않습니다. 지워진 것은 BAR만이 아닙니다. 커널의 리셋 함수에는 MSI, bus mastering, BAR, 주소 응답을 모두 다시 설정해야 한다는 주석이 있습니다(`drivers/pci/pci.c:5346-5349`). 장치를 다시 등록하면 커널과 드라이버가 처음부터 설정합니다.

`0xffffffff`가 언제나 실패인 것은 아닙니다. 그 값을 정말로 담은 레지스터도 있습니다. 장치에 늘 값이 정해진 ID 레지스터가 있으면 그것부터 읽어 구분합니다.

## 창을 키우는 Resizable BAR

지금까지는 크기가 정해진 BAR를 봤습니다. 크기를 바꿀 수 있는 장치도 있고, 그러면 `lspci`의 주소도 바뀔 수 있습니다. 장치의 메모리가 BAR보다 크면 드라이버는 창을 옮겨 가며 봐야 합니다. Resizable BAR(ReBAR)는 창의 크기를 바꾸게 해 주는 기능이고, 장치가 지원해야 합니다. 시리즈 VM에는 지원하는 장치가 없어서 실행하지 않았습니다. 아래는 [sysfs ABI 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci#L471-L501)와 `pci-sysfs.c:1408-1463`의 내용입니다.

지원하는 BAR에는 `resourceN_resize` 파일이 생깁니다. 읽으면 가능한 크기가 비트로 나옵니다. bit 0이 1 MB, bit 1이 2 MB입니다. `1c0`은 bit 6, 7, 8이니 64, 128, 256 MB이고, 128 MB로 바꾸려면 7을 씁니다. 커널이 돌려주는 오류는 이렇게 읽습니다.

| 오류 | 이유 | 할 일 |
|---|---|---|
| `EBUSY` | 드라이버가 붙어 있음 | 드라이버를 떼고 다시 씀 |
| `EINVAL` | 장치가 지원하지 않는 크기 | 파일을 읽어 가능한 비트를 고름 |
| 524(`ENOTSUPP`) | 펌웨어의 배치를 바꾸지 말라고 정해진 시스템 | 부팅 전 펌웨어 설정에서 크기를 정함 |
| `ENOSPC` 등 | 위쪽 bridge의 window에 새 크기가 들어가지 않음. 크기는 원래대로 되돌아감 | 같은 bridge 아래의 다른 장치를 remove한 뒤 다시 씀. 그래도 성공이 보장되지는 않음 |

성공해도 파일에 쓴 값만 믿지 않고 `lspci -v`의 `[size=]`와 주소를 다시 봅니다. 크기가 바뀌면 주소도 옮겨 갈 수 있습니다.

## 자주 하는 실수

- **BAR 크기를 장치의 메모리 크기로 읽습니다.** BAR는 창의 크기입니다. 그 안의 어느 offset에 레지스터가 있는지는 장치 문서에만 있습니다.
- **주소를 코드에 적어 둡니다.** 같은 장치도 펌웨어, 커널, 꽂힌 카드에 따라 자리가 바뀝니다. `pci_resource_start()`로 받습니다.
- **`lspci`가 정상이니 BAR도 정상이라고 봅니다.** `lspci`는 커널의 장부입니다. 레지스터는 `setpci`나 `lspci -b`로 봅니다.

## 정리

- BAR 값에서 종류 비트를 지우고, 64-bit면 두 칸을 합쳐야 주소가 됩니다.
- 그래도 `lspci`와 다르면 host bridge의 변환, 꺼진 ROM, VF, Enhanced Allocation 가운데 하나인지 봅니다. 모두 정상입니다.
- `lspci`에 주소가 없으면 커널이 자리를 주지 못한 것입니다. `dmesg`에서 `can't assign`을 찾습니다.
- `lspci`에는 주소가 있고 위의 정상인 경우도 아닌데 BAR가 0이거나 종류 비트만 남았으면, 장치가 초기화된 것입니다. BAR만 고치지 말고 장치를 다시 등록합니다.
- 주소가 모두 맞는데 `0xffffffff`만 읽히면 `power_state`가 `D3hot`인지 봅니다.
- bridge 뒤의 non-prefetchable BAR는 64-bit여도 버스 주소로 4 GB 아래를 씁니다. 큰 영역을 내놓는 장치를 설계할 때 먼저 정할 일입니다.

## 다음 편

[Ch 5: Interrupts — INTx·MSI·MSI-X](/blog/embedded/hardware/pcie/chapter05-interrupts)에서는 장치가 CPU를 부르는 방법을 봅니다. MSI-X의 표가 BAR 안에 있으므로 이 장의 주소 계산을 그대로 씁니다.

## 관련 항목

- [Ch 3: Configuration Space](/blog/embedded/hardware/pcie/chapter03-config-space) — BAR가 있는 header와 bridge window 레지스터
- [Ch 10: Linux PCI Basics](/blog/embedded/hardware/pcie/chapter10-linux-basics) — 펌웨어의 배치를 Linux가 다시 정하는 조건, remove와 rescan
- [Modern Recipes 11-03: PCIe BAR 매핑 분석](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 매핑한 BAR를 드라이버와 user space에서 읽고 쓰는 코드
- [Bootloader Ch 34: U-Boot PCIe Enumeration](/blog/embedded/bootloader/chapter34-pcie-enumeration) — 큰 BAR가 펌웨어 단계에서 배치되지 않는 경우

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12와 pciutils 3.13.0 기준이고 실행은 Ch 1의 시리즈 VM에서 했습니다. 세 주소의 관계는 커널 문서 [Dynamic DMA mapping Guide](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst)의 앞부분에 그림으로 나옵니다. 자료 정책은 [Ch 1의 시리즈 자료 출처 안내](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
