---
title: "NUMA Memory Topology — numactl·numa_alloc·HBM 적용"
slug: "embedded/modern-recipes/part8-06-numa"
date: 2026-04-17T09:05:00
description: "스레드를 노드 1에 고정했는데 버퍼는 노드 0에 있는 까닭을 QEMU의 노드 셋짜리 Linux에서 페이지를 세어 보이고, membind와 preferred의 차이, 놓인 페이지를 옮기는 방법, 시작할 때 배치를 확인하는 코드를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 94
tags: [recipes, numa, memory, hbm, cxl]
topics: ["embedded"]
---

## 한 줄 요약

> **버퍼가 어느 노드에 놓이는지는 `malloc()`을 부를 때가 아니라 페이지에 처음 쓸 때 정해지고, 스레드를 옮긴다고 페이지가 함께 옮겨지지는 않습니다.** 커널이 나중에 옮겨 주는 기능이 있지만 켜져 있을 때만 동작합니다. 그래서 버퍼를 쓸 스레드가 있는 노드를 정책으로 지정하고, 시작할 때 한 번 다 써 본 뒤, 페이지가 실제로 놓인 노드를 셉니다.

## 어떤 상황에서 쓰나

수신 스레드 하나가 64 MB ring buffer를 읽고 쓰는 프로그램이 있다고 합시다. 메모리가 두 군데로 나뉜 보드로 옮기면서 수신 스레드를 두 번째 CPU 묶음에 고정했습니다. CPU를 고정했으니 데이터도 가까이 있을 줄 알았는데, 세어 보니 버퍼는 전부 첫 번째 메모리에 있었습니다. `main()`이 시작할 때 버퍼를 0으로 채운 것이 원인입니다.

이 글은 질문 하나를 따라갑니다. **스레드를 노드 1에 고정했는데 왜 데이터는 노드 0에 있나?** 답하려면 버퍼가 놓일 노드를 누가 언제 정하는지, 틀렸을 때 어떻게 옮기는지 알아야 합니다.

