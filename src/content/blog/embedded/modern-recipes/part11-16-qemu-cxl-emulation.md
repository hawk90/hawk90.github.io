---
title: "QEMU CXL Type 3 디바이스 에뮬레이션 — 노트북에서 CXL 개발 환경 구축"
slug: "embedded/modern-recipes/part11-16-qemu-cxl-emulation"
date: 2026-06-18T09:02:00
description: "CXL 카드 없이 노트북에서 드라이버를 시험할 가상 머신을 만듭니다. Debian 이미지 준비부터 스크립트 실행, 단계별 확인, 가상 머신에서만 막히는 region commit을 넘어 256 MB가 NUMA 노드로 보이는 데까지 갑니다."
series: "Modern Embedded Recipes"
seriesOrder: 151
tags: [recipes, cxl, qemu, emulation, virtualization, type-3]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CXL 카드가 없어도 QEMU의 가짜 카드로 Linux CXL 드라이버를 돌려 볼 수 있습니다.** 막히는 곳은 대개 셋입니다. 장치가 엉뚱한 버스에 붙거나, 카드를 영속 메모리로 만들었거나, 가상 머신이라는 이유로 커널이 마지막 단계를 거절합니다.

## 무엇을 만드나

[11-15](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl)에서 CXL(Compute Express Link)이 PCIe 위에서 메모리를 붙이는 방법을 봤습니다. 드라이버를 직접 만져 보려면 메모리 카드(Type 3 장치)와 그것을 꽂을 서버가 필요합니다. 이 글은 그 대신 노트북에 가상 머신을 만듭니다. 256 MB짜리 가짜 카드를 꽂고, 게스트의 Linux가 그것을 **CPU가 없는 NUMA 노드의 메모리**로 쓰게 하는 것이 목표입니다. NUMA(Non-Uniform Memory Access) 노드는 CPU에서의 거리가 다른 메모리를 커널이 나눠 관리하는 묶음입니다.

먼저 QEMU의 옵션이 게스트에서 어떤 이름이 되는지 봐 둡니다. 뒤의 명령과 오류에 이 이름들이 나옵니다.

![왼쪽은 QEMU 옵션, 오른쪽은 게스트에서 보이는 이름. 주소 구간 cxl-fmw는 root0과 decoder0.0, host bridge pxb-cxl은 port1, 그 아래 root port에 꽂힌 메모리 카드 cxl-type3는 PCI 0d:00.0과 mem0, endpoint2가 된다](/images/blog/modern-recipes/diagrams/part11-16-script-to-guest.svg)

- **주소 구간**(`cxl-fmw`, Fixed Memory Window)은 CXL 메모리에 내줄 물리 주소의 범위입니다. 실제 서버에서는 펌웨어가 정하고 여기서는 QEMU가 대신합니다.
- **decoder**는 주소를 받아 다음 장치로 넘기는 칸이고, **region**은 이 칸들을 이어 만든 메모리 구간입니다. 카드를 꽂는 것만으로는 메모리가 늘지 않고 region을 만들어야 합니다.

## 준비물

| 항목 | 필요한 것 | 확인 |
|---|---|---|
| QEMU | `cxl-type3`에 `volatile-memdev`가 있는 판 | `qemu-system-x86_64 -device cxl-type3,help`의 출력에 `volatile-memdev`가 있음 |
| 게스트 커널 | 6.3 이상. 휘발성 region을 만드는 기능이 6.3에 들어옴 | 게스트에서 `uname -r` |
| 디스크 | 이미지 약 420 MB와 게스트가 쓰는 만큼 | `df -h .` |

게스트는 Debian 13의 클라우드 이미지를 씁니다. 필요한 CXL 모듈이 들어 있어 커널을 다시 빌드하지 않아도 됩니다. 이 이미지에는 암호가 없으므로 첫 부팅 때 설정을 읽을 작은 디스크(`seed.iso`)를 함께 만듭니다.

```bash
mkdir cxlvm && cd cxlvm
curl -LO https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2

mkdir seed
cat > seed/user-data <<'EOF'
#cloud-config
password: cxl
chpasswd: { expire: false }
packages: [cxl, daxctl, numactl, pciutils]
EOF
printf 'instance-id: cxl-1\nlocal-hostname: cxlvm\n' > seed/meta-data

# macOS
hdiutil makehybrid -iso -joliet -default-volume-name cidata -o seed.iso seed
# Linux
genisoimage -output seed.iso -volid cidata -joliet -rock seed/user-data seed/meta-data
```

