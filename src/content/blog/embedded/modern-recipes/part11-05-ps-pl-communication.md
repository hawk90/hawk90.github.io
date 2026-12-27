---
title: "Zynq PS-PL 통신 — GP·HP·ACP 인터페이스 선택"
slug: "embedded/modern-recipes/part11-05-ps-pl-communication"
date: 2026-04-20T09:04:00
description: "PL이 DDR에 쓴 프레임을 CPU가 읽을 때 옛 값이 섞이는 원인을 캐시 모델로 가르고, 데이터 크기와 속도로 GP·HP·ACP를 고른 뒤 ACP와 device tree 설정이 어긋날 때의 증상까지 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 127
tags: [recipes, fpga, zynq, ps-pl, axi]
topics: ["embedded"]
---

## 한 줄 요약

> **PL이 쓴 프레임에 옛 값이 섞이면 포트를 바꾸기 전에 DMA가 끝난 뒤 캐시를 무효화하는지부터 봅니다.** 큰 프레임은 HP로 보내고 Linux DMA API로 캐시를 맞춥니다. ACP는 L2 캐시보다 훨씬 작은 데이터를 CPU가 곧바로 쓸 때 고릅니다.

## 카메라 화면에 지난 프레임이 섞입니다

Zynq-7000 보드에서 카메라 영상을 받습니다. 이 칩에는 Arm 코어가 든 PS(Processing System)와 FPGA인 PL(Programmable Logic)이 함께 있습니다. PL이 1920 × 1080, 픽셀당 4바이트 프레임을 초당 60장씩 DDR 메모리에 쓰고, 인터럽트로 알리면 CPU가 읽어 처리합니다.

대부분 잘 되는데 가끔 화면 한쪽에 지난 프레임의 조각이 보입니다. PL 쪽 파형을 보면 값은 제대로 나갔습니다. 누군가 "HP 포트 말고 ACP를 쓰면 캐시가 알아서 맞는다"고 합니다. 포트를 바꾸면 될까요?

답하려면 두 가지를 알아야 합니다. 옛 값이 어디에 남아 있는지, 그리고 이만한 데이터를 어느 포트가 감당하는지입니다. 읽는 데는 C 포인터와, CPU가 메모리를 캐시에 복사해 두고 쓴다는 정도만 알면 됩니다.

