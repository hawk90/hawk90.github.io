---
title: "CXL Interconnect 분석 — AI 시대 메모리 대역폭 확장"
slug: "embedded/performance-engineering/part3-11-cxl-interconnect"
date: 2026-04-25T09:10:00
description: "가속기가 CPU 메모리의 일부만 쓸 때 통째로 복사할지 CXL로 필요한 만큼 읽을지, 공개 측정값으로 계산해 고릅니다. CXL.io·CXL.cache·CXL.mem과 장치 Type의 차이를 이 선택에 맞춰 설명합니다."
series: "Embedded Performance Engineering"
seriesOrder: 29
tags: [cxl, interconnect, memory-bandwidth, ai, neoverse, accelerator]
topics: ["embedded"]
---

## 한 줄 요약

> **CXL은 복사를 없애는 기술이 아니라, 복사하지 않아도 되는 길을 두 개 더 놓는 기술입니다.** 데이터 대부분을 쓴다면 여전히 복사가 빠릅니다. 일부만 골라 쓰거나 CPU와 번갈아 고친다면 CXL.cache를, 메모리 용량이 모자란다면 CXL.mem을 봅니다.

## 어떤 문제를 푸는가

추천 서버에 가속기 카드가 있습니다. CPU는 상품 정보를 담은 256 MB짜리 표를 계속 고치고, 카드는 요청이 올 때마다 그 표에서 몇 군데를 읽어 점수를 매깁니다. 읽는 곳을 64 B 라인으로 세면 요청 하나에 표의 1%, 약 42,000개입니다. 몇 byte만 필요해도 라인 하나를 통째로 가져오므로 byte가 아니라 라인으로 셉니다.

PCIe 카드에서 흔히 쓰는 방법은 표를 카드의 메모리로 복사하는 것입니다. 그런데 CPU가 표를 고치면 카드에 있는 복사본은 옛것이 됩니다. 다시 복사하거나, 어디가 바뀌었는지 소프트웨어가 따로 적어 두어야 합니다. 1%를 쓰려고 100%를 옮기는 일이 되풀이됩니다.

CXL(Compute Express Link)을 쓰면 카드가 필요한 곳만 직접 읽을 수 있다고 합니다. 그러면 복사 코드를 모두 지워도 될까요? 이 글은 공개된 측정값으로 **어느 쪽이 빠른지 갈리는 지점**을 계산하고, 문제에 맞는 CXL 장치를 고르는 기준을 만듭니다.

용량의 MB는 1024 기준이고, 대역폭의 GB/s는 10⁹ byte 기준입니다.

## CXL이 더하는 길 두 개