마지막 두 명령은 쓰는 운영체제의 것 하나만 실행합니다. 디스크의 이름이 `cidata`여야 게스트가 찾습니다. 로그인은 `debian`, 암호는 `cxl`입니다. 뻔한 암호이므로 이 가상 머신을 바깥 네트워크에 열지 않습니다.

## 한 번에 붙여넣는 실행

방금 만든 `cxlvm` 디렉터리에 저장합니다. 디스크, 네트워크, CXL 카드의 순서로 붙이고, 받은 이미지는 고치지 않습니다.

```bash title="cxlvm.sh"
#!/bin/sh
# Start a Debian guest with one 256 MB CXL Type 3 memory card.
# usage: sh cxlvm.sh IMAGE.qcow2 [more QEMU options]
# IMAGE is never written. Changes go to overlay.qcow2 in this directory;
# delete that file to start again from a clean system.
set -eu
image=$1; shift
accel=${ACCEL:-tcg}
cpu=${CPU:-max,-hypervisor}

if [ ! -f overlay.qcow2 ]; then
    dir=$(cd "$(dirname "$image")" && pwd)
    qemu-img create -q -f qcow2 -F qcow2 \
        -b "$dir/$(basename "$image")" overlay.qcow2 20G
fi
[ -f cxl-mem.raw ] || truncate -s 256M cxl-mem.raw      # contents of the card
[ -f seed.iso ] && set -- -drive file=seed.iso,if=none,id=seed,format=raw,readonly=on \
        -device virtio-blk-pci,drive=seed,bus=pcie.0 "$@"

exec qemu-system-x86_64 -nographic \
    -machine q35,cxl=on -accel "$accel" -cpu "$cpu" \
    -m 8G,slots=8,maxmem=32G -smp 4 \
    -drive file=overlay.qcow2,if=none,id=hd0,format=qcow2 \
    -device virtio-blk-pci,drive=hd0,bus=pcie.0 \
    -netdev user,id=n0,hostfwd=tcp:127.0.0.1:2222-:22 \
    -device virtio-net-pci,netdev=n0,bus=pcie.0 \
    -object memory-backend-file,id=cxl-mem0,share=on,mem-path=cxl-mem.raw,size=256M \
    -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
    -device cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=0 \
    -device cxl-type3,bus=rp0,volatile-memdev=cxl-mem0,id=card0 \
    -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=512M \
    "$@"
```

```bash
sh cxlvm.sh debian-13-generic-amd64.qcow2
```

