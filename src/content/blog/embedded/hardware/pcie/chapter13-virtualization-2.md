---
title: "Ch 13: Virtualization II — vIOMMU·Scalable IOV·VirtIO·IDE·TDISP"
slug: "embedded/hardware/pcie/chapter13-virtualization-2"
date: 2026-05-19T09:13:00
description: "가상 머신 안의 드라이버가 적은 DMA 주소를 virtqueue에서 읽어 손으로 변환해 보고, 틀린 주소를 vIOMMU와 호스트 가운데 누가 막는지 QEMU에서 확인합니다."
series: "PCIe Deep Dive"
seriesOrder: 13
tags: [pcie, viommu, scalable-iov, virtio, ide, tdisp, confidential-computing]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"게스트가 적은 DMA 주소는 최대 두 번 바뀌고, 두 표는 서로 다른 것을 막습니다."** 게스트가 만든 표는 장치가 게스트 안의 엉뚱한 메모리를 건드리지 못하게 하고, 호스트가 만든 표는 게스트 밖으로 나가지 못하게 합니다. 호스트의 변환은 늘 있지만 게스트의 표는 켜야 생기고, 켜 두어도 거치지 않는 장치가 있습니다.

가상 머신 안에서 네트워크 드라이버가 돌고 있습니다. 드라이버는 받은 패킷을 놓을 버퍼를 준비하고, 그 주소 하나를 장치에게 적어 줍니다. 그런데 이 가상 머신이 자기 물리 메모리라고 믿는 것은 호스트가 나눠 준 메모리 조각입니다. 드라이버가 적은 숫자를 장치가 그대로 쓰면 전혀 다른 곳에 패킷이 떨어집니다.

**그 주소는 누가 몇 번 바꾸고, 틀린 주소를 적으면 누가 막을까요?** 이 장은 이 질문 하나를 따라갑니다. QEMU 게스트의 장치 큐에서 주소를 직접 읽어 손으로 변환해 보고, 허락하지 않은 주소로 DMA를 시켜 봅니다. 그다음 실제 장치를 게스트에 통째로 넘길 때, 장치를 잘게 나눌 때, 게스트를 다른 서버로 옮길 때 답이 어떻게 달라지는지 봅니다.

