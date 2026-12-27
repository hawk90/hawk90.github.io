---
title: "Ch 17: Performance — Bandwidth·Latency·Tuning"
slug: "embedded/hardware/pcie/chapter17-performance"
date: 2026-05-19T09:17:00
description: "PCIe 장치가 링크 속도보다 훨씬 느릴 때 링크·패킷 크기·동시 요청 수 가운데 무엇이 막는지 계산으로 가르고, 요청을 두 배로 늘려 보는 실험으로 확인합니다. MPS·MRRS·NUMA·IOMMU를 언제 손댈지도 정합니다."
series: "PCIe Deep Dive"
seriesOrder: 17
tags: [pcie, performance, bandwidth, latency, max-payload, tuning]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **장치가 링크 속도보다 훨씬 느리면, 링크를 바꾸기 전에 한꺼번에 보내는 요청 수부터 확인합니다.** 읽기 처리량은 `동시 요청 수 × 요청 크기 ÷ 지연`을 넘지 못합니다. 요청을 두 배로 늘려 처리량도 두 배가 되면 링크는 아직 놀고 있습니다. 이때는 더 빠른 슬롯으로 옮겨도 거의 나아지지 않습니다.

## 어떤 문제를 푸는가

8 GT/s x8 카드를 만들었다고 합시다. 카드의 DMA 엔진이 host 메모리에서 데이터를 읽습니다. 링크는 63 Gb/s인데 재 보니 1 Gb/s도 안 나옵니다. `lspci`를 보면 링크는 8 GT/s, x8로 제대로 잡혀 있습니다. 무엇을 고쳐야 할까요?

[Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting)은 장치가 동작하지 않는 경우를 다뤘습니다. 이 글은 동작은 하는데 느린 경우입니다. 처리량의 상한은 세 가지이고, 그중 가장 낮은 것이 결과를 정합니다.

| 상한 | 무엇으로 정해지나 |
|---|---|
| 링크 | 속도와 lane 수 |
| 패킷 | 데이터에 붙는 header의 비율 |
| 동시 요청 | 응답을 기다리는 동안 더 보낸 요청의 수와 크기 |