첫 부팅은 패키지까지 받느라 오래 걸립니다. 다시 시작할 때는 게스트에서 reboot하지 말고 QEMU를 끝낸 뒤 스크립트를 다시 실행합니다. 카드가 앞선 부팅의 주소를 들고 있어 `endpoint2`가 안 생길 수 있습니다([11-17](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver#3층-카드와-펌웨어-표가-만났는가)). 끄려면 게스트에서 `sudo poweroff`를 하고, 멈춰서 말을 안 들으면 `Ctrl-A`를 누른 다음 `X`를 누릅니다. 호스트의 2222번 포트는 게스트의 SSH에 이어 두었습니다. 쓰려면 `user-data`에 `ssh_authorized_keys: [내 공개 키]`를 한 줄 더합니다.

스크립트에서 바꾸면 안 되는 곳이 셋입니다.

- **`bus=pcie.0`.** 디스크와 네트워크 장치에 붙은 이 표시를 빼면 QEMU가 자리를 고르다 CXL 쪽 버스에 붙이려고 해 시작하지 못합니다. 흔한 `-drive ...,if=virtio`가 그렇습니다.
- **`volatile-memdev=`.** 전원을 끄면 지워지는 보통 메모리 카드라는 뜻입니다. 옛 예제의 `memdev=`는 전원을 꺼도 남는 영속 메모리로 취급됩니다.
- **`-accel tcg -cpu max,-hypervisor`.** TCG(Tiny Code Generator)는 CPU를 소프트웨어로 흉내 내는 방식입니다. 느리지만 Mac에서도 x86 게스트가 돌고, 뒤에서 볼 commit 문제도 피합니다.

Linux 호스트라면 하드웨어 가상화인 KVM(Kernel-based Virtual Machine)으로 훨씬 빨라집니다. `ACCEL=kvm CPU=host,-hypervisor sh cxlvm.sh ...`처럼 바꿀 수 있지만, 이 조합에서 commit이 되는지는 **확인하지 못했습니다.** 먼저 TCG로 끝까지 가 보고 바꿉니다.

이미지가 없어도 옵션이 맞는지는 볼 수 있습니다. `-S`는 CPU를 멈춘 채 시작합니다.

```bash
qemu-img create -f qcow2 empty.qcow2 1G
sh cxlvm.sh empty.qcow2 -S -serial none -monitor stdio
```

`(qemu)`가 나오면 옵션은 통과한 것입니다. `info qtree`로 장치가 붙은 자리를 보고 `quit`로 나옵니다. 시험한 뒤에는 `overlay.qcow2`를 지웁니다. 그대로 두면 다음 실행도 빈 디스크로 시작합니다.

## 부팅 후 3분 검증

위에서부터 하나씩 봅니다. 앞이 비어 있으면 뒤는 볼 필요가 없습니다.

**1. 카드가 PCI 장치로 보이는가.**

```text
$ lspci -nn -d 8086:0d93
0d:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
```

QEMU가 고른 번호일 뿐 Intel 제품이라는 뜻은 아닙니다. 비어 있으면 스크립트의 `cxl-type3` 줄부터 봅니다.

**2. CXL 드라이버가 카드를 등록했는가.**

```text
$ ls /sys/bus/cxl/devices/
decoder0.0  decoder1.0  decoder2.0  decoder2.1  decoder2.2  decoder2.3  endpoint2  mem0  nvdimm-bridge0  port1  root0
```

`mem0`은 카드, `root0`은 펌웨어의 주소 구간입니다. `root0`이 없으면 `sudo modprobe cxl_acpi`, `mem0`이 없으면 `sudo modprobe cxl_pci`를 해 봅니다. `endpoint2`가 있으면 둘이 이어진 것입니다. `endpoint2`만 없으면 QEMU를 껐다 켭니다. 까닭은 [11-17](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver#3층-카드와-펌웨어-표가-만났는가)에 있습니다.

**3. region을 만듭니다.** 여기까지는 카드를 찾기만 했습니다. 주소를 주는 것은 이 명령입니다.

```bash
sudo cxl create-region -m -d decoder0.0 -t ram mem0
```

성공하면 `created 1 region`이 나오고 region의 상태가 적힙니다. 아래는 그 가운데 볼 것만 추린 것입니다.

```text
cxl region: cmd_create_region: created 1 region
  "region":"region0", "size":268435456, "type":"ram", "decode_state":"commit", "memdev":"mem0", "decoder":"decoder2.0"
```

**4. 메모리가 늘었는가.** region을 만든 뒤 1~2초 기다렸다가 봅니다. 명령이 끝나자마자 보면 노드 1이 아직 없습니다.

```text
$ numactl --hardware
node 1 cpus:
node 1 size: 256 MB
```

CPU가 없는 노드 1에 256 MB가 생겼습니다. 목표에 닿았습니다. 이제 `numactl --membind=1`로 프로그램을 이 노드에서 돌려 볼 수 있습니다.

다른 글에는 이 사이에 `daxctl reconfigure-device dax0.0 -m system-ram`이 있기도 합니다. 이 게스트에서는 커널이 region을 만들자마자 메모리로 올려서, 이 명령은 `kernel policy will auto-online memory, aborting`으로 거절됩니다. 이 게스트에서는 고장이 아니라 이미 된 것입니다. 하지만 이 문구만으로는 알 수 없습니다. `daxctl`은 커널의 정책만 보고 거절하므로 아직 메모리가 아닌 장치에도 같은 문구가 나옵니다. 노드 1이 256 MB로 보이면 끝난 것이고, 몇 초 뒤에도 없으면 [11-17의 표](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver#5층-노드가-아니라-크기를-봅니다)로 갑니다.

### region commit이 `No such device or address`로 실패할 때

`-hypervisor`를 빼고 부팅하면 3번이 이렇게 끝납니다.

```text
cxl region: create_region: region0: failed to commit decode: No such device or address
cxl region: cmd_create_region: created 0 regions
```

장치가 없다는 말처럼 들리지만 카드는 멀쩡합니다. `dmesg`에 진짜 이유가 있습니다.

```text
cxl region0: Failed to synchronize CPU cache state
```

새 메모리에 주소를 줄 때 커널은 먼저 CPU 캐시를 비웁니다. 같은 주소의 옛 내용이 캐시에 남아 있으면 틀린 값을 읽기 때문입니다. x86 커널은 가상 머신에서 이 명령이 제대로 듣는다고 믿지 않아, CPU가 "나는 가상 머신"이라고 알리면(hypervisor bit) 할 수 없다고 답합니다. v6.12의 `arch/x86/mm/pat/set_memory.c`에서 이 판단은 한 줄입니다.

```c
return !cpu_feature_enabled(X86_FEATURE_HYPERVISOR);
```

그래서 길이 둘입니다.

- **`-cpu max,-hypervisor`로 그 표시를 숨깁니다.** 커널을 건드리지 않아도 되어 스크립트가 이 방법을 씁니다.
- **`CONFIG_CXL_REGION_INVALIDATION_TEST=y`로 커널을 빌드합니다.** 캐시를 비우지 못해도 넘어가게 하는 시험용 옵션입니다. Debian 커널에는 꺼져 있습니다. arm64 게스트에서는 이 길뿐입니다.

둘 다 **커널의 안전장치를 끄는 일**입니다. 가짜 카드로 드라이버를 시험할 때만 쓰고, 실제 데이터를 두는 서버에는 가져가지 않습니다.

## 처음 세울 때 걸리는 함정

QEMU가 시작하지 못하는 것은 오류 문구로 찾습니다. 위의 스크립트를 한 군데씩 바꿔 QEMU 11.2.0에서 얻은 문구입니다.

| 문구 | 원인 | 고치는 법 |
|---|---|---|
| `Only PCI/PCIe bridges can be plugged into pxb-cxl` | 디스크를 `if=virtio`로 줌 | `-device virtio-blk-pci,...,bus=pcie.0` |
| `CXL host bridges present, but cxl=off` | `-machine q35`에 `cxl=on`이 없음 | `q35,cxl=on` |
| `Bus 'pcie.0' not found` | `-machine pc`. 옛 PCI 보드라 PCIe 버스가 없음 | `q35,cxl=on` |
| `pxb-cxl devices cannot reside on a PCI bus` | 같은 상태에서 `bus=pci.0`으로 고침 | 버스 이름이 아니라 `-machine`을 고침 |
| `lsa property must be set for persistent devices` | `memdev=`를 씀 | `volatile-memdev=` |
| `Size of a CXL fixed memory window must be a multiple of 256MiB` | 주소 구간의 크기 | 256 MB의 배수. region이 다 들어가야 함 |

`memdev=`에 시키는 대로 `lsa`를 달면 시작은 됩니다. 하지만 영속 메모리 카드가 되어 `-t ram` region을 만들 수 없습니다. 오류가 시키는 것과 하려던 것이 다른 경우입니다.

게스트까지 뜬 뒤의 문제입니다.

| 보이는 것 | 원인 | 할 일 |
|---|---|---|
| commit에서 `No such device or address` | 위의 캐시 문제 | `dmesg`로 확인하고 `-cpu max,-hypervisor` |
| `create-region`이 ram을 만들 수 없다고 함 | 커널이 6.3 미만이거나 영속 메모리 카드 | `uname -r`, 스크립트의 `volatile-memdev` |
| `kernel policy will auto-online memory` | 커널이 스스로 올리는 설정. 대개 이미 올라가 있음 | `numactl --hardware`에 256 MB가 보이면 끝. 안 보이면 11-17 |

Apple Silicon Mac이라면 arm64 게스트가 더 빠를 것 같지만 이 용도로는 권하지 않습니다. TCG로는 `mem0`까지 갔지만 region commit이 같은 오류로 막히고, 숨길 hypervisor bit도 없습니다. macOS의 하드웨어 가상화인 HVF(`-accel hvf`)로는 150초를 기다려도 펌웨어 출력이 한 줄도 없었습니다. 같은 이미지를 CXL 없이 띄우면 16초 만에 로그인까지 갔습니다. arm64에서 어디까지 되는지는 [CXL Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에서 다룹니다.

## 커널 모듈을 고쳐 가며 쓰기

카드를 찾는 과정이나 레지스터 접근을 고쳤다면 이 가상 머신에서 돌리는 커널에 맞춰 모듈을 빌드하고 바꿔 올립니다. 빌드하고 버전을 맞추는 법은 [7-06](/blog/embedded/modern-recipes/part7-06-kernel-module)에 있습니다. 드라이버의 분기 하나를 고쳐 가며 볼 때는 카드를 흉내 내지 않는 편이 빠릅니다. 커널 소스의 `tools/testing/cxl/`에는 하드웨어를 건드리는 함수만 가짜로 바꾼 CXL 모듈과, 커널 안에 가짜 구성을 만드는 `cxl_test` 모듈이 있습니다. ndctl의 자동 시험이 이것을 씁니다.

> ⚠️ 이 모듈은 시스템의 CXL 모듈 대신 올라갑니다. 버려도 되는 가상 머신에서만 설치합니다. 되돌릴 때는 `overlay.qcow2`를 지우는 것이 가장 간단합니다.

그 가상 머신에서 돌고 있는 커널의 소스를 받아, 소스 디렉터리에서 실행합니다.

```bash
make M=tools/testing/cxl
sudo make M=tools/testing/cxl modules_install
sudo make modules_install

sudo modprobe cxl_test          # add the fake topology
sudo modprobe -r cxl_test       # remove it
```

ndctl v81의 README에 있는 절차입니다. README는 CXL 설정들을 모듈(`m`)로, `CONFIG_CXL_REGION_INVALIDATION_TEST`를 `y`로 두라고 합니다. 이 글에서는 실행하지 않았습니다.

| 고치는 것 | 쓸 것 |
|---|---|
| PCI에서 카드를 찾는 과정, 펌웨어 표, 레지스터 접근 | QEMU |
| region 만들기의 조건, 오류를 돌려받은 뒤의 처리 | `cxl_test` |

## 여기서 멈춰야 할 때

- **속도를 재지 않습니다.** 가짜 카드의 지연과 대역폭은 실제 CXL과 아무 관계가 없습니다.
- **링크 문제를 찾지 않습니다.** 전기 신호도, 링크를 맺는 과정도 없습니다.
- **캐시 일관성을 시험하지 않습니다.** 가속기인 Type 1과 Type 2 장치는 모델이 없습니다.
- **오류는 저절로 나지 않습니다.** QEMU의 제어 창구(QMP)로 직접 넣어야 합니다. 방법은 [CXL Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver#ras와-재시도-aer에서-cxlmem-재시작까지)에 있습니다.

여기서 통과한 것 가운데 실제 카드에서 다시 볼 것은 [CXL Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#qemu에서-통과한-것을-어디까지-믿을까)에 정리했습니다.

## 정리

- 디스크와 네트워크는 `bus=pcie.0`으로 자리를 정하고, 카드는 `volatile-memdev=`로 만듭니다.
- 확인은 `lspci`, `/sys/bus/cxl/devices/`, `cxl create-region`, `numactl --hardware` 순서입니다. 처음 비어 있는 곳이 고칠 곳입니다.
- `No such device or address`에 `Failed to synchronize CPU cache state`가 함께 나오면 카드가 아니라 가상 머신이라서 막힌 것입니다.

다음 편 [11-17](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver)은 이 가상 머신에서 이어집니다. 카드는 보이는데 메모리가 늘지 않을 때 어느 층에서 멈췄는지 스크립트로 찾고, 올린 메모리를 다시 뺄 수 있게 만듭니다.

## 실행한 환경

Apple M2 Pro의 macOS에서 QEMU 11.2.0(TCG)으로 확인했습니다. 글의 `cxlvm.sh`와 `seed.iso`에 확인 명령을 자동으로 실행하는 설정만 더해 Debian 13 x86_64(커널 6.12.122, `cxl` 81)를 부팅했고, 카드 확인부터 노드 1이 생기는 데까지 위의 순서대로 되었습니다. `-hypervisor`를 빼고 부팅한 실패도 다시 얻었습니다. 첫 부팅은 패키지를 받아 까는 시간까지 합쳐 1분 남짓 걸렸습니다. Linux 호스트와 KVM에서는 돌려 보지 않았습니다.

로그인이 안 되면 `seed.iso`가 스크립트와 같은 디렉터리에 있는지부터 봅니다. 이미 부팅한 `overlay.qcow2`가 있다면 지우고 다시 시작합니다.

## 참고 자료

- [QEMU 11.1.3 CXL 문서](https://gitlab.com/qemu-project/qemu/-/blob/v11.1.3/docs/system/devices/cxl.rst): 장치의 옵션과 `memdev`의 취급
- Linux v6.12 [`drivers/cxl/core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L243), [`arch/x86/mm/pat/set_memory.c`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/pat/set_memory.c#L353-L356), [`drivers/cxl/Kconfig`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/Kconfig#L131-L144): commit을 거절하는 조건과 시험용 옵션
- [cloud-init NoCloud](https://github.com/canonical/cloud-init/blob/25.3/doc/rtd/reference/datasources/nocloud.rst): `seed.iso`의 이름과 파일
- [ndctl v81 README](https://github.com/pmem/ndctl/blob/v81/README.md): `cxl_test`의 빌드와 설치

## 관련 항목

- [11-15: PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) — 카드가 PCIe 장치이면서 메모리인 까닭
- [CXL Ch 12: QEMU CXL 에뮬레이션](/blog/embedded/hardware/cxl/chapter12-qemu-emulation) — 스위치와 카드 두 대로 넓힌 구성과 단계별 진단
- [Bootloader Ch 35: UEFI에서 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init) — QEMU가 대신한 주소 구간을 실제 펌웨어가 만드는 법
- [Kernel Debugging Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug) — 이 가상 머신에서 드라이버 안을 들여다보는 법
