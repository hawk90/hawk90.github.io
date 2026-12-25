---
title: "메모리 대역폭 병목 분석 — 공칭값·측정 기준·Roofline"
slug: "embedded/hardware/hbm/chapter05-bandwidth-bottleneck"
date: 2026-05-16T09:05:00
description: "HBM의 공칭 대역폭이 실제로 얼마나 나오는지 공개된 실측과 계산으로 비교하고, 접근 순서·재사용·더 빠른 메모리 중 무엇을 먼저 바꿀지 roofline으로 고릅니다."
series: "HBM·GDDR 심화"
seriesOrder: 5
tags: [hbm, bandwidth, roofline, bottleneck]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **HBM의 공칭 대역폭은 천장이고, 내 코드가 어디까지 올라갈지는 두 가지가 정합니다.** 하나는 읽는 순서입니다. 같은 HBM이 순서에 따라 공칭의 92%를 내기도 하고 4%만 내기도 합니다. 다른 하나는 읽은 byte 하나로 하는 연산의 수입니다. 이 값이 작으면 메모리가, 크면 연산이 먼저 막습니다.

## 어떤 문제를 푸는가

H100의 데이터시트에는 메모리 대역폭이 3,350 GB/s라고 적혀 있습니다. 그런데 내 작업을 재 보니 700 GB/s밖에 안 나온다고 합시다. 할 수 있는 일은 세 가지입니다.

- 데이터를 읽는 순서를 바꾼다
- 한 번 읽은 데이터를 더 많이 재사용한다
- 대역폭이 더 큰 GPU로 바꾼다

셋 다 효과가 있을 수도 있고, 셋째에 돈을 쓰고도 빨라지지 않을 수도 있습니다. 이 글은 무엇을 먼저 할지 고르는 방법을 다룹니다. 먼저 공칭 대역폭이 어디서 사라지는지 봅니다. HBM의 시간 제약으로 대역폭을 계산하고, 같은 부품을 잰 논문의 값과 맞춰 봅니다. 그다음 작업이 대역폭을 얼마나 필요로 하는지를 더해 세 선택의 효과를 비교합니다.

코드는 모두 Node.js v24.23.0에서 실행했습니다. HBM이 달린 장치는 갖고 있지 않으므로, HBM을 잰 값은 모두 출처가 있는 다른 사람의 측정입니다.

## 공칭 대역폭과 실제로 잰 값

공칭 대역폭은 `pin rate × 데이터 선 수 ÷ 8`입니다. HBM3를 6.4 Gbps로 쓰면 stack 하나가 `6.4 × 1024 ÷ 8 = 819.2 GB/s`입니다. 세대별 값은 [Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)에 있습니다.

H100의 3,350 GB/s도 이 식에서 나온 천장입니다. stack이 5개이므로 거꾸로 계산하면 pin당 `3,350 × 8 ÷ 5,120 ≈ 5.23 Gbps`입니다. HBM3의 6.4 Gbps보다 느리게 돌린 값일 뿐, 효율 손실을 미리 뺀 값이 아닙니다. 그래서 실제 프로그램은 이보다 적게 받습니다. 큰 배열을 이어서 읽고 써서 메모리만 바쁘게 만들면 얼마나 나올까요? 이렇게 재는 대표적인 프로그램이 STREAM이고, 그 가운데 Triad는 `a[i] = b[i] + s × c[i]`를 큰 배열에 되풀이합니다.