포트의 사양은 AMD [UG585](https://docs.amd.com/r/en-US/ug585-zynq-7000-SoC-TRM)(Zynq 7000 기술 참고 매뉴얼) v1.15, Linux 동작은 6.12 소스에서 확인했습니다. 캐시 실험은 PC에서 돌린 작은 모델입니다. Zynq 보드에서 잰 값은 없습니다.

## PL에서 DDR로 가는 길은 셋입니다

![PL에서 DDR로 가는 세 경로. S_AXI_GP는 interconnect를 거친다. S_AXI_ACP는 SCU와 L2 캐시를 거친다. S_AXI_HP는 1 KB FIFO만 거쳐 DDR에 닿으므로 CPU 캐시를 지나지 않는다.](/images/blog/modern-recipes/diagrams/part11-05-port-paths.svg)

그림에서 볼 것은 CPU 캐시를 지나는지입니다. ACP만 지납니다. 이름의 `S`는 PS가 요청을 받는 쪽(slave)이라는 뜻입니다. 요청은 PL이 냅니다.

| 포트 | 개수 | 요청하는 쪽 | 폭 | 앞의 버퍼 |
|---|---:|---|---|---|
| `M_AXI_GP` | 2 | PS | 32비트 | 없음 |
| `S_AXI_GP` | 2 | PL | 32비트 | 없음 |
| `S_AXI_HP` | 4 | PL | 32 또는 64비트 | 읽기와 쓰기에 1 KB씩 |
| `S_AXI_ACP` | 1 | PL | 64비트 | 없음. SCU에 바로 연결 |

- **GP(General Purpose):** 32비트이고 앞에 버퍼가 없습니다. UG585는 고성능용이 아니라고 적습니다.
- **HP(High Performance):** 읽기와 쓰기에 1 KB FIFO가 하나씩 있어 긴 전송이 끊기지 않습니다. DDR과 OCM(On-Chip Memory, 칩 안의 256 KB 메모리)에만 닿습니다. CPU 캐시는 지나지 않습니다.
- **ACP(Accelerator Coherency Port):** SCU(Snoop Control Unit)에 붙습니다. SCU는 두 CPU의 L1 캐시가 같은 주소에 다른 값을 갖지 않게 맞추는 회로입니다. 그래서 PL의 요청도 CPU 캐시와 맞출 수 있습니다. 이렇게 하드웨어가 캐시와 값을 맞춰 주는 접근을 coherent하다고 합니다.

반대 방향의 길도 있습니다. `M_AXI_GP0`과 `M_AXI_GP1`은 CPU가 PL의 레지스터를 읽고 쓰는 포트입니다. CPU에게는 `0x4000_0000`과 `0x8000_0000`부터 1 GB씩의 주소로 보입니다. "이 주소에 프레임을 써라" 같은 명령은 이 길로 보냅니다. PL 쪽 레지스터는 [11-04](/blog/embedded/modern-recipes/part11-04-axi)의 AXI4-Lite slave로 만듭니다. PS의 포트는 AXI3라서 burst가 16번까지이므로, 사이에 AMD의 AXI interconnect를 넣어 규격을 바꿉니다.

## HP에서 틀린 값이 나오는 순서는 넷입니다

HP로 들어온 값은 DDR에만 써집니다. CPU 캐시에 같은 주소의 옛 복사본이 있으면 CPU는 그것을 읽습니다. 이 복사본을 버려 다음에 DDR에서 다시 읽게 하는 일이 무효화(invalidate)입니다. 그런데 한 번 무효화해도 문제가 남는 경우가 있습니다. DDR 한 페이지와 캐시 하나로 된 모델로 하나씩 만들어 봤습니다. 캐시는 줄(cache line) 단위로 값을 담고, 한 줄은 Zynq-7000과 같은 32바이트입니다. PL은 버퍼 256 word(한 word는 4바이트)를 새 값으로 쓰고, CPU가 읽은 값과 DDR에 남은 값이 몇 word나 틀렸는지 셉니다.

```text
$ cc -std=c11 -O1 cache_model.c -o cache_model && ./cache_model
wrong words out of 256                       CPU      DDR
1 HP, no cache maintenance                   256        0
2 HP, invalidate before the DMA only           8        0
3 HP, invalidate before and after              0        0
4 HP, buffer cleared, invalidate after only   32       32
5 HP, before and after, shared first line      4        4
6 ACP coherent, no maintenance                 0        0
7 ACP coherent into L2, invalidate after     256      256
```

두 열을 함께 보는 것이 요령입니다. DDR이 맞으면 CPU가 옛 복사본을 본 것이고, DDR까지 틀리면 PL이 쓴 값이 사라진 것입니다. 이 구분은 DDR을 따로 들여다볼 수 있는 모델 안에서만 바로 됩니다. 보드에서 CPU로 읽은 값은 캐시를 거친 값이므로, DDR을 보려면 PL이 다시 읽어 비교하게 합니다.

**1번, 캐시를 전혀 관리하지 않음.** 지난 프레임을 읽을 때 캐시에 들어온 값을 그대로 다시 읽습니다. 전부 틀립니다. 큰 프레임이라면 그사이 다른 데이터에 밀려난 줄은 맞고 남은 줄만 틀려서, 화면 일부에만 조각이 보입니다.

**2번, DMA 전에만 무효화.** 가장 헷갈리는 경우입니다. CPU가 버퍼 바로 앞의 데이터를 읽자 캐시가 다음 줄까지 미리 가져왔습니다. DMA가 아직 쓰기 전이라 옛 값이 다시 들어왔습니다. 첫 32바이트만 틀립니다. 버퍼를 건드린 코드가 없는데도 생깁니다.

UG585에 따르면 L2의 prefetch는 4 KB 경계를 넘지 않으므로, 페이지 경계에 맞춘 버퍼에서는 덜 나타날 수 있습니다. 그래도 믿을 일은 아닙니다. Linux도 이것을 전제로 합니다. [`dma-mapping.c`](https://github.com/torvalds/linux/blob/v6.12/arch/arm/mm/dma-mapping.c#L100-L104)의 주석은 CPU가 추측해서 미리 읽는다고 보고 무효화를 전송이 끝난 뒤로 미룬다고 적습니다.

**4번, 버퍼를 0으로 지운 뒤 바로 DMA.** 지운 값은 아직 캐시에만 있습니다. DMA 도중 캐시가 자리를 비우려고 그 줄을 DDR에 내보내면, PL이 방금 쓴 값을 0으로 덮습니다. DDR까지 틀렸으므로 나중에 무효화해도 돌아오지 않습니다.

**5번, 버퍼가 줄 중간에서 시작.** 첫 줄을 다른 변수와 나눠 씁니다. DMA 동안 CPU가 그 변수를 고치면 줄 전체가 캐시로 들어왔다가 DDR로 나가면서 PL의 값을 덮습니다. 순서를 다 지켜도 틀립니다.

3번처럼 DMA 앞뒤로 모두 무효화하고 버퍼를 줄 경계에 맞추면 틀린 값이 없습니다. 6번과 7번은 ACP에서 다시 봅니다. 모델은 캐시가 한 층뿐이고 prefetch도 다음 한 줄만 가져옵니다. 실제 칩에서 몇 word가 틀릴지는 알려 주지 않지만, 어떤 순서가 위험한지는 알려 줍니다.

## 고치는 것은 포트가 아니라 순서입니다

Linux 드라이버에서는 캐시 명령을 직접 부르지 않고 DMA API에 맡깁니다. 버퍼를 누가 쓸 차례인지 알려 주면 API가 필요한 캐시 작업을 합니다. `dma_alloc_noncoherent()`는 CPU가 캐시해서 읽을 수 있고 PL이 보기에 이어진 메모리를 줍니다. 이름의 noncoherent는 동기화를 직접 하라는 뜻입니다.

이 프레임은 8.3 MB입니다. 32비트 Arm Linux의 페이지 할당기는 기본 설정에서 이어진 메모리를 한 번에 4 MB까지만 주므로, CMA(Contiguous Memory Allocator)로 미리 떼어 둔 영역이 있어야 합니다. 할당이 실패하면 CMA의 크기부터 봅니다. 잡는 법은 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator#수-mb짜리-연속-버퍼와-cma)에 있습니다.

```c
dma_addr_t addr;
void *buf = dma_alloc_noncoherent(dev, SIZE, &addr, DMA_FROM_DEVICE, GFP_KERNEL);
if (!buf)
    return -ENOMEM;

for (;;) {
    dma_sync_single_for_device(dev, addr, SIZE, DMA_FROM_DEVICE);
    start_pl_dma(addr);                         /* the PL owns the buffer */
    if (wait_for_frame())                       /* 0: the PL has finished writing */
        break;
    dma_sync_single_for_cpu(dev, addr, SIZE, DMA_FROM_DEVICE);
    process(buf);                               /* the CPU owns the buffer */
}
stop_pl_dma();                                  /* no more writes after this */
dma_free_noncoherent(dev, SIZE, buf, addr, DMA_FROM_DEVICE);
```

앞 절의 경우와 이렇게 이어집니다. `dma_sync_single_for_device()`가 DMA 전에 버퍼의 줄을 버려 4번을 막습니다. `dma_sync_single_for_cpu()`가 DMA가 끝난 뒤 다시 버려 1번과 2번을 막습니다.

[8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator#소유권을-넘기는-규칙)의 표는 수신 버퍼에서 `for_device` 호출을 생략할 수 있다고 적습니다. 그것은 `dma_map_single()`로 넘긴 버퍼에 CPU가 쓰지 않을 때의 이야기입니다. `dma_alloc_noncoherent()`로 받은 버퍼는 장치에 넘기기 전에 이 호출을 해야 한다고 `dma-api.rst`가 정해 두었습니다.

5번은 API가 막아 주지 못합니다. 위처럼 API로 할당하면 줄을 나눠 쓸 일이 없습니다. 이미 있는 작은 버퍼를 `dma_map_single()`로 넘길 때는 시작과 끝을 줄 경계에 맞추고, 돌려받은 주소를 `dma_mapping_error()`로 확인합니다. 구조체 가운데의 배열이나 스택의 배열은 넘기지 않습니다.

반대로 CPU가 만든 데이터를 PL이 읽을 때는 방향을 `DMA_TO_DEVICE`로 줍니다. 이때 필요한 일은 버리기가 아니라 내보내기입니다. 빠뜨리면 이번에는 PL이 옛 값을 읽습니다.

PL에 넘기는 주소는 `addr`입니다. `virt_to_phys(buf)`로 직접 구하지 않습니다. 장치가 보는 주소와 CPU의 물리 주소가 같다는 보장이 없습니다.

명령이나 상태를 담을 작은 버퍼라면 `dma_alloc_coherent()`가 간단합니다. 앞뒤로 캐시를 동기화하지 않아도 됩니다. HP에 붙은 장치라면 ARM Linux는 이 버퍼를 CPU가 캐시하지 않는 메모리로 잡습니다. 그래서 CPU가 프레임을 통째로 읽기에는 느립니다.

> **함정.** 캐시를 맞춰 주는 것이 순서까지 맞춰 주지는 않습니다. 명령의 내용을 쓰고 "준비됨" 표시를 쓰면 PL에는 표시가 먼저 보일 수 있습니다. 두 쓰기 사이에 `dma_wmb()`를 넣습니다. 반대로 PL이 쓴 결과를 읽을 때는 완료 표시나 인터럽트를 먼저 확인하고, 표시를 메모리에서 읽었다면 `dma_rmb()` 뒤에 내용을 읽습니다.

## 속도와 크기로 포트를 고릅니다

캐시 문제를 고쳤으니 포트를 고릅니다. 이 카메라가 쓰는 양은 1920 × 1080 × 4바이트 × 60 = 498 MB/s입니다. UG585는 방법마다 기대할 수 있는 최대 속도를 적어 놓았습니다. 한 방향의 값이고 포트 클록은 150 MHz입니다. 오른쪽 두 열은 계산했습니다.

| 방법 | UG585의 한 방향 속도 | 498 MB/s가 차지하는 몫 | 이 프레임에 쓴다면 |
|---|---:|---:|---|
| CPU가 `M_AXI_GP`로 직접 읽음 | 25 MB/s 미만 | 20배 부족 | 한 장에 0.33초 이상 |
| PL이 `S_AXI_GP`로 씀 | 600 MB/s | 83% | 여유가 거의 없음 |
| PL이 `S_AXI_HP` 하나로 씀 | 1,200 MB/s | 41% | 적당 |
| PL이 `S_AXI_ACP`로 씀 | 1,200 MB/s | 41% | 속도는 되지만 아래 문제 |

600과 1,200은 폭에 클록을 곱한 값이라 실제로는 이보다 낮습니다. 같은 문서의 DDR은 읽기와 쓰기를 합쳐 4,264 MB/s입니다. CPU가 프레임을 한 번 읽기만 해도 DDR에서는 498 MB/s가 더 나갑니다. 여러 포트를 쓸 때는 이 합도 계산합니다.

속도만 보면 HP와 ACP가 같습니다. 갈라지는 것은 크기입니다. 프레임 하나는 8.3 MB이고 L2 캐시는 512 KB입니다. ACP로 들어온 쓰기를 L2에 남기면 한 프레임이 L2 전체를 16번 가까이 갈아 치웁니다. 다른 프로그램이 쓰던 데이터도 함께 밀려납니다. L2에 남기지 않으면 CPU는 어차피 DDR에서 읽습니다. UG585도 프레임 단위 처리에서는 ACP의 장점이 뚜렷하지 않고, 블록 단위의 암호화나 영상 macroblock처럼 중간 크기에 알맞다고 설명합니다.

그래서 질문의 답은 이렇습니다. **이 카메라는 HP에 두고 동기화 순서를 고칩니다.** ACP를 고를 만한 쪽은 PL이 프레임에서 뽑은 수십 KB짜리 결과입니다. L2에 들어가고, CPU가 바로 읽습니다.

| 하려는 일 | 포트 |
|---|---|
| CPU가 PL의 레지스터를 읽고 씀 | `M_AXI_GP` |
| PL이 PS 주변장치에 접근하거나 조금씩 씀 | `S_AXI_GP` |
| 프레임처럼 L2보다 큰 데이터 | `S_AXI_HP`와 DMA API |
| L2보다 훨씬 작고 CPU가 바로 쓸 데이터 | `S_AXI_ACP` |

HP를 쓸 때 지킬 것이 둘 있습니다. PL의 DMA는 앞 요청의 응답을 기다리지 않고 다음 요청을 내야 FIFO가 일을 합니다. 차이가 얼마나 큰지는 [11-04의 outstanding 모델](/blog/embedded/modern-recipes/part11-04-axi)에 있습니다. 포트를 둘 쓴다면 HP0과 HP2처럼 고릅니다. HP0과 1, HP2와 3은 DDR 앞에서 한 번 더 경쟁합니다.

## ACP에 연결해도 저절로 맞지 않습니다

ACP로 바꾸기로 했다면 세 곳을 함께 맞춥니다.

**신호.** 쓰기는 `AWUSER[0]`과 `AWCACHE[1]`이, 읽기는 `ARUSER[0]`과 `ARCACHE[1]`이 모두 1이어야 SCU가 L1 캐시와 맞춥니다. 하나라도 0이면 SCU는 L1을 보지 않고 지나갑니다. HP의 1번과 같은 증상이 됩니다.

쓴 값이 L2에 남을지는 `AWCACHE[3:0]`의 나머지 비트가 정합니다. L2 컨트롤러(PL310)의 설명서에 따르면 `AWCACHE[3]`이 write allocate입니다. `AWUSER[0]`이 1일 때 대표적인 두 값은 이렇습니다.

| `AWCACHE[3:0]` | L2의 동작(기본 설정) | DDR |
|---|---|---|
| `0011` | L2에 새로 담지 않음 | 바로 최신 |
| `1111` | 없던 줄이면 L2에 담음 | L2가 내보낼 때까지 옛 값 |

`0111`처럼 bit 3만 꺼도 이미 L2에 있던 줄에는 L2에만 쓰고 DDR은 나중에 갱신합니다. DDR까지 바로 가야 한다면 `0011`을 씁니다.

**device tree.** Linux는 장치가 어느 포트에 붙었는지 모릅니다. `dma-coherent`라는 속성이 있으면 DMA API가 캐시 작업을 건너뛰고, 없으면 합니다. 하드웨어와 어긋나면 어느 쪽이든 문제가 됩니다.

| 하드웨어 | `dma-coherent` | 결과 |
|---|---|---|
| HP | 없음 | 맞음 (3번) |
| HP, 또는 신호가 0인 ACP | 있음 | 캐시 작업이 사라져 옛 값을 읽음 (1번) |
| 신호까지 맞춘 ACP | 있음 | 맞음 (6번) |
| 신호까지 맞춘 ACP, L2에 남기는 쓰기 | 없음 | PL의 값이 사라질 수 있음 (7번) |

마지막 줄이 뜻밖입니다. PL의 새 값이 L2에만 있고 DDR에는 아직 없는데, Linux가 "DDR이 최신"이라고 믿고 그 줄을 버립니다. 모델의 7번에서 CPU와 DDR이 모두 틀린 까닭입니다. "안전하게 동기화를 한 번 더" 하는 것이 여기서는 데이터를 지웁니다. 드라이버 코드는 바꾸지 않습니다. DMA API 호출은 그대로 두고 device tree로 하드웨어를 사실대로 알립니다.

**쓰기의 모양.** UG585의 "ACP Limitations"에는 피해야 할 것이 있습니다.

- 64비트 × 4번짜리 쓰기에서 일부 바이트만 쓰면(`WSTRB`가 모두 1이 아니면) CPU의 L1 캐시 줄이 망가질 수 있습니다. 데이터를 32바이트 단위로 맞춰 모든 바이트를 씁니다.
- coherent 메모리에는 exclusive와 locked 접근을 쓸 수 없습니다.
- OCM에 쉬지 않고 접근하면 다른 장치가 굶습니다. burst를 64비트 8번보다 짧게 합니다.
- PCIe처럼 쓰기를 읽기보다 앞세우는 블록은 deadlock이 날 수 있어 붙이지 않습니다.

## 레지스터는 드라이버나 UIO로 엽니다

남은 길은 CPU가 PL 레지스터에 명령을 쓰는 `M_AXI_GP`입니다. Linux에서는 세 방법이 있습니다.

| 방법 | 언제 |
|---|---|
| 커널 드라이버 | DMA를 쓰는 장치. 이 글의 카메라가 여기에 해당 |
| UIO | 레지스터와 인터럽트만 사용자 프로그램에서 다룰 때 |
| `/dev/mem` | 보드를 처음 켤 때 레지스터 하나를 확인하는 용도 |

UIO로 인터럽트를 기다리는 프로그램은 [7-11](/blog/embedded/modern-recipes/part7-11-uio-vfio)에서 돌려 봤습니다. platform 장치용 `uio_pdrv_genirq`는 인터럽트가 오면 그 선을 꺼 둡니다. 처리를 마친 프로그램이 `/dev/uio0`에 32비트 값 1을 써야 다음 인터럽트가 옵니다. 이 쓰기를 빼면 인터럽트를 한 번만 받고 멈춥니다.

Zynq의 PL 장치에서 자주 막히는 곳은 device tree입니다.

```dts
my_accel@40000000 {
    compatible = "generic-uio";
    reg = <0x40000000 0x1000>;          /* inside the M_AXI_GP0 window */
    interrupt-parent = <&intc>;
    interrupts = <0 29 4>;              /* SPI 29, level high; from your design */
};
```

이렇게 적어도 `/dev/uio0`이 생기지 않을 수 있습니다. 확인할 곳은 둘입니다.

- 커널에 `CONFIG_UIO_PDRV_GENIRQ`가 켜져 있어야 합니다. 배포판 커널에는 빠져 있기도 합니다.
- [`uio_pdrv_genirq.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/uio/uio_pdrv_genirq.c#L276-L285)의 `compatible` 목록은 비어 있고 모듈 인자로 채웁니다. 커널 명령줄에 `uio_pdrv_genirq.of_id=generic-uio`를 넣습니다.

프로그램을 다시 시작할 때는 기다리기 전에 PL의 인터럽트 원인 레지스터를 읽어 지웁니다. 지난 실행이 남긴 원인이 첫 인터럽트에 섞이기 때문입니다. PL이 PCIe 장치로 보이는 보드에서 `uio_pci_generic`을 쓴다면 규칙이 하나 더 있습니다. 이 드라이버는 인터럽트마다 PCI Command 레지스터의 Interrupt Disable 비트를 켭니다. 다시 기다리기 전에 [config space에서 이 비트를 꺼야](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/uio-howto.rst) 하고, `/dev/uioN`에 `write()`하는 방법은 통하지 않습니다.

`/dev/mem`은 제품에 쓰지 않습니다. `CONFIG_IO_STRICT_DEVMEM`이 켜진 커널에서는 드라이버가 잡고 있는 영역을 열 수 없습니다. 어제 되던 프로그램이 드라이버 하나를 올리자 멈출 수 있습니다. PL 대신 QEMU의 교육용 PCI 장치 edu를 놓고 확인한 모습입니다(QEMU 11.1.3 `virt`, Debian 13 arm64, 커널 6.12.116).

```text
$ setpci -s 00:03.0 COMMAND=0002:0002
$ ./devmem
0x10000000: id = 0x010000ed
$ insmod edu_bar.ko && grep -i edu /proc/iomem
    10000000-100fffff : edu_bar
$ ./devmem
mmap /dev/mem: Operation not permitted
$ rmmod edu_bar && ./devmem
0x10000000: id = 0x010000ed
```

`setpci`는 이 장치가 메모리 접근에 응답하게 켜는 명령입니다. `edu_bar.ko`가 영역을 등록하자 같은 프로그램이 거부당하고, 내리면 다시 됩니다.

<details>
<summary>devmem.c — 위 출력을 만든 프로그램</summary>

인자가 없으면 edu의 BAR0 주소를 엽니다.

```c title="devmem.c"
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	off_t phys = argc > 1 ? strtoull(argv[1], NULL, 0) : 0x10000000;
	int fd = open("/dev/mem", O_RDWR | O_SYNC);
	if (fd < 0) { perror("open /dev/mem"); return 1; }
	volatile uint32_t *regs = mmap(NULL, 0x1000, PROT_READ | PROT_WRITE,
				       MAP_SHARED, fd, phys);
	if (regs == MAP_FAILED) { perror("mmap /dev/mem"); return 1; }
	printf("0x%llx: id = 0x%08x\n", (unsigned long long)phys, regs[0]);
	return 0;
}
```

</details>

## 옛 값이 보일 때 가르는 순서

이미 돌고 있는 시스템이라면 다음 순서로 봅니다. 먼저 PL이 프레임마다 다른 값, 예를 들어 프레임 번호로 버퍼를 채우게 합니다. 틀린 위치가 어디인지 바로 보입니다.

| 틀린 모양 | 의심할 것 | 확인하는 법 |
|---|---|---|
| 버퍼 여기저기, 지난 프레임의 번호 | `for_cpu` 동기화가 없음, 또는 `dma-coherent`가 잘못 붙음 | 드라이버의 호출과 device tree |
| 첫 32바이트나 앞쪽 몇 줄만 | DMA 전에만 무효화 | `for_cpu`가 완료 인터럽트 뒤에 있는지 |
| 지난 프레임이 아니라 CPU가 쓴 값(0 등) | DMA 전에 캐시를 비우지 않음 | `for_device` 동기화가 있는지 |
| 버퍼의 맨 앞이나 맨 뒤만, 32바이트보다 작게 | 줄을 다른 변수와 나눠 씀 | 버퍼 주소와 크기가 32의 배수인지 |
| 뒷부분이 통째로 지난 프레임 | PL이 아직 쓰는 중인데 읽음 | 마지막 쓰기의 응답(B)을 받은 뒤 인터럽트를 내는지 |
| ACP로 바꾼 뒤 새로 생김 | 신호와 `dma-coherent`가 어긋남 | 앞 절의 네 줄 표 |

캐시가 원인인지 아직 모르겠다면 버퍼를 `dma_alloc_coherent()`로 바꿔 봅니다. 증상이 사라지면 동기화 순서나 줄 경계 문제입니다. 그대로면 PL이 쓰는 주소나 완료 시점을 봅니다. ACP라면 이 시험의 의미가 달라집니다. `dma-coherent`가 붙은 장치에는 캐시되는 메모리를 주기 때문입니다.

## 모델 전체 코드

위 출력을 만든 프로그램입니다. `run()`이 한 경우이고, 인자를 바꾸면 자신의 드라이버가 하는 순서를 넣어 볼 수 있습니다.

<details>
<summary>cache_model.c</summary>

```c title="cache_model.c"
/* One 4 KB page of DDR and one write-back cache, 32-byte lines like the Zynq-7000. */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { WORDS = 1024, PER_LINE = 8, LINES = WORDS / PER_LINE, SIZE = 256 };
enum port { HP, ACP, ACP_ALLOC };           /* ACP_ALLOC: the write stays in the cache */

static uint32_t ddr[WORDS];
static struct { int valid, dirty; uint32_t w[PER_LINE]; } cache[LINES];

static void fill(int line)
{
    if (line < LINES && !cache[line].valid) {
        memcpy(cache[line].w, &ddr[line * PER_LINE], sizeof cache[line].w);
        cache[line].valid = 1;
        cache[line].dirty = 0;
    }
}

static void write_back_and_drop(int line)
{
    if (cache[line].valid && cache[line].dirty)
        memcpy(&ddr[line * PER_LINE], cache[line].w, sizeof cache[line].w);
    cache[line].valid = cache[line].dirty = 0;
}

static uint32_t cpu_read(int i)
{
    fill(i / PER_LINE);
    fill(i / PER_LINE + 1);                 /* prefetch of the next line */
    return cache[i / PER_LINE].w[i % PER_LINE];
}

static void cpu_write(int i, uint32_t value)
{
    fill(i / PER_LINE);
    cache[i / PER_LINE].w[i % PER_LINE] = value;
    cache[i / PER_LINE].dirty = 1;
}

/* Drop the lines of a buffer. A line shared with other data is written back first. */
static void invalidate(int start)
{
    for (int line = start / PER_LINE; line * PER_LINE < start + SIZE; line++) {
        int whole = line * PER_LINE >= start && (line + 1) * PER_LINE <= start + SIZE;
        if (whole)
            cache[line].valid = cache[line].dirty = 0;
        else
            write_back_and_drop(line);
    }
}

static void pl_write(enum port port, int i, uint32_t value)
{
    if (port == ACP_ALLOC) {
        cpu_write(i, value);
        return;
    }
    if (port == ACP)
        write_back_and_drop(i / PER_LINE);
    ddr[i] = value;
}

static void run(const char *name, enum port port, int before, int after,
                int cleared, int start)
{
    memset(cache, 0, sizeof cache);
    for (int i = 0; i < WORDS; i++)
        ddr[i] = 1000 + i;                  /* the previous frame */
    for (int i = 0; i < SIZE; i++)
        cpu_read(start + i);                /* the CPU has already used it once */
    if (cleared)
        for (int i = 0; i < SIZE; i++)
            cpu_write(start + i, 0);
    if (before)
        invalidate(start);

    for (int i = 0; i < 512; i++)
        cpu_read(i);                        /* unrelated table just below the buffer */
    for (int i = 0; i < SIZE; i++)
        pl_write(port, start + i, 5000 + i);
    if (start % PER_LINE)
        cpu_write(start - 1, 1);            /* a counter that shares the first line */
    if (cleared)
        for (int line = 64; line < 96; line += 8)
            write_back_and_drop(line);      /* the cache needs room */

    if (after)
        invalidate(start);
    int cpu = 0, memory = 0;
    for (int i = 0; i < SIZE; i++)
        cpu += cpu_read(start + i) != 5000u + i;
    invalidate(start);
    for (int i = 0; i < SIZE; i++)
        memory += ddr[start + i] != 5000u + i;
    printf("%-44s %3d %8d\n", name, cpu, memory);
}

int main(void)
{
    puts("wrong words out of 256                       CPU      DDR");
    run("1 HP, no cache maintenance", HP, 0, 0, 0, 512);
    run("2 HP, invalidate before the DMA only", HP, 1, 0, 0, 512);
    run("3 HP, invalidate before and after", HP, 1, 1, 0, 512);
    run("4 HP, buffer cleared, invalidate after only", HP, 0, 1, 1, 512);
    run("5 HP, before and after, shared first line", HP, 1, 1, 0, 516);
    run("6 ACP coherent, no maintenance", ACP, 0, 0, 0, 512);
    run("7 ACP coherent into L2, invalidate after", ACP_ALLOC, 1, 1, 0, 512);
}
```

</details>

## 정리

- HP로 쓴 값은 DDR에만 갑니다. CPU의 옛 복사본은 드라이버가 버려야 합니다.
- 무효화는 DMA가 끝난 뒤에도 합니다. 전에만 하면 prefetch가 옛 값을 다시 가져옵니다.
- 버퍼는 캐시 줄 경계에서 시작하고 끝나게 합니다. DMA API도 이것은 고쳐 주지 못합니다.
- 필요한 속도로 GP를 거르고, L2 512 KB와 데이터 크기를 견줘 HP와 ACP를 고릅니다.
- ACP는 신호와 `dma-coherent`를 함께 맞춥니다. 어긋나면 옛 값을 읽거나 새 값을 잃습니다.

다음 편은 **Mailbox Protocol**입니다.

## 참고 자료

- [UG585 v1.15: Zynq 7000 SoC Technical Reference Manual](https://docs.amd.com/r/en-US/ug585-zynq-7000-SoC-TRM) — "Choosing a Programmable Logic Interface"의 비교표, "Theoretical Bandwidth", "ACP Requests"와 "ACP Limitations"
- [Arm DDI 0246E: PL310 L2 Cache Controller r3p1](https://documentation-service.arm.com/static/5e8e1cc788295d1e18d3619f) — Table 2-14(`AWCACHE`의 뜻), 2.3.2절(shareable 쓰기)
- [Linux 6.12 `arch/arm/mm/dma-mapping.c`](https://github.com/torvalds/linux/blob/v6.12/arch/arm/mm/dma-mapping.c) — DMA 앞뒤의 캐시 작업
- [Linux 6.12 `dma-api.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api.rst) — 방향의 뜻, 줄 경계를 맞춰야 하는 까닭

## 관련 항목

- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — PL 쪽 레지스터 회로와 outstanding, UltraScale+의 포트
- [11-06: Mailbox Protocol](/blog/embedded/modern-recipes/part11-06-mailbox) — 레지스터로 명령과 응답을 주고받는 규칙
- [11-08: DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) — 완료를 인터럽트로 받을지 직접 확인할지
- [8-04: DMA-Friendly Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — 큰 연속 버퍼를 얻는 법과 소유권을 넘기는 규칙
- [7-11: UIO·VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio) — 사용자 프로그램에서 레지스터와 인터럽트 다루기
- [PCIe Ch 11: Linux DMA](/blog/embedded/hardware/pcie/chapter11-linux-dma) — IOMMU가 있는 시스템에서 DMA 주소가 달라지는 모습