[8-05](/blog/embedded/modern-recipes/part8-05-zero-copy)가 버퍼를 복사하지 않고 넘기는 방법이었다면, 이번에는 그 버퍼가 어느 메모리에 있는지를 봅니다. 실험은 노드가 셋인 QEMU 가상 머신에서 합니다. 가상 머신의 노드들은 모두 호스트의 같은 RAM이라 시간은 비교할 수 없지만, 페이지를 어느 노드에 둘지는 실제 Linux 커널이 정합니다. 그래서 시간 대신 노드마다 놓인 페이지를 셉니다. 준비 방법은 [글 뒤](#실험-환경-만들기)에 있습니다.

## 가까운 메모리와 먼 메모리

CPU가 많아지면 메모리 하나로는 대역폭이 모자랍니다. 그래서 큰 시스템은 CPU 묶음마다 메모리를 따로 붙이고, 묶음끼리는 링크로 잇습니다. 모든 CPU가 모든 메모리를 읽을 수 있지만, 자기 묶음의 메모리는 빠르고 링크 건너편 메모리는 느립니다. 이런 구조를 NUMA(Non-Uniform Memory Access)라고 합니다. Linux는 묶음 하나를 노드(node)라는 단위로 다룹니다([v6.12 numa.rst 25~53행](https://github.com/torvalds/linux/blob/v6.12/Documentation/mm/numa.rst?plain=1#L25-L53)).

다음 그림은 도입의 상황을 실험용 가상 머신에 옮긴 것입니다. 빨간 화살표가 문제이고, 초록 점선이 원하는 모습입니다.

![노드 셋의 배치. 노드 0에서 main 스레드가 처음 쓴 버퍼가 노드 0의 RAM에 놓여, 노드 1의 작업 스레드가 거리 21인 경로로 접근한다. 있어야 할 곳은 거리 10인 노드 1의 RAM이다. 노드 2는 CPU 없이 RAM만 있다](/images/blog/modern-recipes/diagrams/part8-06-three-nodes.svg)

얼마나 느린지는 기계마다 다릅니다. 아래는 Intel Xeon 서버를 Intel MLC로 잰 [Liu 등의 논문](https://doi.org/10.1145/3676641.3715987)(ASPLOS 2025, 표 1)의 값입니다. 가까운 쪽은 CPU와 같은 소켓의 메모리이고, 먼 쪽은 다른 소켓의 메모리입니다.

| 서버 | 가까운 메모리 | 먼 메모리 | 지연 시간 비 |
|---|---:|---:|---:|
| 2소켓 Sapphire Rapids, DDR5 | 114 ns, 218 GB/s | 191 ns, 97 GB/s | 1.7배 |
| 2소켓 Skylake, DDR4 | 90 ns, 52 GB/s | 140 ns, 32 GB/s | 1.6배 |
| 8소켓 Skylake, DDR4 | 81 ns, 109 GB/s | 410 ns, 7 GB/s | 5.1배 |

지연 시간보다 대역폭이 더 크게 줄어듭니다. 첫 줄에서 지연 시간은 1.7배가 되고 대역폭은 절반 아래로 떨어집니다. 서버의 값이므로 보드의 값으로 옮겨 쓰지는 못합니다. 다만 같은 버퍼가 놓인 자리만으로 이만큼 차이가 날 수 있다는 크기를 알려 줍니다.

캐시에 들어 있는 데이터는 이 비용을 치르지 않습니다. 캐시보다 큰 버퍼를 계속 훑는 스레드가 가장 손해를 봅니다.

## 내 보드에 노드가 몇 개인가

노드가 하나라면 놓을 자리도 하나입니다. 배치를 고민하기 전에 개수부터 봅니다. `numactl`이 없어도 sysfs에서 바로 읽을 수 있습니다.

```bash
cat /sys/devices/system/node/online       # 0 means a single node
numactl --hardware                        # package: numactl
```

실험용 가상 머신에서 `numactl --hardware`가 낸 출력입니다. 빈 메모리의 양은 실행할 때마다 다릅니다.

```text
available: 3 nodes (0-2)
node 0 cpus: 0 1
node 0 size: 747 MB
node 0 free: 333 MB
node 1 cpus: 2 3
node 1 size: 755 MB
node 1 free: 327 MB
node 2 cpus:
node 2 size: 463 MB
node 2 free: 454 MB
node distances:
node     0    1    2 
   0:   10   21   28 
   1:   21   10   28 
   2:   28   28   10 
```

노드 2에는 CPU가 없습니다. 노드가 반드시 CPU와 메모리를 다 갖추는 것은 아니어서, 메모리만 있는 노드도 있습니다. 뒤에서 볼 HBM과 CXL 메모리가 이런 모양으로 나타납니다.

마지막 표의 거리(distance)는 펌웨어가 커널에 알려 준 상대 값입니다. 10이 자기 자신이고, 21은 2.1배 느리다는 측정 결과가 아닙니다. 이 가상 머신의 21과 28도 QEMU 명령줄에 적은 숫자가 그대로 나온 것입니다. 커널 소스에는 "모든 칸을 10으로 채운 BIOS가 많다"는 주석과 함께 그런 표를 버리는 검사가 있습니다([srat.c 192~212행](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/numa/srat.c#L192-L212)). Device Tree에 표가 없으면 다른 노드는 모두 20이 됩니다([topology.h 48~53행](https://github.com/torvalds/linux/blob/v6.12/include/linux/topology.h#L48-L53)). 거리는 어느 노드가 더 가까운지 순서를 볼 때 쓰고, 몇 ns인지는 제품에서 잽니다.

### 임베디드 보드라면

Device Tree로 부팅하는 arm64 보드는 `numa-node-id` 속성으로 노드를 알립니다. Linux v6.12의 `arch/arm64/boot/dts`에는 보드 파일(`.dts`)이 1,117개 있는데, 이 속성을 쓰는 보드는 [HiSilicon Hip07 D05 개발 보드](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/hisilicon/hip07-d05.dts) 하나뿐입니다. 커널 소스에서 `grep -rl numa-node-id arch/arm64/boot/dts`로 찾았습니다. 나머지 보드에서는 펌웨어나 커널 인자가 노드를 더하지 않으면 노드가 하나로 보입니다. ACPI로 부팅하는 보드는 이 목록으로 알 수 없으니 위의 명령으로 확인합니다.

노드가 하나인데 코어 사이에서 느려진다면 원인은 다른 데 있습니다. CPU 클러스터가 둘이고 L2 캐시가 따로인 구조는 노드 목록에 나타나지 않습니다.

- 두 코어가 같은 캐시 line을 번갈아 쓰는 문제는 [8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment)에서 다룹니다.
- 인터럽트가 엉뚱한 코어로 들어오는 문제는 [7-13](/blog/embedded/modern-recipes/part7-13-irq-affinity)에서 다룹니다.

그래도 이 글에서 가져갈 것이 하나 있습니다. 메모리를 처음 쓸 때 페이지가 생긴다는 규칙은 노드가 하나여도 같습니다. 시작할 때 버퍼를 한 번 다 써 두면, 처음 쓰는 비용을 동작 중에 치르지 않습니다.

Raspberry Pi 4와 5에서는 RAM이 하나인데도 노드가 여러 개로 보일 수 있습니다. 부트로더가 성능을 높이려고 `numa=fake=<n>`이라는 커널 인자로 RAM을 나누기 때문입니다([Raspberry Pi 문서의 `SDRAM_BANKLOW`](https://github.com/raspberrypi/documentation/blob/112f687cfd1d86e892e42c29684d3389f8c35abd/documentation/asciidoc/computers/raspberry-pi/eeprom-bootloader.adoc?plain=1#L772-L776)). 게다가 Pi 5의 Device Tree는 `numa_policy=interleave`를 함께 넘겨서 페이지를 노드마다 돌아가며 놓습니다([bcm2712-rpi.dtsi 116행](https://github.com/raspberrypi/linux/blob/73f9ff1d14b6117a23b9e089aa1481598ac8eb66/arch/arm64/boot/dts/broadcom/bcm2712-rpi.dtsi#L116)). `/proc/cmdline`에 `numa=fake`가 있으면 이 경우입니다. 가깝고 먼 메모리가 생긴 것이 아니므로 이 글의 배치는 적용하지 않고, 같은 문서의 권고대로 기본값을 그대로 둡니다.

## 놓이는 순간은 처음 쓸 때

이제 도입의 상황을 재현합니다. 그러려면 페이지가 놓인 노드를 세는 도구가 필요합니다. 페이지는 커널이 메모리를 나눠 주는 단위이고, 이 가상 머신에서는 4 KB입니다.

`move_pages()`는 이름과 달리 물어보는 데도 씁니다. 옮길 노드 목록에 `NULL`을 주면 페이지를 그대로 두고 지금 있는 노드만 알려 줍니다.

```c title="where.h"
#ifndef WHERE_H
#define WHERE_H
#include <errno.h>
#include <numaif.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

enum { MAX_NODE = 64 };                 /* raise it if numa_max_node() is larger */
struct where { long node[MAX_NODE], none, zero, other; };

/* Count which node holds each page of buf. nodes == NULL: ask, do not move. */
static int where(const void *buf, size_t len, struct where *w)
{
    size_t page = (size_t)sysconf(_SC_PAGESIZE);
    uintptr_t at = (uintptr_t)buf & ~(page - 1), end = (uintptr_t)buf + len;

    memset(w, 0, sizeof *w);
    for (; at < end; at += page) {
        void *p = (void *)at;
        int status = -1;

        if (move_pages(0, 1, &p, NULL, &status, 0) < 0)
            return -errno;
        if (status >= 0 && status < MAX_NODE)
            w->node[status]++;
        else if (status == -ENOENT)
            w->none++;                  /* no page yet */
        else if (status == -EFAULT)
            w->zero++;                  /* the shared zero page */
        else
            w->other++;
    }
    return 0;
}

static inline void show(const char *what, const void *buf, size_t len)
{
    struct where w;
    int err = where(buf, len, &w);

    if (err)
        printf("%-28s move_pages: %s\n", what, strerror(-err));
    else
        printf("%-28s N0 %5ld  N1 %5ld  N2 %5ld  none %5ld  zero %5ld\n",
               what, w.node[0], w.node[1], w.node[2], w.none, w.zero);
}
#endif
```

페이지 하나만 볼 때는 `get_mempolicy(&node, NULL, 0, addr, MPOL_F_NODE | MPOL_F_ADDR)`도 됩니다. 다만 아직 쓰지 않은 페이지를 물으면 공용 0 페이지를 연결하고 그 페이지의 노드를 답합니다. 이 가상 머신에서는 아무도 쓰지 않은 주소가 노드 2에 있다고 나왔으므로, 세는 용도로는 `move_pages()`가 낫습니다.

아래 프로그램에서 `main()`은 노드 0에, 작업 스레드는 노드 1에 고정돼 있습니다. 4 MB 버퍼 `a`, `b`, `c`를 만들고 누가 먼저 쓰는지만 바꿉니다.

```c title="touch.c"
#include <numa.h>
#include <pthread.h>
#include <stdlib.h>
#include <sys/mman.h>
#include "where.h"

enum { LEN = 4 << 20, BLOCK = 32768 };
static volatile unsigned char sink;

static void *worker(void *p)            /* runs on node 1, writes every page */
{
    numa_run_on_node(1);
    memset(p, 1, LEN);
    return NULL;
}

static void run_worker(void *p)
{
    pthread_t t;

    if (pthread_create(&t, NULL, worker, p) || pthread_join(t, NULL))
        exit(1);
}

static unsigned char *new_buffer(void)
{
    void *p = mmap(NULL, LEN, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);

    if (p == MAP_FAILED)
        exit(1);
    return p;
}

int main(void)
{
    unsigned char *a, *b, *c;
    char *old, *next, *again;

    if (numa_available() < 0 || numa_run_on_node(0) < 0)
        return 1;                       /* main stays on node 0 */

    a = new_buffer();
    show("a: mmap only", a, LEN);
    for (size_t i = 0; i < LEN; i += 4096)
        sink = a[i];
    show("a: main reads", a, LEN);
    memset(a, 0, LEN);
    show("a: main writes zeros", a, LEN);
    run_worker(a);
    show("a: worker writes", a, LEN);

    b = new_buffer();
    run_worker(b);
    show("b: worker writes first", b, LEN);

    c = new_buffer();
    c[0] = 1;
    show("c: main writes one byte", c, LEN);

    old = malloc(BLOCK);
    next = malloc(16);                  /* keeps old away from the heap top */
    if (!old || !next)
        return 1;
    memset(old, 0, BLOCK);
    show("d: malloc on node 0", old, BLOCK);
    numa_run_on_node(1);                /* the thread moves, the heap stays */
    free(old);
    again = malloc(BLOCK);
    if (!again)
        return 1;
    memset(again, 1, BLOCK);
    show(again == old ? "d: same block on node 1" : "d: another block",
         again, BLOCK);
    return 0;
}
```

```bash
gcc -std=gnu11 -O2 -Wall -Wextra touch.c -o touch -lnuma -pthread
./touch
```

```text
a: mmap only                 N0     0  N1     0  N2     0  none  1024  zero     0
a: main reads                N0     0  N1     0  N2     0  none     0  zero  1024
a: main writes zeros         N0  1024  N1     0  N2     0  none     0  zero     0
a: worker writes             N0  1024  N1     0  N2     0  none     0  zero     0
b: worker writes first       N0     0  N1  1024  N2     0  none     0  zero     0
c: main writes one byte      N0   512  N1     0  N2     0  none   512  zero     0
d: malloc on node 0          N0     9  N1     0  N2     0  none     0  zero     0
d: same block on node 1      N0     9  N1     0  N2     0  none     0  zero     0
```

`N0`, `N1`, `N2`는 각 노드에 놓인 페이지 수입니다. `show()`는 노드 0~2만 출력하므로 노드가 더 많으면 줄을 늘립니다. 위에서부터 읽으면 답이 나옵니다.

- `mmap()`만으로는 페이지가 없습니다. 주소만 받았고 1,024개가 모두 `none`입니다. `malloc()`이 커널에서 새로 받아 온 메모리도 같습니다.
- 읽기만 해서는 정해지지 않습니다. 커널은 0으로 채운 공용 페이지를 빌려줍니다. 배치를 확인하겠다고 버퍼를 읽기만 하면 아무것도 확인하지 못합니다.
- 처음 쓴 쪽의 노드에 놓입니다. `main()`이 0으로 채우자 전부 노드 0에 놓였습니다. 이것이 first-touch 규칙이고, 커널의 기본 정책입니다([numa.rst 87~93행](https://github.com/torvalds/linux/blob/v6.12/Documentation/mm/numa.rst?plain=1#L87-L93)).
- 스레드가 다시 써도 따라가지 않습니다. 노드 1의 작업 스레드가 버퍼 전체를 다시 썼지만 노드 0에 그대로 있습니다. 도입의 문제가 이 줄입니다. 다른 노드의 스레드가 계속 접근하면 나중에 옮겨 주는 커널 기능은 [뒤에서](#자동-이동은-언제-켜-두나) 봅니다.
- 작업 스레드가 먼저 쓰면 노드 1에 놓입니다. `b`의 할당은 `main()`이 했습니다. 할당한 스레드가 아니라 처음 쓴 스레드가 정합니다.

나머지 줄은 놓치기 쉬운 함정입니다. `c`에는 `main()`이 한 바이트만 썼는데 512페이지, 곧 2 MB가 노드 0에 놓였습니다. THP(Transparent Huge Pages)가 켜져 있으면 커널이 2 MB를 한 덩어리로 놓기 때문입니다([transhuge.rst 27~30행](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/transhuge.rst?plain=1#L27-L30)). 버퍼 앞의 헤더 하나를 `main()`에서 초기화하는 코드도 2 MB의 자리를 정해 버립니다. THP를 끄고 돌리면 이 줄은 `N0 1`, `none 1023`이 됩니다.

`d`는 `malloc()`으로 받은 32 KB 블록입니다. 노드 0에서 쓴 다음, 스레드를 노드 1로 옮기고 나서 블록을 반납하고 새로 받았습니다. `malloc()`은 방금 반납된 블록을 다시 내줬고, 그 블록은 예전에 쓴 노드 0에 있습니다. 새로 받은 메모리라도 처음 쓰는 페이지가 아니면 옛 자리에 남습니다. 프로그램이 노드 1에서 시작했다면 두 줄이 똑같이 `N0 7`, `N1 2`로 나옵니다. `main()`이 노드 0에 고정되기 전에 쓰인 heap 페이지가 섞이기 때문입니다.

그래서 가장 간단한 해결은 순서를 바꾸는 것입니다. 작업 스레드가 자기 CPU에 고정된 다음, 자기 버퍼를 직접 할당하고 직접 초기화합니다.

## 정책으로 노드 정하기

초기화 순서를 바꿀 수 없거나 다른 노드의 메모리를 써야 할 때는 정책을 씁니다. 커널은 페이지에 처음 쓰는 순간 다음 순서로 노드를 고릅니다.

![페이지에 처음 쓸 때 노드를 고르는 순서. 주소 범위의 mbind 정책, 쓰는 스레드의 정책, 실행 중인 CPU의 노드 순으로 정한다. 그 노드에 빈 페이지가 없으면 MPOL_BIND는 파일 캐시를 비워 보고 그래도 모자라면 OOM killer를 부르며, 그 밖의 정책은 다음으로 가까운 노드로 넘친다](/images/blog/modern-recipes/diagrams/part8-06-first-write.svg)

그림 끝의 OOM(Out Of Memory) killer는 메모리를 더 구할 수 없을 때 커널이 프로세스 하나를 골라 강제로 끝내는 기능입니다. 주소는 이미 받았고 페이지에 쓰다가 생기는 일이라, 프로그램이 `NULL`로 알아챌 수 없습니다.

그림의 두 질문은 정책이 걸리는 범위가 다릅니다([numa_memory_policy.rst 44~120행](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numa_memory_policy.rst?plain=1#L44-L120)).

- 스레드 정책은 `set_mempolicy()`나 `numactl`로 겁니다. 건 스레드와 그 뒤에 만든 스레드가 따르고, `fork()`와 `exec()`로도 이어집니다. 이미 돌던 다른 스레드에는 적용되지 않습니다.
- 주소 범위 정책은 `mbind()`로 겁니다. 그 범위의 익명 메모리(파일이 아닌 메모리)에 어느 스레드가 쓰든 적용되고, 스레드 정책보다 먼저입니다. `fork()`한 자식에게는 이어지지만 `exec()`하면 사라집니다. 파일을 `MAP_SHARED`로 연 범위에는 듣지 않습니다.

`numactl`은 프로그램을 고치지 않고 스레드 정책을 걸어 줍니다. 버퍼를 새로 만들어 쓰고 세는 작은 프로그램 `fill`([소스](#실험-환경-만들기))로 확인합니다.

```bash
numactl --cpunodebind=1 ./fill 64
numactl --cpunodebind=0 --membind=1 ./fill 64
numactl --interleave=0,1 ./fill 64
```

```text
64 MB                        N0     0  N1 16384  N2     0  none     0  zero     0
64 MB                        N0     0  N1 16384  N2     0  none     0  zero     0
64 MB                        N0  8192  N1  8192  N2     0  none     0  zero     0
```

| 옵션 | 하는 일 | 쓰는 곳 |
|---|---|---|
| `--cpunodebind=N` | 노드 N의 CPU에서만 실행합니다. 메모리는 기본 정책대로 따라옵니다. | 메모리까지 한 노드에서 끝나는 프로그램 |
| `--preferred=N` | 노드 N에 먼저 놓고, 꽉 차면 다른 노드에 놓습니다. | 넘쳐도 계속 돌아야 하는 프로그램. 파일 캐시 때문에도 넘치므로 놓인 자리를 셉니다. |
| `--membind=N` | 노드 N에만 놓습니다. 파일 캐시를 비우고 swap을 써도 모자라면 프로세스가 죽습니다. | 노드 크기를 알고, 넘칠 바에는 멈추는 편이 나은 프로그램 |
| `--interleave=목록` | 목록의 노드에 돌아가며 놓습니다. | 여러 노드의 스레드가 함께 훑는 큰 데이터 |
| `--localalloc` | 실행 중인 노드에 놓습니다. | 물려받은 `membind`나 `interleave`를 풀 때. 정책을 직접 건 것이라 뒤에서 볼 자동 이동은 하지 않습니다. |

`--interleave`는 지연 시간이 아니라 대역폭을 위한 선택입니다. 페이지를 여러 노드에 흩어 두어 노드 하나의 대역폭에 몰리지 않게 합니다([set_mempolicy(2)의 `MPOL_INTERLEAVE`](https://man7.org/linux/man-pages/man2/set_mempolicy.2.html)). 어느 스레드에게나 일부는 먼 메모리가 되므로, 한 스레드만 쓰는 버퍼에는 맞지 않습니다.

### 꽉 찬 노드에서 갈리는 membind와 preferred

두 옵션은 자리가 있을 때 결과가 같습니다. 차이는 노드가 꽉 찼을 때 나옵니다.

> ⚠️ 이 절의 명령은 실험용 가상 머신에서만 실행합니다. `--membind`로 노드를 채우면 커널이 상관없는 프로세스까지 죽일 수 있습니다. `dmesg -C`는 그때까지의 커널 로그를 지우므로, 제품에서는 지우지 않고 `journalctl -k`로 찾습니다.

463 MB짜리 노드 2에 600 MB를 달라고 해 봅니다.

```bash
sudo dmesg -C
numactl --preferred=2 ./fill 600
numactl --membind=2 ./fill 600; echo "exit $?"
sudo dmesg | grep -oE '\bfree:[0-9]+ |constraint=[A-Z_]+,nodemask=[0-9]|Killed.*\(fill\)'
```

```text
600 MB                       N0 42496  N1     0  N2 111104  none     0  zero     0
Killed
exit 137
free:193460 
constraint=CONSTRAINT_MEMORY_POLICY,nodemask=2
Killed process 1164 (fill)
```

`--preferred`는 434 MB를 노드 2에 놓고 나머지 166 MB를 노드 0에 놓았습니다. `--membind`는 할당 실패를 돌려주지 않고 죽었습니다. 그때 시스템 전체에는 193,460페이지, 약 756 MB가 비어 있었습니다. `free -m`이 넉넉한데 OOM killer가 돌았다면 로그에서 `CONSTRAINT_MEMORY_POLICY`를 찾습니다.

더 나쁜 일도 있습니다. 노드 2를 전혀 쓰지 않는 프로세스를 먼저 띄워 두고, 노드 2에 묶은 프로그램으로 노드를 채웁니다.

```bash
sudo dmesg -C
./fill 600 30 &  sleep 3
numactl --membind=2 ./fill 500
sudo dmesg | grep -oE 'Killed process.*anon-rss:[0-9]+kB'
```

```text
600 MB                       N0 97548  N1 56052  N2     0  none     0  zero     0
Killed
Killed process 1174 (fill) total-vm:616824kB, anon-rss:614512kB
Killed process 1176 (fill) total-vm:514424kB, anon-rss:445660kB
```

먼저 죽은 1174번은 노드 2에 페이지가 하나도 없던 이웃입니다. OOM killer는 모든 노드의 사용량을 합친 점수로 희생자를 고르고([oom_kill.c 227~232행](https://github.com/torvalds/linux/blob/v6.12/mm/oom_kill.c#L227-L232)), 다른 노드에 `membind`로 묶인 프로세스가 아니면 거의 모두 후보가 됩니다([90~120행](https://github.com/torvalds/linux/blob/v6.12/mm/oom_kill.c#L90-L120)). `mbind()`로 버퍼에만 건 정책은 여기서 보지 않습니다. 이웃을 죽여도 노드 2에는 자리가 나지 않으니, 결국 원인이 된 프로그램도 죽었습니다. 제품에서 `membind`를 잘못 쓰면 상관없는 데몬이 먼저 사라집니다. 죽으면 안 되는 데몬은 `oom_score_adj`를 -1000으로 두어 후보에서 뺍니다.

그래서 이 글은 `preferred`로 받고 자리를 세는 방법을 기본으로 씁니다. 넘쳐도 죽지 않는 대신 조용히 먼 노드로 가므로, 세는 일이 짝으로 필요합니다.

### 파일 캐시로 찬 노드

넘침은 프로그램들이 메모리를 다 썼을 때만 생기지 않습니다. 커널은 읽은 파일을 빈 메모리에 남겨 두는데, 이 파일 캐시가 노드를 채워도 같은 일이 생깁니다. 900 MB 파일을 노드 1의 CPU에서 읽어 노드 1을 캐시로 채운 다음, 64 MB를 청합니다.

```bash
head -c 900M /dev/zero > ~/big
sync; echo 1 | sudo tee /proc/sys/vm/drop_caches > /dev/null
numactl --membind=1 cat ~/big > /dev/null
numactl --preferred=1 ./fill 64
numactl --membind=1 ./fill 64
```

```text
64 MB                        N0 13824  N1  2560  N2     0  none     0  zero     0
64 MB                        N0     0  N1 16384  N2     0  none     0  zero     0
```

`--preferred=1`은 캐시를 비우는 대신 대부분 빈 노드 0으로 갔습니다. `zone_reclaim_mode`의 기본값이 0이라, 커널은 [다른 노드에 자리가 있으면 이 노드의 캐시를 비우지 않습니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/vm.rst?plain=1#L1063-L1100). `--membind=1`은 갈 곳이 노드 1뿐이라 캐시를 비우고 자리를 얻었습니다. [HBM 9장의 실험](/blog/embedded/hardware/hbm/chapter09-cxl-mem#파일-캐시가-ddr을-먼저-채웁니다)에서도 같은 차이가 났습니다. 뒤의 `place_region()`은 두 방법을 합칩니다. `preferred`로 받은 다음, 넘친 페이지를 한 번 끌어옵니다.

### 허용되지 않은 노드를 청하면

컨테이너나 systemd 서비스에는 쓸 수 있는 노드가 정해져 있을 수 있습니다. cgroup의 cpuset이 이 목록을 관리합니다. 프로세스에 허용된 목록은 `grep allowed_list /proc/PID/status`의 `Cpus_allowed_list`와 `Mems_allowed_list`에서 봅니다. 노드 0만 허용된 곳에서 libnuma의 `numa_alloc_onnode()`로 노드 1을 청해 봅니다. `outside`는 이 함수로 4 MB를 받아 쓰고 세는 프로그램입니다.

```bash
sudo systemd-run --scope -q -p AllowedMemoryNodes=0 ./outside
```

```text
node 1 allowed: 0
mbind: Invalid argument
pointer OK, errno 22
numa_alloc_onnode(len, 1)    N0  1024  N1     0  N2     0  none     0  zero     0
```

포인터는 정상으로 돌아왔고 버퍼는 노드 0에 있습니다. `numa_alloc_onnode()`는 `mmap()`으로 받은 주소에 `mbind()`를 거는데, `mbind()`가 실패해도 메시지만 찍고 주소를 돌려주기 때문입니다([libnuma.c 1094~1112행](https://github.com/numactl/numactl/blob/v2.0.19/libnuma.c#L1094-L1112)). `if (!p)`로는 잡히지 않습니다. `numa_set_membind()`는 반환 타입이 `void`라 실패를 돌려줄 길도 없습니다.

두 가지로 막을 수 있습니다. `numa_exit_on_error = 1`을 넣으면 libnuma가 메시지를 찍고 프로그램을 끝냅니다(`./outside 1`로 실행하면 확인할 수 있습니다). 직접 처리하려면 `mbind()`를 불러 반환값을 봅니다. 뒤의 시작 코드는 두 번째 방법을 씁니다.

이 함수에는 한 가지가 더 숨어 있습니다. libnuma 2.0.19의 기본값은 엄격한 `MPOL_BIND`입니다([73행](https://github.com/numactl/numactl/blob/v2.0.19/libnuma.c#L73)). 이름에 bind가 없어도 노드가 꽉 차면 앞 절의 OOM을 겪습니다. 버퍼를 받는 스레드에서 `numa_set_bind_policy(0)`을 먼저 부르면 넘칠 수 있는 정책으로 바뀝니다. 2.0.19 소스에서 이 설정은 부른 스레드에만 적용됩니다.

## 이미 놓인 페이지 옮기기

정책은 앞으로 생길 페이지에만 적용됩니다. 이미 노드 0에 놓인 버퍼는 따로 옮겨야 합니다. `move` 프로그램은 노드 0에 써 둔 4 MB 버퍼에 `mbind()`를 플래그만 바꿔 가며 부릅니다. `./move`를 실행한 출력의 앞부분입니다.

```text
written on node 0            N0  1024  N1     0  N2     0  none     0  zero     0
mbind: OK
policy only                  N0  1024  N1     0  N2     0  none     0  zero     0
mbind: Input/output error
ask for a check              N0  1024  N1     0  N2     0  none     0  zero     0
mbind: OK
move and check               N0     0  N1  1024  N2     0  none     0  zero     0
```

| 플래그 | 결과 |
|---|---|
| `0` | 정책만 바뀌고 페이지는 노드 0에 남습니다. 반환값은 성공입니다. |
| `MPOL_MF_STRICT` | 어긋난 페이지가 있으면 `EIO`로 알려 줍니다. 페이지를 옮기지 않고, 새 정책도 걸지 않습니다. |
| `MPOL_MF_MOVE` 추가 | 페이지를 노드 1로 옮깁니다. |

첫 줄이 가장 흔한 실수입니다. `mbind()`가 성공했다는 말은 정책을 등록했다는 뜻이지 버퍼가 그 노드에 있다는 뜻이 아닙니다.

`move`는 이어서 `fork()`로 자식을 만든 뒤 다시 노드 0으로 옮기려 합니다.

```text
one shared page to node 0: Permission denied
mbind: OK
shared with a child          N0     0  N1  1024  N2     0  none     0  zero     0
mbind: OK
child is gone                N0  1024  N1     0  N2     0  none     0  zero     0
```

부모와 자식이 함께 쓰는 페이지는 옮겨지지 않습니다. `move_pages()`는 페이지마다 이유를 돌려주어 `EACCES`가 보이지만, `mbind()`는 `MPOL_MF_STRICT`를 붙여도 `OK`입니다. 커널은 공유 페이지를 옮기지 않은 것을 실패로 세지 않습니다([mempolicy.c 1032~1038행](https://github.com/torvalds/linux/blob/v6.12/mm/mempolicy.c#L1032-L1038)). `mbind(2)` 문서만 읽으면 `EIO`를 기대하게 되는 경우입니다. 옮긴 뒤에도 `where()`로 세는 이유가 여기에 있습니다. 자식이 끝나자 같은 호출로 옮겨졌습니다.

### 실행 중인 프로세스를 들여다보고 옮기기

소스를 고칠 수 없는 프로세스는 밖에서 봅니다. 노드 1에 64 MB를 놓은 `fill`을 띄워 두고 확인합니다.

```bash
numactl --cpunodebind=0 --membind=1 ./fill 64 60 &  sleep 1
numastat -p $(pgrep -n fill)
grep anon=16384 /proc/$(pgrep -n fill)/numa_maps
sudo migratepages $(pgrep -n fill) 1 2
grep anon=16384 /proc/$(pgrep -n fill)/numa_maps
```

```text
64 MB                        N0     0  N1 16384  N2     0  none     0  zero     0

                           Node 0          Node 1          Node 2
                  --------------- --------------- ---------------
Private                      1.32           64.09            0.00
Total                        1.32           64.11            0.00

ffff85a00000 bind:1 anon=16384 dirty=16384 active=0 N1=16384 kernelpagesize_kB=4
ffff85a00000 bind:1 anon=16384 dirty=16384 active=0 N2=16384 kernelpagesize_kB=4
```

`numastat -p`는 프로세스가 가진 메모리를 노드별 MB로 요약합니다(중간 줄은 생략했습니다). `numa_maps`는 주소 범위마다 한 줄이고, 정책(`bind:1`)과 실제 위치(`N1=16384`)를 나란히 보여 줍니다([proc.rst 653~685행](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/proc.rst?plain=1#L653-L685)). `migratepages PID 1 2`는 노드 1의 페이지를 노드 2로 옮깁니다. 마지막 줄에서 정책은 `bind:1`인데 페이지는 노드 2에 있습니다. 정책과 위치가 서로 다른 정보라는 것이 한 줄에 보입니다.

`migratepages`는 버퍼 하나가 아니라 그 프로세스가 그 노드에 가진 페이지를 모두 옮깁니다. 옮기는 동안 그 페이지를 쓰는 스레드는 기다리므로, 실시간 스레드가 도는 중에는 쓰지 않습니다.

두 도구가 보여 주는 것은 지금 놓인 자리입니다. CPU가 먼 메모리에 얼마나 자주 접근하는지는 CPU의 성능 카운터로 재고, 쓸 수 있는 이벤트 이름은 칩마다 다르므로 `perf list`에서 찾습니다.

### 자동 이동은 언제 켜 두나

커널에는 페이지를 스스로 옮기는 기능도 있습니다. NUMA balancing은 페이지를 잠깐 막아 두었다가 다음 접근에서 fault를 일으켜 누가 쓰는지 알아내고, 쓰는 쪽 노드로 옮깁니다. `follow`는 노드 0에 놓인 64 MB를 노드 1의 스레드가 계속 읽게 하고 1초마다 셉니다.

```bash
sudo sysctl kernel.numa_balancing=0; ./follow | tail -1
sudo sysctl kernel.numa_balancing=1; ./follow
./follow bind | tail -1
```

```text
kernel.numa_balancing = 0
4 s                          N0 16384  N1     0  N2     0  none     0  zero     0
kernel.numa_balancing = 1
0 s                          N0 16384  N1     0  N2     0  none     0  zero     0
1 s                          N0 16384  N1     0  N2     0  none     0  zero     0
2 s                          N0     0  N1 16384  N2     0  none     0  zero     0
3 s                          N0     0  N1 16384  N2     0  none     0  zero     0
4 s                          N0     0  N1 16384  N2     0  none     0  zero     0
4 s                          N0 16384  N1     0  N2     0  none     0  zero     0
```

켜 두면 2초 만에 전부 노드 1로 따라왔습니다. 마지막 줄은 버퍼에 `mbind()`로 정책을 건 경우인데, 켜져 있어도 움직이지 않았습니다. 커널은 직접 정책을 건 주소 범위를 건너뜁니다([mempolicy.c 1834~1855행](https://github.com/torvalds/linux/blob/v6.12/mm/mempolicy.c#L1834-L1855), [fair.c 3373~3377행](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L3373-L3377)). `numactl --membind`로 건 스레드 정책도 똑같이 건너뜁니다. 묶은 노드들 안에서 자동 이동을 허락하려면 `numactl --balancing --membind=0,1`처럼 씁니다. 정책을 건 버퍼에서 넘친 페이지는 나중에 자리가 난다고 저절로 돌아오지 않습니다.

- 배치를 손보지 않은 프로그램이 오래 돌고, 스레드마다 쓰는 데이터가 나뉘어 있으면 켜 둡니다. Debian 13 커널은 노드가 둘 이상이면 기본으로 켭니다.
- 중요한 프로그램을 모두 노드에 묶어 두었으면 끕니다. 커널 문서도 이미 노드에 묶인 작업이라면 끄라고 적습니다. 페이지를 막고 fault를 처리하는 비용이 남고, 그만큼 이득이 난다는 보장은 없기 때문입니다([kernel.rst 694~705행](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/kernel.rst?plain=1#L694-L705)).
- 실시간 커널에는 이 기능이 없습니다. `CONFIG_PREEMPT_RT`를 켜면 빌드되지 않습니다([init/Kconfig 926~930행](https://github.com/torvalds/linux/blob/v6.12/init/Kconfig#L926-L930)). 배치를 직접 정해야 합니다.

`kernel.numa_balancing`은 시스템 전체에 적용됩니다. 바꾸기 전에 `sysctl kernel.numa_balancing`으로 값을 적어 둡니다. 2가 들어 있으면 메모리 계층 사이를 옮기는 기능이 켜진 것이라 0이나 1로 덮어쓰지 않습니다. 묶지 않은 다른 서비스가 있으면 끄지 말고 그대로 둡니다.

## 버퍼 하나를 어디에 둘지 정하는 순서

버퍼마다 다음을 차례로 묻습니다. 먼저 맞는 답에서 멈춥니다.

1. 노드가 하나인가? 배치할 것이 없습니다. 캐시 line과 IRQ를 봅니다.
2. 캐시에 들어갈 만큼 작은가? 그대로 둡니다. 옮겨서 얻을 것이 적습니다.
3. PCIe 장치가 채우고 스레드가 읽는가? 장치가 붙은 노드에 스레드와 버퍼를 함께 둡니다. 노드 번호는 `/sys/bus/pci/devices/<주소>/numa_node`에 있고, -1이면 커널도 모른다는 뜻입니다([ABI 문서 344~352행](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci#L344-L352)). 그 장치의 IRQ도 [7-13](/blog/embedded/modern-recipes/part7-13-irq-affinity)의 방법으로 같은 노드의 CPU에 보냅니다.
4. 크고 가끔 쓰는가? CPU 없는 노드가 있으면 거기에 `preferred`로 두어, 빠른 노드의 자리를 아낍니다.
5. 한 스레드가 주로 쓰는가? 스레드를 노드에 고정하고, 버퍼를 같은 노드에 `preferred`로 둡니다. 도입의 ring buffer가 여기에 해당합니다.
6. 여러 노드의 스레드가 함께 읽는가? 작고 거의 바뀌지 않으면 노드마다 사본을 둡니다. 크면 `interleave`로 흩어 둡니다.

5번에서 버퍼가 이미 크게 채워져 있거나 장치 옆에 있어야 한다면, 반대로 스레드를 버퍼의 노드로 옮깁니다. 스레드를 옮기면 캐시를 다시 채우는 비용이 들고, 버퍼를 옮기면 모든 페이지를 복사합니다. 그 노드의 CPU가 이미 바쁘면 버퍼를 옮깁니다.

노드를 정했다면 마지막 단계는 같습니다. 시작할 때 전부 쓰고, 세고, 어긋났으면 알립니다.

### 시작할 때 확인하는 코드

`place_region()`은 버퍼를 만들어 노드를 지정하고, 바로 다 써서 페이지를 확보합니다. 넘친 페이지가 있으면 `MPOL_BIND`와 `MPOL_MF_MOVE`로 한 번 끌어오고, 그래도 다른 노드에 남은 페이지 수를 돌려줍니다.

```c title="place.h"
#ifndef PLACE_H
#define PLACE_H
#include <stddef.h>

struct region { void *addr; size_t len; };

/* 0: every page is on node.  > 0: pages elsewhere.  < 0: -errno, no buffer. */
long place_region(struct region *out, size_t len, int node);
int free_region(struct region *r);
#endif
```

```c title="place.c"
#include <numa.h>
#include <sys/mman.h>
#include "place.h"
#include "where.h"

static int set_policy(void *p, size_t len, int mode,
                      const struct bitmask *mask, unsigned flags)
{
    return mbind(p, len, mode, mask->maskp, mask->size + 1, flags) < 0
               ? -errno : 0;
}

long place_region(struct region *out, size_t len, int node)
{
    struct bitmask *mask;
    struct where w;
    long result;
    void *p;

    if (!out || out->addr || !len || node < 0 || node >= MAX_NODE)
        return -EINVAL;
    if (numa_available() < 0)
        return -ENOSYS;
    mask = numa_get_mems_allowed();
    if (!mask)
        return -ENOMEM;
    if (!numa_bitmask_isbitset(mask, (unsigned)node)) {
        numa_bitmask_free(mask);
        return -ENODEV;                 /* absent, or outside the cpuset */
    }
    numa_bitmask_setbit(numa_bitmask_clearall(mask), (unsigned)node);

    p = mmap(NULL, len, PROT_READ | PROT_WRITE,
             MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) {
        result = -errno;
    } else if ((result = set_policy(p, len, MPOL_PREFERRED, mask, 0)) < 0) {
        munmap(p, len);                 /* checked here, not printed and lost */
    } else {
        memset(p, 0, len);              /* get the pages now, while failing is cheap */
        /* File cache may have filled the node: drop it and pull strays back.
           BIND lasts only for this move, which fails instead of killing. */
        result = set_policy(p, len, MPOL_BIND, mask, MPOL_MF_MOVE);
        if (!result)
            result = set_policy(p, len, MPOL_PREFERRED, mask, 0);
        if (!result)
            result = where(p, len, &w);
        if (result < 0) {
            munmap(p, len);
        } else {
            size_t page = (size_t)sysconf(_SC_PAGESIZE);

            result = (long)((len + page - 1) / page) - w.node[node];
            *out = (struct region){ p, len };
        }
    }
    numa_bitmask_free(mask);
    return result;
}

int free_region(struct region *r)
{
    if (!r || !r->addr)
        return -EINVAL;
    if (munmap(r->addr, r->len) < 0)
        return -errno;
    *r = (struct region){ 0 };          /* a second call now fails cleanly */
    return 0;
}
```

실패를 세 종류로 나눴습니다. 노드가 없거나 허용되지 않으면 `-ENODEV`, `mbind()`가 거절하면 그 오류 번호, 자리가 모자라 넘쳤으면 넘친 페이지 수입니다. 앞의 두 경우에는 버퍼를 남기지 않습니다. 끌어올 때 커널은 그 노드의 파일 캐시를 비웁니다. swap이 켜져 있으면 다른 프로그램의 메모리를 내보낼 수도 있으므로 시작할 때만 부릅니다. `mask->size`에 1을 더하는 까닭은 커널이 받은 비트 수에서 하나를 빼고 읽기 때문입니다([mempolicy.c 1434~1437행](https://github.com/torvalds/linux/blob/v6.12/mm/mempolicy.c#L1434-L1437)). libnuma도 똑같이 1을 더해 부릅니다.

다음은 이 함수를 쓰는 프로그램의 시작 부분입니다. 작업 스레드가 먼저 자기를 고정하고, 그다음에 버퍼를 얻습니다.

```c title="startup.c"
#include <errno.h>
#include <numa.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "place.h"

enum { RING = 64 << 20 };
struct worker { int cpu_node, mem_node, ok; struct region ring; };

static void *rx_worker(void *arg)
{
    struct worker *w = arg;
    long away;

    if (numa_run_on_node(w->cpu_node) < 0) {
        fprintf(stderr, "worker: cannot run on node %d: %s\n",
                w->cpu_node, strerror(errno));
        return NULL;
    }
    away = place_region(&w->ring, RING, w->mem_node);
    if (away < 0) {
        fprintf(stderr, "ring: node %d refused: %s\n",
                w->mem_node, strerror((int)-away));
        return NULL;
    }
    printf("worker on node %d, ring on node %d, distance %d, "
           "%ld pages elsewhere\n", w->cpu_node, w->mem_node,
           numa_distance(w->cpu_node, w->mem_node), away);
    w->ok = away == 0;
    /* ... the receive loop starts here ... */
    return NULL;
}

/* startup <cpu node> <memory node> */
int main(int argc, char **argv)
{
    struct worker w = { 0 };
    pthread_t t;

    if (argc != 3 || numa_available() < 0)
        return 2;
    w.cpu_node = atoi(argv[1]);
    w.mem_node = atoi(argv[2]);
    if (pthread_create(&t, NULL, rx_worker, &w) || pthread_join(t, NULL))
        return 2;
    if (w.ring.addr && free_region(&w.ring) < 0)
        w.ok = 0;
    puts(w.ok ? "start" : "do not start");
    return !w.ok;
}
```

```bash
gcc -std=gnu11 -O2 -Wall -Wextra startup.c place.c -o startup -lnuma -pthread
./startup 1 1                             # same node
./startup 1 2                             # memory-only node
./startup 2 2                             # no CPU there
sudo systemd-run --scope -q -p AllowedMemoryNodes=0 ./startup 1 1
sync; echo 1 | sudo tee /proc/sys/vm/drop_caches > /dev/null
numactl --preferred=1 ./fill 720 20 &  sleep 3
./startup 1 1                             # node 1 is already full
kill %1; wait
numactl --membind=1 cat ~/big > /dev/null # now full of file cache instead
./startup 1 1
rm ~/big
```

```text
worker on node 1, ring on node 1, distance 10, 0 pages elsewhere
start
worker on node 1, ring on node 2, distance 28, 0 pages elsewhere
start
worker: cannot run on node 2: Invalid argument
do not start
ring: node 1 refused: No such device
do not start
720 MB                       N0 14485  N1 169835  N2     0  none     0  zero     0
worker on node 1, ring on node 1, distance 10, 12398 pages elsewhere
do not start
worker on node 1, ring on node 1, distance 10, 0 pages elsewhere
start
```

다른 프로그램이 노드 1을 채운 실행에서는 끌어온 뒤에도 12,398페이지가 다른 노드에 남았습니다. 넘치는 양은 그때 남은 자리에 따라 달라집니다. 이때 커널 로그에 `page allocation failure`가 남을 수 있습니다. 끌어올 자리를 못 찾았다는 기록이고, 죽은 프로세스는 없습니다. `membind`였다면 여기서 누군가 죽었을 상황을 숫자로 받아 스스로 판단합니다. 느려도 도는 편이 나은 제품이라면 `start`로 바꾸고 이 줄을 로그에 남깁니다. 파일 캐시가 채운 마지막 실행에서는 넘친 페이지가 모두 돌아왔습니다.

이 확인은 시작한 순간의 사진입니다. 나중에 cpuset의 노드 목록이 바뀌거나, 누가 `migratepages`를 실행하거나, 메모리가 모자라 페이지가 swap이나 느린 노드로 밀려나면 자리가 달라집니다. 오래 도는 프로그램은 `where()`를 가끔 다시 불러 기록합니다.

`numa_run_on_node()`는 노드 안의 모든 CPU를 허용하고, -1을 넘기면 고정을 풉니다. `taskset`이나 systemd의 `CPUAffinity`로 이미 좁혀 두었어도 노드 전체로 다시 넓히므로, 격리한 코어에 고정한 스레드에서는 부르지 않습니다.

코어 하나에 고정하려면 [PE 4-10의 `sched_setaffinity()`](/blog/embedded/performance-engineering/part4-10-smp-analysis#cpu-affinity)를 씁니다. 잠깐 고정했다가 되돌리려면 먼저 `sched_getaffinity()`로 원래 목록을 저장합니다. `sched_setaffinity()`는 실패하면 -1과 `errno`를 돌려주고, `pthread_setaffinity_np()`는 `errno` 대신 오류 번호를 직접 돌려줍니다.

### 효과를 잴 때

배치가 맞는지 확인한 다음에 시간을 잽니다. `startup.c`는 배치만 하고 시간을 재지 않으므로, `the receive loop starts here` 주석 자리에 제품의 처리 루프를 넣고 앞뒤에서 `clock_gettime(CLOCK_MONOTONIC, ...)`을 읽습니다. 캐시보다 큰 버퍼를 여러 번 훑어야 메모리의 차이가 드러납니다. 가까운 쪽과 먼 쪽을 비교할 때는 `./startup 1 1`과 `./startup 0 1`처럼 CPU의 노드만 바꾸고, 다음을 함께 적습니다.

- CPU와 페이지의 노드, THP 설정, 정책, `kernel.numa_balancing` 값
- 처음 쓴 스레드, 버퍼 크기, 함께 돌던 부하

노드를 맞추면 메모리에 접근하는 시간이 줄어듭니다. 인터럽트, 타이머, 스케줄러 때문에 생기는 지연은 그대로이므로, 데드라인이 있는 스레드는 [7-13의 CPU 격리와 PREEMPT_RT 설정](/blog/embedded/modern-recipes/part7-13-irq-affinity#부팅-시-기본값--irqaffinity와-isolcpus)을 따로 합니다.

## CPU 없는 노드: HBM과 CXL

HBM(High Bandwidth Memory)은 대역폭이 큰 적층 메모리이고, CXL(Compute Express Link) 메모리는 PCIe와 같은 물리 연결로 붙여 용량을 늘리는 메모리입니다. 둘 다 Linux에 노드로 나타날 때만 이 글의 방법이 통합니다. 이름이 아니라 `numactl --hardware`의 목록으로 판단합니다.

- HBM: NVIDIA Grace Hopper는 CPU의 LPDDR5X와 GPU의 HBM3를 노드 둘로 보여 줍니다([Schieffer 등](https://arxiv.org/pdf/2407.07850), 2.1절). `/sys/devices/system/node`에 나타나지 않는 GPU의 HBM은 CUDA나 ROCm 같은 장치 API로 할당합니다.
- CXL: 펌웨어가 일반 메모리로 알려 주면 부팅할 때부터 노드로 보입니다. 메모리가 dax 장치로 남아 있으면 `mmap()`으로 직접 쓰고, `kmem` 드라이버에 붙이면 CPU 없는 노드가 됩니다([drivers/dax/Kconfig 47~79행](https://github.com/torvalds/linux/blob/v6.12/drivers/dax/Kconfig#L47-L79)).

노드로 나타나면 실험의 노드 2와 똑같이 다룹니다. CPU가 없으니 `--cpunodebind=2`는 실패하고, CPU는 가까운 노드에, 메모리만 노드 2에 둡니다. 어느 데이터를 올리고 내릴지는 [HBM 9장](/blog/embedded/hardware/hbm/chapter09-cxl-mem)이, 커널이 페이지를 계층 사이로 옮기는 모습은 [Memory Debugging 7장](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)이 다룹니다.

## 실험 환경 만들기

Apple Silicon Mac의 QEMU 11.2.0(Homebrew)에서 Debian 13 arm64를 돌렸습니다. 커널은 6.12.122, libnuma와 numactl은 2.0.19, GCC는 14.2입니다. 먼저 이미지를 받습니다. 빈 디렉터리 하나에서 시작하고, 이 글의 소스 파일도 모두 거기에 둡니다.

```bash
curl -LO https://cloud.debian.org/images/cloud/trixie/latest/debian-13-nocloud-arm64.qcow2
qemu-img create -f qcow2 -b debian-13-nocloud-arm64.qcow2 -F qcow2 numa.qcow2
```

원본 이미지는 그대로 두고 바뀐 내용만 `numa.qcow2`에 쌓입니다. 메모리 조각 셋을 만들어 노드에 하나씩 붙이고, 노드 2에는 CPU를 주지 않습니다.

```bash title="run-vm.sh"
#!/bin/sh
qemu-system-aarch64 -M virt -accel hvf -cpu host \
  -smp 4,sockets=2,cores=2 -m 2G -bios edk2-aarch64-code.fd \
  -object memory-backend-ram,id=m0,size=768M \
  -object memory-backend-ram,id=m1,size=768M \
  -object memory-backend-ram,id=m2,size=512M \
  -numa node,nodeid=0,cpus=0-1,memdev=m0 \
  -numa node,nodeid=1,cpus=2-3,memdev=m1 \
  -numa node,nodeid=2,memdev=m2 \
  -numa dist,src=0,dst=1,val=21 \
  -numa dist,src=0,dst=2,val=28 \
  -numa dist,src=1,dst=2,val=28 \
  -drive if=virtio,format=qcow2,file=numa.qcow2 \
  -nic user,model=virtio-net-pci \
  -virtfs local,path=.,mount_tag=lab,security_model=none \
  -nographic
```

`sh run-vm.sh`로 켭니다. 첫 부팅에서 아무 키나 누르라거나 시간대를 고르라고 하면 Enter로 넘기고, root 암호는 꼭 정합니다. 암호를 건너뛰면 로그인할 수 없습니다. `root`로 로그인한 뒤 도구를 설치하고, 호스트의 디렉터리를 `/lab`에 붙입니다. root로 실행하므로 본문의 `sudo`는 빼도 됩니다.

```bash
apt-get update
apt-get install -y gcc libc6-dev libnuma-dev numactl
mkdir -p /lab && mount -t 9p lab /lab && cd /lab
```

설치가 끝나면 프로그램을 모두 빌드합니다.

```bash
CFLAGS="-std=gnu11 -O2 -Wall -Wextra"
for f in touch fill move outside follow; do
    gcc $CFLAGS $f.c -o $f -lnuma -pthread
done
gcc $CFLAGS startup.c place.c -o startup -lnuma -pthread
```

끝나면 `poweroff`로 끕니다. 컴퓨터가 arm64가 아니면 `-accel hvf -cpu host`를 `-accel tcg -cpu max`로 바꿉니다. CPU를 소프트웨어로 흉내 내므로 느리지만 노드 구성은 같습니다.

<details>
<summary>버퍼를 만들어 쓰고 세는 프로그램 <code>fill.c</code></summary>

```c title="fill.c"
#include <stdlib.h>
#include <sys/mman.h>
#include "where.h"

/* fill <MB> [seconds]: write a new buffer, show where it landed, then wait. */
int main(int argc, char **argv)
{
    size_t len = (size_t)atoi(argc > 1 ? argv[1] : "64") << 20;
    char what[32];
    void *p = mmap(NULL, len, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);

    if (p == MAP_FAILED)
        return 1;
    memset(p, 1, len);
    snprintf(what, sizeof what, "%zu MB", len >> 20);
    show(what, p, len);
    fflush(stdout);
    sleep(argc > 2 ? (unsigned)atoi(argv[2]) : 0);
    return 0;
}
```

</details>

<details>
<summary>허용되지 않은 노드를 청하는 프로그램 <code>outside.c</code></summary>

```c title="outside.c"
#include <numa.h>
#include <stdlib.h>
#include "where.h"

int main(int argc, char **argv)
{
    size_t len = 4 << 20;
    struct bitmask *allowed;
    void *p;

    (void)argv;
    numa_exit_on_error = argc > 1;
    if (numa_available() < 0 || !(allowed = numa_get_mems_allowed()))
        return 1;
    printf("node 1 allowed: %d\n", numa_bitmask_isbitset(allowed, 1));
    numa_bitmask_free(allowed);
    fflush(stdout);
    errno = 0;
    p = numa_alloc_onnode(len, 1);
    printf("pointer %s, errno %d\n", p ? "OK" : "NULL", errno);
    if (!p)
        return 1;
    memset(p, 1, len);
    show("numa_alloc_onnode(len, 1)", p, len);
    return 0;
}
```

</details>

<details>
<summary>놓인 페이지를 옮기는 프로그램 <code>move.c</code></summary>

```c title="move.c"
#include <numa.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include "where.h"

enum { LEN = 4 << 20 };

static void bind_to(const char *what, void *p, int node, unsigned flags)
{
    unsigned long mask = 1UL << node;
    long ret = mbind(p, LEN, MPOL_BIND, &mask, sizeof mask * 8 + 1, flags);

    printf("mbind: %s\n", ret < 0 ? strerror(errno) : "OK");
    show(what, p, LEN);
}

int main(void)
{
    char *p = mmap(NULL, LEN, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    int node = 0, status = -1;
    void *page = p;
    pid_t child;

    if (p == MAP_FAILED || numa_run_on_node(0) < 0)
        return 1;
    memset(p, 1, LEN);
    show("written on node 0", p, LEN);
    bind_to("policy only", p, 1, 0);
    bind_to("ask for a check", p, 1, MPOL_MF_STRICT);
    bind_to("move and check", p, 1, MPOL_MF_STRICT | MPOL_MF_MOVE);

    child = fork();                     /* now two processes map the pages */
    if (child == 0) {
        pause();
        _exit(0);
    }
    if (move_pages(0, 1, &page, &node, &status, MPOL_MF_MOVE) < 0)
        perror("move_pages");
    printf("one shared page to node 0: %s\n",
           status < 0 ? strerror(-status) : "moved");
    bind_to("shared with a child", p, 0, MPOL_MF_STRICT | MPOL_MF_MOVE);
    kill(child, SIGKILL);
    waitpid(child, NULL, 0);
    bind_to("child is gone", p, 0, MPOL_MF_STRICT | MPOL_MF_MOVE);
    return 0;
}
```

</details>

<details>
<summary>자동 이동을 지켜보는 프로그램 <code>follow.c</code></summary>

```c title="follow.c"
#include <numa.h>
#include <pthread.h>
#include <stdlib.h>
#include <sys/mman.h>
#include "where.h"

enum { LEN = 64 << 20 };
static volatile int stop;
static volatile unsigned char sink;

static void *reader(void *arg)          /* node 1 keeps reading */
{
    unsigned char *p = arg;

    numa_run_on_node(1);
    while (!stop)
        for (size_t i = 0; i < LEN; i += 64)
            sink = p[i];
    return NULL;
}

/* follow [bind]: main writes on node 0, then watch where the pages go. */
int main(int argc, char **argv)
{
    void *p = mmap(NULL, LEN, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    unsigned long node0 = 1;
    pthread_t t;
    char what[32];

    (void)argv;
    if (p == MAP_FAILED || numa_run_on_node(0) < 0)
        return 1;
    if (argc > 1 && mbind(p, LEN, MPOL_BIND, &node0, sizeof node0 * 8 + 1, 0) < 0)
        return 1;
    memset(p, 1, LEN);
    if (pthread_create(&t, NULL, reader, p))
        return 1;
    for (int s = 0; s <= 4; s++) {
        snprintf(what, sizeof what, "%d s", s);
        show(what, p, LEN);
        sleep(1);
    }
    stop = 1;
    pthread_join(t, NULL);
    return 0;
}
```

</details>

## 자주 보는 함정

> ⚠️ `calloc()`이나 `memset()`으로 시작하는 초기화 함수

`main()`에서 모든 스레드의 버퍼를 한 번에 0으로 채우면 전부 `main()`의 노드에 놓입니다. 초기화를 각 스레드로 옮기거나 `place_region()`으로 노드를 지정합니다.

> ⚠️ 노드 번호를 코드에 고정

노드 번호는 보드와 펌웨어 설정에 따라 바뀝니다. 설정 파일이나 인자로 받고, `startup.c`처럼 없는 노드를 거절합니다. 번호는 중간이 비어 있을 수도 있으므로 0부터 차례로 있다고 여기지 말고 `numa_get_mems_allowed()`의 비트를 봅니다.

> ⚠️ 파일을 읽어 온 메모리

이미 page cache에 있는 파일은 `--membind`를 걸어도 원래 노드에 남습니다. [Memory Debugging 6장의 numastat 실험](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics#노드별-사용량--numastat)에서 볼 수 있습니다.

## 정리

- 스레드를 노드 1에 고정해도 데이터가 노드 0에 있던 까닭은, `main()`이 먼저 썼기 때문입니다. 처음 쓰는 순간 노드가 정해지고, 직접 옮기거나 NUMA balancing이 옮기지 않는 한 그 자리에 남습니다.
- 스레드의 노드, 버퍼의 정책, 페이지의 위치는 따로 움직입니다. 믿을 것은 위치를 센 값입니다. `numa_alloc_onnode()`의 포인터도, `mbind()`의 성공도 위치를 보장하지 않았습니다.
- `membind`는 노드가 꽉 차면 메모리가 남아 있어도 프로세스를 죽이고, 상관없는 이웃이 먼저 죽을 수도 있습니다. `preferred`로 두고, 넘친 페이지는 끌어온 뒤 셉니다.
- 노드가 하나인 보드에서는 배치할 일이 없습니다. `cat /sys/devices/system/node/online`이 `0`이면 캐시와 IRQ로 넘어갑니다. 시작할 때 버퍼를 한 번 다 써서 처음 쓰는 비용을 미리 치르는 것은 그대로 쓸모가 있습니다.

기존 프로그램이라면 두 가지를 나란히 보는 것부터 시작합니다. `numastat -p PID`는 메모리가 있는 노드를, `ps -L -o tid,psr,comm -p PID`는 스레드마다 마지막으로 실행된 CPU 번호(`PSR`)를 보여 줍니다. CPU 번호가 속한 노드는 `numactl --hardware`에 있습니다. 스레드의 노드와 메모리의 노드가 다르면 `numactl --cpunodebind`로 묶어 재 보고, 이득이 확인되면 그때 코드에 `place_region()`을 넣습니다.

다음 편은 **SIMD**입니다. 데이터를 가까이 둔 다음, 명령 하나로 여러 값을 한꺼번에 처리하는 방법을 다룹니다.

## 관련 항목

- [8-05: Zero-Copy Pipeline](/blog/embedded/modern-recipes/part8-05-zero-copy) — 이전 편. 버퍼를 복사하지 않고 다음 단계로 넘기기
- [8-07: SIMD 적용 점검](/blog/embedded/modern-recipes/part8-07-simd) — 다음 편. 벡터화가 실제로 됐는지 확인하기
- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — 노드가 하나여도 생기는 코어 사이의 경합
- [7-13: IRQ Affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — 장치의 인터럽트를 버퍼와 같은 노드의 CPU로 보내기
- [12-10: Zero-Copy Camera](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 큰 프레임 버퍼를 여러 장치가 함께 쓰는 구성
- [PE 4-10: SMP 성능 분석](/blog/embedded/performance-engineering/part4-10-smp-analysis) — 코어 하나에 고정하기와 migration 비용 측정
- [PE 4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 같은 노드 안에서 캐시 line 때문에 느려지는 경우
- [RTOS 4-07: SMP RTOS 설계](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — Linux가 아닌 RTOS의 코어 고정
- [Memory Debugging 7장](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics) — CXL 노드로 내려가고 올라오는 페이지를 추적한 실험

## 1차 자료

- [Linux v6.12 NUMA 개요](https://github.com/torvalds/linux/blob/v6.12/Documentation/mm/numa.rst?plain=1), [NUMA memory policy](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numa_memory_policy.rst?plain=1): 노드의 뜻, 기본 정책, 정책의 범위와 모드입니다.
- [mbind(2)](https://man7.org/linux/man-pages/man2/mbind.2.html), [move_pages(2)](https://man7.org/linux/man-pages/man2/move_pages.2.html), [get_mempolicy(2)](https://man7.org/linux/man-pages/man2/get_mempolicy.2.html)(man-pages 6.20): 플래그와 페이지별 상태 값입니다.
- [numactl·libnuma 2.0.19 소스](https://github.com/numactl/numactl/tree/v2.0.19), [numa(3)](https://man7.org/linux/man-pages/man3/numa.3.html): `numa_error()`의 동작과 기본 정책입니다.
- [cgroup v2의 cpuset](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/cgroup-v2.rst?plain=1#L2345-L2393): 허용된 노드 목록과, 목록을 바꿀 때 페이지가 옮겨지는 규칙입니다.
- [Systematic CXL Memory Characterization and Performance Analysis at Scale](https://doi.org/10.1145/3676641.3715987)(ASPLOS 2025, [공개 사본](https://arxiv.org/abs/2409.14317)): 소켓 사이의 지연 시간과 대역폭 표입니다.
- [QEMU 11.2.0 `-numa` 옵션](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/qemu-options.hx): 가상 머신에 노드와 거리를 주는 옵션입니다.
