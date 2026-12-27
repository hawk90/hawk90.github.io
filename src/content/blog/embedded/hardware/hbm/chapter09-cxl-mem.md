---
title: "CXL.mem 분석 — HBM·GDDR·DDR 다음의 메모리 계층"
slug: "embedded/hardware/hbm/chapter09-cxl-mem"
date: 2026-06-15T09:01:00
description: "DDR 슬롯이 찬 서버에 CXL 메모리를 더하면 프로그램의 데이터가 어디에 놓이는지 QEMU에서 페이지 단위로 세고, 느린 메모리로 가는 비율로 SSD와 손익을 비교합니다."
series: "HBM·GDDR 심화"
seriesOrder: 9
tags: [cxl, memory-tiering, hbm, ddr, ndp]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL 카드를 꽂으면 용량은 늘지만, 무엇이 그쪽으로 가는지는 프로그램이 메모리를 처음 쓴 순서가 정합니다.** 이 글의 실험에서는 넘친 양이 비슷해도 자주 읽는 데이터가 넘쳤을 때 느린 읽기가 일곱 배로 늘었습니다. 그래도 넘친 데이터를 계속 읽는다면 SSD로 내려보낼 때보다 기다리는 시간이 훨씬 짧습니다.

## 어떤 문제를 푸는가

서버의 DDR 슬롯이 다 찼는데 메모리가 모자란다고 합시다. [Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)에서는 GPU의 HBM이 모자란 경우를 봤습니다. 이번에는 그 GPU가 꽂힌 서버의 호스트 메모리, 곧 CPU가 쓰는 DRAM이 모자란 경우입니다. 데이터베이스나 검색 색인이 여기에 놓입니다. 카드를 꽂아도 GPU의 HBM이 늘지는 않고, 늘어나는 것은 CPU가 쓰는 메모리입니다.

CXL(Compute Express Link) 메모리는 DIMM 슬롯이 아니라 PCIe 자리에 DRAM을 꽂는 방법입니다. 카드를 꽂으면 용량이 늘어나는 것은 분명합니다. 궁금한 것은 그다음입니다. 내 프로그램의 메모리는 어느 쪽에 놓일까요? 어떤 데이터를 카드에 두어야 손해가 없을까요?

이 글은 기록 600 MB와 색인 200 MB를 쓰는 작은 저장소 프로그램 하나를 끝까지 따라갑니다. 컴퓨터를 소프트웨어로 흉내 내는 QEMU로 DRAM 1 GB와 CXL 메모리 1 GB인 서버를 만들고, 프로그램의 페이지가 어느 메모리에 놓였는지 커널에 물어 셉니다. 페이지는 운영체제가 메모리를 나눠 주는 4 KB 단위입니다. 에뮬레이션에서는 CXL 메모리도 DRAM과 속도가 같으므로 시간은 재지 않습니다. 센 개수에 실제 서버에서 잰 논문의 지연 시간을 곱해 손익을 냅니다.

용량의 MB와 GB는 1024 단위이고, 대역폭의 GB/s는 자료의 표기대로 십진 단위(10⁹ byte)입니다.

## 카드의 메모리를 CPU가 읽는 길