| 장치 | 메모리 | 공칭 | 잰 값 | 비율 | 측정 |
|---|---|---:|---:|---:|---|
| A100 PCIe 40 GB | HBM2 | 1,555 GB/s | 1,407 GB/s | 90% | [Hopper 분석 논문](https://arxiv.org/abs/2501.12084) 표 5 |
| H800 PCIe | HBM2E | 2,039 GB/s | 1,862 GB/s | 91% | 같은 표 |
| GH200의 GPU | HBM3 | 4 TB/s | 3.4 TB/s | 85% | [Grace Hopper 논문](https://arxiv.org/abs/2407.07850), STREAM |
| Alveo U280(FPGA) | HBM2 | 460.8 GB/s | 425 GB/s | 92% | [Shuhai](https://arxiv.org/abs/2005.04324), 64-bit 묶음 하나를 잰 값 × 32 |

U280의 공칭은 64-bit 묶음 32개를 1.8 Gbps로 계산한 값입니다. 잰 도구와 조건이 달라 장치끼리 순위를 매길 수는 없습니다. 읽을 것은 범위입니다. **메모리에 가장 유리한 시험에서도 85~92%입니다.** NVIDIA도 [Volta 백서](https://images.nvidia.com/content/volta-architecture/pdf/volta-architecture-whitepaper.pdf)에서 V100의 HBM2 효율을 95% 안팎으로 적을 뿐("최대 95%"와 "95% 초과"가 함께 나옵니다) 100%라고는 하지 않습니다. 이 글에서는 90%를 "순서가 좋을 때 기대할 값"으로 씁니다.

내 값이 85~92% 근처라면 메모리는 할 일을 다 하고 있습니다. 앞의 700 GB/s처럼 21%라면 다른 무언가가 막고 있습니다.

## 읽는 순서가 대역폭을 깎습니다

DRAM의 bank는 데이터를 row라는 줄 단위로 꺼냅니다. 어떤 주소를 읽으려면 그 주소가 있는 row를 먼저 열어야 하고, bank 하나는 row를 하나만 열어 둘 수 있습니다. 같은 bank의 다른 row를 읽으려면 지금 row를 닫고 새로 엽니다. 이미 열린 row에서 읽으면 row hit, 새로 열어야 하면 row miss입니다. 여러 요청이 같은 bank의 서로 다른 row로 몰려 차례를 기다리는 상황이 bank conflict입니다.

![100 ns 동안 읽은 양을 비교한 시간표. row 두 개를 열고 이어서 읽으면 1,152 B, 한 bank에서 매번 새 row를 열면 45 ns마다 32 B라 64 B, bank 네 개로 나눠 매번 새 row를 열면 256 B](/images/blog/hardware/hbm/diagrams/ch05-row-open.svg)

파란 칸 하나가 32 B입니다. 맨 위에서 row 두 개를 번갈아 읽는 이유는 같은 쪽만 이어 읽으면 간격이 두 배로 벌어지기 때문이며, 아래 표에서 다시 봅니다. 데이터를 옮기는 시간은 2 ns 남짓인데 row를 여는 데는 약 16 ns가 듭니다. 한 bank에서 매번 새 row를 열면 다음 차례까지 45 ns를 기다려야 합니다. 맨 아래처럼 bank 네 개로 나누면 기다리는 시간이 겹쳐서 네 배를 읽지만, 연 row를 이어 읽는 맨 위에는 여전히 못 미칩니다.

읽기만 할 때 계산에 넣을 간격과 손실은 다음 다섯 가지입니다. 그림에 나온 row 여는 시간은 표 다음에 따로 구합니다. 값은 U280에 들어간 HBM2의 64-bit 묶음(pseudo channel) 하나를 기준으로 했습니다. 공칭 대역폭은 14.4 GB/s입니다.

| 제약 | 값 | 근거 |
|---|---:|---|
| 32 B 하나를 옮기는 시간 | 2.2 ns | 64-bit, 1.8 Gbps로 계산 |
| 같은 bank group을 이어 읽는 간격 | 4.4 ns | 위의 두 배([Fine-Grained DRAM 논문](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems) 표 2의 HBM2 비율) |
| 서로 다른 bank의 row를 여는 간격 | 4.4 ns | **가정.** 900 MHz 클록 4개([Ramulator 2의 HBM2 모델](https://github.com/CMU-SAFARI/ramulator2/blob/main/python/ramulator/dram/hbm2.py)이 추정이라고 표시한 값) |
| 같은 bank의 row를 다시 여는 간격 | 45 ns | Fine-Grained DRAM 논문 표 2 |
| refresh로 못 쓰는 시간 | 7% | 4단 적층 HBM2([AMD PG276](https://docs.amd.com/r/en-US/pg276-axi-hbm/Raw-Throughput-Evaluation)) |

bank group은 bank 네 개가 회로를 나눠 쓰는 묶음입니다. 같은 묶음을 연달아 읽으면 간격이 두 배로 벌어집니다. row를 여는 시간 16 ns는 잰 값에서 구했습니다. Shuhai가 U280에서 잰 읽기 지연 시간은 열린 row가 106.7 ns, 닫힌 bank가 122.2 ns, 다른 row가 열린 bank가 137.8 ns입니다. 차이가 단계마다 약 15.6 ns이고, 각각 row를 여는 시간과 닫는 시간에 해당합니다.

셋째 줄의 간격은 자료마다 다릅니다. Fine-Grained DRAM 논문의 표 2는 2 ns로 적습니다. 2 ns를 넣으면 아래 계산에서 64 B씩 2 KB 간격으로 읽는 값만 6.7 GB/s에서 10.6 GB/s로 바뀝니다. 실측이 6.6 GB/s라서 4.4 ns를 골랐습니다. 그러니 이 한 점은 계산이 맞다는 근거가 되지 못합니다.

읽기와 쓰기를 섞으면 손실이 하나 더 붙습니다. 데이터 선은 양쪽이 함께 쓰므로 쓰기 뒤에 읽으려면 방향을 바꾸는 시간이 필요합니다. PG276도 한 방향으로 길게 보내라고 권합니다. 아래 계산은 읽기만 다루어 이 손실을 넣지 않았습니다.

### 간격을 벌려 가며 계산하기

표의 제약으로 대역폭을 계산해 봅시다. 32 B나 64 B를 읽고, 일정한 간격을 건너뛴 다음 또 읽습니다. 큰 배열에서 구조체의 한 필드만 훑거나 행렬을 열 방향으로 읽을 때 생기는 모양입니다. 코드는 요청을 순서대로 처리하면서, 요청마다 가장 늦게 풀리는 제약을 찾아 시각을 정합니다. 주소를 bank로 나누는 규칙은 Shuhai가 적은 U280의 기본 설정입니다.

```js title="hbm-stride.mjs"
// One pseudo channel of the HBM2 on an AMD U280: 64 bits, 1.8 Gb/s per pin.
const CK = 1 / 0.9;                        // ns, 900 MHz clock
const PEAK = 64 / 8 * 1.8;                 // 14.4 GB/s
const BUS = 2 * CK, SAME_GROUP = 4 * CK;   // between two 32-byte reads
const OPEN_GAP = 4 * CK, ROW_CYCLE = 45;   // between row opens: any bank, same bank
const CLOSE = 15.6, OPEN = 15.6;           // close a row, open a row
const REFRESH = 0.07;                      // share of time lost to refresh

export function strideBandwidth(size, stride, { ahead = 32, count = 8192 } = {}) {
  const bankRow = [], bankOpened = [], bankRead = [], groupRead = [], issued = [];
  let lastOpen = -1e9, lastRead = -1e9;
  for (let i = 0; i < count; i++)
    for (let offset = 0; offset < size; offset += 32) {
      const address = i * stride + offset;
      const group = ((address >> 5) & 1) + 2 * ((address >> 13) & 1);   // bits 5 and 13
      const bank = ((address >> 11) & 3) + 4 * group;                   // bits 11-12
      const row = Math.floor(address / 16384);                      // bits 14 and up
      let ready = 0;
      if (bankRow[bank] !== row) {
        const open = Math.max(lastOpen + OPEN_GAP,
          (bankOpened[bank] ?? -1e9) + ROW_CYCLE,
          (bankRead[bank] ?? -1e9) + CLOSE,
          issued[issued.length - ahead] ?? 0);   // sees only the next few reads
        bankRow[bank] = row; bankOpened[bank] = lastOpen = open;
        ready = open + OPEN;
      }
      const read = Math.max(ready, lastRead + BUS, (groupRead[group] ?? -1e9) + SAME_GROUP);
      bankRead[bank] = groupRead[group] = lastRead = read;
      issued.push(read);
    }
  return issued.length * 32 / lastRead * (1 - REFRESH);
}

if (import.meta.main) {
  for (const size of [32, 64])
    for (const stride of [256, 1024, 2048, 4096, 8192, 16384]) {
      const gbs = strideBandwidth(size, stride);
      console.log(`${size} B every ${String(stride).padStart(5)} B |`,
        `${gbs.toFixed(1).padStart(4)} GB/s | ${String(Math.round(gbs / PEAK * 100)).padStart(2)}%`);
    }
}
```

```text
$ node hbm-stride.mjs
32 B every   256 B |  6.8 GB/s | 47%
32 B every  1024 B |  7.1 GB/s | 50%
32 B every  2048 B |  5.3 GB/s | 37%
32 B every  4096 B |  2.6 GB/s | 18%
32 B every  8192 B |  1.3 GB/s |  9%
32 B every 16384 B |  0.7 GB/s |  5%
64 B every   256 B | 13.4 GB/s | 93%
64 B every  1024 B | 13.4 GB/s | 93%
64 B every  2048 B |  6.7 GB/s | 46%
64 B every  4096 B |  5.3 GB/s | 37%
64 B every  8192 B |  2.6 GB/s | 18%
64 B every 16384 B |  1.3 GB/s |  9%
```

`ahead`는 컨트롤러가 몇 개 뒤의 읽기까지 미리 보고 row를 열어 두는지입니다. PG276의 *HBM Reordering Options*에 따르면 이 컨트롤러는 명령 12개를 미리 보고, 그 앞에 64칸짜리 재정렬 대기열을 둘 수 있습니다. 여기서는 32로 두었는데, 8에서 64 사이로 바꿔도 출력은 같습니다.

이 계산이 맞는지는 실측과 비교하면 압니다. Shuhai는 같은 U280에서 같은 방법으로 간격을 벌려 가며 쟀습니다. 아래 그림의 선이 위 코드의 결과이고, 점이 논문 Figure 6에서 눈으로 읽은 값입니다.

![읽는 간격에 따른 대역폭. 64 B씩 읽으면 간격 1 KB까지 약 13 GB/s로 공칭 14.4에 가깝다가 2 KB에서 절반으로 떨어지고 16 KB에서 1.2 GB/s가 됨. 32 B씩 읽으면 6.6 GB/s에서 시작해 16 KB에서 0.6 GB/s. 계산한 선과 실측 점이 거의 겹침](/images/blog/hardware/hbm/diagrams/ch05-stride.svg)

점 16개가 모두 계산과 20% 안에서 맞습니다. 가장 크게 벗어난 점은 32 B씩 2 KB 간격으로 읽을 때로, 계산이 약 19% 높습니다. 계산이 대체로 조금 높은데, 컨트롤러가 허락되는 가장 이른 시각마다 명령을 보낸다고 가정했기 때문으로 보입니다. 한 번에 256 B씩 읽는 경우까지 넓히면 이 단순한 계산은 더 크게 빗나갑니다(8 KB 간격에서 약 50%). 그림에서 세 가지를 읽을 수 있습니다.

- **건너뛴다고 바로 느려지지는 않습니다.** 64 B씩 읽으면 1 KB를 건너뛰어도 13 GB/s가 유지됩니다. 요청이 bank 여러 개로 흩어지고, 연 row마다 64 B를 읽기 때문입니다. row를 4.4 ns마다 하나씩 연다면 데이터 선은 그동안 `14.4 GB/s × 4.4 ns ≈ 64 B`를 옮깁니다. 그래서 두 bank group을 번갈아 읽으면서 연 row마다 64 B 이상 가져오면 데이터 선이 쉬지 않습니다.
- **절벽이 있습니다.** 이 주소 규칙에서는 이어진 2 KB를 bank 두 개가 32 B씩 번갈아 맡고, 다음 2 KB는 다른 bank 쌍으로 넘어갑니다. 16 KB를 지나면 bank 16개를 다 돌고 다음 row로 갑니다. 그래서 간격이 2 KB가 되면 연 row마다 32 B 하나만 읽습니다.

  간격이 더 벌어지면 건너뛰는 bank가 생겨, 4 KB부터는 두 배가 될 때마다 쓰는 bank 수와 대역폭이 함께 반으로 줍니다. 32 B씩 4 KB 간격이면 bank 4개가 45 ns마다 하나씩 읽으므로 `4 × 32 B ÷ 45 ns × 0.93 ≈ 2.6 GB/s`이고, 위 출력과 같습니다. 16 KB 간격이면 모든 요청이 bank 하나에 몰려, 실측으로 공칭의 약 4%만 남습니다.
- **작게 읽으면 순서가 좋아도 절반입니다.** 32 B씩 띄엄띄엄 읽으면 실측이 6.6 GB/s에 머뭅니다. 이 주소 규칙에서는 이웃한 요청이 같은 bank group으로 가므로 계산도 비슷한 값을 냅니다. 다만 Figure 6에서는 bank group을 번갈아 쓰는 다른 주소 규칙(RCB)으로도 약 6.7 GB/s였습니다. bank group 말고도 작은 요청을 막는 제약이 있고, 이 계산에는 들어 있지 않습니다. PG276은 이어서 읽을 때 한 번에 64 B 이상을 요청하라고 권합니다.

절벽의 위치는 이 부품의 주소 규칙이 정합니다. GPU의 주소 규칙은 공개된 자료에서 찾지 못했고 이 FPGA와 같다고 볼 이유도 없으므로, 2 KB라는 숫자를 GPU로 옮기면 안 됩니다. 옮길 수 있는 것은 원리입니다. **한 번 연 row에서 많이 읽고, 여러 bank로 나눠 읽으면 대역폭이 삽니다.** 컨트롤러가 이 일을 어떻게 돕는지는 [Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller)에서 다룹니다.

### 메모리가 놀고 있을 수도 있습니다

DRAM의 제약만으로 설명되지 않는 손실도 있습니다. [UCLA의 논문](https://arxiv.org/abs/2010.06075)은 같은 U280에서 C 코드를 도구로 변환해 만든 회로로 1 KB 간격 접근을 쟀는데 79 GB/s였습니다. 같은 간격에서 Shuhai의 값은 약 420 GB/s입니다. UCLA의 시험은 읽은 값을 다시 쓰는 복사이고 Shuhai의 값은 묶음 하나를 잰 뒤 32를 곱한 것이라, 조건이 똑같지는 않습니다.

논문은 다섯 배 차이의 원인을 요청을 보내는 방식에서 찾습니다. 변환된 회로는 응답을 기다리는 요청을 많이 관리하지 못해 자주 멈춥니다. 그동안 메모리에는 할 일이 없습니다.

얼마나 띄워야 할까요? 응답이 오는 동안 보낼 수 있는 양만큼입니다. Shuhai가 묶음 하나에서 잰 대역폭은 13.27 GB/s입니다(32를 곱한 값이 앞 표의 425 GB/s). 이때는 묶음 사이의 스위치를 켜고 쟀으므로, 지연 시간도 스위치가 더하는 7클록을 넣어 122.2 ns로 둡니다. `13.27 GB/s × 122.2 ns ≈ 1,622 B`, 32 B 요청으로 약 51개입니다. 묶음이 32개이므로 장치 전체로는 요청 1,600여 개가 늘 떠 있어야 합니다. 그래서 동시에 읽는 스레드 수가 적은 프로그램이나 앞에서 읽은 값으로 다음 주소를 정하는 코드는 대역폭을 채우지 못합니다.

## 작업이 대역폭을 얼마나 필요로 하는가

읽는 순서를 고쳐 3,000 GB/s를 받게 됐다고 합시다. 작업이 빨라질까요? 연산이 이미 바쁘다면 그대로입니다. 이것을 판단하는 값이 **메모리에서 읽고 쓴 byte 하나당 하는 연산의 수**입니다. operational intensity라고 부르고 단위는 FLOP/B입니다. FLOP은 부동소수점 연산 한 번입니다. 캐시에서 읽은 byte는 세지 않습니다.

| 연산 | byte당 연산 수 계산 | FLOP/B |
|---|---|---:|
| 벡터 더하기, FP32 | 1 FLOP ÷ 12 B(4 B씩 읽기 둘, 쓰기 하나) | 0.083 |
| 언어 모델 decode, 요청 1개, FP16 | 2 FLOP ÷ 2 B(weight 하나로 곱셈과 덧셈) | 약 1 |
| 같은 decode, 요청 64개를 묶음 | weight 하나를 64번 씀 | 약 64 |
| N × N 행렬곱, FP16 | 2N³ ÷ (3N² × 2 B) = N ÷ 3 | N = 1,024이면 341 |

decode는 언어 모델이 token(글자 조각)을 하나씩 만드는 단계입니다. token마다 weight(학습으로 정해진 계수) 전체를 다시 읽지만, weight 하나로 하는 일은 곱셈과 덧셈 한 번뿐입니다. FP16은 weight를 2 byte로 저장하는 형식입니다. 같은 모델을 카드별로 계산한 예는 [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에 있습니다.

요청을 묶는 batch를 쓰면 읽은 weight를 요청 수만큼 재사용합니다. 다만 요청마다 따로 읽는 KV cache(앞 token의 계산 결과를 모아 둔 것)가 커지면 64배까지 오르지 않습니다([Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)). 입력 문장을 한꺼번에 처리하는 prefill 단계는 token 여러 개가 weight를 함께 쓰므로 batch를 키운 것과 같습니다.

행렬곱의 값은 행렬이 캐시에서 이상적으로 재사용된다고 본 상한입니다.

이 값에 대역폭을 곱하면 메모리가 허락하는 초당 연산 수가 나옵니다. 그것과 GPU의 연산 성능 중 작은 쪽이 상한입니다.

$$
\text{상한} = \min(\text{연산 성능},\ \text{대역폭} \times \text{byte당 연산 수})
$$

이 식을 그린 그래프가 roofline입니다. H100의 연산 성능은 FP16 행렬곱 회로의 990 TFLOPS를 썼습니다. [제품 페이지](https://www.nvidia.com/en-us/data-center/h100/)의 1,979 TFLOPS는 0을 건너뛰는 sparsity를 포함한 값이라 절반으로 줄였습니다.

![H100의 roofline. 기울어진 메모리 상한과 평평한 연산 상한 990 TFLOPS가 296 FLOP/B 근처에서 만남. batch 1 decode와 batch 64 decode는 메모리 상한 바로 아래, 1,024 행렬곱은 꺾이는 점 바로 오른쪽, 흩어진 읽기는 공칭의 20%만 쓰는 점선 위에 있음](/images/blog/hardware/hbm/diagrams/ch05-roofline.svg)

두 상한이 만나는 점을 knee 또는 ridge point라고 합니다. H100에서는 `990,000 ÷ 3,350 ≈ 296 FLOP/B`입니다. 왼쪽에 있는 작업은 메모리가, 오른쪽에 있는 작업은 연산이 먼저 막습니다. 점선은 앞 절의 손실을 넣은 것입니다. 읽는 순서가 나쁘면 메모리 상한이 통째로 내려가고, 그만큼 knee가 오른쪽으로 물러납니다.

### 무엇을 바꾸면 빨라지나

처음의 세 선택을 이 상한에 넣어 비교합니다. 공칭의 몇 %를 쓰는지는 순서가 좋으면 90%, 나쁘면 20%로 두었습니다. 90%는 앞의 표에서, 20%는 U280에서 4 KB 간격으로 32 B씩 읽을 때 잰 값(17%)에서 어림한 **가정**입니다. H100에서 잰 값이 아닙니다.

```js title="hbm-roofline.mjs"
// Upper bound from two ceilings. Units: GB/s, TFLOPS, FLOP per DRAM byte.
const H100 = { peakGBs: 3350, peakTFLOPS: 990 };   // dense FP16

export function bound({ peakGBs, peakTFLOPS }, share, intensity) {
  const memory = peakGBs * share * intensity / 1000;
  return { tflops: Math.min(memory, peakTFLOPS), limit: memory < peakTFLOPS ? "memory" : "compute" };
}

const jobs = [
  // name, FLOP per byte, share of peak bandwidth the access order allows
  ["decode, batch 1", 1, 0.9],
  ["decode, batch 64", 64, 0.9],
  ["scattered reads", 1, 0.2],
  ["matmul N=1024", 341, 0.9],
];

if (import.meta.main) {
  console.log(`knee at 100%: ${(990e3 / 3350).toFixed(0)} FLOP/B, at 90%: ${(990e3 / 3350 / 0.9).toFixed(0)}`);
  for (const [name, intensity, share] of jobs) {
    const now = bound(H100, share, intensity);
    const gain = (gpu, s, i) => (bound(gpu, s, i).tflops / now.tflops).toFixed(2) + "x";
    console.log(name.padEnd(16), now.tflops.toFixed(1).padStart(5), "TFLOPS", now.limit + "\n ",
      "memory x2", gain({ ...H100, peakGBs: 6700 }, share, intensity),
      "| compute x2", gain({ ...H100, peakTFLOPS: 1980 }, share, intensity),
      "| order", gain(H100, 0.9, intensity),
      "| reuse x4", gain(H100, share, intensity * 4));
  }
}
```

```text
$ node hbm-roofline.mjs
knee at 100%: 296 FLOP/B, at 90%: 328
decode, batch 1    3.0 TFLOPS memory
  memory x2 2.00x | compute x2 1.00x | order 1.00x | reuse x4 4.00x
decode, batch 64 193.0 TFLOPS memory
  memory x2 2.00x | compute x2 1.00x | order 1.00x | reuse x4 4.00x
scattered reads    0.7 TFLOPS memory
  memory x2 2.00x | compute x2 1.00x | order 4.50x | reuse x4 4.00x
matmul N=1024    990.0 TFLOPS compute
  memory x2 1.00x | compute x2 1.04x | order 1.00x | reuse x4 1.00x
```

작업마다 답이 다릅니다.

- **decode:** 메모리에 막혀 있습니다. 대역폭을 두 배로 늘리면 상한도 두 배지만, 재사용을 네 배로 늘리면 네 배입니다. 연산이 두 배인 GPU로 바꿔도 얻는 것이 없습니다.
- **흩어진 읽기:** 순서를 고치면 4.5배입니다. 장치를 바꾸는 것보다 큽니다. 게다가 순서를 그대로 두면 새 장치에서도 공칭의 20%만 씁니다.
- **행렬곱:** 이미 연산에 막혀 있어 대역폭을 늘려도 그대로입니다. 그런데 연산만 두 배로 늘려도 1.04배입니다. 공칭의 90%를 쓸 때의 knee는 출력 첫 줄의 328 FLOP/B이고, 이 작업은 341이라 바로 위에 있습니다. 연산이 조금만 빨라져도 곧 메모리에 막힙니다.

상한끼리의 비율이므로 실제로 이만큼 빨라진다는 뜻은 아닙니다. 어느 선택이 **효과가 없을지**를 미리 걸러 내는 데 씁니다. 모델을 GPU 여러 장에 나눴다면 장마다 따로 계산하고, GPU 사이의 통신 시간을 더해야 합니다.

## GPU가 바뀔수록 메모리에 막힙니다

같은 작업이라도 새 GPU에서는 메모리에 막힐 가능성이 커집니다.

| GPU | FP16 행렬곱 | 대역폭 | knee |
|---|---:|---:|---:|
| V100(2017) | 125 TFLOPS | 900 GB/s | 139 FLOP/B |
| H100 SXM(2022) | 990 TFLOPS | 3,350 GB/s | 296 FLOP/B |
| 배율 | 7.9배 | 3.7배 | 2.1배 |

연산이 대역폭보다 두 배 넘게 빨리 늘었습니다. 이 격차를 memory wall이라고 부릅니다. byte당 200번 연산하는 작업은 V100에서 연산에 막혔지만 H100에서는 메모리에 막힙니다. V100의 값은 앞의 Volta 백서에 있습니다.

대응은 두 방향입니다. 하드웨어는 HBM의 세대를 올립니다. 소프트웨어는 재사용을 늘립니다. 요청을 묶거나, [FlashAttention](https://arxiv.org/abs/2205.14135)처럼 계산을 캐시에 들어가는 조각으로 나눠 HBM을 오가는 횟수를 줄입니다. 캐시에 전부 올리는 방법은 큰 모델에서 통하지 않습니다. [H100의 L2 캐시는 50 MB](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)인데, 700억 개 weight를 2 byte로 저장하면 140 GB로 2,800배입니다.

## 내 작업은 어디에서 막혔나

먼저 **계산에 꼭 필요한 byte 수**를 셉니다. weight 크기나 배열 크기로 계산할 수 있습니다. 이것을 실행 시간으로 나눈 값이 유효 대역폭입니다. 예를 들어 [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)의 7B 모델은 token마다 weight 14 GB를 읽습니다. 요청 하나로 초당 50 token을 만든다면 `14 × 50 = 700 GB/s`입니다. 공칭으로 다시 나눈 비율을 메모리 대역폭 이용률(MBU)이라고 합니다. 이 예에서는 `700 ÷ 3,350 ≈ 21%`입니다. 연산 쪽에서 같은 방법으로 구한 비율이 연산 이용률(MFU)입니다.

다음으로 장치가 센 값을 봅니다. NVIDIA GPU에서는 관리 도구 DCGM(Data Center GPU Manager)이 [다음 값을 보여 줍니다](https://docs.nvidia.com/datacenter/dcgm/latest/user-guide/feature-overview.html).

```bash
# 1002: SM active, 1004: tensor active, 1005: DRAM active
dcgmi dmon -e 1002,1004,1005
```

DRAM active는 메모리로 데이터가 오간 클록의 비율입니다. DCGM 4.6 문서는 실제로 닿을 수 있는 최대를 약 80%로 적습니다. 앞 표의 85~92%와는 세는 방법이 달라 직접 비교하지 않습니다. SM active는 연산 유닛인 SM(Streaming Multiprocessor)에 작업이 올라가 있던 시간의 비율인데, 메모리 응답을 기다리는 시간도 포함합니다. tensor active는 행렬곱 회로가 돈 비율입니다. 이 글을 쓰는 환경에는 NVIDIA GPU가 없어 명령을 실행하지 않았습니다.

아래 판정은 이 정의와 앞의 두 절을 합쳐 만든 것입니다. 둘째 줄의 버리는 byte는 메모리가 정해진 크기로만 보내서 생깁니다. 앞에서 계산한 HBM2라면 4 B 필드 하나만 필요해도 32 B가 오가고, 28 B는 버려집니다.

| DRAM active | 함께 볼 값 | 뜻 | 먼저 할 일 |
|---|---|---|---|
| 80%에 가까움 | 유효 대역폭도 직접 잰 천장에 가까움 | 대역폭을 제대로 다 씀 | 재사용을 늘림. 안 되면 더 빠른 메모리 |
| 80%에 가까움 | 유효 대역폭이 훨씬 낮음 | 읽고 버리는 byte가 많음 | 필요한 필드만 모아 저장 |
| 낮음 | SM active 높음, tensor active 높음 | 연산에 막힘 | 연산을 줄이거나 연산이 빠른 GPU |
| 낮음 | SM active 높음, tensor active 낮음 | 읽는 순서가 나쁘거나 띄운 요청이 부족 | 순서대로 읽게 바꿔 다시 잼 |
| 낮음 | SM active 낮음 | GPU 밖에서 막힘 | 입력 준비와 통신 시간을 잼 |

넷째 줄이 헷갈리기 쉽습니다. row를 여느라 기다리는 동안에는 데이터가 오가지 않으므로 DRAM active가 낮게 나옵니다. 메모리가 한가해 보이지만 실제로는 메모리에 막힌 상태입니다. 같은 양을 순서대로 읽도록 바꿨을 때 값이 뛰면 순서가 원인입니다. 그대로라면 띄운 요청이 부족한 쪽을 봅니다. 동시에 읽는 스레드 수를 늘리거나, 앞에서 읽은 값을 기다려 다음 주소를 정하는 부분을 줄이고 다시 잽니다.

행렬곱이 아닌 연산을 많이 쓰는 코드라면 tensor active가 원래 낮으니, FP32·FP16 연산의 비율도 함께 봅니다. 프로그램 안에서 어느 명령이 기다리는지까지 보려면 [Nsight Compute](https://docs.nvidia.com/nsight-compute/)를 씁니다.

장치의 천장도 직접 재 두면 좋습니다. 배열을 캐시보다 훨씬 크게 잡고, 순서대로 읽고 쓰는 STREAM Triad를 여러 번 돌려 가장 빠른 값을 고릅니다. 측정 방법과 함정은 [메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)에 있습니다. 이렇게 잰 값은 순서가 가장 좋을 때의 값이므로, 내 작업의 값으로 쓰면 안 됩니다.

처음의 예로 돌아가 봅시다. 700 GB/s는 공칭의 21%입니다. DRAM active도 비슷하게 낮고 SM active가 높은데 tensor active가 낮다면 넷째 줄입니다. 이때 GPU를 바꾸면 같은 문제를 더 비싼 장치로 옮길 뿐입니다. 순서부터 고칩니다.

## 자주 하는 실수

- **공칭 대역폭으로 필요한 장수를 정합니다.** 공칭의 21%만 쓰는 작업이라면 필요한 장수가 계산보다 거의 다섯 배로 늘어납니다. 용량을 계획할 때는 내 작업으로 잰 값을 쓰고, 데이터 크기와 반복 횟수를 함께 적어 둡니다.
- **연산 이용률이 낮으면 코드가 나쁘다고 봅니다.** batch 1 decode의 상한은 990 TFLOPS 가운데 3 TFLOPS, 곧 0.3%입니다. 메모리에 막힌 작업에서는 정상이므로 대역폭 이용률을 함께 봅니다.
- **대역폭 이용률과 DRAM active를 같은 값으로 봅니다.** 앞은 필요한 byte로, 뒤는 실제로 데이터가 오간 클록으로 셉니다. 둘의 차이가 버려진 읽기를 알려 줍니다.
- **bank conflict는 컨트롤러가 알아서 풀어 준다고 믿습니다.** 컨트롤러는 대기열 안에서 요청의 순서를 바꿔 충돌을 줄입니다. 하지만 접근 간격이 주소 규칙과 어긋나 모든 요청이 bank 몇 개로 몰리면, 앞 그림의 오른쪽 끝처럼 순서를 바꿔도 피할 곳이 없습니다.

## 정리

- 공칭 대역폭은 천장입니다. 메모리에 유리한 공개 측정에서 HBM은 공칭의 85~92%를 냈습니다.
- 같은 HBM2가 32 B씩 16 KB 간격으로 읽으면 공칭의 약 4%만 냅니다. row를 여는 시간과 쓰는 bank의 수로 계산한 값이 실측과 맞습니다.
- byte당 연산 수가 knee보다 작으면 메모리가, 크면 연산이 막습니다. H100의 knee는 약 296 FLOP/B입니다.
- 메모리에 막혔다면 읽는 순서와 띄운 요청 수, 재사용, 더 빠른 메모리 순으로 확인합니다. 앞의 셋은 장치를 바꾸지 않아도 됩니다.
- 필요한 byte로 계산한 대역폭과 장치가 센 DRAM active를 함께 보면 어디에서 막혔는지 좁힐 수 있습니다.

## 다음 편

[Ch 6: HBM의 열과 냉각](/blog/embedded/hardware/hbm/chapter06-thermal-power)에서는 이 글에서 7%로 고정한 refresh 손실이 온도에 따라 달라지는 것을 봅니다. 코드가 그대로인데 한 시간 뒤에 대역폭이 떨어지는 이유입니다.

## 참고 자료

- Wang 외, [Benchmarking High Bandwidth Memory on FPGAs](https://arxiv.org/abs/2005.04324)(Shuhai, FCCM 2020) — U280의 지연 시간(표 IV), 간격별 대역폭(Figure 6), 주소 규칙(표 II)
- Choi 외, [When HLS Meets FPGA HBM](https://arxiv.org/abs/2010.06075)(2020) — 같은 카드에서 구현에 따라 달라지는 대역폭(표 3)
- O'Connor 외, [Fine-Grained DRAM](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems)(MICRO 2017) — HBM2의 시간 제약(표 2)

## 관련 항목

- [Ch 3: HBM 세대 비교](/blog/embedded/hardware/hbm/chapter03-hbm-generations) — 세대별 공칭 대역폭
- [Ch 7: HBM 컨트롤러 입문](/blog/embedded/hardware/hbm/chapter07-memory-controller) — 요청을 bank로 흩고 순서를 바꾸는 쪽의 이야기
- [Ch 8: NPU·GPU에서의 활용](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage) — weight와 KV cache가 HBM을 얼마나 읽는지
- [성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — roofline의 원래 정의와 CPU에서의 예