이 글의 카드 예는 계산입니다. 실물 카드로 재지 않았고, 지연과 header 크기는 공개된 측정 논문에서 가져왔습니다. [Understanding PCIe performance for end host networking](https://www.cl.cam.ac.uk/research/srg/netos/projects/pcie-bench/neugebauer2018understanding.pdf)(SIGCOMM 2018, 아래에서는 pcie-bench 논문)이 8 GT/s x8 카드 두 종류를 Xeon 서버에 꽂아 잰 자료입니다.

## 링크와 패킷이 허락하는 양

### 링크 상한

Linux는 lane 하나를 8 GT/s에서 7876 Mb/s로 계산합니다([`drivers/pci/pci.h:345-352`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.h#L345-L352)). 128b/130b 손실을 뺀 값입니다. x8이면 63.0 Gb/s입니다. 다른 속도의 값은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 표에 있습니다. 64 GT/s에서는 Linux가 아무 손실도 빼지 않으므로 그 값을 데이터 처리량으로 읽지 않습니다.

링크에는 데이터 말고도 응답 확인과 흐름 제어 정보가 흐릅니다([Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)). pcie-bench 논문은 이 몫을 8~10%로 보고, 데이터를 나르는 패킷인 TLP(Transaction Layer Packet)에 남는 양을 57.88 Gb/s로 잡습니다. 저자들이 추정한 값이고 구현마다 다릅니다.

### 패킷 상한

TLP 하나가 싣는 데이터의 상한이 MPS(Max Payload Size)입니다. 장치가 메모리를 읽으면 데이터는 Completion이라는 TLP로 돌아오고, 같은 논문의 계산으로 하나마다 20 B가 더 붙습니다. MPS가 256 B라면 링크로 276 B를 보내야 데이터 256 B가 옵니다.

`57.88 × 256 ÷ 276 ≈ 53.7 Gb/s`

이것이 식으로 구한 패킷 상한입니다. 8~10%라는 몫이 추정이므로 실제 값과 조금 다를 수 있습니다. 논문의 그림 4에서 NetFPGA 카드가 256 B와 512 B를 읽을 때 잰 값은 약 55 Gb/s입니다. 작은 요청에서는 header의 비중이 커져서 더 낮습니다. 64 B씩 읽으면 `57.88 × 64 ÷ 84 ≈ 44.1 Gb/s`입니다.

그래도 1 Gb/s와는 거리가 멉니다. 링크와 패킷은 범인이 아닙니다.

## 범인은 기다리는 시간입니다

읽기는 요청을 보내고 데이터가 돌아와야 끝납니다. 논문이 Xeon E5 서버에서 잰 64 B 읽기의 지연은 중앙값 547 ns였습니다. 그런데 64 B와 header가 링크를 지나는 시간은 12 ns도 안 됩니다. 요청을 하나 보내고 끝날 때까지 기다렸다가 다음을 보내면, 링크는 98%의 시간을 놉니다.

`64 B × 8 ÷ 547 ns ≈ 0.94 Gb/s`

처음에 본 1 Gb/s 미만이 이 값입니다. 고치는 방법은 기다리는 동안 다음 요청을 더 보내는 것입니다. 이렇게 보냈지만 아직 끝나지 않은 요청을 동시 요청(outstanding request)이라고 합니다. AXI 버스에서도 같은 일이 생깁니다([버스 구조](/blog/embedded/performance-engineering/part3-01-bus-architecture)).

![512 B 읽기의 응답이 링크를 쓰는 모습. 읽기 하나는 612 ns이고 데이터는 76 ns만 링크를 쓴다. 동시 요청이 1개면 대부분 비고, 4개면 절반이 차고, 8개면 빈틈없이 찬다. 처리량은 6.7, 26.8, 53.6 Gb/s](/images/blog/hardware/pcie/diagrams/ch17-in-flight.svg)

그림은 응답이 돌아오는 방향만 그렸습니다. 회색은 링크가 노는 시간입니다. 링크 속도를 올리면 파란 칸의 폭만 좁아지고 회색은 그대로 남습니다.

## 몇 개를 보내야 링크가 찰까

두 상한을 합치면 식은 하나입니다.

`읽기 처리량 = min(패킷 상한, 동시 요청 수 × 요청 크기 ÷ 지연)`

아래 코드는 이 식을 그대로 옮긴 것입니다. 볼 곳은 `read`입니다. 512 B처럼 큰 요청은 64 B보다 데이터가 더 오래 흐르므로, 그만큼을 547 ns에 더했습니다. 요청 TLP도 24 B를 쓰지만 데이터와 반대 방향으로 가므로 이 식에는 넣지 않았습니다. `import.meta.main`을 쓰므로 Node.js 24.2 이상에서 실행합니다.

```js title="pcie-read.mjs"
// 8 GT/s x8, 256-byte MPS. Rates in Gb/s, times in ns, sizes in bytes.
const MPS = 256, CPL = 20;               // CPL: bytes added to each completion
const TLP = 57.88;                       // left for TLPs on 8 GT/s x8
const wire = (size, mps = MPS) => size + Math.ceil(size / mps) * CPL;

export const cap = (size, { tlp = TLP, mps = MPS } = {}) => tlp * size / wire(size, mps);
export const latency = (size, { base = 547, tlp = TLP } = {}) =>
  base + (wire(size) - wire(64)) * 8 / tlp;          // 547 ns was measured with 64 bytes
export const read = (n, size, opt = {}) =>
  Math.min(cap(size, opt), n * size * 8 / latency(size, opt));

if (import.meta.main) {
  const sizes = [64, 128, 256, 512];
  const row = (name, f) => console.log(name.padEnd(12) + sizes.map((s) => f(s).padStart(8)).join(''));
  row('request', (s) => `${s} B`);
  for (const n of [1, 2, 4, 8, 16, 32, 64]) row(`${n} in flight`, (s) => read(n, s).toFixed(1));
  row('link full at', (s) => String(Math.ceil(cap(s) * latency(s) / 8 / s)));
}
```

```text
$ node pcie-read.mjs
request         64 B   128 B   256 B   512 B
1 in flight      0.9     1.8     3.6     6.7
2 in flight      1.9     3.7     7.1    13.4
4 in flight      3.7     7.4    14.3    26.8
8 in flight      7.5    14.7    28.6    53.6
16 in flight    15.0    29.5    53.7    53.7
32 in flight    30.0    50.1    53.7    53.7
64 in flight    44.1    50.1    53.7    53.7
link full at      48      28      16       9
```

단위는 Gb/s입니다. 마지막 줄은 링크를 채우는 데 필요한 동시 요청 수이고, 식을 뒤집어 구합니다.

`필요한 동시 요청 수 = 패킷 상한 × 지연 ÷ 요청 크기`

64 B라면 `44.1 Gb/s × 547 ns ÷ 8 ÷ 64 B ≈ 47.1`이라 올림해서 48개입니다. 512 B는 8.02개로 나와 표에는 9로 올라갔지만, 그림처럼 8개로도 거의 찹니다. 64 B씩 읽으면 48개가 필요하고, 512 B씩 읽으면 9개면 됩니다. **지연을 가리는 방법은 둘입니다. 더 많이 보내거나, 한 번에 더 크게 읽습니다.**

실측에서도 같은 모양이 나옵니다. 논문의 그림 4에서 NetFPGA 카드의 읽기를 눈으로 읽으면 32 B에서 약 10, 64 B에서 약 22, 128 B에서 약 43 Gb/s입니다. 크기를 두 배로 할 때마다 처리량도 두 배가 되다가, 256 B부터 패킷 상한을 따라갑니다. 같은 카드의 쓰기는 64 B에서 이미 패킷 상한에 가깝습니다. 쓰기는 응답을 기다리지 않는 posted 요청이기 때문입니다.

다만 이 모양만으로 동시 요청 수가 원인이라고 확정할 수는 없습니다. 장치나 host가 1초에 처리하는 요청의 개수에 한계가 있어도 똑같이 크기에 비례합니다. 둘을 가르려면 요청 수를 바꿔 봐야 합니다. 그 방법은 아래 [내 장치에서 가리기](#내-장치에서-가리기)에 있습니다.

### 요청 크기는 MRRS가 자릅니다

카드가 4 KB를 읽으려 해도 요청 하나로 나가지 않을 수 있습니다. Memory Read 하나가 요청할 수 있는 양의 상한이 MRRS(Max Read Request Size)입니다. MRRS가 512 B면 4 KB는 요청 8개가 됩니다. 그래서 표의 `요청 크기`는 프로그램이 읽는 크기가 아니라 MRRS로 잘린 뒤의 크기입니다.

동시 요청의 수는 DMA 엔진이 정합니다. 요청마다 다른 번호(Tag)를 붙여야 하므로 Tag의 개수도 상한이 됩니다([Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)). FPGA에 DMA IP를 넣는다면 IP 문서에서 동시 읽기 요청 수부터 찾습니다.

## 무엇을 바꾸면 얼마나 빨라지나

같은 식에 한 가지씩 바꿔 넣었습니다. 왼쪽은 요청이 모자란 카드이고, 오른쪽은 링크를 이미 채운 카드입니다. 단위는 Gb/s이고 모두 계산값입니다.

| 바꾸는 것 | 128 B × 8개 | 512 B × 64개 |
|---|---:|---:|
| 그대로 | 14.7 | 53.7 |
| 링크를 16 GT/s로 | 14.9 | 107.4 |
| MPS를 256 B에서 512 B로 | 14.7 | 55.7 |
| 요청 크기를 두 배로 | 28.6 | 53.7 |
| 동시 요청을 두 배로 | 29.5 | 53.7 |
| 지연이 100 ns 늘면 | 12.5 | 53.7 |

16 GT/s 줄은 TLP 몫도 두 배가 되고 지연은 그대로라고 가정했습니다. 두 열의 답이 정반대입니다. 요청이 모자랄 때는 링크를 바꿔도 거의 그대로이고, 링크가 찼을 때는 요청을 늘려도 그대로입니다. **그래서 설정을 만지기 전에 어느 쪽인지부터 가립니다.**

MPS는 자주 언급되지만 얻는 것이 작습니다. 링크를 다 채운 카드에서 256 B를 512 B로 올리면 4%가 안 되고, 128 B를 256 B로 올려도 약 7%입니다. 요청 수와 요청 크기는 몇 배를 바꿉니다.

## 방향에 따라 만질 설정이 다릅니다

지금까지는 장치가 메모리를 읽는 경우였습니다. 장치가 메모리에 쓰면 이야기가 달라집니다. 그런데 응용 프로그램의 읽기와 PCIe의 읽기는 방향이 반대일 수 있습니다. SSD에서 파일을 읽으면 SSD는 host 메모리에 데이터를 씁니다. Linux도 블록 읽기 요청을 `DMA_FROM_DEVICE`로 매핑합니다([`include/linux/blk-mq.h:230-231`](https://github.com/torvalds/linux/blob/v6.12/include/linux/blk-mq.h#L230-L231)).

| 작업 | DMA API 방향 | 데이터를 나르는 TLP | 데이터에 걸리는 상한 |
|---|---|---|---|
| NVMe 읽기, NIC 수신 | `DMA_FROM_DEVICE` | 장치가 보내는 Memory Write | MPS |
| NVMe 쓰기, NIC 송신 | `DMA_TO_DEVICE` | 장치의 Memory Read와 그 응답 | MRRS, 동시 요청 수, MPS |

NIC 행은 igb 드라이버에서 확인할 수 있습니다. 송신 버퍼는 `DMA_TO_DEVICE`, 수신 페이지는 `DMA_FROM_DEVICE`로 매핑합니다([`igb_main.c:6208`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L6208), [`igb_main.c:9043-9046`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/igb/igb_main.c#L9043-L9046)).

따라서 **SSD 읽기가 느릴 때 MRRS를 올려도 데이터 전송은 빨라지지 않습니다.** MRRS는 장치가 메모리를 읽는 NVMe 쓰기나 NIC 송신에서 봅니다. 반대 방향이 완전히 비는 것은 아닙니다. NVMe 읽기에서도 장치는 명령을 메모리에서 읽어 옵니다.

## 내 장치에서 가리기

### 1. 링크가 제대로 잡혔는지 봅니다

```bash
cd /sys/bus/pci/devices/0000:01:00.0
grep . current_link_speed max_link_speed current_link_width max_link_width
dmesg | grep "available PCIe bandwidth, limited by"
sudo lspci -s 01:00.0 -vv | grep -E "LnkCap:|LnkSta:|MaxPayload"
```

BDF는 자기 장치의 것으로 바꿉니다. `current`가 `max`보다 낮으면 링크부터 고칩니다. `dmesg` 줄은 위쪽 경로까지 봅니다. Linux는 장치를 찾을 때 root port까지 올라가며 가장 좁은 곳을 찾고, 장치의 능력보다 낮으면 어느 포트가 막는지 로그에 남깁니다([`pci.c:6152-6192`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L6152-L6192), [`6283-6305`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L6283-L6305)). x16 카드가 x4로 연결된 스위치 아래에 있는 경우가 이렇게 드러납니다. 부팅 로그가 남아 있는데 이런 줄이 없으면, 장치를 찾은 시점에는 경로가 장치보다 좁지 않았다는 뜻입니다. `lspci`에서 `MaxPayload`는 두 번 나옵니다. 앞의 것은 장치가 지원하는 최대이고, `MaxReadReq`와 같은 줄에 있는 것이 지금 쓰는 MPS입니다.

### 2. 요청을 두 배로 늘려 봅니다

NVMe라면 `fio`의 `iodepth`로 실험합니다. 다만 `iodepth`가 세는 것은 NVMe 명령이지 PCIe 읽기 요청이 아닙니다. 게다가 SSD 읽기에서 데이터는 장치의 Memory Write로 옵니다. 앞의 PCIe 읽기 식에 이 결과를 넣을 수는 없고, 요청을 두 배로 늘려 처리량과 지연을 보는 방법만 그대로 쓸 수 있습니다. 아래는 읽기만 하는 명령이고, `--readonly`는 실수로 쓰는 일을 막습니다([fio 문서](https://github.com/axboe/fio/blob/fio-3.39/HOWTO.rst)).

```bash
for qd in 1 2 4 8 16 32 64; do
  sudo fio --name=qd$qd --filename=/dev/nvme0n1 --readonly --rw=randread --bs=4k \
    --direct=1 --ioengine=io_uring --iodepth=$qd --runtime=10 --time_based
done
```

`--direct=1`을 빼면 page cache를 재게 됩니다. 직접 만든 카드라면 DMA 엔진의 동시 요청 수를 레지스터나 IP 설정으로 바꾸며 같은 실험을 합니다. 처리량과 평균 지연을 함께 봅니다.

| 요청을 두 배로 늘렸더니 | 막고 있는 것 | 할 일 |
|---|---|---|
| 처리량이 두 배, 지연은 그대로 | 동시 요청 수 | 더 늘리거나 요청을 키움 |
| 처리량이 두 배보다 적게 늘고 지연도 늘어남 | 상한에 가까워지는 중 | 한 번 더 두 배로 늘림. 처리량이 멈추면 아래 두 행으로 판단 |
| 처리량은 그대로, 지연이 두 배, 패킷 상한 근처 | 링크 | 더 빠르거나 넓은 링크 |
| 처리량은 그대로, 지연이 두 배, 패킷 상한보다 한참 아래 | 장치 내부, 메모리, 또는 1초에 처리하는 요청 개수 | 요청을 키워 봄. 그래도 그대로면 장치 내부나 메모리 |
| `iodepth`를 늘려도 둘 다 그대로 | 요청이 실제로 늘지 않음 | fio 출력의 I/O depth 분포 확인 |

`fio`의 요청 하나는 PCIe 요청 여러 개로 나뉘고, 지연에는 플래시를 읽는 시간도 들어갑니다. 그래서 `iodepth`로 찾은 답은 SSD 전체의 답이지 PCIe만의 답이 아닙니다.

### 3. 처리량에서 지연을 거꾸로 구합니다

요청을 하나씩 보내면 처리량에서 지연이 바로 나옵니다. [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM에서 에뮬레이션 NVMe를 `dd`로 읽은 결과입니다. 크기마다 64 MB를 읽도록 횟수를 맞췄습니다. `count`는 64 MB를 `bs`로 나눈 값입니다. `iflag=direct`는 `fio`의 `--direct=1`처럼 page cache를 거치지 않게 합니다.

```bash
sudo dd if=/dev/nvme0n1 of=/dev/null bs=4k  count=16384 iflag=direct
sudo dd if=/dev/nvme0n1 of=/dev/null bs=64k count=1024  iflag=direct
sudo dd if=/dev/nvme0n1 of=/dev/null bs=1M  count=64    iflag=direct
```

결과에서 줄 앞의 `bs=`는 구분하려고 붙였습니다.

```text
bs=4k: 67108864 bytes (67 MB, 64 MiB) copied, 1.53756 s, 43.6 MB/s
bs=64k: 67108864 bytes (67 MB, 64 MiB) copied, 0.121483 s, 552 MB/s
bs=1M: 67108864 bytes (67 MB, 64 MiB) copied, 0.0375765 s, 1.8 GB/s
```

4 KB 읽기는 16,384번이므로 한 번에 `1.53756 s ÷ 16384 ≈ 94 µs`입니다. 64 KB 읽기는 1,024번이고 한 번에 119 µs입니다. 데이터는 16배인데 시간은 1.3배도 늘지 않았습니다. 요청마다 드는 고정된 시간이 대부분이라는 뜻이고, 그래서 크게 읽을수록 처리량이 올랐습니다. 1 MB 읽기는 요청 하나가 아닙니다. 블록 계층이 `max_sectors_kb`(이 장치는 128)보다 큰 요청을 잘라서 장치에는 128 KB 요청 8개가 갑니다.

이 VM의 숫자로 PCIe를 평가하면 안 됩니다. 이 NVMe의 링크는 2.5 GT/s x1로 보고되고, 그대로라면 상한이 250 MB/s입니다. 1.8 GB/s는 그 일곱 배입니다. 같은 1 MB 읽기를 따로 세 번 했을 때는 1.1~1.4 GB/s로 흔들렸지만 그래도 네 배가 넘습니다. QEMU의 링크 상태는 계산해서 채운 값일 뿐이고 데이터는 그 링크를 지나지 않습니다. 가상 머신에서 익힐 수 있는 것은 재는 방법까지입니다.

## 설정을 바꾸기 전에

### MRRS를 줄이는 "성능" 옵션

부팅 인자 `pci=pcie_bus_perf`는 이름과 달리 읽기를 늦출 수 있습니다. 이 옵션은 MPS를 경로가 허용하는 최대로 올리면서 MRRS를 MPS와 같은 값으로 맞춥니다([`probe.c:2783-2819`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/probe.c#L2783-L2819)). 드라이버가 나중에 `pcie_set_readrq()`로 더 큰 값을 달라고 해도 MPS로 자릅니다([`pci.c:6051-6056`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L6051-L6056)).

MPS가 256 B인 장치에서 MRRS가 512 B에서 256 B로 줄었다고 합시다. 동시 요청이 8개면 앞의 표에서 53.6 Gb/s가 28.6 Gb/s로 떨어집니다. 동시 요청이 16개 이상이면 차이가 없습니다. 켜기 전과 뒤에 `lspci -vv`의 `MaxReadReq`를 비교합니다.

### 손으로 쓰지 않을 것

> ⚠️ MPS를 `setpci`로 한 장치만 바꾸지 않습니다. MPS는 경로의 모든 장치가 받을 수 있는 크기여야 하고, Linux도 장치와 위쪽 bridge의 값이 다르면 맞추거나 경고를 남깁니다([`probe.c:2107-2133`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/probe.c#L2107-L2133)). 바꿔야 한다면 부팅 인자 `pci=pcie_bus_safe`로 커널에 맡깁니다. 이 옵션은 경로의 모든 장치가 지원하는 가장 큰 값을 고릅니다.

MRRS는 드라이버나 host 쪽 코드가 장치에 맞춰 바꾸기도 합니다. mthca 드라이버는 4096 B로 올리고([`mthca_main.c:152`](https://github.com/torvalds/linux/blob/v6.12/drivers/infiniband/hw/mthca/mthca_main.c#L152)), 반대로 TI Keystone과 MIPS용 Loongson의 host 쪽 코드는 256 B로 제한합니다([`pci-keystone.c:554-563`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pci-keystone.c#L554-L563), [`pci-loongson.c:86-116`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/pci-loongson.c#L86-L116)). 큰 요청을 감당하지 못하는 host가 있다는 뜻입니다. 그래서 큰 값이 늘 정답은 아닙니다. 시험 삼아 바꿀 때 쓰는 명령과 주의할 점은 [Ch 18](/blog/embedded/hardware/pcie/chapter18-register-maps)에 있습니다.

## 지연을 늘리는 것들

동시 요청이 모자란 장치는 지연이 늘어난 만큼 느려집니다. pcie-bench 논문은 원인별로 얼마나 늘어나는지 쟀습니다. 2018년의 Xeon 서버에서 나온 값이라 숫자보다 어느 요청이 영향을 받는지를 봅니다.

| 원인 | 늘어난 지연 | 64 B 읽기 | 512 B 읽기 | 확인할 곳 |
|---|---|---|---|---|
| 다른 CPU 소켓의 메모리(NUMA) | 약 100 ns | 약 20% 감소 | 차이 없음 | sysfs `numa_node` |
| IOMMU의 주소 변환 캐시에 없음 | 약 330 ns | 약 70% 감소 | 차이 없음 | [Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)의 IOMMU 설정 |

NUMA(Non-Uniform Memory Access)는 메모리가 CPU 소켓마다 나뉜 서버를 말합니다. 장치가 꽂힌 소켓이 아닌 쪽의 메모리를 쓰면 데이터가 소켓 사이를 한 번 더 건넙니다. `numa_node`가 `-1`이면 커널이 장치의 위치를 모른다는 뜻입니다.

NUMA 행의 20%는 데이터가 CPU 캐시에 있을 때이고, 없으면 약 10%였습니다. IOMMU 행은 4 KB 페이지를 쓰고 버퍼가 256 KB를 넘었을 때의 값입니다. 이때는 장치가 메모리에 쓰는 방향도 64 B에서 55% 줄었습니다.

두 줄 모두 512 B에서는 차이가 없었습니다. 앞의 표에서 링크를 채운 열이 지연 100 ns에 꿈쩍하지 않은 것과 같은 모습입니다. **그래서 작은 요청이 많은 곳부터 장치와 같은 소켓에 둡니다.** 대표적인 것이 descriptor ring입니다. 드라이버가 장치에 시킬 일을 적어 두는 배열이고, 논문의 NIC 모델에서 한 칸은 16 B입니다. 논문의 권고도 같습니다.

IOMMU 행은 식의 한계도 보여 줍니다. 이 실험의 기준 지연은 430 ns로, 앞에서 쓴 547 ns와 다릅니다. 547 ns는 Haswell 서버의 값이고 IOMMU 그림은 Broadwell 서버의 것입니다. 지연이 430 ns에서 760 ns가 되면 식으로는 43%가 줄어야 하는데 실제로는 70% 가까이 줄었습니다. 지연만으로 설명되지 않는 손실이 있으므로, 이 식의 결과는 가장 좋은 경우로 읽습니다.

절전 기능도 지연을 늘립니다. ASPM(Active State Power Management)이 링크를 재우면 다음 전송은 깨어나는 시간을 기다립니다. 요청이 드문드문 올 때 첫 요청만 느리다면 [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)의 방법으로 상태를 확인합니다.

장치끼리 직접 주고받아 host 메모리를 거치지 않는 P2PDMA라는 방법도 있습니다. 드라이버와 토폴로지가 모두 받쳐 줘야 하고([Linux 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/pci/p2pdma.rst)), Debian 13 arm64 커널에서는 꺼져 있습니다.

## 정리

- 읽기 처리량은 패킷 상한과 `동시 요청 수 × 요청 크기 ÷ 지연` 가운데 작은 쪽입니다.
- 8 GT/s x8에서 64 B를 하나씩 읽으면 계산으로 0.94 Gb/s입니다. 링크를 채우려면 48개가 필요합니다.
- 요청을 두 배로 늘려 처리량이 따라 오르면 링크는 아직 놀고 있습니다.
- MRRS는 장치가 메모리를 읽을 때만 데이터 전송에 영향을 줍니다. SSD 읽기나 NIC 수신은 장치가 메모리에 쓰는 방향입니다.
- MPS로 얻는 것은 몇 %이고, 동시 요청 수와 요청 크기로 얻는 것은 몇 배입니다.
- 결과를 남길 때는 링크 상태, 방향, 요청 크기, 동시 요청 수, MPS·MRRS, 반복 횟수를 함께 적습니다. 하나라도 빠지면 다음 측정과 비교할 수 없습니다.

## 다음 편

[Ch 18: Register Maps — Config Space·Capability 비트 reference](/blog/embedded/hardware/pcie/chapter18-register-maps)에서 MPS·MRRS와 링크 상태가 들어 있는 레지스터를 비트 단위로 읽고, 안전하게 고쳐 쓰는 방법을 봅니다.

## 관련 항목

- [Ch 2: TLP](/blog/embedded/hardware/pcie/chapter02-tlp) — Tag와 MPS·MRRS의 인코딩
- [Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — DMA 방향과 주소 변환
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 링크가 낮은 속도로 잡혔을 때
- [Modern Embedded Recipes: PCIe Streaming](/blog/embedded/modern-recipes/part11-09-pcie-streaming) — 큐와 doorbell로 동시 요청을 만드는 드라이버 쪽 이야기

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12 기준이고, `dd` 측정은 Ch 1의 시리즈 VM에서 했습니다. 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