[Linux 커널 문서](https://github.com/torvalds/linux/blob/v6.17/Documentation/driver-api/cxl/devices/device-types.rst)는 CXL의 프로토콜을 셋으로 소개합니다. CXL.io는 장치를 찾고 설정하는 데, CXL.cache는 장치가 호스트 메모리를 캐시하는 데 씁니다. 이 글의 주인공인 CXL.mem은 CPU가 장치의 메모리에 접근하고 그 내용을 캐시하는 길입니다. 메모리 확장 카드는 이 가운데 CXL.io와 CXL.mem을 쓰는 Type 3 장치이고, 다른 유형은 [Ch 11](/blog/embedded/hardware/hbm/chapter11-cxl-device-types)에서 비교합니다.

![CPU에서 갈라지는 세 경로. DDR5 DIMM은 load/store로 111 ns와 246 GB/s, CXL 카드는 PCIe 선 위의 load/store로 214 ns와 24 GB/s, SSD의 swap 공간은 페이지 폴트를 거쳐 4 KB를 복사하며 약 80,000 ns](/images/blog/hardware/hbm/diagrams/ch09-paths.svg)

위의 두 실선은 같은 명령입니다. CPU가 어떤 주소를 읽었는데 캐시에 없으면 요청이 나가고, 주소에 따라 DIMM이나 카드로 갈립니다. 그 주소 범위를 정해 둔 회로가 HDM(Host-managed Device Memory) decoder입니다. 이 회로는 부팅할 때 BIOS가 설정하기도 하고, 부팅 뒤 드라이버가 설정하기도 합니다. 한 번 설정하면 그 뒤의 읽기와 쓰기에는 소프트웨어가 끼어들지 않습니다. 돌아오는 양도 DIMM과 같은 캐시 라인 64 byte입니다.

점선은 다릅니다. SSD로 내려간 데이터는 주소로 읽을 수 없습니다. CPU가 그 주소를 건드리면 페이지 폴트가 나고, 커널이 SSD에서 4 KB를 DRAM으로 복사한 뒤 프로그램을 다시 돌립니다. 책상 위의 책과 옆방 책장의 책은 둘 다 직접 펼쳐 볼 수 있지만, 창고의 책은 신청해서 받아야 하는 것과 비슷합니다.

그림의 숫자는 이 글이 끝까지 쓰는 값입니다. DDR5와 CXL의 값은 [Melody 논문(ASPLOS 2025)](https://doi.org/10.1145/3676641.3715987)의 Table 1에서 5세대 Xeon 서버와 CXL-A라는 카드(PCIe x8)를 골랐습니다. SSD는 Micron 7450의 전형적인 읽기 지연 시간 80 µs입니다. 제조사 사양을 옮겨 실은 [StorageReview 기사](https://www.storagereview.com/news/micron-7450-ssd-announced)에서 가져왔습니다.

카드의 지연 시간은 DDR5의 약 1.9배이고, SSD는 700배가 넘습니다. CXL 메모리는 이렇게 DDR과 SSD 사이에 새로 생긴 한 층입니다. GPU 패키지 안의 HBM은 CPU가 쓰는 이 층들과 따로 있습니다. 대역폭은 카드가 DDR5의 10분의 1입니다. GT/s는 레인 하나가 1초에 보내는 10억 단위 전송 횟수이고 한 번에 1 bit를 보냅니다. x8 링크가 한 방향으로 나르는 원시값이 `32 GT/s × 8 ÷ 8 = 32 GB/s`이므로, 24 GB/s는 그 75%입니다. 같은 카드도 읽기와 쓰기를 섞으면 양방향을 더해 32 GB/s까지 나왔다고 논문은 적습니다.

카드마다 차이가 커서 같은 논문의 다른 카드는 239 ns, 271 ns(CXL-B), 394 ns(CXL-C)였고, CXL-C는 FPGA로 만든 카드입니다. 이 이름은 논문이 붙인 것이라, Ch 10에서 인용하는 논문의 CXL-A, B, C와는 이름만 같고 다른 장치입니다. 이 시간이 어디서 생기는지는 [Ch 10](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol)이, 장치별 측정값은 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)이 다룹니다.

## 카드를 꽂으면 노드가 하나 생깁니다

꽂은 카드가 곧바로 메모리가 되지는 않습니다. 실험 서버에서 단계를 밟아 봅니다. 준비 과정과 프로그램 `place.c`는 아래에 접어 두었습니다.

<details>
<summary>실험 서버를 만드는 방법</summary>

호스트에는 QEMU와 Python이 필요합니다. QEMU 11.2.0(Apple Silicon Mac)에서 돌렸습니다. 빈 폴더에 아래 `guest.sh`와 `place.c`를 두고, Debian 13 이미지를 받아 해시를 확인합니다.

```bash
B=https://cloud.debian.org/images/cloud/trixie/20261217-2695
I=debian-13-nocloud-amd64-20261217-2695.qcow2
curl -LO $B/$I
curl -LO $B/SHA512SUMS
grep " $I\$" SHA512SUMS | shasum -a 512 -c
qemu-img create -f qcow2 -b $I -F qcow2 lab.qcow2 6G
```

```bash title="guest.sh"
#!/bin/sh
# One x86 server: 1 GB of ordinary DRAM and a 1 GB CXL memory card.
exec qemu-system-x86_64 -M q35,cxl=on -accel tcg -cpu max,-hypervisor -smp 2 \
  -m 1G,maxmem=8G,slots=8 -nographic \
  -drive file=lab.qcow2,if=none,id=disk0,format=qcow2 \
  -device virtio-blk-pci,drive=disk0,bus=pcie.0 \
  -netdev user,id=net0 -device virtio-net-pci,netdev=net0,bus=pcie.0 \
  -object memory-backend-ram,id=vmem0,share=on,size=1G \
  -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
  -device cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2 \
  -device cxl-type3,bus=rp0,volatile-memdev=vmem0,id=cxl-mem0,sn=0x10 \
  -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G
```

`-hypervisor`는 게스트에게 가상 머신이라는 표시를 숨깁니다. 이 표시가 있으면 v6.12 커널이 CPU 캐시를 비울 수 없다고 보고 뒤의 region 생성을 거부합니다. 에뮬레이션 실험에만 쓰는 우회이므로 실제 가상 머신의 설정으로 옮기지 않습니다. 자세한 이유는 [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

창을 둘 열어 하나에서는 파일을 게스트에 건넬 웹 서버를, 다른 하나에서는 게스트를 띄웁니다.

```bash
python3 -m http.server 8000 --bind 127.0.0.1   # window 1
sh guest.sh                                    # window 2
```

첫 부팅은 몇 분 걸립니다. 화면이 멈추면 Enter를 누르고, 시간대는 Enter로 넘기고, root 비밀번호를 정합니다. `root`로 로그인해 필요한 패키지를 설치하고 프로그램을 컴파일합니다. 게스트에서 `10.0.2.2`는 호스트입니다.

```bash
apt-get update
apt-get install -y numactl cxl daxctl gcc libc6-dev
curl -O http://10.0.2.2:8000/place.c
gcc -O2 -Wall -Wextra -o place place.c
```

처음부터 다시 하려면 게스트를 `poweroff`로 끄고 `guest.sh`를 다시 실행합니다. `reboot`로 다시 띄우면 이전 decoder 설정이 장치에 남아 `mem0`가 `disabled` 상태가 됩니다.

</details>

<details>
<summary>place.c: 페이지가 놓인 노드를 세는 저장소 프로그램</summary>

```c title="place.c"
/* place.c - a store that loads records, builds an index, then looks things up.
 * It asks the kernel which NUMA node holds each page and counts reads per node. */
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

enum { PAGE = 4096, PER_MB = 256, PREFERRED = 1 };      /* PREFERRED: MPOL_PREFERRED */
struct area { const char *name; size_t mb, read_mb; unsigned char *mem; int *node; };

static void die(const char *what) { perror(what); exit(1); }

static void reserve(struct area *a, int node)
{
    size_t bytes = a->mb << 20;
    a->mem = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    a->node = calloc(a->mb * PER_MB, sizeof(int));
    if (a->mem == MAP_FAILED || !a->node) die("reserve");
    if (node >= 0) {                                    /* a policy for this area only */
        unsigned long mask = 1ul << node;
        if (syscall(SYS_mbind, a->mem, bytes, PREFERRED, &mask, 64ul, 0u)) die("mbind");
    }
}

/* move_pages() without target nodes moves nothing. It reports each page's node. */
static void where(struct area *a)
{
    size_t pages = a->mb * PER_MB, count[3] = {0};      /* node 0, node 1, not in RAM */
    void *addr[1024];
    for (size_t i = 0; i < pages; i += 1024) {
        size_t n = pages - i < 1024 ? pages - i : 1024;
        for (size_t j = 0; j < n; j++) addr[j] = a->mem + (i + j) * PAGE;
        if (syscall(SYS_move_pages, 0, n, addr, NULL, a->node + i, 0)) die("move_pages");
    }
    for (size_t i = 0; i < pages; i++) count[a->node[i] < 0 ? 2 : a->node[i] > 0]++;
    printf("%-8s node0 %5.1f MB  node1 %5.1f MB  not in RAM %5.1f MB\n", a->name,
           1.0 * count[0] / PER_MB, 1.0 * count[1] / PER_MB, 1.0 * count[2] / PER_MB);
}

static uint64_t rnd(void)                               /* xorshift, same order every run */
{
    static uint64_t x = 88172645463325252u;
    x ^= x << 13; x ^= x >> 7; x ^= x << 17;
    return x;
}

static long faults(void)
{
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return u.ru_majflt;
}

static void look_up(struct area *records, struct area *index, int seconds)
{
    long far = 0, reads = 0, before = faults();
    time_t end = time(NULL) + seconds;
    do {                                                /* one lookup: 3 index reads, 1 record */
        for (int i = 0; i < 1000000; i++, reads++) {
            struct area *a = i % 4 < 3 ? index : records;
            size_t p = rnd() % (a->read_mb * PER_MB);
            (void)*(volatile unsigned char *)(a->mem + p * PAGE);
            far += a->node[p] > 0;
        }
    } while (time(NULL) < end);
    printf("%ldM reads: %.1f%% to node1, %ld major faults\n", reads / 1000000,
           100.0 * far / reads, faults() - before);
}

int main(int argc, char **argv)
{
    struct area records = {.name = "records", .mb = 600}, index = {.name = "index", .mb = 200};
    int index_first = 0, record_node = -1, rounds = 0, before = 0;
    for (int o; (o = getopt(argc, argv, "r:i:w:fn:t:b")) != -1;) {
        if (o == 'r') records.mb = strtoul(optarg, NULL, 10);
        else if (o == 'i') index.mb = strtoul(optarg, NULL, 10);
        else if (o == 'w') records.read_mb = strtoul(optarg, NULL, 10); /* read only these MB */
        else if (o == 'f') index_first = 1;             /* write the index first */
        else if (o == 'n') record_node = atoi(optarg);  /* records prefer this node */
        else if (o == 't') rounds = atoi(optarg);       /* keep reading, 10 s per round */
        else if (o == 'b') before = 1;                  /* also look before writing */
        else return 2;
    }
    if (!records.mb || !index.mb || records.read_mb > records.mb) return 2;
    if (!records.read_mb) records.read_mb = records.mb;
    index.read_mb = index.mb;
    setvbuf(stdout, NULL, _IOLBF, 0);
    reserve(&records, record_node);
    reserve(&index, -1);
    if (before) {
        puts("-- reserved, nothing written yet");
        where(&records); where(&index);
        puts("-- written");
    }
    struct area *first = index_first ? &index : &records;
    struct area *second = index_first ? &records : &index;
    memset(first->mem, 1, first->mb << 20);
    memset(second->mem, 1, second->mb << 20);
    where(&records); where(&index);
    look_up(&records, &index, 0);
    for (int r = 1; r <= rounds; r++) {                 /* far share: nodes at round start */
        printf("-- round %d\n", r);
        look_up(&records, &index, 10);
        where(&records); where(&index);
    }
    return 0;
}
```

`mmap()`은 `malloc()`이 큰 블록을 얻을 때 쓰는 호출입니다. `move_pages()`에 옮길 노드를 주지 않으면 페이지를 옮기지 않고 지금 있는 노드만 알려 줍니다.

이 프로그램은 페이지가 놓인 자리만 셉니다. 페이지마다 첫 64 byte만 읽어 큰 서버에서는 전부 CPU 캐시에 들어가므로, 실제 서버에서 시간을 재는 데는 쓸 수 없습니다.

</details>

카드의 메모리에 주소를 주기 전에, 지금 서버의 메모리를 보고 프로그램을 돌립니다.

```text
# numactl --hardware
available: 1 nodes (0)
node 0 cpus: 0 1
node 0 size: 900 MB
...
# ./place
Killed
```

NUMA(Non-Uniform Memory Access) 노드는 CPU에서 거리가 같은 메모리를 묶은 단위입니다. 지금은 노드가 하나뿐이고, 800 MB를 채우려던 프로그램은 메모리가 모자라 커널이 종료시킵니다. 카드는 이미 꽂혀 있습니다. 그 메모리를 쓰려면 주소를 정해 줘야 합니다.

이 실험의 가상 서버는 BIOS가 decoder를 설정하지 않아 손으로 합니다. 실제 서버에서는 BIOS가 부팅 때 설정을 끝내 [노드가 이미 보일 수 있습니다](https://github.com/torvalds/linux/blob/v6.17/Documentation/driver-api/cxl/linux/cxl-driver.rst). 먼저 `numactl --hardware`와 `cxl list -R`로 확인하고, 이미 있으면 `create-region`을 실행하지 않습니다. 만든 뒤에는 몇 초 기다렸다가 확인합니다.

```text
# cxl create-region -m -d decoder0.0 -t ram mem0
...
cxl region: cmd_create_region: created 1 region
# daxctl list -u
{
  "chardev":"dax0.0",
  "size":"1024.00 MiB (1073.74 MB)",
  "target_node":1,
  "align":2097152,
  "mode":"system-ram",
  "online_memblocks":8,
  "total_memblocks":8,
  "movable":false
}
# numactl --hardware
available: 2 nodes (0-1)
node 0 cpus: 0 1
node 0 size: 900 MB
node 0 free: 717 MB
node 1 cpus:
node 1 size: 1024 MB
node 1 free: 1024 MB
...
```

`cxl create-region`은 decoder에 주소 범위를 넣어 region을 만듭니다. 커널은 region을 DAX(Direct Access) 장치로 내놓고, 이 게스트에서는 그 장치가 바로 일반 메모리(`system-ram`)가 됐습니다. 노드 1에는 CPU가 없고 메모리만 1,024 MB 있습니다. 이제 프로그램을 고치지 않아도 `malloc()`이 이 메모리를 쓸 수 있습니다.

`daxctl`의 `mode`에는 `devdax`도 있습니다. 이때는 노드에 메모리가 생기지 않고, 프로그램이 `/dev/dax0.0`을 `mmap()`으로 직접 열어 씁니다. 배치를 프로그램이 모두 책임지는 방식이라 이 글은 `system-ram`으로 진행합니다.

<details>
<summary>Arm 게스트에서는 이 단계가 실패합니다</summary>

같은 장치를 Debian 13 arm64 게스트(커널 6.12.116, 카드 256 MB)에 꽂으면 `cxl list -M -P -D`에 `mem0`, `port1`, root decoder `decoder0.0`이 나오는데, region은 만들어지지 않습니다.

```text
# cxl create-region -d decoder0.0 -m mem0 -t ram
cxl region: create_region: region0: failed to commit decode: No such device or address
cxl region: cmd_create_region: created 0 regions
```

커널은 새 주소 범위를 쓰기 전에 CPU 캐시에서 그 범위의 옛 내용을 비우려 합니다. v6.12의 [`region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L243)는 그 기능이 없으면 `-ENXIO`를 돌려주는데, 이 버전에서 기능을 제공하는 것은 [x86](https://github.com/torvalds/linux/blob/v6.12/arch/x86/Kconfig#L76)뿐입니다. 이때 `numactl --hardware`에는 노드 1이 0 MB로 나타납니다. 노드 번호가 보인다고 메모리가 붙은 것은 아니므로 크기까지 봐야 합니다.

</details>

## 먼저 쓴 데이터가 DDR을 차지합니다

이제 프로그램을 다시 돌립니다. 이 프로그램은 기록 600 MB를 메모리에 올린 다음 색인 200 MB를 만듭니다. 그러고는 조회를 흉내 내어 무작위 페이지를 100만 번 읽습니다. 조회 한 번은 색인을 세 번, 기록을 한 번 읽으므로 읽기의 75%가 색인으로 갑니다. `-b`는 쓰기 전의 상태도 보여 주고, `drop`은 앞 실행이 남긴 파일 캐시를 비웁니다.

```text
# drop() { sync; echo 3 > /proc/sys/vm/drop_caches; }
# drop; ./place -b
-- reserved, nothing written yet
records  node0   0.0 MB  node1   0.0 MB  not in RAM 600.0 MB
index    node0   0.0 MB  node1   0.0 MB  not in RAM 200.0 MB
-- written
records  node0 600.0 MB  node1   0.0 MB  not in RAM   0.0 MB
index    node0 116.3 MB  node1  83.7 MB  not in RAM   0.0 MB
1M reads: 31.4% to node1, 0 major faults
```

첫 두 줄은 메모리를 잡기만 하고 쓰지 않은 상태입니다. 어느 노드에도 없습니다. 커널은 프로그램이 페이지를 처음 쓰는 순간에 메모리를 줍니다. 그러니 자리를 정하는 것은 `malloc()`을 부른 순서가 아니라 처음 쓴 순서입니다.

커널은 CPU와 같은 노드부터 채웁니다. 노드 0의 남은 양이 기준선(watermark) 아래로 내려가면 v6.12의 [페이지 할당 코드](https://github.com/torvalds/linux/blob/v6.12/mm/page_alloc.c#L3426-L3450)는 다음 노드로 넘어갑니다. 기록을 먼저 썼으므로 기록이 노드 0에 다 들어갔고, 나중에 만든 색인의 40%가 CXL로 갔습니다. 하필 가장 자주 읽는 데이터입니다. 전체 용량의 `84 ÷ 800 ≈ 10%`만 넘쳤는데 읽기는 31%가 느린 쪽으로 갑니다.

데이터를 쓰는 순서만 바꿔 봅니다. `-f`는 색인을 먼저 만들고, `-n 1`은 원래 순서대로 하되 기록에만 노드 1을 선호한다는 정책을 겁니다.

```text
# drop; ./place -f
records  node0 500.0 MB  node1 100.0 MB  not in RAM   0.0 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 4.2% to node1, 0 major faults
# drop; ./place -n 1
records  node0   0.0 MB  node1 600.0 MB  not in RAM   0.0 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 25.0% to node1, 0 major faults
```

![세 가지 배치의 막대그림. 기본값은 색인 84 MB가 CXL로 가서 읽기의 31%, 색인을 먼저 쓰면 기록 100 MB가 CXL로 가서 4%, 기록만 노드 1을 선호하게 하면 기록 600 MB가 모두 CXL로 가서 25%](/images/blog/hardware/hbm/diagrams/ch09-placement.svg)

둘째는 첫째보다 CXL에 놓인 양이 오히려 조금 많습니다. 그런데 느린 읽기는 31%에서 4%로, 7분의 1이 됐습니다. 달라진 것은 무엇이 넘쳤느냐뿐입니다. 셋째는 CXL을 일곱 배쯤 쓰면서도 기본값보다 느린 읽기가 적습니다. 남은 DDR 500 MB를 다른 데이터에 쓸 수 있다는 이점도 있습니다.

노드 0에 남은 양이 조금씩 다르므로 비율은 실행마다 달라집니다. 여러 번 다시 돌렸을 때 기본값은 24~44%, 색인을 먼저 쓴 배치는 4~5%였습니다. 기본값은 운이 좋으면 셋째 배치의 25%와 비슷해지기도 하지만, 색인을 먼저 쓴 배치가 가장 낮은 것은 늘 같았습니다.

그래서 물어야 할 것은 CXL에 몇 MB를 두느냐가 아니라 읽기의 몇 %가 그쪽으로 가느냐입니다. 이 비율을 이 글에서는 먼 읽기 비율이라고 부릅니다. 자기 프로그램에서는 데이터 구조마다 크기와 접근 횟수의 비중을 적고, 크기에 비해 접근이 적은 것부터 CXL로 보냅니다. 여기서는 기록이 용량의 75%이면서 읽기의 25%라 먼저 보낼 후보입니다. 기준은 이름이 아니라 1 MB당 읽기 횟수입니다. 용량의 25%인 색인이 읽기의 25%보다 적게 쓰인다면 색인을 먼저 쓴 배치가 오히려 나쁩니다.

보내는 방법은 셋입니다. 순서를 바꿀 수 있으면 자주 읽는 것을 먼저 씁니다. 코드를 고칠 수 있으면 `mbind()`로 데이터마다 노드를 정합니다. `place.c`의 `-n`이 이 방법입니다. 프로그램을 고칠 수 없으면 `numactl`로 프로세스 전체에 정책을 걸 수 있지만, 색인과 기록을 구분하지는 못합니다.

## 계속 읽는 데이터라면 SSD보다 덜 기다립니다

CXL이 없다면 넘친 데이터는 swap으로 갑니다. swap은 DRAM에 자리가 없을 때 커널이 페이지를 내려 두는 SSD의 공간이고, 앞의 그림에서 점선이 가리키던 곳입니다. 같은 프로그램을 노드 0에만 묶고(`--membind=0`) swap 파일을 켜서, 카드가 없는 서버를 흉내 냅니다. `-t 2`는 읽기를 10초 넘게 두 번 더 반복합니다.

> ⚠️ `drop_caches`, `swapoff`와 뒤에 나오는 sysctl은 실험 게스트에서만 실행합니다. 운영 서버에서 `swapoff`는 swap의 내용을 모두 메모리로 되돌리므로, 자리가 모자라면 프로그램이 종료될 수 있습니다.

```text
# fallocate -l 512M /swapfile && chmod 600 /swapfile
# mkswap -q /swapfile && swapon /swapfile
# drop; numactl --membind=0 ./place -t 2
records  node0 524.6 MB  node1   0.0 MB  not in RAM  75.4 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 0.0% to node1, 31386 major faults
-- round 1
1M reads: 0.0% to node1, 19276 major faults
records  node0 556.1 MB  node1   0.0 MB  not in RAM  43.9 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
-- round 2
1M reads: 0.0% to node1, 19852 major faults
records  node0 529.7 MB  node1   0.0 MB  not in RAM  70.3 MB
index    node0 199.9 MB  node1   0.0 MB  not in RAM   0.1 MB
```

`major faults`는 디스크에서 페이지를 가져온 횟수입니다. 마지막 구간에서 색인은 거의 다 DRAM에 있고, 100만 번 읽는 동안 약 2만 번 폴트가 났습니다. 읽기의 2%입니다. 다른 부팅에서는 4~8%였고, 그때는 색인도 6~22 MB가 SSD에 있었습니다. 커널은 덜 읽는 기록을 주로 내보내지만 완벽하지는 않습니다. 가장 잘 나온 2%만 보면 색인을 먼저 쓴 CXL 배치의 4%보다도 낮습니다. 문제는 한 번에 기다리는 시간입니다.

다음 스크립트는 100만 번 읽기에 더해지는 시간을 구합니다. 모든 읽기가 CPU 캐시에 없고 한 번에 하나씩 일어난다고 봤습니다. SSD에는 장치의 지연 시간만 넣고 커널이 폴트를 처리하는 시간은 뺐으므로 SSD에 유리한 계산입니다. 쓰기와 카드 값은 넣지 않았으므로, 쓰기가 많은 프로그램은 따로 재야 합니다. 여러 읽기를 동시에 내는 프로그램은 CXL의 손해가 이 값보다 작고, 대역폭이 차면 더 큽니다.

```python title="cost.py"
# cost.py - what do the pages that do not fit in DRAM cost?
DRAM_NS, SSD_NS = 111, 80_000                   # Melody Table 1, Micron 7450
CARDS = {"CXL-A": 214, "CXL-B": 271, "CXL-C": 394}      # ns, same table

def extra_ms(share, slow_ns, reads=1_000_000):
    """Time added to a million reads when this share leaves local DRAM."""
    return reads * share * slow_ns / 1e6

def even_reads(card_ns, ssd_ns):
    """Reads one swapped-in page must serve before the SSD costs less."""
    return ssd_ns / (card_ns - DRAM_NS)

def striped(near, dram, card):
    """GB/s when every thread reads `near` DRAM pages for each CXL page."""
    return min(dram * (near + 1) / near, card * (near + 1))

if __name__ == "__main__":
    base = 1_000_000 * DRAM_NS / 1e6
    print(f"a million reads from DRAM only: {base:.0f} ms")
    print(f"{'share':>6}" + "".join(f"{name:>8}" for name in CARDS) + f"{'SSD':>8}")
    for share in (0.01, 0.02, 0.04, 0.10, 0.31):
        cells = [extra_ms(share, ns - DRAM_NS) for ns in CARDS.values()]
        print(f"{share:6.0%}" + "".join(f"{'+%.0f' % ms:>8}" for ms in cells)
              + f"{'+%.0f' % extra_ms(share, SSD_NS):>8}")

    print("\nreads per swapped-in page where SSD and CXL cost the same")
    for name, ns in CARDS.items():
        print(name + "".join(f"   SSD {us:3} us {even_reads(ns, us * 1000):5.0f}"
                             for us in (20, 80, 470)))

    print("\nGB/s by DRAM:CXL page ratio, DRAM 208.5, card 24.5")
    print("   ".join(f"{near}:1 {striped(near, 208.5, 24.5):5.1f}" for near in (1, 3, 9, 20)))
```

```text
a million reads from DRAM only: 111 ms
 share   CXL-A   CXL-B   CXL-C     SSD
    1%      +1      +2      +3    +800
    2%      +2      +3      +6   +1600
    4%      +4      +6     +11   +3200
   10%     +10     +16     +28   +8000
   31%     +32     +50     +88  +24800

reads per swapped-in page where SSD and CXL cost the same
CXL-A   SSD  20 us   194   SSD  80 us   777   SSD 470 us  4563
CXL-B   SSD  20 us   125   SSD  80 us   500   SSD 470 us  2938
CXL-C   SSD  20 us    71   SSD  80 us   283   SSD 470 us  1661

GB/s by DRAM:CXL page ratio, DRAM 208.5, card 24.5
1:1  49.0   3:1  98.0   9:1 231.7   20:1 218.9
```

첫 표의 단위는 ms입니다. DRAM만 쓰면 111 ms인 일이, 읽기의 4%가 CXL-A로 가면 4 ms 늘고, 가장 잘 나온 2%만 SSD로 가도 1,600 ms 늘어납니다. 배치가 나쁜 31%라도 CXL-A는 32 ms입니다. 이 논문에서 가장 느린 CXL-C를 넣어도 88 ms라, 먼 읽기 비율 1%짜리 SSD의 800 ms보다 작습니다. 넘친 데이터를 계속 읽는 프로그램이라면 카드의 등급이나 배치보다 SSD를 피하는 것이 먼저입니다.

반대로 SSD가 이기는 조건도 있습니다. SSD에서 가져온 페이지는 DRAM에 머무는 동안 빠르게 읽힙니다. 둘째 표는 가져온 페이지 하나를 몇 번 읽어야 본전인지를 보여 줍니다. CXL-A와 80 µs SSD라면 777번입니다. 여기서 한 번은 CPU 캐시에 없어 메모리까지 간 읽기 하나입니다. 페이지 하나는 64 byte짜리 64줄이라 처음부터 끝까지 훑어도 64번이고, 몰아서 다시 읽으면 대부분 캐시에서 끝납니다. 그러니 실제로 이 횟수를 채우는 데이터는 드뭅니다. 커널이 자주 읽는 페이지를 DDR로 올려 주면 CXL 쪽도 같은 이득을 봅니다.

SSD가 바빠져 지연 시간이 470 µs로 늘면 기준은 4,563번으로 올라갑니다. Meta가 [자사 서버의 SSD를 잰 논문](https://www.cs.cmu.edu/~dskarlat/publications/tmo_asplos22.pdf)(Figure 5)에서 읽기의 99번째 백분위수는 470 µs에서 9.3 ms 사이였고, 470 µs는 그 가운데 가장 빠른 장치의 값입니다.

아예 읽지 않는 데이터에는 카드가 필요 없습니다. 기록 가운데 100 MB만 읽게 하면 다음과 같습니다.

```text
# drop; numactl --membind=0 ./place -w 100 -t 1
records  node0 560.1 MB  node1   0.0 MB  not in RAM  39.9 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 0.0% to node1, 2623 major faults
-- round 1
7M reads: 0.0% to node1, 0 major faults
records  node0 530.4 MB  node1   0.0 MB  not in RAM  69.6 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
# swapoff /swapfile && rm /swapfile
```

처음 한 번 자리를 바꾼 뒤로는 폴트가 0입니다. 용량이 모자라 보여도 넘치는 부분을 아무도 읽지 않는다면 SSD로 충분합니다.

### 프로그램 전체의 느려짐

위의 ms는 메모리를 기다리는 시간만 셉니다. 프로그램에는 계산하는 시간도 있습니다. DDR에서 돌 때 메모리를 기다리며 멈춘 시간의 비율을 `s`, 먼 읽기 비율을 `f`라 하면 전체 시간은 대략 `1 + s × f × (214 ÷ 111 − 1)`배입니다. `s`가 30%일 때 기본 배치(`f` = 31%)는 1.09배, 색인을 먼저 쓴 배치(`f` = 4%)는 1.01배입니다. `s`를 재는 방법과 이 식의 한계는 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에 있습니다.

## 대역폭도 상한이 있습니다

지연 시간만 보면 놓치는 것이 있습니다. 카드의 대역폭입니다. 프로그램이 초당 40 GB를 읽고 먼 읽기 비율이 31%면 카드에는 12 GB/s가 걸려 24 GB/s 안에 듭니다. 비율이 60%를 넘으면 카드가 한계에 닿고, 그때부터는 앞의 계산보다 훨씬 느려집니다. 한계에 닿기 전에도 느려집니다. Melody 논문의 CXL 카드들은 대역폭의 50~86%를 쓸 때 이미 평균 60 ns 이상 늘었습니다(3.2절). 12 GB/s는 24 GB/s의 절반이므로 여유가 많은 편이 아닙니다. `읽는 양 × 먼 읽기 비율`이 카드의 대역폭보다 넉넉히 작아야 합니다.

거꾸로 DDR의 대역폭이 모자란 프로그램은 CXL의 대역폭을 보탤 수 있습니다. 페이지를 두 노드에 번갈아 놓는 interleave입니다. 기본 비율은 1 대 1이고, v6.9부터는 노드마다 가중치를 줄 수 있습니다. DDR의 대역폭이 남는 프로그램에는 쓰지 않습니다. 얻는 것 없이 읽기의 일부가 느려집니다.

```text
# drop; numactl --weighted-interleave=0,1 ./place -r 300 -i 100
records  node0 150.0 MB  node1 150.0 MB  not in RAM   0.0 MB
index    node0  50.0 MB  node1  50.0 MB  not in RAM   0.0 MB
1M reads: 49.9% to node1, 0 major faults
# echo 9 > /sys/kernel/mm/mempolicy/weighted_interleave/node0
# drop; numactl --weighted-interleave=0,1 ./place -r 300 -i 100
records  node0 270.0 MB  node1  30.0 MB  not in RAM   0.0 MB
index    node0  90.0 MB  node1  10.0 MB  not in RAM   0.0 MB
1M reads: 10.0% to node1, 0 major faults
```

페이지는 가중치대로 정확히 나뉩니다. v6.16부터는 펌웨어가 대역폭을 알려 주면 커널이 가중치를 스스로 계산하는 auto 모드도 있으므로, 실제 서버에서는 `node0`, `node1` 파일의 현재 값을 먼저 읽고 실험이 끝나면 되돌립니다.

어떤 비율이 좋은지는 두 메모리의 대역폭이 정합니다. 두 노드를 동시에 읽어 함께 끝나야 하므로, 느린 쪽이 자기 몫을 끝내는 시간이 전체를 정합니다. `cost.py`의 마지막 줄이 그 계산입니다. DDR이 208.5 GB/s, 카드가 24.5 GB/s인 서버에서 1 대 1은 49 GB/s에 묶이고 9 대 1은 232 GB/s가 나옵니다. 이 입력은 [가중 interleave 패치의 소개 글](https://github.com/torvalds/linux/commit/dce41f5ae2539d1c20ae8de4e039630aec3c3f3c)에 실린 STREAM Triad 측정에서 왔고, 같은 글의 실제 결과는 1 대 1이 48.7, 9 대 1이 217.7 GB/s였습니다.

가중치 없이 섞으면 DDR만 쓸 때의 4분의 1로 떨어집니다. 9 대 1로 섞은 결과도 작업마다 달랐습니다. 카드 한 장에서 STREAM은 항목에 따라 6% 느려지기도 하고 4% 빨라지기도 했고, XSBench라는 계산 프로그램은 19% 빨라졌습니다. 카드를 여러 장 꽂은 서버는 읽기와 쓰기가 2 대 1일 때 298.8에서 412.5 GB/s로 38% 늘었습니다. 대역폭 때문에 산다면 자기 작업으로 먼저 재 봐야 합니다.

HBM의 자리를 대신하기에는 작습니다. PCIe 5.0 x16의 원시값 64 GB/s는 HBM3 스택 하나([Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations))의 819 GB/s에 견주면 8%입니다.

## 붙인 뒤에 배치가 달라지는 두 경우

### 파일 캐시가 DDR을 먼저 채웁니다

DDR에 넉넉히 들어가는 프로그램이라면 카드를 꽂아도 달라질 것이 없어 보입니다. 기록 200 MB와 색인 100 MB로 줄여 확인합니다. 두 번째 실행 전에는 600 MB짜리 로그 파일을 한 번 읽습니다.

```text
# dd if=/dev/zero of=big.log bs=1M count=600 status=none
# drop; ./place -r 200 -i 100
records  node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
index    node0 100.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 0.0% to node1, 0 major faults
# cat big.log > /dev/null; ./place -r 200 -i 100
records  node0 120.5 MB  node1  79.5 MB  not in RAM   0.0 MB
index    node0   0.0 MB  node1 100.0 MB  not in RAM   0.0 MB
1M reads: 84.9% to node1, 0 major faults
# drop; cat big.log > /dev/null
# systemd-run -q --pipe -p AllowedMemoryNodes=0 --working-directory=/root \
    ./place -r 200 -i 100
records  node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
index    node0 100.0 MB  node1   0.0 MB  not in RAM   0.0 MB
1M reads: 0.0% to node1, 0 major faults
# rm big.log; drop
```

파일을 읽었을 뿐인데 프로그램의 데이터 대부분이 CXL로 갔습니다. 먼 읽기 비율은 실행마다 27%에서 90%까지 달랐지만, 파일을 읽지 않았을 때의 0%로 끝난 적은 없습니다. 읽은 파일의 내용이 캐시로 노드 0에 남아 있고, 커널은 그 캐시를 비우기보다 비어 있는 노드 1을 먼저 쓰기 때문입니다. 카드가 없던 서버에서는 캐시를 비우고 DDR을 내줬을 것입니다. 용량이 남는 서버에 카드를 꽂으면 오히려 느려질 수 있는 이유입니다.

시작할 때 다른 프로그램이 DDR을 쓰고 있어도 같은 일이 생깁니다. 그 프로그램이 끝나 DDR이 비어도 이미 놓인 페이지는 저절로 돌아오지 않습니다. `numactl --preferred=0`은 이것을 막지 못했고, `--membind=0`이나 다음의 노드 제한은 막았습니다.

마지막 실행은 systemd의 `AllowedMemoryNodes=0`으로 이 프로그램이 쓸 수 있는 노드를 0으로 제한했습니다. 그러자 커널이 캐시를 비우고 DDR을 줬습니다. 지연 시간에 민감한 서비스에는 이 제한을 걸어 둘 만합니다. 대신 넘칠 곳이 없으므로 DDR보다 커지면 swap으로 가거나 종료됩니다. 소켓이 둘인 서버에서는 노드 1이 CXL이 아니라 다른 소켓의 DDR일 수 있습니다. `numactl --hardware`에서 CPU가 있는 노드를 모두 적습니다(예: `AllowedMemoryNodes=0-1`).

### 커널이 옮기게 할 수도 있습니다

잘못 놓인 페이지를 커널이 고치게 하는 기능도 있습니다. 커널은 두 노드를 빠른 층과 느린 층(memory tier)으로 나눠 둡니다. `demotion_enabled`를 켜면 노드 0의 메모리를 회수할 때 안 쓰는 페이지를 노드 1로 내리고, `numa_balancing`을 2로 두면 자주 읽는 페이지를 노드 0으로 올립니다.

층은 노드 번호가 아니라 추상 거리(abstract distance)라는 값으로 정합니다. CXL 메모리를 일반 메모리로 등록하는 [`dax/kmem` 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/dax/kmem.c#L68-L93)는 `mt_calc_adistance()`로 지연과 대역폭에서 계산한 거리를 묻고, 답이 없으면 DRAM의 5배로 둡니다. 거리가 크게 다르면 다른 층이 됩니다. `numactl --hardware`의 `node distances`와는 다른 값입니다.

`demotion_enabled`만 켜고 20초를 더 읽게 했을 때는 색인이 돌아오지 않아 먼 읽기 비율이 33.8%에서 움직이지 않았습니다. 다른 실행에서는 기록 일부만 내려가 25.5%가 33.5%로 오히려 나빠졌습니다. 올리는 기능까지 켜고 기록은 100 MB만 읽게 해서 1분을 지켜봤습니다.

```text
# echo 1 > /sys/kernel/mm/numa/demotion_enabled
# echo 2 > /proc/sys/kernel/numa_balancing
# drop; ./place -w 100 -t 6
records  node0 600.0 MB  node1   0.0 MB  not in RAM   0.0 MB
index    node0 102.4 MB  node1  97.6 MB  not in RAM   0.0 MB
1M reads: 36.6% to node1, 0 major faults
-- round 1
32M reads: 36.6% to node1, 0 major faults
records  node0 556.0 MB  node1  44.0 MB  not in RAM   0.0 MB
index    node0 127.9 MB  node1  72.1 MB  not in RAM   0.0 MB
-- round 2
28M reads: 27.0% to node1, 0 major faults
records  node0 520.0 MB  node1  80.0 MB  not in RAM   0.0 MB
index    node0 190.8 MB  node1   9.2 MB  not in RAM   0.0 MB
...
-- round 6
27M reads: 0.0% to node1, 0 major faults
records  node0 520.0 MB  node1  80.0 MB  not in RAM   0.0 MB
index    node0 200.0 MB  node1   0.0 MB  not in RAM   0.0 MB
```

이 실행에서는 안 읽는 기록 80 MB가 내려가고 색인이 모두 돌아와, 먼 읽기 비율이 36.6%에서 0이 됐습니다. 그런데 늘 이렇게 끝나지는 않았습니다. 다른 실행에서는 50초 뒤에도 18.2%였고, 3분 가까이 지켜본 실행에서는 23.4%에서 시작해 15%와 21% 사이를 오가다 10.5%에 머물렀습니다. 커널이 고쳐 주는 데 기대기보다 처음부터 자주 읽는 데이터를 DDR에 두고, 커널의 이동은 보조로 씁니다. 실험이 끝나면 두 파일에 0을 써서 되돌립니다.

두 기능의 진단 방법은 [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)에 있습니다. 한 가지는 미리 알아 둬야 합니다. [v6.12의 커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-kernel-mm-numa)에 따르면 `demotion_enabled`는 cpuset으로 막아 둔 노드로도 페이지를 내릴 수 있습니다. [v6.16부터](https://github.com/torvalds/linux/blob/v6.16/Documentation/ABI/testing/sysfs-kernel-mm-numa)는 cgroup v2의 노드 제한을 지키지만, 공유 라이브러리처럼 다른 cgroup이 가진 메모리는 예외입니다. 노드 제한을 엄격히 지켜야 하는 서비스가 있다면 켜지 않습니다.

## 내 서버에 CXL 메모리를 더할까

지금까지의 결과를 순서로 옮기면 다음과 같습니다. 앞 단계에서 멈추면 뒤는 볼 필요가 없습니다.

1. **정말 모자란가.** 바쁜 시간에 `vmstat 1`의 `si`(swap에서 읽은 양)를 봅니다. 데이터베이스나 검색 엔진처럼 파일을 캐시에 올려 쓰는 프로그램은 메모리가 모자라도 `si`가 0이므로, `/proc/vmstat`의 `workingset_refault_file`(밀려났다가 다시 읽힌 파일 페이지)이 계속 늘어나는지도 봅니다. 둘 다 조용하고, 메모리에 맞추려고 캐시 크기를 줄여 둔 프로그램도 없다면 카드로 얻을 것이 적습니다. swap이 없는 서버라면 커널 로그의 `Out of memory` 기록을 봅니다.
2. **DDR을 늘릴 수 있는가.** 더 큰 DIMM으로 바꿀 수 있고 값이 맞으면 그쪽이 먼저입니다. 먼 읽기 비율을 걱정할 일이 없습니다.
3. **느린 쪽에 보낼 데이터를 댈 수 있는가.** 크기는 크고 접근은 적은 데이터를 고르고, `그 데이터가 받는 읽기의 비중 × 그 가운데 CXL로 넘칠 용량의 비율`로 먼 읽기 비율을 어림합니다. 이 글의 기록이라면 읽기의 25%를 받고 600 MB 가운데 100 MB가 넘치므로 `25% × 100 ÷ 600 ≈ 4%`입니다. 읽기의 비중은 프로그램이 데이터 구조마다 센 조회 횟수에서 얻습니다. 모든 데이터를 고르게 읽는다면 넘친 용량의 비율이 곧 먼 읽기 비율입니다.
4. **대역폭이 맞는가.** 초당 읽는 양에 먼 읽기 비율을 곱해 카드의 대역폭과 비교합니다.
5. **손익이 맞는가.** `cost.py`의 `CARDS`와 `SSD_NS`를 살 카드와 쓰는 SSD의 값으로 바꾸고, 3단계의 비율에서 어느 쪽의 추가 시간이 작은지 봅니다. 이어서 `1 + s × f × (카드 지연 시간 ÷ DDR 지연 시간 − 1)`로 프로그램 전체가 몇 배 느려지는지 구하고, 서비스가 견딜 수 있는지 판단합니다.
6. **서버가 지원하는가.** CPU와 BIOS가 CXL 메모리를 지원하는지, 카드의 모양이 슬롯에 맞는지 서버 제조사의 목록에서 확인합니다.

이 글의 저장소 프로그램에 적용하면 답은 이렇습니다. 넘친 기록을 계속 읽는다면 삽니다. 읽기 100만 번마다 SSD를 기다리던 시간이 적어도 1,600 ms에서 4 ms로 줄고, 프로그램에서는 색인을 먼저 쓰도록 순서만 바꾸면 됩니다. 기록의 대부분이 잠자고 있다면 사지 않습니다. 읽는 양이 초당 수백 GB인 작업이라면 카드 한 장이 아니라 DDR 채널이나 HBM을 봐야 합니다.

### 공개 제품 사례

데이터시트에서는 용량, 링크 폭, 모양을 먼저 봅니다.

| 제품 | 링크 | 용량과 대역폭 | 모양 |
|------|------|---------------|------|
| [Samsung CMM-D MD220](https://semiconductor.samsung.com/cxl-memory/cmm-d/) | CXL 2.0, PCIe 5.0 | 128, 256 GB | E3.S 2T |
| [Samsung CMM-D MD310](https://semiconductor.samsung.com/cxl-memory/cmm-d/) | CXL 3.2, PCIe 6.0 | 256 GB, 최대 72 GB/s | E3.S 2T |
| [Astera Labs Leo](https://www.asteralabs.com/news/astera-labs-leo-cxl-smart-memory-controllers-on-microsoft-azure-m-series-virtual-machines-overcome-the-memory-wall/) | CXL 2.0 (2025년 11월 발표) | 컨트롤러당 최대 2 TB | DRAM을 연결하는 컨트롤러 |

2026년 12월에 각 회사의 페이지에서 확인한 값입니다. Leo의 링크는 Azure M 시리즈에 넣은 사례의 발표인데, 이 서비스는 평가용 preview이고 일반 제공이 아닙니다. E3.S는 SSD처럼 서버 앞면에 끼우는 규격입니다. CXL 2.0 장치는 PCIe 5.0의 32 GT/s를, CXL 3.0부터는 PCIe 6.0의 64 GT/s를 씁니다. 여러 서버가 메모리를 나눠 쓰는 switch 구성은 [Ch 12](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric)에서 봅니다.

### 붙인 뒤 확인할 명령

| 확인할 것 | 명령 | 볼 값 |
|-----------|------|-------|
| 장치가 보이는가 | `cxl list -M -u` | `mem0`의 `ram_size` |
| 메모리가 됐는가 | `daxctl list -u` | `mode`가 `system-ram` |
| 노드와 크기 | `numactl --hardware` | CPU 없는 노드의 `size`가 0이 아님 |
| 내 프로그램의 배치 | `numastat -p <pid>` | 노드별 `Private` |
| SSD로 내려가는가 | `vmstat 1` | `si`, `so`가 0 |
| 커널이 옮기는 양 | `grep -E 'pgdemote\|pgpromote' /proc/vmstat` | 시간에 따른 증가량 |

카드를 나중에 떼거나 `devdax`로 바꿀 계획이라면 region을 만들기 전에 `echo online_movable > /sys/devices/system/memory/auto_online_blocks`를 실행합니다. 이 설정은 옮길 수 있는 페이지만 노드 1에 두게 합니다. v6.17의 페이지 할당 문서는 이렇게 하면 CXL 노드에 바로 할당되지 않는다고 적지만, 이 글의 v6.12 게스트에서는 프로그램의 데이터가 그대로 노드 1로 넘쳤습니다. 설정한 뒤 `numastat -p`로 확인합니다. GPU가 읽도록 고정(pin)하는 버퍼를 둘 카드라면 이 설정을 쓰지 않습니다. 고정한 페이지는 옮길 수 없어서 노드 1에 남지 못합니다([PE 6-05](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache)).

 기본 설정으로 프로그램을 몇 번 돌린 게스트에서는 `daxctl reconfigure-device --mode=devdax --force dax0.0`이 `Device or resource busy`로 실패했고, 이 설정을 쓴 게스트에서는 성공했습니다. `--force`는 그 노드의 메모리를 먼저 비우려 하므로, 노드 0에 받을 자리가 있는지 보고 서비스를 멈춘 뒤에 합니다.

## 정리

- CXL 메모리는 CPU가 load/store로 읽는 별도의 NUMA 노드로 나타납니다. BIOS가 설정해 두지 않은 서버라면 region을 만들어야 용량이 생깁니다.
- 기본 정책은 데이터의 중요도를 모릅니다. 먼저 쓴 것이 DDR을 차지하고 나중 것이 넘칩니다.
- 읽기가 대부분이고 카드의 대역폭에 여유가 있다면, 손해의 크기는 CXL에 둔 용량이 아니라 먼 읽기 비율이 정합니다. 100 MB 안팎이 넘쳤을 때 배치에 따라 31%와 4%로 갈렸습니다.
- 넘친 데이터를 계속 읽으면 읽기 한 번에 더 기다리는 시간이 CXL에서 SSD의 수백 분의 1입니다. 카드 값은 따로 따져야 합니다. 읽지 않는 데이터라면 SSD로 충분합니다.
- 용량이 남는 서버에서는 파일 캐시 때문에 새 데이터가 CXL로 밀려날 수 있습니다.

## 다음 편

[Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol)에서는 이 글에서 숫자 하나로 쓴 214 ns를 열어 봅니다. 요청이 링크를 건너갔다 오는 동안 어디서 시간이 붙는지, 링크를 빠르게 해도 왜 지연 시간이 그만큼 줄지 않는지 다룹니다.

## 참고 자료

- 지연 시간과 대역폭: [Liu 외, Melody, ASPLOS 2025](https://doi.org/10.1145/3676641.3715987)(2024년 사전 공개본은 제목이 다른 [arXiv 2409.14317](https://arxiv.org/abs/2409.14317)) Table 1의 EMR2S 서버, 3.1~3.2절
- SSD: [StorageReview, Micron 7450 사양표](https://www.storagereview.com/news/micron-7450-ssd-announced), [Weiner 외, TMO, ASPLOS 2022](https://www.cs.cmu.edu/~dskarlat/publications/tmo_asplos22.pdf) Figure 5
- 가중 interleave: [패치 v5 소개 글이 담긴 커밋](https://github.com/torvalds/linux/commit/dce41f5ae2539d1c20ae8de4e039630aec3c3f3c)의 MLC와 STREAM 결과, [`numa_memory_policy.rst` v6.12](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numa_memory_policy.rst)
- 커널의 배치: [`page_alloc.c` v6.12](https://github.com/torvalds/linux/blob/v6.12/mm/page_alloc.c#L3426-L3450) `get_page_from_freelist()`, [CXL과 페이지 할당 문서 v6.17](https://github.com/torvalds/linux/blob/v6.17/Documentation/driver-api/cxl/allocation/page-allocator.rst), [메모리 hotplug 문서 v6.12](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/memory-hotplug.rst)
- 도구: [`cxl create-region`](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-create-region.txt)과 [`daxctl reconfigure-device`](https://github.com/pmem/ndctl/blob/v81/Documentation/daxctl/daxctl-reconfigure-device.txt) ndctl v81
- 링크 속도: [Astera Labs Leo 제품 페이지](https://www.asteralabs.com/products/leo-cxl-smart-memory-controllers/) FAQ

## 관련 항목

- [CXL 4.0 Internals Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — HDM decoder와 region을 sysfs로 직접 만드는 과정
- [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — region이 만들어지지 않거나 장치가 오류를 낼 때 보는 곳
- [CXL.mem과 LLM inference KV cache](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache) — GPU의 HBM에서 밀려난 데이터를 호스트 메모리로 옮기는 설계 계산