IOMMU와 IOVA는 [Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에서, SR-IOV와 VFIO는 [Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)에서 다뤘습니다.

## 주소 하나가 지나는 길

가상 머신이 없을 때 DMA 주소는 많아야 한 번 바뀝니다. 드라이버가 받은 IOVA(I/O Virtual Address)를 IOMMU가 물리 주소로 바꿉니다. 가상 머신에서는 "물리 주소"가 두 종류로 갈라지므로 길이 하나 더 생깁니다.

![드라이버가 적은 IOVA가 게스트 커널이 만든 stage 1 표를 거쳐 게스트 물리 주소가 되고, 호스트가 만든 stage 2 표를 거쳐 호스트 물리 주소가 된다. stage 1은 장치에 허용하지 않은 게스트 메모리를, stage 2는 이 가상 머신의 것이 아닌 메모리를 막는다. vIOMMU를 거치지 않으면 적은 주소가 곧 게스트 물리 주소다](/images/blog/hardware/pcie/diagrams/ch13-address-path.svg)

이 장에서 볼 것은 가운데의 표 두 개입니다. 만든 쪽이 다르고, 그래서 막는 것도 다릅니다.

- **stage 1**은 게스트 커널이 만든 표로 IOVA를 GPA(Guest Physical Address, 게스트 물리 주소)로 바꿉니다. 게스트에게 보이는 IOMMU를 vIOMMU(virtual IOMMU)라고 합니다.
- **stage 2**는 호스트가 만든 표로 GPA를 HPA(Host Physical Address, 호스트 물리 주소)로 바꿉니다. 게스트는 이 표를 볼 수 없습니다.

회사 건물에 비유하면 stage 2는 다른 회사 층으로 가지 못하게 하는 엘리베이터 카드이고, stage 1은 우리 층 안에서 방마다 거는 자물쇠입니다. 엘리베이터 카드만 있으면 남의 회사에는 못 가지만, 우리 회사 금고에는 누구나 갈 수 있습니다. 실제 동작도 같습니다. stage 1이 없으면 장치는 다른 가상 머신을 건드리지 못하는 대신 **게스트의 모든 메모리**에 닿습니다.

이름은 Arm의 IOMMU인 SMMU(System Memory Management Unit)를 따랐습니다. 이 장의 게스트가 Arm이라 vIOMMU도 SMMUv3입니다.

### 이 장의 실행 환경

호스트는 Apple Silicon Mac, QEMU 11.2.0(HVF), 게스트는 Debian 13과 커널 6.12.122입니다. HVF는 macOS가 제공하는 가상화 기능입니다. [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM에서 이 장에 필요한 장치만 남겼습니다. 한 번은 vIOMMU를 넣어, 한 번은 빼고 부팅할 수 있도록 실행 명령을 스크립트로 만듭니다.

```bash title="run.sh"
#!/bin/sh
# usage: run.sh smmu|plain [more QEMU options]
case $1 in
smmu)  MACHINE=virt,iommu=smmuv3 ;;
plain) MACHINE=virt ;;
*)     echo "usage: $0 smmu|plain" >&2; exit 1 ;;
esac
shift
exec qemu-system-aarch64 -M $MACHINE ${ACCEL:--accel hvf -cpu host} -smp 2 -m 2048 \
  -bios ${BIOS:-/opt/homebrew/share/qemu/edk2-aarch64-code.fd} \
  -drive if=none,id=hd,file=ov.qcow2,format=qcow2 -device virtio-blk-pci,drive=hd \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${PORT:-2241}-:22 \
  -netdev user,id=n1,net=10.0.3.0/24,restrict=on \
  -netdev user,id=n2,net=10.0.4.0/24,restrict=on \
  -device pcie-root-port,id=rp1,chassis=1 -device virtio-net-pci,id=net1,bus=rp1,netdev=n1 \
  -device pcie-root-port,id=rp2,chassis=2 \
  -device virtio-net-pci,id=net2,bus=rp2,netdev=n2,mac=52:54:00:00:00:02,iommu_platform=on \
  -device pcie-root-port,id=rp3,chassis=3 -device edu,bus=rp3,dma_mask=0xffffffffff \
  -device pcie-root-port,id=rp4,chassis=4 \
  -qmp unix:qmp.sock,server,nowait -monitor unix:mon.sock,server,nowait \
  -serial unix:ser.sock,server,nowait -display none "$@"
```

`net1`과 `net2`는 `iommu_platform=on` 하나만 다른 같은 네트워크 장치입니다. `edu`는 시키는 주소로 DMA를 하는 QEMU 교육용 장치이고, 기본값인 28비트 주소로는 이 게스트의 RAM(1 GB 지점부터)에 닿지 못해 `dma_mask`를 넓혔습니다. `rp4`는 비워 둡니다.

Ch 1에서 받은 Debian 이미지 위에 작업용 디스크를 만들고 부팅합니다.

```bash
qemu-img create -f qcow2 -F qcow2 -b debian-13-nocloud-arm64.qcow2 ov.qcow2
sh run.sh smmu &
nc -U ser.sock        # guest console, a second or two later
```

`ser.sock`이 생긴 다음에 `nc`를 실행해야 합니다. 첫 부팅은 아무 키나 누르라고 한 뒤 시간대와 root 비밀번호를 묻습니다. 비밀번호를 비워 두면 root로 로그인할 수 없으니 꼭 정합니다. 로그인한 뒤 필요한 패키지를 설치합니다.

```bash
apt-get update && apt-get install -y gcc libc6-dev pciutils python3 curl    # guest
```

게스트에서 쓸 파일은 호스트의 작업 폴더에서 HTTP로 내줍니다. `10.0.2.2`는 QEMU의 사용자 네트워크에서 호스트를 가리키는 주소입니다.

```bash
python3 -m http.server --bind 127.0.0.1 8000    # host
curl -O http://10.0.2.2:8000/stray.py           # guest
```

`smmu`와 `plain`을 바꿔 부팅할 때는 먼저 게스트를 `poweroff`로 끕니다. 두 VM이 디스크 하나를 함께 쓸 수 없습니다.

Linux 호스트에서는 `ACCEL='-accel tcg -cpu max'`를 앞에 붙이고 `BIOS`에 배포판의 AArch64 EDK2 펌웨어 경로를 적습니다. 같은 Mac에서 TCG로 부팅해 vIOMMU가 있는 쪽의 `net2` 실험과 첫 `stray.py`를 돌렸을 때도 결과는 같았습니다.

> ⚠️ 이 장의 실험은 장치에 일부러 틀린 주소를 주고 커널의 보호 설정도 바꿉니다. 버려도 되는 가상 머신에서만 하세요. QEMU에서 확인한 것은 기능과 순서이고, 실제 하드웨어의 속도와는 관계가 없습니다.

## 게스트가 적은 주소를 직접 읽기

virtio는 가상 머신을 위해 만든 장치 규격입니다. 드라이버와 장치가 주고받는 큐를 virtqueue라고 하고, 큐 안의 descriptor 하나는 16바이트입니다. 앞 8바이트가 버퍼 주소, 나머지가 길이와 플래그, 이어지는 descriptor의 번호입니다([VirtIO 1.2](https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html) 2.7.5절). 질문의 "드라이버가 적은 주소"가 바로 이 8바이트입니다.

QEMU에는 게스트 메모리를 읽는 monitor 명령 `xp`가 있습니다. 프로그램이 QEMU에 명령을 보내는 통로인 QMP(QEMU Machine Protocol)에는 virtqueue의 위치를 알려 주는 명령이 있습니다. 둘을 묶으면 장치가 하는 일을 밖에서 똑같이 따라 할 수 있습니다. 아래 `follow.py`는 다음 순서로 움직입니다.

1. 장치가 다음에 쓸 수신 버퍼의 descriptor를 찾아 주소를 읽습니다.
2. vIOMMU를 거치는 장치라면 SMMU 레지스터에서 시작해 게스트의 표를 한 칸씩 읽으며 주소를 바꿉니다.
3. 패킷이 하나 오기를 기다렸다가, 계산한 주소의 메모리를 보여 줍니다.

계산이 맞았다면 마지막에 패킷 내용이 보여야 합니다.

<details>
<summary>follow.py — virtqueue에서 주소를 읽어 손으로 변환하는 코드</summary>

```python title="follow.py"
#!/usr/bin/env python3
"""Follow the next receive buffer of a virtio-net device, as the device would.

usage: follow.py ID SID     e.g. follow.py net2 0x200   (run next to qmp.sock)
"""
import json
import socket
import sys
import time

SMMU = 0x09050000                 # SMMUv3 registers on the QEMU virt machine
PTR = 0x000fffffffffffc0          # address bits of a table pointer
PAGE = 0x0000fffffffff000         # address bits of a 4 KB-granule entry


class Qmp:
    def __init__(self, path):
        sock = socket.socket(socket.AF_UNIX)
        sock.connect(path)
        self.io = sock.makefile("rw")
        self.io.readline()        # greeting
        self.run("qmp_capabilities")

    def run(self, command, **args):
        print(json.dumps({"execute": command, "arguments": args}), file=self.io, flush=True)
        while True:               # skip asynchronous events
            reply = json.loads(self.io.readline())
            if "error" in reply:
                sys.exit(reply["error"]["desc"])
            if "return" in reply:
                return reply["return"]

    def read(self, addr, count=1, size="g"):
        """Read guest physical memory or a device register (monitor command xp)."""
        text = self.run("human-monitor-command",
                        **{"command-line": f"xp /{count}{size}x {addr:#x}"})
        if "Cannot access" in text:
            sys.exit(f"nothing at {addr:#x}")
        return [int(word, 16) for line in text.splitlines()
                for word in line.split(":", 1)[1].split()]


def walk(q, sid, iova, show):
    """IOVA -> guest physical: two-level stream table, stage 1, 4 KB granule."""
    log = print if show else lambda *_: None
    strtab = q.read(SMMU + 0x80)[0] & PTR
    ste = q.read((q.read(strtab + (sid >> 8) * 8)[0] & PTR) + (sid & 0xff) * 64)[0]
    config = ste >> 1 & 7
    log(f"  stream {sid:#x}: STE {ste:#018x}, config {config:#05b}")
    if config == 0b100:
        return iova               # bypass
    if config != 0b101:
        sys.exit("  not a stage 1 stream")
    cd = q.read(ste & PTR, 2)
    bits, table = 64 - (cd[0] & 0x3f), cd[1] & PAGE
    level = 4 - (bits - 12 + 8) // 9
    while True:
        shift = 39 - 9 * level
        index = iova >> shift & 0x1ff
        entry = q.read(table + index * 8)[0]
        log(f"  level {level}: {table:#x}[{index:3}] = {entry:#018x}")
        if not entry & 1:
            sys.exit("  not mapped: the SMMU would stop here")
        if level == 3 or not entry & 2:      # page or block
            offset = (1 << shift) - 1
            return entry & PAGE & ~offset | iova & offset
        table, level = entry & PAGE, level + 1


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    dev, sid = sys.argv[1], int(sys.argv[2], 0)
    q = Qmp("qmp.sock")
    path = f"/machine/peripheral/{dev}/virtio-backend"
    smmu = q.run("qom-get", path="/machine", property="iommu") == "smmuv3"
    platform = q.run("qom-get", path=f"/machine/peripheral/{dev}", property="iommu_platform")
    if q.run("qom-get", path=f"/machine/peripheral/{dev}", property="packed"):
        sys.exit("packed ring: this script reads split rings only")
    print(f"{dev}: iommu_platform {'on' if platform else 'off'}, vIOMMU {'yes' if smmu else 'no'}")

    def gpa(addr, show=False):
        return walk(q, sid, addr, show) if platform and smmu else addr

    vq = q.run("x-query-virtio-queue-status", path=path, queue=0)
    slot = vq["last-avail-idx"] % vq["vring-num"]
    head = q.read(gpa(vq["vring-avail"]) + 4 + slot * 2, 1, "h")[0]
    addr, rest = q.read(gpa(vq["vring-desc"]) + head * 16, 2)
    print(f"descriptor {head}: address {addr:#x}, {rest & 0xffffffff} bytes")
    data = gpa(addr, show=True)
    print(f"guest physical {data:#x}, waiting for a packet", flush=True)

    while q.run("x-query-virtio-queue-status", path=path, queue=0)["used-idx"] == vq["used-idx"]:
        time.sleep(0.1)
    raw = bytes(q.read(data, 112, "b"))
    for off in range(64, len(raw), 16):
        row = raw[off:off + 16]
        text = "".join(chr(c) if 32 <= c < 127 else "." for c in row)
        print(f"  {data + off:#x}  {row.hex(' ')}  {text}")


if __name__ == "__main__":
    main()
```

</details>

### net1: 적은 주소가 곧 게스트 물리 주소

호스트에서 스크립트를 실행해 두고, 게스트에서 `PCIE`라는 글자를 채운 ping을 하나 보냅니다. `0x100`은 장치의 BDF 01:00.0을 16비트로 쓴 값입니다.

```bash
python3 follow.py net1 0x100              # host
ping -c1 -p 50434945 10.0.3.2             # guest, while the script waits
```

```text
net1: iommu_platform off, vIOMMU yes
descriptor 5: address 0x439c9e00, 1536 bytes
guest physical 0x439c9e00, waiting for a packet
  0x439c9e40  03 00 00 00 00 00 50 43 49 45 50 43 49 45 50 43  ......PCIEPCIEPC
  0x439c9e50  49 45 50 43 49 45 50 43 49 45 50 43 49 45 50 43  IEPCIEPCIEPCIEPC
  0x439c9e60  49 45 50 43 49 45 50 43 49 45 50 43 49 45 00 00  IEPCIEPCIEPCIE..
```

드라이버가 적은 `0x439c9e00`에 답장이 그대로 들어왔습니다. 게스트에 vIOMMU가 있는데도 거치지 않았습니다. 이 주소를 호스트 메모리로 바꾼 것은 QEMU입니다. virtio 장치가 QEMU 안의 코드이므로, QEMU가 자기 메모리 안에서 게스트 RAM의 위치를 찾아 씁니다.

주소와 descriptor 번호는 실행할 때마다 다릅니다. 다른 패킷이 먼저 도착해 글자가 보이지 않으면 ping을 한 번 더 보낸 뒤 스크립트부터 다시 실행합니다.

### net2: 게스트의 표를 네 번 읽는다

옵션 하나만 다른 `net2`에 같은 일을 합니다. BDF는 02:00.0이라 `0x200`입니다.

```bash
python3 follow.py net2 0x200              # host
ping -c1 -p 50434945 10.0.4.2             # guest
```

```text
net2: iommu_platform on, vIOMMU yes
descriptor 5: address 0xffff0e00, 1536 bytes
  stream 0x200: STE 0x00000000432de00b, config 0b101
  level 0: 0xb8df1000[  0] = 0x00000000bae05003
  level 1: 0xbae05000[  3] = 0x00000000bae06003
  level 2: 0xbae06000[511] = 0x00000000bae07003
  level 3: 0xbae07000[496] = 0x0000000046b51f47
guest physical 0x46b51e00, waiting for a packet
  0x46b51e40  08 00 00 00 00 00 50 43 49 45 50 43 49 45 50 43  ......PCIEPCIEPC
  0x46b51e50  49 45 50 43 49 45 50 43 49 45 50 43 49 45 50 43  IEPCIEPCIEPCIEPC
  0x46b51e60  49 45 50 43 49 45 50 43 49 45 50 43 49 45 00 00  IEPCIEPCIEPCIE..
```

이번에 드라이버가 적은 값은 `0xffff0e00`입니다. 이 게스트의 RAM은 `0x40000000`부터 `0xbfffffff`까지라서 그런 메모리는 없습니다. 장치 쪽의 SMMU가 다음 순서로 찾아갑니다.

1. 요청에 붙은 장치 번호 `0x200`으로 **STE**(Stream Table Entry)를 찾습니다. 장치마다 하나씩 있는 설정이고, `config`의 `0b101`은 "stage 1만 변환"입니다(Arm [IHI 0070](https://developer.arm.com/documentation/ihi0070/latest/) H.a판 5.2절).
2. STE가 가리키는 **CD**(Context Descriptor)에서 표의 시작 주소 `0xb8df1000`을 얻습니다.
3. 주소를 9비트씩 잘라 네 단계 표의 칸 번호로 씁니다. 0, 3, 511, 496번 칸입니다.
4. 마지막 칸의 `0x46b51f47`에서 페이지 주소 `0x46b51000`만 남기고, 원래 주소의 아래 12비트 `0xe00`을 붙입니다.

그 결과 `0x46b51e00`에서 `PCIE`가 나왔습니다. CPU가 가상 주소를 바꿀 때 쓰는 페이지 테이블과 같은 모양의 표를, 장치용으로 하나 더 둔 것입니다.

칸 번호는 손으로도 확인할 수 있습니다. `0xffff0e00`을 12비트 오른쪽으로 밀면 `0xffff0`이고, 그 아래 9비트는 `0x1f0`, 곧 496입니다. level 3의 칸 번호와 같습니다.

### 갈림길은 virtio의 bit 33

두 장치를 가른 것은 virtio의 기능 비트 33번(bit 33), `VIRTIO_F_ACCESS_PLATFORM`입니다. 규격은 이 비트가 0이면 장치가 드라이버와 같은 주소, 보통 CPU의 물리 주소를 변환 없이 쓴다고 정합니다(VirtIO 1.2 6장). 1이면 주소에 제한이나 변환이 있을 수 있고, 실제로 있는지는 플랫폼이 알려 줍니다.

드라이버도 같은 비트를 봅니다. Linux v6.12의 [`vring_use_dma_api()`](https://github.com/torvalds/linux/blob/v6.12/drivers/virtio/virtio_ring.c#L280-L298)는 이 비트가 없으면 Xen 게스트가 아닌 한 DMA API를 부르지 않고 물리 주소를 그대로 적습니다. QEMU에서는 `iommu_platform`이 이 비트이며 기본값은 꺼짐입니다([`virtio.h:533`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/include/hw/virtio/virtio.h#L533)).

협상된 비트는 게스트의 sysfs에서 읽습니다. 0번 비트가 맨 왼쪽에 옵니다.

```bash
for d in 01 02; do
  F=$(cat /sys/bus/pci/devices/0000:$d:00.0/virtio*/features)
  echo "$d bit33=${F:33:1} bit34=${F:34:1}"
done
```

```text
01 bit33=0 bit34=0
02 bit33=1 bit34=0
```

비트 하나만으로 변환이 정해지지는 않습니다. `run.sh plain`으로 vIOMMU 없이 부팅하면 `net2`의 bit 33은 여전히 1이지만 바꿔 줄 IOMMU가 없어서 적은 주소가 곧 GPA였습니다. vIOMMU가 있어도 통과 설정이면 마찬가지입니다.

IOMMU group은 IOMMU가 따로 떼어 다룰 수 있는 장치 묶음입니다([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)). 종류가 `DMA`면 표로 변환하고 `identity`면 주소를 그대로 통과시킵니다. 게스트에서 `net2`를 드라이버에서 떼어 `identity`로 바꾼 뒤, 호스트에서 `follow.py net2 0x200`을 다시 실행했습니다.

```bash
B=0000:02:00.0
echo $B > /sys/bus/pci/devices/$B/driver/unbind
echo identity > /sys/bus/pci/devices/$B/iommu_group/type
echo $B > /sys/bus/pci/drivers_probe
```

```text
net2: iommu_platform on, vIOMMU yes
descriptor 2: address 0x42908c00, 1536 bytes
  stream 0x200: STE 0x0000000000000009, config 0b100
guest physical 0x42908c00, waiting for a packet
```

`config`가 "그냥 통과"인 `0b100`으로 바뀌었고 주소도 GPA로 돌아왔습니다. 확인이 끝나면 같은 네 줄을 `identity` 자리에 `DMA`를 적어 다시 실행합니다. 게스트를 다시 부팅해도 원래대로 돌아갑니다.

네 경우를 모으면 이렇습니다.

| vIOMMU | bit 33 | group 종류 | 드라이버가 적은 주소 | 게스트의 표가 검사하나 |
|------|------|------|------|------|
| 있음 | 0 | `DMA` | GPA | 아니요 |
| 있음 | 1 | `DMA` | IOVA | **예** |
| 있음 | 1 | `identity` | GPA | 아니요 |
| 없음 | 1 | 없음 | GPA | 아니요 |

첫 줄이 가장 속기 쉽습니다. `net1`도 IOMMU group에 들어 있고 종류도 `DMA`라고 나옵니다. **group이 있다는 사실은 장치가 vIOMMU를 거친다는 증거가 아닙니다.**

게스트 안에서 virtio 장치를 VFIO로 사용자 프로그램에 넘길 생각이라면 bit 33이 꼭 필요합니다. 비트가 0이면 vIOMMU에 아무리 매핑해도 장치는 그 표를 보지 않습니다.

### bit 34는 큐의 모양

바로 옆의 bit 34, `VIRTIO_F_RING_PACKED`도 자주 보입니다. 이 비트는 주소가 아니라 큐의 배치를 바꿉니다. 지금까지 읽은 split 형식은 descriptor 표와 두 개의 ring이 따로 있고(VirtIO 1.2 2.7절), packed 형식은 이를 ring 하나로 합칩니다(2.8절). `follow.py`는 split만 읽습니다.

비어 있는 `rp4`에 packed 장치를 꽂아 확인했습니다. `(qemu)`는 `nc -U mon.sock`으로 연 monitor입니다.

```text
(qemu) netdev_add user,id=n4,restrict=on
(qemu) device_add virtio-net-pci,id=net4,bus=rp4,netdev=n4,packed=on
```

5초쯤 뒤 04:00.0이 나타났고 `bit33=0 bit34=1`이었습니다. 꽂은 장치를 커널이 알아채는 과정은 [Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)에서 봅니다.

## 틀린 주소를 적으면 누가 막나

드라이버의 버그로 남의 버퍼 주소가 descriptor에 들어간 상황을 생각해 보겠습니다. 아래 `stray.py`는 게스트에서 이 상황을 만듭니다. 자기 메모리 한 페이지에 글자를 적고 그 GPA를 알아낸 다음, 아무 허락도 받지 않은 `edu`에게 그 주소에 0을 쓰라고 시킵니다. 인자로 주소를 주면 그곳에 쓰게 합니다.

```python title="stray.py"
#!/usr/bin/env python3
"""Ask the edu device to write 16 zero bytes to a guest physical address.

usage: stray.py BDF [ADDR]     without ADDR, aim at a page this process owns
"""
import ctypes
import mmap
import os
import subprocess
import sys
import time

bdf = sys.argv[1]
ids = [open(f"/sys/bus/pci/devices/{bdf}/{name}").read().strip() for name in ("vendor", "device")]
if ids != ["0x1234", "0x11e8"]:
    sys.exit(f"{bdf} is not an edu device")

# A page that belongs to this process and was never offered to the device.
page = mmap.mmap(-1, 4096)
page[:16] = b"not for devices!"
virt = ctypes.addressof(ctypes.c_char.from_buffer(page))
with open("/proc/self/pagemap", "rb") as f:
    f.seek(virt // 4096 * 8)
    phys = (int.from_bytes(f.read(8), "little") & (1 << 55) - 1) * 4096
addr = int(sys.argv[2], 0) if len(sys.argv) > 2 else phys

# Memory decoding and bus mastering on, so the device may start DMA.
subprocess.run(["setpci", "-s", bdf, "COMMAND=0006:0006"], check=True)
fd = os.open(f"/sys/bus/pci/devices/{bdf}/resource0", os.O_RDWR | os.O_SYNC)
bar = mmap.mmap(fd, 4096)
source, target, count, command = (ctypes.c_uint64.from_buffer(bar, off)
                                  for off in (0x80, 0x88, 0x90, 0x98))
source.value = 0x40000            # the buffer inside edu, all zero after reset
target.value = addr
count.value = 16
command.value = 1 | 2             # start, edu -> RAM
while command.value & 1:
    time.sleep(0.01)

print(f"my page is guest physical {phys:#x}, edu was told {addr:#x}")
print(f"my page now holds {page[:16]}")
```

root로 두 번 실행합니다. 첫 번째 목표는 게스트 안의 메모리, 두 번째는 게스트 RAM이 끝난 뒤인 8 GB 지점입니다.

```bash
python3 stray.py 0000:03:00.0
python3 stray.py 0000:03:00.0 0x200000000
```

vIOMMU가 없는 `run.sh plain`에서는 첫 실행이 성공해 버립니다.

```text
my page is guest physical 0x4baea000, edu was told 0x4baea000
my page now holds b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
my page is guest physical 0x4b83c000, edu was told 0x200000000
my page now holds b'not for devices!'
```

장치에 내준 적 없는 페이지가 지워졌고, 게스트의 어느 로그에도 남지 않았습니다. 여기서는 `stray.py` 자신의 페이지였지만, 다른 프로세스의 페이지 주소를 인자로 주면 그 페이지도 똑같이 지워집니다. 목표가 커널의 자료 구조였다면 한참 뒤에 다른 곳에서 죽었을 것입니다. 두 번째 쓰기는 닿을 메모리가 없어 사라졌습니다. QEMU의 게스트 메모리 지도에 그 주소가 없기 때문입니다.

`run.sh smmu`에서는 같은 두 명령의 결과가 달라집니다.

```text
my page is guest physical 0x4a76a000, edu was told 0x4a76a000
my page now holds b'not for devices!'
my page is guest physical 0x62935000, edu was told 0x200000000
my page now holds b'not for devices!'
```

두 번 모두 페이지가 그대로이고, `dmesg`에는 SMMU가 남긴 기록이 있습니다. 쓰기 한 번에 같은 기록이 네 번 나오는데, 되풀이된 것과 0뿐인 줄은 뺐습니다.

```text
arm-smmu-v3 arm-smmu-v3.0.auto: event 0x02 received:
arm-smmu-v3 arm-smmu-v3.0.auto: 	0x0000030000000002
```

둘째 줄의 위쪽 32비트 `0x300`이 장치 번호 03:00.0이고, 아래쪽 `0x02`가 event 번호입니다. event는 SMMU가 막은 요청을 커널에 알리려고 남기는 기록입니다. 0x02는 `C_BAD_STREAMID`, 곧 "이 번호는 설정표의 범위 밖"입니다(IHI 0070 7.3.3절). Linux는 드라이버가 붙을 때 그 버스의 STE 자리를 만드는데([`arm-smmu-v3.c:1700-1725`](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/arm/arm-smmu-v3/arm-smmu-v3.c#L1700-L1725)) 버스 3에는 드라이버가 붙은 장치가 없습니다. 주소를 따지기도 전에 막혔으므로 두 실행의 event가 같습니다.

[Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)의 실험(QEMU 11.1.3)에서는 SMMU가 막은 기록이 게스트에 나오지 않았고, 이 장의 QEMU 11.2.0에서는 나왔습니다. 기록이 비어 있다는 것만으로 막힌 DMA가 없었다고 판단하면 안 됩니다.

| 틀린 주소 | vIOMMU가 없거나 거치지 않는 장치 | vIOMMU를 거치는 장치 |
|------|------|------|
| 게스트 안의 다른 메모리 | **덮어씀**, 기록 없음 | 막힘, 게스트의 `dmesg`에 기록 |
| 게스트 RAM 밖 | 닿지 못함 | 막힘, 게스트의 `dmesg`에 기록 |

`net1`처럼 bit 33이 0인 장치는 vIOMMU를 켜도 가운데 열에 속합니다.

vIOMMU를 켜는 이유가 첫 줄에 있습니다. 호스트의 보호만으로는 게스트가 자기 자신을 다치게 하는 일을 막지 못합니다.

virtio 장치에 RAM 밖의 주소를 적어도 QEMU가 늘 알려 주지는 않습니다. `net1`의 수신 버퍼 주소를 8 GB 지점으로 바꾸자 그 패킷만 사라졌고, QEMU의 로그도 게스트의 로그도 비어 있었습니다. 버퍼 길이를 8 KB로 늘렸을 때는 QEMU가 `virtio: bogus descriptor or out of resources`를 자기 오류 출력에 남기고 장치를 멈췄습니다([`virtio.c:1613-1630`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/virtio/virtio.c#L1613-1630)). RAM이 아닌 주소에는 임시 버퍼를 빌려주는데, 그 한도가 기본 4 KB이기 때문입니다([`memory.h:894`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/include/system/memory.h#L894)).

virtio 장치가 갑자기 멈췄다면 호스트의 QEMU 로그에서 이 문장을 찾아봅니다. 문장이 없다고 해서 주소가 맞았다는 뜻은 아닙니다.

## 실제 장치를 넘기면 호스트의 표가 맡는다

지금까지 GPA를 호스트 메모리로 바꾼 것은 QEMU의 코드였습니다. 장치도 QEMU 안에 있었기 때문입니다. SR-IOV의 VF처럼 진짜 장치를 넘기면 DMA는 QEMU를 거치지 않습니다. 이제 이 변환은 호스트의 진짜 IOMMU가 해야 하고, QEMU 같은 VMM(Virtual Machine Monitor)은 게스트가 켜지기 전에 표를 채워 둡니다.

QEMU의 방법은 단순합니다. 게스트 RAM을 "IOVA는 GPA와 같은 숫자, 실제 메모리는 QEMU 프로세스의 이 주소"로 VFIO에 등록합니다([`listener.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/vfio/listener.c#L590-L619)의 `vaddr` 계산과 `vfio_container_dma_map()`). 게스트 드라이버가 GPA를 적으면 장치는 그것을 IOVA로 내보내고, IOMMU가 QEMU의 메모리로 바꿔 줍니다.

같은 일을 하는 가장 작은 VMM을 만들어 보겠습니다. 우리 게스트를 호스트 삼아, `edu`를 받은 프로그램이 2 MB짜리 가짜 게스트 RAM을 `0x40000000`에 둡니다. `guest_dma()`가 게스트 드라이버 역할이고 GPA만 압니다.

가운데의 이 부분이 표를 채웁니다. `iova`가 게스트가 아는 주소, `vaddr`가 이 프로세스 안의 실제 메모리, `size`가 가짜 RAM의 크기입니다. 이 범위 밖은 표에 없습니다.

```c
struct vfio_iommu_type1_dma_map map = {
    .argsz = sizeof(map),
    .flags = VFIO_DMA_MAP_FLAG_READ | VFIO_DMA_MAP_FLAG_WRITE,
    .vaddr = (uintptr_t)ram,
    .iova = GUEST_BASE,
    .size = GUEST_SIZE,
};
check(ioctl(container, VFIO_IOMMU_MAP_DMA, &map), "MAP_DMA");
```

<details>
<summary>tiny_vmm.c — 가짜 게스트 RAM을 장치에 내주는 전체 코드</summary>

```c title="tiny_vmm.c"
/* Hand a PCI device a fake guest memory through VFIO, as a VMM would. */
#include <fcntl.h>
#include <linux/vfio.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

#define GUEST_BASE 0x40000000UL   /* where the pretend guest sees its RAM */
#define GUEST_SIZE 0x200000UL     /* 2 MB of it */

static long check(long ret, const char *what)
{
    if (ret < 0) {
        perror(what);
        exit(1);
    }
    return ret;
}

/* The "guest driver": it only knows guest physical addresses. */
static void guest_dma(volatile uint64_t *bar, uint64_t src, uint64_t dst, int to_ram)
{
    bar[0x80 / 8] = src;
    bar[0x88 / 8] = dst;
    bar[0x90 / 8] = 16;
    bar[0x98 / 8] = 1 | (to_ram ? 2 : 0);
    while (bar[0x98 / 8] & 1)
        usleep(1000);
}

int main(int argc, char **argv)
{
    char path[64];
    if (argc != 3) {
        fprintf(stderr, "usage: %s GROUP BDF\n", argv[0]);
        return 1;
    }
    snprintf(path, sizeof(path), "/dev/vfio/%s", argv[1]);
    int container = check(open("/dev/vfio/vfio", O_RDWR), "container");
    int group = check(open(path, O_RDWR), path);
    check(ioctl(group, VFIO_GROUP_SET_CONTAINER, &container), "SET_CONTAINER");
    check(ioctl(container, VFIO_SET_IOMMU, VFIO_TYPE1v2_IOMMU), "SET_IOMMU");

    /* Guest RAM is ordinary memory of this process. */
    char *ram = mmap(NULL, GUEST_SIZE, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (ram == MAP_FAILED)
        check(-1, "mmap ram");
    struct vfio_iommu_type1_dma_map map = {
        .argsz = sizeof(map),
        .flags = VFIO_DMA_MAP_FLAG_READ | VFIO_DMA_MAP_FLAG_WRITE,
        .vaddr = (uintptr_t)ram,
        .iova = GUEST_BASE,
        .size = GUEST_SIZE,
    };
    check(ioctl(container, VFIO_IOMMU_MAP_DMA, &map), "MAP_DMA");
    printf("guest RAM: %#lx to %#lx\n", GUEST_BASE, GUEST_BASE + GUEST_SIZE - 1);

    int dev = check(ioctl(group, VFIO_GROUP_GET_DEVICE_FD, argv[2]), "DEVICE_FD");
    struct vfio_region_info cfg = {
        .argsz = sizeof(cfg), .index = VFIO_PCI_CONFIG_REGION_INDEX };
    check(ioctl(dev, VFIO_DEVICE_GET_REGION_INFO, &cfg), "config region");
    uint16_t command = 0x0006;    /* memory decoding + bus mastering */
    check(pwrite(dev, &command, 2, cfg.offset + 4), "enable DMA");
    volatile uint64_t *bar = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, dev, 0);
    if (bar == MAP_FAILED)
        check(-1, "mmap BAR0");
    if ((*(volatile uint32_t *)bar & 0xff) != 0xed) {   /* edu's ID register */
        fprintf(stderr, "%s is not an edu device\n", argv[2]);
        return 1;
    }

    strcpy(ram + 0x1000, "from the guest");
    guest_dma(bar, GUEST_BASE + 0x1000, 0x40000, 0);
    guest_dma(bar, 0x40000, GUEST_BASE + 0x2000, 1);
    printf("dma to %#lx: \"%s\"\n", GUEST_BASE + 0x2000, ram + 0x2000);

    guest_dma(bar, 0x40000, GUEST_BASE + GUEST_SIZE, 1);
    printf("dma to %#lx: past the end of guest RAM, see dmesg\n", GUEST_BASE + GUEST_SIZE);

    /* Write-protect a page, as a VMM does to learn which pages the CPU dirties. */
    check(mprotect(ram + 0x5000, 4096, PROT_READ), "mprotect");
    guest_dma(bar, 0x40000, GUEST_BASE + 0x5000, 1);
    printf("dma to a write-protected page: \"%s\"\n", ram + 0x5000);
    return 0;
}
```

</details>

장치를 `vfio-pci`에 붙이고 실행합니다.

```bash
gcc -O2 -Wall -o tiny_vmm tiny_vmm.c
B=0000:03:00.0
modprobe vfio-pci
echo vfio-pci > /sys/bus/pci/devices/$B/driver_override
echo $B > /sys/bus/pci/drivers_probe
G=$(basename $(readlink /sys/bus/pci/devices/$B/iommu_group))
ls /sys/kernel/iommu_groups/$G/devices        # must list edu alone
echo 1 > /sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts
./tiny_vmm $G $B
echo 0 > /sys/module/vfio_iommu_type1/parameters/allow_unsafe_interrupts
```

> ⚠️ `allow_unsafe_interrupts`는 장치가 가짜 인터럽트를 보내는 공격을 막지 못하는 플랫폼에서도 VFIO를 허용하는 설정입니다. 이 VM의 인터럽트 컨트롤러가 그런 경우라, 켜지 않으면 `SET_IOMMU: Operation not permitted`로 끝납니다. 이유는 [Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)에서 다뤘습니다. 실제 서버에서는 켜지 마세요.

```text
guest RAM: 0x40000000 to 0x401fffff
dma to 0x40002000: "from the guest"
dma to 0x40200000: past the end of guest RAM, see dmesg
dma to a write-protected page: "from the guest"
```

게스트의 `dmesg`에는 다음 기록이 남습니다.

```text
arm-smmu-v3 arm-smmu-v3.0.auto: event 0x10 received:
arm-smmu-v3 arm-smmu-v3.0.auto: 	0x0000030000000010
arm-smmu-v3 arm-smmu-v3.0.auto: 	0x0000020000000000
arm-smmu-v3 arm-smmu-v3.0.auto: 	0x0000000040200000
```

GPA `0x40001000`에서 읽어 `0x40002000`에 쓴 DMA는 두 주소가 모두 바뀌어 성공했습니다. RAM이 끝난 바로 다음 주소 `0x40200000`은 막혔고, event 번호 0x10(`F_TRANSLATION`)과 함께 틀린 주소가 그대로 기록됐습니다. 이번에는 장치의 표가 있고, 그 안에 이 주소가 없는 것입니다. 실제 서버라면 이 기록은 **호스트의** 로그에 남습니다. 셋째 DMA는 마이그레이션 절에서 다시 봅니다.

이 VM의 커널은 프로그램이 등록한 매핑도 stage 1 형식의 표로 만듭니다. 형식의 이름보다 중요한 것은 누가 만들었는가입니다. 게스트가 고칠 수 없는 쪽이 만든 표가 게스트를 가둡니다.

### 넘기는 방식에 따라 누가 변환하나

장치를 게스트에 주는 방법은 여럿이지만 같은 질문으로 정리됩니다.

| 방식 | DMA를 하는 것 | GPA를 호스트 메모리로 바꾸는 것 | 게스트가 보는 장치 |
|------|------|------|------|
| 에뮬레이션 (`edu`, `e1000e`) | QEMU | QEMU | 실제 장치를 흉내 낸 것 |
| virtio | QEMU 등 호스트 소프트웨어 | 그 소프트웨어 | virtio 장치 |
| vDPA | 실제 장치 | 호스트 IOMMU 또는 장치 안의 변환기 | virtio 장치 |
| VF·장치 직접 할당 | 실제 장치 | 호스트 IOMMU | 실제 장치 |

**vDPA**(virtio Data Path Acceleration)는 가운데에 있습니다. Linux는 이를 "데이터 경로는 virtio 규격을 따르고 제어 경로는 제조사마다 다른 장치"로 정의합니다([`drivers/vdpa/Kconfig`](https://github.com/torvalds/linux/blob/v6.12/drivers/vdpa/Kconfig#L2-L9)). 게스트는 평범한 virtio 드라이버로 descriptor를 적고, 실제 카드가 그 descriptor를 직접 읽습니다. 그래서 카드가 GPA를 알아들을 표가 필요합니다. 커널의 [`vhost_vdpa_map()`](https://github.com/torvalds/linux/blob/v6.12/drivers/vhost/vdpa.c#L992-L1015)은 장치가 자기 변환기를 가졌으면 그쪽에, 없으면 호스트 IOMMU에 매핑을 넣습니다.

### 장치를 더 잘게 나누면: S-IOV

IOMMU는 주소만 보고는 누구의 요청인지 알 수 없습니다. 앞에서 STE를 찾을 때 쓴 장치 번호, 곧 Requester ID가 표를 고르는 열쇠였습니다. SR-IOV의 VF는 저마다 다른 Requester ID를 가지므로 VF마다 다른 표를 줄 수 있습니다.

Intel의 [Scalable I/O Virtualization 규격](https://cdrdv2-public.intel.com/671403/intel-scalable-io-virtualization-technical-specification.pdf)(337679-002, Rev 1.1, 2020년 9월)은 VF를 만들지 않고 장치 안의 큐 묶음을 바로 나눠 줍니다. 이 할당 단위가 ADI(Assignable Device Interface)입니다. ADI들은 Requester ID가 모두 같으므로 열쇠가 하나 더 필요하고, 그것이 요청마다 붙는 20비트 번호 PASID(Process Address Space ID)입니다(1.2.2절, 1.2.3절).

| 비교 | SR-IOV의 VF | S-IOV의 ADI |
|------|------|------|
| 할당 단위 | PCI function | 소프트웨어가 묶은 장치 자원 |
| 표를 고르는 열쇠 | Requester ID | Requester ID와 PASID |
| 게스트가 보는 장치 | VF의 config space | VMM이 조립한 가상 장치 |

`net2`의 길에 대 보면 열쇠의 위치가 보입니다. VF가 다르면 STE가 다르고, PASID가 다르면 같은 STE에서 다른 CD를 고릅니다. SMMU 규격은 PASID를 SubstreamID라는 이름으로 받아 CD의 번호로 씁니다(IHI 0070 3.2절, 3.3.2절). 다만 SMMU의 stage 2 표는 STE에 하나 있어서, 같은 STE를 쓰는 PASID들은 호스트의 표를 함께 씁니다. Intel의 IOMMU는 PASID마다 게스트의 표와 호스트의 표를 모두 따로 고를 수 있습니다(S-IOV 규격 3.1절). 이 VM의 장치에는 PASID 기능이 없어 S-IOV는 실행하지 않았습니다.

## 두 표가 겹칠 때

직접 할당한 장치에 vIOMMU까지 켜면 두 변환이 모두 필요합니다. 드라이버는 IOVA를 적고, 게스트의 표는 GPA까지만 알려 주며, 나머지는 호스트의 표가 압니다. 실제 장치 앞의 IOMMU는 하나인데 표는 둘입니다. 해결 방법은 두 가지입니다.

![합친 표 방식은 게스트의 표가 바뀔 때마다 VMM이 개입해 IOVA에서 HPA로 가는 표 하나를 만들고 IOMMU가 그것만 읽는다. 중첩 변환은 게스트의 표를 stage 1로, 호스트의 표를 stage 2로 두고 IOMMU가 둘 다 읽는다](/images/blog/hardware/pcie/diagrams/ch13-two-stages.svg)

- **합친 표**(shadow)는 VMM이 두 표를 미리 이어 붙입니다. QEMU의 [`vfio_iommu_map_notify()`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/vfio/listener.c#L127-L205)는 게스트가 매핑을 하나 만들거나 지울 때마다 불려서 호스트의 표를 고칩니다. IOMMU 하드웨어에 특별한 기능이 필요 없는 대신, 버퍼를 자주 매핑하는 드라이버라면 그때마다 게스트 밖으로 나옵니다.
- **중첩 변환**(nested)은 게스트의 표를 그대로 stage 1에 걸고 호스트의 표를 stage 2에 겁니다. Linux의 iommufd 문서는 앞의 것을 게스트가 관리하는 `HWPT_NESTED`, 뒤의 것을 그 부모인 `HWPT_PAGING`으로 부릅니다([v7.3 `iommufd.rst`](https://github.com/torvalds/linux/blob/v7.3/Documentation/userspace-api/iommufd.rst)). 게스트가 매핑을 새로 넣어도 VMM이 표를 다시 만들지 않습니다.

QEMU 11.2.0의 Arm vIOMMU는 합친 표를 지원하지 않습니다. `vfio-pci` 장치를 vIOMMU 뒤에 두려면 중첩 변환을 쓰는 `accel=on`이 필요하고, 호스트의 SMMUv3도 이를 지원해야 합니다. 이 옵션은 iommufd와 KVM을 쓸 때만 동작합니다([`smmuv3.c:2241-2247`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/smmuv3.c#L2241-2247)).

### 두 단계를 직접 돌려 보기

QEMU의 SMMUv3 모델은 stage 1과 2를 함께 켤 수 있습니다. 게스트 OS 없이 레지스터와 표를 손으로 채우면 양쪽 역할을 모두 해 볼 수 있습니다. 아래 스크립트는 CPU를 멈춰 두고 외부에서 메모리를 읽고 쓰는 QEMU의 시험용 인터페이스 `qtest`를 씁니다. `host_setup()`이 호스트의 몫, `guest_setup()`이 게스트의 몫입니다.

- 호스트는 게스트에게 64 KB를 줍니다. GPA는 0부터 시작하고, 실제 페이지는 흩어 놓습니다.
- 게스트는 IOVA `0x7000`을 자기 버퍼에 매핑합니다. `0x8000`은 일부러 자기 RAM 밖의 GPA `0x80000`에 매핑하고, `0x9000`은 비워 둡니다.

<details>
<summary>two_stage.py — SMMUv3의 두 단계를 손으로 채우고 DMA를 시키는 코드</summary>

```python title="two_stage.py"
#!/usr/bin/env python3
"""Program both SMMUv3 stages by hand and let edu do DMA through them. No guest OS."""
import subprocess

ECAM, MMIO, SMMU = 0x3f000000, 0x10000000, 0x09050000
SID = 1 << 3                      # edu sits at 00:01.0
HOST = 0x48000000                 # the host puts its own tables here
STRTAB, EVENTQ, S2_L2, S2_L3 = (HOST + n * 0x1000 for n in range(4))
GUEST_PAGES = 16                  # guest RAM: 64 KB at guest physical 0
CD, S1_L2, S1_L3, BUFFER = (n * 0x1000 for n in range(4))   # guest physical


class Machine:
    def __init__(self):
        self.p = subprocess.Popen(
            ["qemu-system-aarch64", "-M", "virt,iommu=smmuv3,highmem=off", "-m", "256",
             "-accel", "qtest", "-qtest", "stdio", "-display", "none", "-nodefaults",
             "-device", "edu,addr=1", "-trace", "smmu_ptw_level", "-D", "walk.log"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def run(self, *words):
        print(*(w if isinstance(w, str) else hex(w) for w in words), file=self.p.stdin, flush=True)
        while True:
            reply = self.p.stdout.readline().split()
            if not reply:
                raise SystemExit("QEMU exited")
            if reply[0] == "OK":
                return int(reply[1], 0) if len(reply) > 1 else 0

    def w32(self, addr, value): self.run("writel", addr, value)
    def w64(self, addr, value): self.run("writeq", addr, value)
    def r32(self, addr): return self.run("readl", addr)
    def r64(self, addr): return self.run("readq", addr)


def host_page(n):
    """Where the host really put guest page n: scattered, not in order."""
    return 0x44000000 + (n * 7 + 3) % GUEST_PAGES * 0x1000


def host_addr(gpa): return host_page(gpa >> 12) + (gpa & 0xfff)


def host_setup(m):
    """Stage 2: guest physical -> host physical. The guest cannot see this."""
    m.w64(S2_L2, S2_L3 | 3)
    for n in range(GUEST_PAGES):
        m.w64(S2_L3 + n * 8, host_page(n) | 1 << 10 | 3 << 6 | 3)     # AF, read+write
    ste = STRTAB + SID * 64
    m.w64(ste, CD | 0b111 << 1 | 1)               # both stages on; CD is guest physical
    m.w64(ste + 8, 0)
    m.w64(ste + 16, 1 | 34 << 32 | 5 << 48 | 1 << 51 | 1 << 58)   # 30-bit input, report faults
    m.w64(ste + 24, S2_L2)
    m.w64(SMMU + 0x80, STRTAB)
    m.w32(SMMU + 0x88, 8)                         # linear, 256 entries
    m.w64(SMMU + 0xa0, EVENTQ | 7)                # 128 events
    m.w32(SMMU + 0x20, 1 << 2 | 1)                # event queue on, SMMU on


def guest_setup(m, mapping):
    """Stage 1: IOVA -> guest physical. Lives in guest RAM, holds guest addresses."""
    m.w64(host_addr(CD), 34 | 1 << 30 | 1 << 31 | 5 << 32 | 1 << 41 | 1 << 45 | 1 << 46)
    m.w64(host_addr(CD) + 8, S1_L2)
    m.w64(host_addr(S1_L2), S1_L3 | 3)
    for iova, gpa in mapping.items():
        m.w64(host_addr(S1_L3) + (iova >> 12) * 8, gpa | 1 << 10 | 1 << 6 | 3)


def edu_write(m, iova):
    """edu writes the first 4 bytes of its own buffer (zero) to iova."""
    for reg, value in ((0x80, 0x40000), (0x88, iova), (0x90, 4), (0x98, 1 | 2)):
        m.w64(MMIO + reg, value)
    m.run("clock_step", "200000000")
    assert not m.r64(MMIO + 0x98) & 1


def main():
    m = Machine()
    cfg = ECAM + (SID << 12)
    m.w32(cfg + 0x10, MMIO)
    m.w32(cfg + 0x04, 6)                          # memory decoding + bus mastering
    host_setup(m)
    guest_setup(m, {0x7000: BUFFER, 0x8000: 0x80000})   # 0x80000 is past guest RAM
    m.w32(host_addr(BUFFER), 0x12345678)

    seen = 0
    for iova in (0x7000, 0x9000, 0x8000):
        edu_write(m, iova)
        prod = m.r32(SMMU + 0x100a8)
        if prod == seen:
            print(f"IOVA {iova:#x}: no event, host {host_addr(BUFFER):#x}"
                  f" now holds {m.r32(host_addr(BUFFER)):#x}")
            continue
        ev = [m.r64(EVENTQ + seen * 32 + n * 8) for n in range(4)]
        seen = prod
        where = f"stage 2, guest physical {ev[3]:#x}" if ev[1] >> 39 & 1 else "stage 1"
        print(f"IOVA {iova:#x}: event {ev[0] & 0xff:#04x} at {where}")
    m.p.kill()

    print("table entries read for the first DMA:")
    for line in open("walk.log"):
        f = dict(word.split("=") for word in line.split() if "=" in word and "=>" not in word)
        if f["stage"] == "3" and f["iova"] != "0x7000":
            break
        # QEMU prints 3 for a stage 1 entry while both stages are on.
        name = "  stage 2" if f["stage"] == "2" else "stage 1"
        entry = int(f["baseaddr"], 16) + int(f["offset"]) * 8
        print(f"  {name} level {f['level']} at {entry:#x}, input {f['iova']}")


if __name__ == "__main__":
    main()
```

</details>

디스크 이미지도 게스트도 필요 없습니다. QEMU만 있으면 1초 안에 끝납니다.

```bash
python3 two_stage.py
```

```text
IOVA 0x7000: no event, host 0x44008000 now holds 0x0
IOVA 0x9000: event 0x10 at stage 1
IOVA 0x8000: event 0x10 at stage 2, guest physical 0x80000
table entries read for the first DMA:
    stage 2 level 2 at 0x48002000, input 0x0
    stage 2 level 3 at 0x48003000, input 0x0
    stage 2 level 2 at 0x48002000, input 0x1000
    stage 2 level 3 at 0x48003008, input 0x1000
  stage 1 level 2 at 0x4400a000, input 0x7000
    stage 2 level 2 at 0x48002000, input 0x2000
    stage 2 level 3 at 0x48003010, input 0x2000
  stage 1 level 3 at 0x44001038, input 0x7000
    stage 2 level 2 at 0x48002000, input 0x3000
    stage 2 level 3 at 0x48003018, input 0x3000
```

처음 세 줄이 질문의 답입니다.

- `0x7000`은 두 번 바뀌어 호스트의 `0x44008000`에 도착했습니다. 버퍼에 있던 `0x12345678`이 `edu`가 쓴 0으로 바뀌었습니다.
- `0x9000`은 **게스트의 표**에서 막혔습니다. 드라이버가 매핑하지 않은 주소를 쓴 버그입니다.
- `0x8000`은 게스트의 표를 통과하고 **호스트의 표**에서 막혔습니다. 게스트가 자기 표에 어떤 주소를 적어도 받은 메모리 밖으로는 나가지 못합니다.

막힌 곳이 다르면 알려야 할 상대도 다릅니다. stage 1에서 난 오류는 게스트 드라이버의 문제라서 호스트가 게스트에게 돌려줍니다. v7.3의 iommufd에는 이를 VMM에 전달하는 `IOMMUFD_OBJ_VEVENTQ`가 있습니다.

아래쪽 목록에서는 변환표를 열 번 읽었습니다. STE와 CD를 읽은 것은 목록에 나오지 않습니다. 게스트의 표는 게스트 메모리에 있고 그 안의 주소도 GPA라서, stage 1을 한 칸 읽을 때마다 먼저 stage 2로 그 칸의 위치부터 찾아야 합니다. 들여쓴 `stage 2` 두 줄이 매번 앞에 붙는 이유입니다. 맨 앞 두 줄은 CD의 위치를 찾은 것이고, 맨 뒤 두 줄은 stage 1이 내놓은 버퍼의 GPA `0x3000`을 바꾼 것입니다. CD의 몫을 빼면 주소 하나를 바꾸는 데 여덟 번을 읽었습니다.

여기서는 두 표를 두 단계씩으로 줄였습니다. `net2`처럼 네 단계라면 stage 1을 네 칸 읽고, 그 네 칸의 위치와 마지막 GPA까지 다섯 주소를 각각 stage 2로 네 번씩 찾습니다. 모두 4 + 5 × 4 = 24번입니다. 그래서 IOMMU는 결과를 TLB(Translation Lookaside Buffer)에 저장해 두고 다시 씁니다.

## 게스트를 옮길 때: 주소가 맞아도 남는 문제

마이그레이션(migration)은 켜져 있는 게스트를 다른 서버로 옮기는 일입니다. 게스트가 도는 동안 RAM을 먼저 복사하고, 복사한 뒤에 바뀐 페이지만 다시 보내기를 되풀이합니다. 그러려면 어느 페이지가 바뀌었는지 알아야 합니다.

CPU가 쓴 페이지는 쉽게 압니다. Linux 호스트의 가상화 기능인 KVM(Kernel-based Virtual Machine)은 게스트의 페이지를 쓰기 금지로 바꿔 두고, 쓰려다 걸린 페이지를 기록합니다(arm64의 [`arm64/kvm/mmu.c:1157-1169`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kvm/mmu.c#L1157-L1169)). 그런데 `tiny_vmm`의 마지막 줄을 다시 보겠습니다.

```text
dma to a write-protected page: "from the guest"
```

`mprotect()`로 쓰기를 금지한 페이지에 `edu`가 아무 저항 없이 썼습니다. 쓰기 금지는 CPU의 표에 건 것이고 장치는 IOMMU의 표를 보기 때문입니다. IOMMU의 표에는 이 페이지에 써도 된다고 등록해 두었습니다. `VFIO_DMA_MAP_FLAG_WRITE` 없이 등록하면 이번에는 IOMMU가 막습니다. 이삿짐을 다 옮겼다고 생각했는데 누군가 뒷문으로 옛집에 계속 물건을 넣고 있는 셈입니다. 이 페이지를 다시 보내지 않으면 새 서버의 게스트는 받은 패킷 자리에서 옛 내용을 읽습니다.

직접 할당한 장치를 옮기려면 세 가지가 더 필요합니다.

| 필요한 것 | 이유 | 맡는 곳 |
|------|------|------|
| DMA가 쓴 페이지의 기록 | 위의 문제 | 장치(`VFIO_DEVICE_FEATURE_DMA_LOGGING_START`) 또는 IOMMU(`IOMMU_HWPT_GET_DIRTY_BITMAP`) |
| 장치 안의 상태 | 큐의 위치와 진행 중인 요청은 RAM에 없음 | 장치를 멈춘 뒤 드라이버가 저장하고 복원 |
| 호환되는 장치 | 저장한 상태를 읽을 수 있어야 함 | 도착할 서버 |

둘 다 기록하지 못하면 QEMU 11.2.0은 기본 설정에서 마이그레이션을 거절합니다([`migration.c:1424-1431`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/vfio/migration.c#L1424-1431)). `enable-migration=on`으로 억지로 켜면 모든 페이지를 항상 바뀐 것으로 보므로([`vfio.rst:127-145`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/devel/migration/vfio.rst#L127-145)), 게스트를 멈춘 채 전체 RAM을 다시 보내야 합니다. 저장한 상태는 호환되는 장치에서만 복원할 수 있습니다([`vfio.h:1155-1161`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/vfio.h#L1155-L1161)).

앞 절의 선택이 여기서 되돌아옵니다. 장치가 DMA를 기록하는 방식이면, 그 장치가 vIOMMU 뒤에 있을 때 QEMU 11.2.0은 `Migration is currently not supported with vIOMMU enabled`로 거절합니다([`migration.c:1449-1454`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/vfio/migration.c#L1449-1454)). Arm에서 중첩 변환을 쓰는 `accel=on`은 기록 방식과 관계없이 마이그레이션을 막습니다([`smmuv3.c:2050-2051`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/smmuv3.c#L2050-2051)).

QEMU가 직접 처리하는 virtio 장치에는 이런 문제가 없습니다. 데이터를 쓴 것이 QEMU 자신이라, 쓰기를 마칠 때 바뀐 페이지를 스스로 표시합니다([`physmem.c:3827-3843`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/system/physmem.c#L3827-3843)).

이름이 비슷한 PRI(Page Request Interface)는 다른 기능입니다. 장치가 아직 없는 페이지를 준비해 달라고 요청하는 것이지([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)), 이미 쓴 페이지를 알려 주는 것이 아닙니다. 이 VM에서 마이그레이션은 실행하지 않았습니다.

## 주소 검사로 막지 못하는 것: IDE와 TDISP

지금까지의 두 표는 모두 "허락한 주소인가"만 봅니다. 그리고 stage 2를 쥔 호스트를 믿는다고 가정했습니다. 호스트조차 믿지 않는 기밀 가상 머신(confidential VM)이 장치를 받으려면 질문이 세 개 더 생깁니다.

| 질문 | 맡는 것 | 자세한 글 |
|------|------|------|
| 링크에서 데이터를 엿보거나 바꾸면? | IDE(Integrity and Data Encryption)가 패킷을 암호화하고 변조를 검출 | [Embedded Security Ch 11](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) |
| 이 장치가 정말 그 장치인가? | SPDM(Security Protocol and Data Model)으로 인증서와 펌웨어 측정값을 확인 | [Embedded Security Ch 12](/blog/embedded/embedded-security/chapter12-spdm-cma) |
| 내게 할당된 뒤 호스트가 설정을 바꾸면? | TDISP(TEE Device Interface Security Protocol)가 할당된 인터페이스의 상태를 관리 | [Embedded Security Ch 13](/blog/embedded/embedded-security/chapter13-cxl-tee) |

장치가 지원한다고 말하는지는 `lspci -vv`로 볼 수 있습니다. TDISP는 `DevCap`의 `TEE-IO+`이고, IDE는 확장 capability 0x30입니다. 이 VM의 장치는 `TEE-IO-`였고 IDE capability도 없습니다. 커널 헤더에서 두 정의는 v6.19부터 나옵니다([`pci_regs.h:511`](https://github.com/torvalds/linux/blob/v7.3/include/uapi/linux/pci_regs.h#L511), [764행](https://github.com/torvalds/linux/blob/v7.3/include/uapi/linux/pci_regs.h#L764)). 지원한다는 표시가 켜져 있다는 뜻은 아니므로, 판단하는 순서는 위의 글을 따릅니다.

## 내 VM에서 확인하는 순서

이제 처음 보는 가상 머신에서도 같은 질문에 답할 수 있습니다. 먼저 게스트에서 장치마다 드라이버와 DMA 경로를 한 줄로 뽑습니다. 읽기만 하는 스크립트이고, `bash dmapath.sh`로 실행합니다.

```bash title="dmapath.sh"
#!/bin/bash
# For each PCI endpoint: which driver owns it, and what checks its DMA addresses.
shopt -s nullglob
iommu=no
for i in /sys/class/iommu/*; do iommu=yes; done
echo "IOMMU visible to this kernel: $iommu"
for d in /sys/bus/pci/devices/*; do
  [[ $(<"$d/class") == 0x06* ]] && continue          # skip bridges
  bdf=${d##*/}; id=$(<"$d/vendor"):$(<"$d/device"); driver=none
  [[ -e $d/driver ]] && driver=$(basename "$(readlink "$d/driver")")
  if [[ $iommu == no ]]; then
    path="guest physical, no vIOMMU"
  elif [[ -e $d/iommu_group ]]; then
    path="group $(basename "$(readlink "$d/iommu_group")") $(<"$d/iommu_group/type")"
    bits=                                            # negotiated virtio features
    for v in "$d"/virtio*; do [[ -e $v/driver ]] && bits=$(<"$v/features"); done
    if [[ ${bits:33:1} == 0 ]]; then
      path="guest physical, vIOMMU ignored (bit 33 = 0)"
    elif [[ -z $bits && $id == 0x1af4:0x10[0-7]? ]]; then
      path="unknown, no virtio driver to show bit 33 ($path)"
    fi
  elif [[ $driver == none ]]; then
    path="unknown, no group until a driver binds"
  else
    path="guest physical, not behind the vIOMMU"
  fi
  printf '%s  %s  %-11s %s\n' "$bdf" "$id" "$driver" "$path"
done
```

`run.sh smmu`로 새로 부팅해 packed 장치를 꽂고 `tiny_vmm`까지 실행한 게스트의 결과입니다. 04:00.0이 packed 장치입니다. group 번호는 만들어진 순서대로 붙으므로 다를 수 있습니다.

```text
IOMMU visible to this kernel: yes
0000:00:01.0  0x1af4:0x1000  virtio-pci  guest physical, vIOMMU ignored (bit 33 = 0)
0000:00:02.0  0x1af4:0x1001  virtio-pci  guest physical, vIOMMU ignored (bit 33 = 0)
0000:01:00.0  0x1af4:0x1041  virtio-pci  guest physical, vIOMMU ignored (bit 33 = 0)
0000:02:00.0  0x1af4:0x1041  virtio-pci  group 7 DMA
0000:03:00.0  0x1234:0x11e8  vfio-pci    group 9 DMA
0000:04:00.0  0x1af4:0x1041  virtio-pci  guest physical, vIOMMU ignored (bit 33 = 0)
```

읽는 순서는 다음과 같습니다.

1. **vIOMMU가 있나.** 첫 줄이 `no`이면 모든 장치가 게스트의 모든 메모리에 닿습니다. 게스트 안의 잘못된 주소를 막는 것이 없습니다.
2. **그 장치가 vIOMMU를 거치나.** virtio라면 bit 33을, 나머지는 group 종류를 봅니다. `DMA`나, 매핑 해제를 모아서 처리하는 변형인 `DMA-FQ`면 검사하고 `identity`면 통과시킵니다. `vfio-pci`가 붙어 있으면 사용자 프로그램이 매핑한 곳만 허용됩니다. 단, bit 33이 0인 virtio 장치는 `vfio-pci`에 붙여도 표를 거치지 않습니다. 이 비트는 virtio 드라이버가 붙어 있을 때만 보이므로 떼기 전에 확인합니다.
3. **장치가 어떤 방식으로 왔나.** 제조사 ID가 `0x1af4`이고 드라이버가 `virtio-pci`면 virtio 계열입니다. `lspci -v`의 Subsystem이 `1af4:1100`이면 QEMU가 흉내 낸 장치입니다. `igbvf`처럼 VF용 드라이버가 붙어 있으면 VF입니다.
4. **virtio인지 vDPA인지는 호스트에서 본다.** 게스트에는 둘 다 virtio 장치로 보입니다. QEMU 명령줄에 `-netdev vhost-vdpa`가 있으면 vDPA, `-device vfio-pci`가 있으면 직접 할당입니다.
5. **막힌 기록을 찾는다.** 게스트의 표가 막았으면 게스트의 `dmesg`, 호스트의 표가 막았으면 호스트의 `dmesg`, QEMU가 거절했으면 QEMU의 오류 출력에 남습니다. 앞에서 본 것처럼 짧은 버퍼는 기록 없이 사라지기도 합니다.

3번의 구분에는 한계가 있습니다. QEMU의 `e1000e`처럼 Subsystem까지 실제 제품을 흉내 내는 장치도 있어서, 확실한 답은 호스트의 QEMU 명령줄에 있습니다.

기록이 없다고 사고가 없었던 것은 아닙니다. 앞의 `plain`처럼 막는 것이 아예 없으면 기록도 없습니다. SMMU도 장치의 설정이 "모두 차단"(`config` `0b000`)이면 막기만 하고 event를 남기지 않습니다(IHI 0070 5.2절).

## 자주 하는 실수

### "IOMMU group에 있으니 보호받고 있다"

`net1`도 group에 있고 종류가 `DMA`였지만 vIOMMU를 거치지 않았습니다. virtio 장치라면 bit 33부터 봅니다. 더 확인하려면 `follow.py`로 드라이버가 적은 주소를 봅니다. 게스트 RAM에 없는 주소라면 누군가 바꾸고 있는 것입니다. 반대는 성립하지 않습니다. 게스트 RAM이 3 GB만 돼도 `0xffff0e00`은 RAM 안의 주소라서, 이때는 표를 따라가 봐야 합니다.

### "호스트가 격리하니 게스트 안은 안전하다"

`run.sh plain`의 첫 결과처럼, 게스트가 자기 메모리를 덮어쓰는 버그는 호스트가 막아 주지 않습니다.

### "vIOMMU는 켜 두면 무조건 좋다"

얻는 것은 게스트 안의 보호와, 게스트 안에서 VFIO를 쓸 수 있는 자격입니다. 대신 합친 표 방식에서는 매핑할 때마다 VMM이 개입하고, 직접 할당한 장치의 마이그레이션이 막힐 수 있습니다. 게스트가 장치를 사용자 프로그램이나 그 안의 또 다른 가상 머신에 넘긴다면 켭니다. 그렇지 않고 게스트를 옮겨 다녀야 한다면 끄는 쪽부터 검토합니다.

## 정리

- 드라이버가 적은 주소는 vIOMMU를 거치면 IOVA, 거치지 않으면 GPA입니다. 게스트 RAM에 없는 숫자라면 IOVA입니다. RAM 안의 숫자는 어느 쪽인지 알려 주지 않습니다.
- virtio 장치는 bit 33, 실제로 동작하는 vIOMMU, `identity`가 아닌 group이라는 세 조건이 모두 맞아야 게스트의 표로 검사받습니다.
- 게스트의 표와 호스트의 표는 서로를 대신하지 못합니다. 앞의 것은 게스트를 자기 장치로부터, 뒤의 것은 다른 가상 머신을 이 게스트로부터 지킵니다.
- VF는 Requester ID로, ADI는 거기에 PASID를 더해 표를 고릅니다. vDPA는 virtio의 모습으로 실제 장치의 DMA를 씁니다.
- DMA는 CPU의 쓰기 금지에 걸리지 않습니다. 그래서 직접 할당한 장치를 옮기려면 DMA가 쓴 페이지를 장치나 IOMMU가 따로 기록해야 합니다.

## 다음 편

[Ch 14: Linux Operations — Hot-plug·AER Recovery·DPC·ARI](/blog/embedded/hardware/pcie/chapter14-linux-operations)에서는 `rp4`에 꽂았던 것처럼 돌고 있는 시스템에 장치를 붙이고 뗄 때 커널이 하는 일을 따라갑니다.

## 관련 항목

- [Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — 가상 머신이 없을 때의 IOVA와 IOMMU group
- [Ch 12: Virtualization I](/blog/embedded/hardware/pcie/chapter12-virtualization-1) — VF 만들기, VFIO의 전체 순서와 reset
- [Embedded Security Ch 11: PCIe·CXL IDE](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — 링크 암호화와 켜졌는지 확인하는 법
- [CXL Internals Ch 14: CXL 3.1 보안](/blog/embedded/hardware/cxl/chapter14-security) — 메모리 장치까지 신뢰 경계를 넓힐 때

## 참고 자료

- [OASIS VirtIO 1.2](https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html) — 2.7절 split, 2.8절 packed, 6장 기능 비트 33·34
- [Arm IHI 0070 H.a, SMMUv3](https://developer.arm.com/documentation/ihi0070/latest/) — 3.3절 STE와 CD를 찾는 순서, 5.2절 `Config`, 7.3절 event 기록
- [Intel Scalable I/O Virtualization Rev 1.1](https://cdrdv2-public.intel.com/671403/intel-scalable-io-virtualization-technical-specification.pdf) — ADI와 PASID
- Linux v6.12: [`vfio.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/vfio.rst), [`virtio.c`의 `features`](https://github.com/torvalds/linux/blob/v6.12/drivers/virtio/virtio.c#L47-L59) — VFIO 사용 순서, 기능 비트를 찍는 순서
- QEMU v11.2.0: [`edu.rst`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/specs/edu.rst), [`qtest.rst`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/devel/testing/qtest.rst), [`vfio-iommufd.rst`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/devel/vfio-iommufd.rst) — `edu` 레지스터, 시험용 인터페이스, `vfio-pci` 실행 옵션

## 시리즈 자료 출처 안내

이 글의 소스 인용은 따로 적은 곳을 빼면 Linux v6.12와 QEMU 11.2.0 기준입니다. PCI Express Base Specification 본문은 인용하지 않으며, 자료 정책은 [Ch 1의 자료 출처 안내](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