CXL 카드는 PCIe 슬롯에 꽂고 PCIe와 같은 물리 계층을 씁니다. 전기 신호가 아니라 그 위에서 주고받는 약속이 다릅니다. 그 약속이 CXL.io, CXL.cache, CXL.mem 세 프로토콜입니다. 셋은 한 링크를 나누어 씁니다([해설 논문](https://arxiv.org/abs/2306.11227) 3.1절).

![CXL.io는 서버 DRAM을 카드의 복사본으로 덩어리째 옮기고, CXL.cache는 서버 DRAM과 카드 캐시가 64 B 라인을 주고받으며, CXL.mem은 CPU가 카드 DRAM을 직접 읽고 쓰는 세 가지 길](/images/blog/perf-eng/diagrams/part3-11-cxl-types.svg)

그림에서 볼 것은 **누가 누구의 메모리를 쓰는가**입니다.

- **CXL.io**는 PCIe와 같은 일을 합니다. 장치를 찾고 설정하며, DMA로 데이터를 옮깁니다. 모든 CXL 장치에 있습니다.
- **CXL.cache**는 카드가 서버의 메모리를 자기 캐시에 둘 수 있게 합니다. CPU 코어가 DRAM의 내용을 L1 캐시에 두는 것과 같습니다. CPU가 그 데이터를 고치면 카드의 사본은 하드웨어가 무효로 만듭니다.
- **CXL.mem**은 방향이 반대입니다. CPU가 카드에 달린 메모리를 보통 메모리처럼 읽고 쓰며, 자기 캐시에도 담습니다.

PCIe로도 카드가 서버 메모리를 읽을 수는 있습니다. 하지만 읽은 것을 캐시에 두고 최신 상태로 유지할 방법이 없어, 같은 데이터를 다시 쓸 때마다 링크를 건너야 합니다. CPU 쪽도 마찬가지입니다. PCIe 카드의 메모리는 캐시에 담을 수 있는 주소로 연결할 수 없습니다(해설 논문 1절). CXL.cache와 CXL.mem은 이 두 빈칸을 채웁니다.

## 복사할까, 필요한 곳만 읽을까

이제 256 MB 표로 돌아옵니다. 두 방법의 속도를 같은 조건에서 비교해야 하는데, [Cohet 논문](https://arxiv.org/abs/2511.23011)이 마침 같은 서버와 같은 FPGA(회로를 바꿔 넣을 수 있는 칩) 보드를 PCIe 카드와 CXL 카드로 바꿔 가며 쟀습니다(PCIe 5.0 x16, 보드 클록 400 MHz). 카드가 서버 DRAM을 읽을 때의 값은 다음과 같습니다(VI절, Figure 13·15·16).

| 읽는 방법 | 측정값 |
|---|---:|
| DMA, 한 번에 256 KB | 22.9 GB/s |
| DMA, 64 B씩 겹쳐서 요청 | 0.92 GB/s |
| CXL.cache, 64 B 읽기 2,048개를 이어서 요청 | 13.49 GB/s |
| DMA, 64 B 하나 | 2,170 ns |
| CXL.cache, 64 B 읽기 하나 | 688 ns |

가운데 두 줄은 여러 요청을 겹쳐 잰 속도이고, 아래 두 줄은 하나를 보내고 끝날 때까지 기다린 시간입니다. 같은 조건끼리 비교해야 합니다. 겹치면 CXL.cache가 DMA의 약 15배, 하나씩이면 3배쯤 빠릅니다.

DMA는 덩어리가 작으면 매우 느립니다. 전송 하나를 준비하는 데 드는 시간이 크기와 상관없이 붙기 때문입니다. 택배로 치면 상자 하나를 부르든 트럭을 부르든 접수하는 시간은 같은 셈입니다. 링크가 그만큼 느린 것은 아닙니다. 해설 논문은 PCIe로 서버 메모리를 읽는 왕복을 약 275 ns로 적습니다(6.1절). 2,170 ns의 대부분은 DMA 엔진을 준비하는 시간이므로, 카드가 엔진 없이 직접 읽을 수 있다면 하나씩 읽을 때의 차이는 표보다 작습니다. 두 값을 바로 나누면 안 되는 이유는 [CXL Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache#실측과-시뮬레이션이-말하는-것)에 있습니다. CXL.cache에는 DMA 엔진을 준비하는 시간이 없지만, 큰 덩어리에서는 DMA의 59% 속도에 그칩니다.

다음 프로그램이 이 다섯 값으로 시간을 계산합니다. `_MANY`는 요청을 겹칠 수 있는 경우입니다. `_ONE`은 앞의 답을 받아야 다음 읽을 곳을 아는 경우라서, 64 B를 한 번에 걸린 시간으로 나눈 속도입니다.

```python title="fetch.py"
# fetch.py - copy the whole table, or fetch only the lines that are needed?
TABLE = 256 * 2**20            # bytes
LINE = 64                      # bytes
# Cohet paper, FPGA card at 400 MHz, PCIe 5.0 x16, data in host DRAM
BULK_DMA = 22.9e9              # B/s, 256 KB per transfer
DMA_MANY = 0.92e9              # B/s, 64 B per transfer, transfers overlap
DMA_ONE = LINE / 2170e-9       # B/s, next transfer waits for the last one
CXL_MANY = 13.49e9             # B/s, 2,048 line reads in flight
CXL_ONE = LINE / 688e-9        # B/s, next read waits for the last one

copy = TABLE / BULK_DMA
print(f"copy all {copy * 1e3:.1f} ms")
ways = {"CXL many": CXL_MANY, "DMA many": DMA_MANY, "CXL one": CXL_ONE, "DMA one": DMA_ONE}
print("needed" + "".join(f"{name:>11}" for name in ways))
for share in (0.001, 0.01, 0.1, 0.5, 1.0):
    need = TABLE * share
    print(f"{share:6.1%}" + "".join(f"{need / rate * 1e3:8.2f} ms" for rate in ways.values()))
for name, rate in ways.items():
    print(f"{name}: faster than the copy below {rate / BULK_DMA:.1%}")
```

```bash
python3 fetch.py
```

```text
copy all 11.7 ms
needed   CXL many   DMA many    CXL one    DMA one
  0.1%    0.02 ms    0.29 ms    2.89 ms    9.10 ms
  1.0%    0.20 ms    2.92 ms   28.86 ms   91.02 ms
 10.0%    1.99 ms   29.18 ms  288.57 ms  910.16 ms
 50.0%    9.95 ms  145.89 ms 1442.84 ms 4550.82 ms
100.0%   19.90 ms  291.78 ms 2885.68 ms 9101.64 ms
CXL many: faster than the copy below 58.9%
DMA many: faster than the copy below 4.0%
CXL one: faster than the copy below 0.4%
DMA one: faster than the copy below 0.1%
```

모두 계산값입니다. 표의 1%만 읽는 우리 서버에서는 통째로 복사하면 11.7 ms, CXL.cache로 이어서 요청하면 0.20 ms입니다. 그런데 `CXL one` 칸은 28.86 ms입니다. **같은 CXL이라도 하나씩 기다리며 읽으면 복사보다 느립니다.** 연결 리스트나 트리를 따라가는 코드가 이런 경우입니다.

그래서 갈림길은 비율 하나로 정해지지 않습니다. 이 카드에서는 이어서 요청할 수 있으면 표의 절반까지 읽어도 CXL.cache가 앞서고, 하나씩 따라가야 하면 0.4%만 넘어도 복사가 앞섭니다. 이 비율은 두 속도를 나눈 값이라 표의 크기가 달라져도 그대로입니다.

DMA 두 열도 봅니다. 하나씩 기다리며 1%를 읽으면 DMA는 91 ms로 CXL.cache보다 세 배 느립니다. 그러나 전송을 겹칠 수 있다면 2.92 ms입니다. PCIe 카드에서도 필요한 곳만 읽는 편이 통째로 복사하는 것보다 네 배 빠릅니다. **CXL 카드를 사기 전에 지금의 복사 코드부터 줄일 수 있는지 봅니다.**

### 표가 자주 바뀌지 않으면 복사가 유리해집니다

위 계산은 요청마다 새로 복사한다고 보았습니다. 표가 요청 10번에 한 번만 바뀐다면 복사 한 번을 열 요청이 나누어 씁니다. 요청당 복사 비용이 1.17 ms로 줄고, 갈림길도 58.9%에서 5.9%로 내려옵니다. 카드 메모리에서 읽는 시간은 뺀 값이라 실제 갈림길은 이보다 조금 높습니다.

반대로 카드가 **같은 곳**을 되풀이해 읽으면 CXL.cache가 더 유리해집니다. 카드 캐시에 남아 있는 라인은 링크를 건너지 않기 때문입니다. 같은 측정에서 카드 캐시에 있던 데이터는 688 ns가 아니라 115 ns에 읽혔습니다. 다만 이 카드의 캐시는 128 KB뿐이라 2.6 MB를 고루 읽는 우리 서버에는 효과가 작습니다.

### 이 값을 내 카드에 쓸 때

측정에 쓴 카드는 400 MHz로 도는 FPGA입니다. 전용 칩이라면 값이 모두 달라집니다. 같은 논문은 1.5 GHz로 도는 전용 칩도 시뮬레이션했습니다. CXL.cache는 겹쳤을 때 46.1 GB/s, 하나씩이면 260 ns이고, 256 KB DMA는 그래프에서 약 56 GB/s로 읽힙니다. 갈림길을 다시 계산하면 겹칠 수 있을 때는 59%에서 약 82%로 올라가고, 하나씩일 때는 여전히 약 0.4%입니다. **칩이 빨라져도 하나씩 따라가는 코드는 구해 주지 못합니다.**

링크의 상한은 따로 있습니다. 32 GT/s는 레인 하나가 초당 320억 비트를 보내는 속도입니다. 레인 16개(x16)면 한 방향으로 32 × 16 ÷ 8 = 64 GB/s입니다. 헤더와 오류 검사 비트를 빼면 CXL.cache 읽기는 최대 56.6 GB/s, CXL.mem 읽기는 53.5 GB/s입니다(해설 논문 6.3절의 계산).

상한만으로 비교하면 복사와 CXL.cache의 차이가 거의 없어 보입니다. 실제 카드에서는 요청을 몇 개나 겹칠 수 있는지가 속도를 정합니다. 그러니 `fetch.py`의 다섯 값을 카드 제조사의 측정값이나 직접 잰 값으로 바꾸고 다시 계산합니다.

## 문제에 맞는 장치 고르기

CXL 장치는 세 프로토콜 가운데 무엇을 쓰느냐에 따라 Type 1, 2, 3으로 나뉩니다. CXL.io는 공통이므로 나머지 둘만 보면 됩니다(해설 논문 3.1절).

| 내 문제 | 필요한 것 | 장치 |
|---|---|---|
| 데이터 대부분을 카드로 보내 계산함 | DMA면 충분 | PCIe 카드 |
| 카드가 서버 메모리의 일부를 자주 읽거나 CPU와 함께 고침 | CXL.cache | Type 1 |
| 위와 같고, CPU도 카드의 메모리를 직접 읽고 써야 함 | CXL.cache와 CXL.mem | Type 2 |
| 카드의 계산은 필요 없고 서버의 메모리가 모자람 | CXL.mem | Type 3 |

우리 추천 서버는 둘째 줄입니다. 읽는 곳이 1%이고 상품 번호를 미리 알아 이어서 요청할 수 있습니다. 상품 번호를 하나 읽어야 다음 번호를 아는 구조였다면 표를 CXL에 맞게 바꾸기 전까지는 첫째 줄에 머무릅니다.

Type 2는 GPU처럼 큰 메모리를 단 가속기입니다. 계산은 카드의 메모리에서 하고, CPU는 결과 몇 개만 직접 읽습니다. Type 3은 계산하지 않는 메모리 카드입니다. 서버가 늘어난 메모리를 어떻게 쓰는지는 [HBM Ch 11](/blog/embedded/hardware/hbm/chapter11-cxl-device-types)에서 Type별로 비교합니다.

> ⚠️ CPU와 카드가 같은 64 B 라인을 번갈아 고치면 CXL.cache도 느립니다.

CXL.cache는 라인 단위로 주인을 정합니다. 서로 다른 변수라도 한 라인에 있으면 고칠 때마다 라인이 링크를 오갑니다. CPU가 쓰는 변수와 카드가 쓰는 변수를 `alignas(64)`로 나눕니다. 몇 번을 이어서 고쳐야 이득인지는 [CXL Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache)이 메시지 수로 셉니다.

### 세대는 두 가지만 확인합니다

| 세대 | 나온 해 | 최대 속도 | 넓어진 범위 |
|---|---|---|---|
| 1.0, 1.1 | 2019 | 32 GT/s | 서버 한 대 |
| 2.0 | 2020 | 32 GT/s | switch 하나로 여러 서버가 메모리를 나누어 받음 |
| 3.0 | 2022 | 64 GT/s | 여러 단의 switch, 서버 사이의 메모리 공유 |

해설 논문의 Table 1을 옮겼습니다. 뒤 세대는 앞 세대와 호환됩니다. 카드 한 장을 서버 한 대에 꽂는다면 세대보다 속도와 레인 수를 봅니다. 여러 서버가 메모리를 나누려면 2.0 이상이 필요합니다. 그 뒤의 3.1과 4.0은 [CXL Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position)에 있습니다.

카드만 CXL이어서는 소용이 없고 CPU도 지원해야 합니다. 서버용 Arm도 가능합니다. 예를 들어 Arm의 서버 참조 설계 [RD-V2](https://developer.arm.com/documentation/102759/latest/)(문서 102759, Release C)는 Neoverse V2 코어 32개를 잇는 내부 연결망에 CXL 2.0을 지원하는 가속기용 링크 8개를 둡니다. 참조 설계의 구성이므로 실제 칩은 제조사의 자료로 확인합니다.

## CXL.mem은 얼마나 먼가

Type 2나 Type 3을 골랐다면 CPU가 링크 너머의 메모리를 읽습니다. [Sun 등의 논문](https://arxiv.org/abs/2303.15375)(MICRO 2023)은 CXL 메모리 카드 세 장을 Xeon 6430 두 개짜리 서버에 꽂고, 옆 CPU에 달린 DDR5와 비교했습니다(4.1절, Figure 3).

| 장치 | 컨트롤러 / 메모리 | 읽기 지연, 옆 CPU의 DDR5 대비 |
|---|---|---|
| CXL-A | 전용 회로 / DDR5-4800 한 개 | 35% 김 |
| CXL-B | 전용 회로 / DDR4-2400 두 개 | 거의 2배 |
| CXL-C | FPGA 회로 / DDR4-3200 한 개 | 거의 3배 |

표의 '한 개, 두 개'는 메모리 채널의 수입니다. CXL-C는 채널 하나의 속도가 25.6 GB/s로 CXL-B의 19.2 GB/s보다 빠른데도 지연은 더 깁니다. 저자들은 지연이 카드의 컨트롤러 설계에 크게 달려 있다고 결론지었습니다. **CXL 메모리를 고를 때 DRAM 규격만 보면 안 됩니다.** 자주 쓰는 데이터는 서버의 DRAM에 두고, 덜 쓰는 데이터를 카드에 둡니다.

### 지연은 포인터 체이싱으로 잽니다

읽기 지연을 재려면 CPU가 여러 읽기를 겹치지 못하게 해야 합니다. 읽은 값이 다음에 읽을 주소가 되도록 버퍼를 무작위 순서로 엮으면 됩니다. 앞의 `CXL_ONE`과 같은 상황을 일부러 만드는 것입니다. 완성된 프로그램과 서버에서 재는 순서는 [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에 있습니다. 여기서는 이 방법이 캐시와 DRAM을 구별하는지만 확인했습니다.

<details>
<summary>chase.c의 핵심과 M2 Pro에서 잰 값</summary>

```c title="chase.c"
for (size_t i = 0; i < n; i++)                 /* one random cycle */
    *(void **)(buf + perm[i] * stride) = buf + perm[(i + 1) % n] * stride;

void **p = (void **)(buf + perm[0] * stride);
for (size_t i = 0; i < n; i++) p = *p;         /* warm-up pass */
uint64_t t0 = now_ns();                        /* clock_gettime(CLOCK_MONOTONIC) */
for (long i = 0; i < iters; i++) p = *p;
uint64_t t1 = now_ns();
```

M2 Pro에서 128 B 간격으로 2,000만 번 읽은 결과입니다(Apple clang 21.0.0 `-O2`, 5회 중앙값, load average 8~13). CXL 장치가 아니라 이 방법이 메모리 계층을 구별하는지 보는 값입니다.

| 버퍼 | 중앙값 | 5회 범위 |
|---:|---:|---|
| 32 KB | 0.92 ns | 0.91~0.92 ns |
| 1 MB | 5.98 ns | 5.96~6.04 ns |
| 8 MB | 7.86 ns | 7.79~8.52 ns |
| 32 MB | 88.98 ns | 86.07~105.16 ns |
| 128 MB | 119.50 ns | 118.48~119.81 ns |

L2 캐시 16 MB를 넘자 지연이 열 배 넘게 뜁니다.

</details>

CXL 메모리가 달린 서버에서는 DRAM 아래로 계단이 하나 더 생깁니다.

## 카드가 보이는데 메모리가 늘지 않을 때

Type 3 카드를 꽂으면 Linux의 `cxl list`에 장치가 나옵니다. 그래도 아직 쓸 수 있는 메모리는 아닙니다. 커널이 그 메모리에 주소를 배정하는 region을 만들고, 일반 메모리로 등록해야 합니다. QEMU 11.1.3의 가상 카드를 단 Debian 13 arm64(커널 6.12.116)는 바로 이 단계에서 멈췄습니다. 이 가상 카드를 붙이는 QEMU 명령은 [CXL Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에 있습니다.

```text
# cxl create-region -m -d decoder0.0 -w 1 -t ram -s 256M mem0
cxl region: create_region: region0: failed to commit decode: No such device or address
cxl region: cmd_create_region: created 0 regions
# dmesg
cxl region0: Failed to synchronize CPU cache state
```

카드 고장이 아닙니다. 커널은 새 주소를 쓰기 전에 CPU 캐시에 남은 옛 내용을 비우려 하는데, 6.12에서 그 기능을 제공하는 CPU 종류는 x86뿐이라 [`region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L243)가 오류를 돌려줍니다. 확인은 다음 순서로 합니다.

1. `cxl list -M`에 카드가 없으면 슬롯, BIOS 설정, CPU의 CXL 지원을 봅니다.
2. 카드는 있고 region이 없으면 `dmesg`를 봅니다. 위의 문장이 있으면 커널과 CPU의 조합이 원인입니다.
3. region이 있는데 메모리가 늘지 않으면 `daxctl list -u`의 `mode`를 봅니다. `devdax`라면 아직 일반 메모리로 등록되지 않은 것이고, `daxctl reconfigure-device --mode=system-ram dax0.0`으로 바꿉니다.
4. `mode`가 `system-ram`이면 `numactl --hardware`에서 새 노드의 **크기**를 봅니다. 노드 번호만 있고 0 MB일 수 있습니다.

x86 가상머신에서도 같은 오류가 날 수 있습니다. 이유와 성공하는 전체 절차는 [HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에 있습니다.

## 정리

- 데이터가 얼마나 필요한지, 읽을 곳을 미리 아는지, 얼마나 자주 바뀌는지 세 가지를 먼저 적습니다. 이 셋이 복사와 CXL.cache를 가릅니다.
- 하나씩 따라가며 읽는 코드는 CXL.cache로 옮겨도 빨라지지 않을 수 있습니다. 먼저 여러 읽기를 겹칠 수 있게 고칩니다.
- 용량이 문제라면 Type 3이고, 이때는 카드의 지연과 커널이 region을 만들 수 있는지를 함께 확인합니다.

다음 [3-12: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에서는 넷째 줄을 이어받아, 메모리를 CXL로 옮긴 작업이 얼마나 느려질지 예측합니다.

## 관련 항목

- [3-01: 임베디드 Bus Architecture — AXI 동시 요청 수와 읽기 대역폭](/blog/embedded/performance-engineering/part3-01-bus-architecture) — 요청을 겹치는 수가 대역폭을 정하는 이유
- [4-09: Cache Coherency 프로토콜](/blog/embedded/performance-engineering/part4-09-cache-coherency) — 사본을 무효로 만드는 규칙
- [CXL Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache) — CXL.cache, DMA, AtomicOps 가운데 고르기

## 참고 자료

- Das Sharma 등, [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 1절, 3.1절, 6.3절, Table 1
- Wang 등, [Cohet: A CXL-Driven Coherent Heterogeneous Computing Framework](https://arxiv.org/abs/2511.23011) — VI절, Figure 13·15·16
- Sun 등, [Demystifying CXL Memory with Genuine CXL-Ready Systems and Devices](https://arxiv.org/abs/2303.15375), MICRO 2023 — Table 1, 4.1절
- Linux v6.12 [`drivers/cxl/core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L226-L243), [`arch/x86/Kconfig`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/Kconfig#L76)
