---
title: "HBM 컨트롤러 입문 — DRAM 스케줄링과 AXI HBM IP"
slug: "embedded/hardware/hbm/chapter07-memory-controller"
date: 2026-05-16T09:07:00
description: "배열을 하나씩 읽으면 빠른데 여러 개를 함께 읽으면 느려지는 이유를 계산하고, 메모리 컨트롤러가 대신 고쳐 주는 만큼과 배열 배치로 직접 고칠 부분을 나눕니다."
series: "HBM·GDDR 심화"
seriesOrder: 7
tags: [hbm, memory-controller, bank, scheduling]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **배열을 하나씩 순서대로 읽어도, 여러 배열이 같은 bank의 다른 row에 놓이면 대역폭이 10분의 1까지 떨어집니다.** 컨트롤러는 큐에 쌓인 요청의 순서를 바꿔 이 손실을 줄입니다. 배열이 큐에 비해 많아지면 더는 못 막습니다. 이때는 배열이 서로 다른 bank에서 시작하도록 위치를 어긋나게 놓는 편이 큐를 키우는 것보다 낫습니다. 계산에 쓴 AMD U280에서는 2 KB씩이고, 띄울 거리는 장치마다 다릅니다.

## 어떤 문제를 푸는가

두 배열을 원소끼리 곱해 더하는 반복문이 있습니다.

```c
for (size_t i = 0; i < n; i++) sum += a[i] * b[i];
```

`a`도 `b`도 처음부터 끝까지 순서대로 읽습니다. [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 순서대로 읽기는 공칭 대역폭의 90% 넘게 나왔습니다. 그러니 이 반복문도 빨라야 할 것 같습니다. 그런데 메모리에는 `a`의 한 조각, `b`의 한 조각, `a`의 다음 조각이 번갈아 도착합니다. 이 글에서는 한 조각을 64 B로 둡니다. 회로가 배열마다 더 길게 묶어 읽으면 손실은 이보다 작습니다. 배열 두 개를 오가는 순서이고, 두 배열이 어디에 놓였는지에 따라 결과가 크게 달라집니다.

이 글은 두 가지를 다룹니다. **여러 배열을 함께 읽을 때 컨트롤러가 대신 고쳐 주는 것은 어디까지인가**, 그리고 **나머지를 내가 어떻게 고치는가**입니다. 메모리 컨트롤러는 프로세서의 읽기·쓰기 요청을 DRAM 명령으로 바꾸고 보낼 순서를 정하는 회로입니다. 하는 일은 크게 네 가지입니다. 주소를 bank와 row로 나누고, 큐에 쌓인 요청의 순서를 바꾸고, 읽기와 쓰기를 방향끼리 묶고, 제때 refresh합니다. 이 글도 이 순서로 봅니다.

코드는 모두 Node.js v24.23.0에서 실행했습니다. HBM이 달린 장치는 갖고 있지 않으므로 대역폭은 계산한 값이고, 공개된 실측과 다른 시뮬레이터로 맞춰 봤습니다. 예로 드는 장치는 주소 규칙과 측정값이 모두 공개된 AMD U280 FPGA 카드의 HBM2입니다.

## 두 배열이 같은 bank에서 만납니다

DRAM의 bank는 row를 한 번에 하나만 열어 둡니다. 열린 row를 읽으면 빠르고, 다른 row를 읽으려면 지금 row를 닫고 새 row를 열어야 합니다. 같은 bank에서 row를 다시 열려면 45 ns를 기다립니다. 32 B를 보내는 시간 2.2 ns의 스무 배입니다. 어떤 주소가 어느 bank로 가는지는 컨트롤러의 주소 규칙이 정합니다. U280의 기본 규칙은 다음과 같습니다([Shuhai 논문](https://arxiv.org/abs/2005.04324) 표 II).

| 주소 bit | 뜻 | 값이 바뀌는 간격 |
|---|---|---:|
| 5 | bank group의 아래 bit | 32 B |
| 6~10 | row 안의 위치(column) | 64 B |
| 11~12 | bank group 안의 bank | 2 KB |
| 13 | bank group의 위 bit | 8 KB |
| 14 이상 | row | 16 KB |

bank는 5번 bit와 11~13번 bit로 정해집니다. 그래서 **두 주소의 차이가 16 KB의 배수이면 bank는 같고 row만 다릅니다.** 이것은 드문 경우가 아닙니다. `float` 262,144개짜리 배열은 정확히 1 MB입니다. 이런 배열을 이어서 놓으면 `a[i]`와 `b[i]`의 거리도 1 MB, 곧 16 KB의 64배입니다. 두 배열은 끝까지 같은 bank에서 만납니다. [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 bank conflict라고 부른 상황입니다.

![같은 bank에 있는 두 배열을 읽는 두 가지 순서. 도착한 순서대로 a0, b0, a1, b1을 읽으면 읽을 때마다 row를 바꿔야 하고, a0, a1, a2를 먼저 읽고 b0, b1, b2를 읽으면 row를 한 번만 바꿈](/images/blog/hardware/hbm/diagrams/ch07-reorder.svg)

위 순서로 읽으면 한 번 읽을 때마다 row를 바꿉니다. 컨트롤러가 요청을 몇 개 모아 두었다가 아래 순서로 바꾸면 row 교체가 한 번으로 줄어듭니다. 그림의 칸 너비는 실제 시간 비율이 아닙니다.

이렇게 순서를 바꾸는 방법을 memory access scheduling이라고 합니다. [Rixner 등의 논문](http://cva.stanford.edu/publications/2000/mas.pdf)은 먼저 준비된 요청부터 처리하는 것만으로 미디어 프로그램 다섯 개의 대역폭이 40% 늘었고, 더 적극적으로 바꾸면 93% 늘었다고 보고했습니다. 2000년의 DRAM에서 얻은 값이라 HBM에 그대로 쓸 수는 없습니다. HBM에서 얼마가 되는지 계산해 봅시다.

## 컨트롤러를 흉내 내기

아래 코드는 pseudo channel 하나를 맡은 컨트롤러입니다. 32 B 읽기 요청을 `window`개까지 큐에 담고, 그중 가장 먼저 읽을 수 있는 것을 골라 처리합니다. `reorder: false`를 주면 row는 미리 열지만 읽는 순서는 바꾸지 않습니다. 볼 곳은 두 줄입니다. `opened`는 필요한 row를 열 수 있는 가장 이른 시각이고, 이미 열려 있으면 기다리지 않습니다. `at`은 그 요청을 실제로 읽을 수 있는 시각입니다. 큐에서 `at`이 가장 이른 요청이 먼저 나갑니다. 시간 값과 출처는 Ch 5의 계산과 같습니다.

```js title="hbm-controller.mjs"
// One pseudo channel of the HBM2 on an AMD U280. Times in ns, addresses in bytes.
const CK = 1 / 0.9, NEVER = -1e9;
export const U280 = {
  transfer: 2 * CK, sameGroup: 4 * CK,             // between two 32-byte reads
  openGap: 4 * CK, rowCycle: 45,                   // between row opens: any bank, same bank
  close: 15.6, open: 15.6, refresh: 0.07,
};

export function plain(addr) {                      // default address map
  const group = ((addr >> 5) & 1) | (((addr >> 13) & 1) << 1);
  return { row: Math.floor(addr / 16384), bank: (group << 2) | ((addr >> 11) & 3) };
}

export function serve(addrs, { window = 12, reorder = true, map = plain, t = U280 } = {}) {
  const banks = Array.from({ length: 16 }, () => ({ row: -1, opened: NEVER, read: NEVER }));
  const groupRead = Array(4).fill(NEVER), queue = [];
  let next = 0, now = 0, lastRead = NEVER, lastOpen = NEVER;

  for (let served = 0; served < addrs.length; served++) {
    while (queue.length < window && next < addrs.length)
      queue.push({ ...map(addrs[next++]), arrived: now });

    let best;                                      // the request that can be read first
    for (const [i, req] of queue.entries()) {
      if (i > 0 && !reorder) break;
      const bank = banks[req.bank], hit = bank.row === req.row;
      const opened = hit ? bank.opened : Math.max(
        req.arrived, lastOpen + t.openGap, bank.opened + t.rowCycle, bank.read + t.close);
      const at = Math.max(req.arrived, opened + t.open,
        lastRead + t.transfer, groupRead[req.bank >> 2] + t.sameGroup);
      if (!best || at < best.at - 1e-9) best = { i, req, bank, hit, opened, at };
    }

    const { i, req, bank, hit, opened, at } = best;
    queue.splice(i, 1);
    if (!hit) { bank.row = req.row; bank.opened = lastOpen = opened; }
    bank.read = groupRead[req.bank >> 2] = lastRead = now = at;
  }
  return addrs.length * 32 / now * (1 - t.refresh);  // GB/s
}

// Read several arrays side by side: `chunk` bytes from each, in turn.
export function readArrays(starts, { chunk = 64, reads = 16384 } = {}) {
  const addrs = [];
  for (let pos = 0; addrs.length < reads; pos += chunk)
    for (const start of starts)
      for (let k = 0; k < chunk; k += 32) addrs.push(start + pos + k);
  return addrs;
}
```

다음 코드는 1 MB 배열을 1개, 2개, 4개, 8개 나란히 읽습니다. `2 KB`가 붙은 줄은 배열 사이를 2 KB씩 띄운 경우이고, `each`가 붙은 줄은 배열마다 한 번에 읽는 양을 64 B에서 늘린 경우입니다.

```js title="hbm-arrays.mjs"
import { serve, readArrays } from './hbm-controller.mjs';

const KB = 1024, MB = 1024 * KB;
const place = (count, distance) => Array.from({ length: count }, (_, i) => i * distance);
function show(label, addrs, options) {
  const settings = [{ reorder: false }, { window: 12 }, { window: 32 }, { window: 64 }];
  console.log(label.padEnd(24) + settings
    .map((s) => serve(addrs, { ...options, ...s }).toFixed(1).padStart(9)).join(''));
}

console.log('GB/s'.padEnd(24) + ' in order     q=12     q=32     q=64');
for (const count of [1, 2, 4, 8]) show(`${count} x 1 MB`, readArrays(place(count, MB)));
for (const count of [2, 4, 8]) show(`${count} x (1 MB + 2 KB)`, readArrays(place(count, MB + 2 * KB)));
for (const kb of [1, 2, 16]) show(`8 x 1 MB, ${kb} KB each`, readArrays(place(8, MB), { chunk: kb * KB }));
```

```text
$ node hbm-arrays.mjs
GB/s                     in order     q=12     q=32     q=64
1 x 1 MB                     13.4     13.4     13.4     13.4
2 x 1 MB                      1.3      8.5     11.1     12.1
4 x 1 MB                      1.3      4.7      8.1     10.8
8 x 1 MB                      1.3      1.4      5.4      8.1
2 x (1 MB + 2 KB)            12.0     13.1     13.4     13.4
4 x (1 MB + 2 KB)            12.7     13.1     13.4     13.4
8 x (1 MB + 2 KB)            13.0     13.3     13.4     13.4
8 x 1 MB, 1 KB each           9.7      9.7      9.7      9.9
8 x 1 MB, 2 KB each          11.4     11.4     11.4     11.4
8 x 1 MB, 16 KB each         13.4     13.4     13.4     13.4
```

### 순서를 안 바꾸면 배열 두 개로도 무너집니다

첫 열을 보면 배열 하나는 13.4 GB/s인데 두 개부터 1.3 GB/s입니다. 손으로도 확인할 수 있습니다. 배열을 오갈 때마다 같은 bank에서 row를 다시 여니 45 ns마다 64 B만 읽습니다. `64 ÷ 45 ≈ 1.42 GB/s`이고, refresh로 7%를 빼면 1.32 GB/s입니다.

실측도 있습니다. Shuhai는 U280에서 64 B씩 16 KB 간격으로 읽었습니다. 읽을 때마다 같은 bank에서 새 row를 여는 같은 조건이고, 결과는 약 1.2 GB/s입니다.

### 큐가 길면 버티는 배열 수가 늘어납니다

q=12 열은 32 B 요청 12개 안에서 순서를 바꾼 결과입니다. 배열이 두 개면 8.5 GB/s까지 되살아납니다. 그러나 여덟 개면 1.4 GB/s로, 순서를 안 바꾼 것과 거의 같습니다. 64 B는 요청 두 개이므로 배열 여덟 개를 한 바퀴 돌면 요청이 16개입니다. 큐 12개에는 같은 배열의 다음 요청이 들어올 자리가 없어 모을 것이 없습니다. 큐가 64개면 네 바퀴가 들어가 8.1 GB/s가 됩니다.

12와 64는 AMD의 HBM 컨트롤러 IP에 나오는 수입니다. 명령 12개짜리 큐에서 순서를 바꾸고, 옵션으로 AXI 명령 64개짜리 큐를 앞에 하나 더 둡니다([PG276 HBM Reordering Options](https://docs.amd.com/r/en-US/pg276-axi-hbm/HBM-Reordering-Options)).

다만 세는 단위가 다릅니다. 이 글의 큐는 32 B 요청을 세고, 64개짜리 큐는 AXI 명령을 셉니다. AXI 명령 하나로 64 B를 읽으면 이 글의 요청 128개가 들어가는 셈이고, 같은 계산으로 배열 여덟 개가 10.3 GB/s입니다. 12개짜리 큐의 단위는 문서에 나오지 않습니다. 명령 하나를 64 B로 보면 여덟 개가 1.4가 아니라 4.3 GB/s입니다. **몇 개까지 버티는지는 단위에 따라 달라지지만, 배열이 늘수록 더 긴 큐가 필요하다는 것은 같습니다.**

순서를 바꿔도 값이 틀리면 안 됩니다. PG276에 따르면 12개짜리 큐는 쓰기와 읽기의 앞뒤 관계를 늘 지킵니다. 64개짜리 큐는 그렇지 않을 수 있습니다. ID를 여러 개 쓰면서 같은 곳을 읽고 쓴다면 회로가 순서를 직접 관리하거나 Enable Coherency in Reordering 옵션을 켭니다([System Level Considerations](https://docs.amd.com/r/en-US/pg276-axi-hbm/System-Level-Considerations)).

이 계산이 맞는지는 [Ramulator 2](https://github.com/CMU-SAFARI/ramulator2)로 확인했습니다. 취리히 연방 공대 연구진이 만든 DRAM 시뮬레이터입니다. HBM2 모델에 같은 순서의 읽기 요청을 넣고, 큐 크기만 바꿔 돌렸습니다. pin rate가 달라서(이 글 1.8 Gbps, Ramulator 설정 2.0 Gbps) 공칭 대비 비율로 비교합니다.

![함께 읽는 배열 수와 큐 크기에 따른 대역폭을 공칭 대비 비율로 그린 그래프. 순서를 바꾸지 않으면 모두 9%이고, 큐가 64개면 배열 2개는 84%, 4개는 75%, 8개는 56%. 2 KB씩 어긋나게 놓은 8개는 큐 크기와 상관없이 90% 이상. Ramulator 2의 결과가 8%포인트 안으로 가까움](/images/blog/hardware/hbm/diagrams/ch07-arrays.svg)

두 프로그램은 따로 만들어졌고 차이는 8%포인트 안입니다. 다만 완전히 독립된 확인은 아닙니다. 주소 규칙과 요청 순서는 똑같이 넣었고, 읽기 사이의 간격은 클록 수로 같으며, 다른 bank의 row를 여는 간격은 이 글이 Ramulator 2의 추정을 가져다 썼습니다. 그래도 큐가 길면 손실이 줄고 배열이 많으면 큐로 막기 어렵다는 것은 이 글의 코드에만 나타나는 결과가 아닙니다.

**둘 다 계산이라는 점도 기억해 둡니다.** 공개된 실측은 순서를 바꾸지 않은 첫 열에 더 가깝습니다. 자세한 내용은 [이 계산을 어디까지 믿을까](#이-계산을-어디까지-믿을까)에 적었습니다.

## 내가 고치기

### 시작 위치를 어긋나게 놓습니다

출력의 `2 KB` 줄을 봅시다. 배열 사이를 2 KB만 띄웠는데 여덟 개를 함께 읽어도 13.0 GB/s가 넘습니다. 큐의 길이는 상관이 없어졌습니다. 2 KB를 옮기면 11번 bit가 바뀌어 배열마다 다른 bank로 가기 때문입니다.

```c
/* Eight arrays in one block: 2 KB of padding puts each in its own banks. */
enum { PAD = 2048 };
char *block = alloc_hbm(8 * (bytes + PAD));      /* your allocator */
float *array_k = (float *)(block + k * (bytes + PAD));
```

`bytes`가 16 KB의 배수이고, `block`이 한 pseudo channel 안에서 이어진 물리 주소일 때 쓰는 식입니다. 가상 주소를 쓰는 장치라면 포인터의 거리가 물리 주소의 거리와 다를 수 있습니다. 자리는 2 KB씩 여덟 개뿐이라 배열이 아홉 개부터는 다시 겹칩니다. 몇 개만 겹치면 큐가 막아 줍니다. 같은 계산으로 큐 12개에서 배열 12개는 12.9 GB/s이고, 모든 자리가 두 번씩 겹치는 16개는 6.7 GB/s입니다. 여덟 개에 2 KB 대신 1 KB를 띄워도 이웃한 배열이 겹쳐서 10.8 GB/s에 그칩니다.

이 방법은 큐를 키우는 것보다 쌉니다. 메모리를 16 KB 더 쓰고 끝입니다. 다만 2 KB라는 값은 U280의 주소 규칙에서 나왔습니다. 다른 장치에서는 그 장치의 규칙으로 다시 구해야 합니다.

### 한 배열에서 더 많이 읽습니다

배치를 바꿀 수 없으면 한 번에 읽는 양을 늘립니다. 배열 여덟 개에서 1 KB씩 읽으면 큐 12개에서도 1.4 GB/s가 9.7 GB/s로 오르고, 16 KB씩 읽으면 13.4 GB/s입니다. 그 대신 배열마다 그만큼의 버퍼가 필요합니다. FPGA라면 on-chip RAM을 씁니다. GPU라면 데이터를 한 번에 처리할 조각(tile)으로 나눌 때 그 조각을 키우는 일에 해당합니다.

### 배열을 다른 pseudo channel에 둡니다

FPGA에서는 배열이 어느 pseudo channel로 갈지 직접 고릅니다. 배열마다 pseudo channel을 따로 주면 bank를 놓고 다툴 일이 없습니다. U280에는 32개가 있으므로 배열이 적으면 이것이 먼저입니다. 이때 요청을 보내는 포트도 그 pseudo channel에 바로 붙은 것을 씁니다. 멀리 있는 pseudo channel에 접근하면 포트 사이의 스위치를 나눠 써서 대역폭이 줄어듭니다([PG276](https://docs.amd.com/r/en-US/pg276-axi-hbm/Lateral-AXI-Switch-Access-Throughput-Loss)).

### 컨트롤러가 순서를 바꿀 수 있게 합니다

AXI 버스에서는 요청마다 ID를 붙입니다. PG276에 따르면 한 가지 ID만 쓰면 요청이 받은 순서대로 처리됩니다([System Level Considerations](https://docs.amd.com/r/en-US/pg276-axi-hbm/System-Level-Considerations)). 64개짜리 큐가 순서를 바꿀 여지가 없어지는 셈입니다. 배열마다 다른 ID를 쓰고 64개짜리 큐를 켜면 순서를 바꿀 여지가 생깁니다. 큐에 머무는 시간만큼 지연 시간은 늘어납니다. 주소 규칙을 직접 정하는 옵션을 고르면 64개짜리 큐는 꺼집니다.

## GPU는 주소를 섞기도 합니다

GPU에서는 배열이 어느 bank로 갈지 프로그램이 직접 고르기 어렵습니다. [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 말한 것처럼 정확한 규칙도 공개되지 않습니다. 대신 컨트롤러가 주소를 섞어서 우연히 겹치는 일을 줄일 수 있습니다. bank 번호를 주소 bit 몇 개로 바로 쓰지 않고, row의 bit까지 XOR해서 만드는 방법입니다.

이런 회로가 있다는 증거가 Linux 커널에 있습니다. AMD MI300(HBM3)에서 난 메모리 오류의 위치를 주소로 되돌리는 코드입니다. 이 코드는 섞기가 켜져 있으면 [bank의 bit마다 고른 column bit와 row bit를 XOR합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/ras/amd/atl/umc.c#L250-L255). 섞기가 켜져 있는지, 어떤 bit를 고르는지는 하드웨어의 레지스터에서 읽으므로 소스에는 나오지 않습니다. 다른 GPU의 규칙은 공개된 자료에서 찾지 못했습니다.

섞으면 얼마나 나아질까요? 실제 식을 모르니 하나를 지어내서 원리만 봅니다. 배열 네 개를 16 KB의 배수 위치에 무작위로 놓는 일을 200번 되풀이하고, 큐는 12개로 둡니다.

```js title="hbm-hash.mjs"
import { serve, readArrays, plain } from './hbm-controller.mjs';

// Made-up hash: mix every row bit into the four bank bits.
export function hashed(addr) {
  const { row, bank } = plain(addr);
  return { row, bank: bank ^ ((row ^ (row >> 4) ^ (row >> 8) ^ (row >> 12)) & 15) };
}

let seed = 1;                                      // fixed seed, so every run prints the same
const random = (n) => (seed = seed * 48271 % 2147483647) % n;
const trials = Array.from({ length: 200 }, () =>   // 4 arrays at random multiples of 16 KB
  readArrays(Array.from({ length: 4 }, () => random(16384) * 16384), { reads: 4096 }));

for (const [name, map] of [['plain', plain], ['hashed', hashed]]) {
  const gbs = trials.map((addrs) => serve(addrs, { map })).sort((a, b) => a - b);
  const twoArrays = serve(readArrays([0, 1024 * 1024]), { map });
  console.log(`${name.padEnd(7)} min ${gbs[0].toFixed(1)}  median ${gbs[100].toFixed(1)}`
    + `  max ${gbs[199].toFixed(1)}  | 2 x 1 MB ${twoArrays.toFixed(1)}`);
}
```

```text
$ node hbm-hash.mjs
plain   min 4.7  median 4.7  max 4.7  | 2 x 1 MB 8.5
hashed  min 5.8  median 11.8  max 13.4  | 2 x 1 MB 8.1
```

섞지 않으면 어디에 놓아도 4.7 GB/s입니다. 16 KB의 배수는 모두 겹치기 때문입니다. 섞으면 중앙값이 11.8 GB/s로 오릅니다. Ramulator 2에 같은 규칙으로 넣어도(배치 15가지, 큐 12개) 중앙값이 28%에서 76%로 올랐습니다.

마지막 칸도 봐야 합니다. 1 MB 떨어진 배열 두 개는 섞어도 8.1 GB/s로 나아지지 않습니다. 지어낸 식에서는 이 거리가 하필 다시 겹칩니다. **주소를 섞으면 나쁜 거리가 사라지는 것이 아니라 다른 곳으로 옮겨 갑니다.** 그래서 GPU에서 특정 크기의 배열만 느리다면 배열의 시작 위치나 크기를 몇 KB 바꿔 다시 재 볼 만합니다. 얼마를 띄울지는 계산으로 알 수 없고 재야 합니다.

## 쓰기가 섞이면 방향도 바꿔야 합니다

지금까지는 읽기만 봤습니다. `c[i] = a[i] + b[i]`처럼 쓰기가 섞이면 손실이 하나 더 생깁니다. 읽기와 쓰기는 같은 데이터 선을 쓰므로 방향을 바꾸는 동안 선이 놉니다. 이 시간을 turnaround라고 합니다.

![읽기와 쓰기를 번갈아 보내면 명령마다 turnaround가 끼고, 네 개씩 묶어 보내면 turnaround가 줄어드는 비교](/images/blog/hbm/diagrams/ch07-batched-rw.svg)

Ramulator 2의 HBM2 2.0 Gbps 설정으로 계산하면 읽기에서 쓰기로 갔다가 돌아오는 데 약 26 ns를 잃습니다. 32 B를 보내는 시간은 2 ns입니다. 64 B를 읽고 64 B를 쓰면 데이터를 보내는 시간은 `4 + 4 = 8 ns`이고, 방향을 바꾸느라 26 ns를 더 씁니다. 한 방향으로 보내는 양에 따라 남는 비율은 이렇습니다.

| 한 방향으로 이어서 보내는 양 | 데이터를 보내는 시간의 비율 |
|---:|---:|
| 64 B | `8 ÷ (8 + 26)` = 24% |
| 256 B | 55% |
| 1 KB | 83% |
| 4 KB | 95% |

이 계산에 쓴 읽기·쓰기 지연과 쓰기 뒤의 대기 시간은 모두 Ramulator 2가 추정이라고 표시한 값입니다. 따로 만들어진 [DRAMsim3의 HBM2 설정](https://github.com/umd-memsys/DRAMsim3/blob/29817593b3389f1337235d63cac515024ab8fd6e/configs/HBM2_8Gb_x128.ini)으로는 24 ns가 나와 표의 값이 2%포인트 안에서 같습니다. row 교체와 refresh는 뺐으므로 실제 값은 이보다 낮습니다.

컨트롤러는 여기서도 순서를 바꿔 같은 방향끼리 묶습니다. 묶을 수 있는 양은 역시 큐의 길이까지입니다. 32 B 요청 64개를 절반씩 묶으면 한 방향에 1 KB이고, 표에서 83%입니다. 더 올리려면 프로그램이 큰 덩어리로 읽고 큰 덩어리로 써야 합니다. PG276도 한 방향으로 오래 보내라고 권합니다.

## refresh는 컨트롤러가 숨겨 줍니다

프로그램이 손댈 수 없는 손실도 있습니다. DRAM은 데이터를 잃지 않으려고 주기적으로 refresh를 합니다. 모든 bank를 한꺼번에 refresh하면(all-bank refresh) 그동안 아무것도 읽지 못합니다. PG276은 이 손실을 [4단 적층 약 7%, 8단 적층 약 9%](https://docs.amd.com/r/en-US/pg276-axi-hbm/Raw-Throughput-Evaluation)로 적습니다. 85°C를 넘어 refresh가 두 배로 잦아지면 손실도 커집니다([Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power)).

![모든 bank를 한꺼번에 refresh하면 네 bank가 함께 멈추고, bank를 하나씩 refresh하면 차례가 된 bank만 쉬고 나머지 세 bank는 끊기지 않고 일하는 비교](/images/blog/hbm/diagrams/ch07-refpb.svg)

bank를 하나씩 refresh하면(per-bank refresh, HBM에서는 single-bank refresh) 나머지 bank는 계속 일합니다. 컨트롤러가 요청이 없는 bank부터 refresh하면 기다리는 요청이 더 줄어듭니다. 그 대신 컨트롤러는 어느 bank를 언제 refresh했는지 기록해야 합니다. [HBM을 소개한 NVIDIA의 2014년 발표](https://www-old.cs.utah.edu/thememoryforum/mike.pdf)에 따르면 bank의 순서는 자유롭지만, 정해진 시간 안에 모든 bank를 refresh할 책임은 컨트롤러에 있습니다. AMD의 IP에서는 Single Bank Refresh와, 대기 중인 요청을 보고 refresh를 끼워 넣는 Lookahead 옵션으로 켭니다.

효과는 요청이 여러 bank에 퍼져 있을 때만 납니다. 모든 요청이 한 bank로 몰리면 그 bank가 refresh하는 동안 할 일이 없습니다. 배열을 흩어 놓는 일이 여기서도 도움이 됩니다.

## 증상으로 고르기

| 증상 | 의심할 것 | 먼저 할 일 |
|---|---|---|
| 배열 하나는 빠른데 함께 읽으면 느리다 | 같은 bank의 다른 row | 배열 사이를 몇 KB 띄워 다시 잰다 |
| 배열 크기가 2의 거듭제곱일 때만 느리다 | 같은 원인 | 크기나 시작 위치를 바꾼다 |
| 배열 두세 개는 괜찮은데 늘리면 급히 느려진다 | 배열이 큐에 비해 많다 | 배열마다 한 번에 읽는 양을 늘린다 |
| 읽기만 하면 빠른데 복사는 느리다 | 두 배열이 같은 bank에 있거나 turnaround | 두 배열을 몇 KB 띄워 다시 잰다. 그대로면 읽기와 쓰기를 1 KB 이상씩 묶는다 |
| 작은 쓰기가 많으면 느리다 | 32 B보다 작은 전송 | 32 B 단위로 모으고 정렬한다 |
| 무엇을 바꿔도 7~9%가 모자란다 | refresh | FPGA라면 Single Bank Refresh를 켠다 |

띄워 봐도 달라지지 않으면 bank가 원인이 아닙니다. 요청을 충분히 많이 보내고 있는지, 메모리가 병목이 맞는지는 [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)의 방법으로 먼저 확인합니다.

## 이 계산을 어디까지 믿을까

**순서를 바꾸지 않는 계산은 실측과 맞습니다.** Shuhai는 주소 규칙 다섯 가지로 대역폭을 쟀습니다. 그래프에서 90점(32 B와 64 B, 간격 128 B~32 KB)을 눈으로 읽어 비교하니 88점이 19% 안에서 맞았습니다. 나머지 두 점은 계산이 1.7~1.8배 높습니다. column을 bank보다 위에 두는 규칙에서 32 B씩 읽은 경우입니다. 256 B씩 읽는 경우까지 넓히면 최대 1.5배까지 벌어집니다. 계산은 모든 점에서 실측보다 높으므로 위쪽 한계로 읽어야 합니다. row를 여닫는 시간과 다른 bank의 row를 여는 간격은 같은 논문의 값에 맞춰 고른 것이라, 완전히 독립된 확인도 아닙니다.

**순서를 바꾸는 부분은 시뮬레이터와는 맞지만 실측과는 맞지 않습니다.** `reorder: true`로 같은 90점을 계산하면 16점이 어긋납니다. 계산이 실측의 최대 두 배까지 높게 나옵니다. 12개짜리 큐는 기본으로 켜져 있는데도 Shuhai의 측정은 순서를 바꾸지 않은 계산에 더 가깝습니다. 그러니 q=12와 q=64 열은 순서 바꾸기가 이상적으로 될 때의 값으로 읽어야 합니다. 실물은 첫 열에 더 가까울 수 있습니다. 그래서 큐에 기대기보다 배열의 위치를 먼저 고칩니다.

**시간 값을 바꿔도 결론은 같습니다.** row를 다시 여는 간격 40~50 ns, 다른 bank의 row를 여는 간격 클록 2~6개, 같은 bank group의 간격 클록 3~4개, row를 열고 닫는 시간 13~18 ns를 조합해 54번 계산했습니다.

| 경우 | 범위 |
|---|---:|
| 배열 2개, 순서대로 | 1.2~1.5 GB/s |
| 배열 8개, 큐 12개 | 1.2~1.5 GB/s |
| 배열 8개, 큐 64개 | 7.5~9.3 GB/s |
| 배열 8개를 2 KB씩 띄움, 큐 12개 | 13.1~13.4 GB/s |

**2 KB, 16 KB, 배열 여덟 개는 U280의 값입니다.** 주소 규칙과 큐가 다르면 숫자도 달라집니다. GPU로 옮길 수 있는 것은 원리와 시험 방법뿐입니다. 이 계산은 pseudo channel 하나만 다루므로 GPU가 배열을 여러 channel에 흩는 효과도 들어 있지 않습니다.

## 더 알아둘 규칙

<details>
<summary>컨트롤러가 보는 HBM의 계층</summary>

| 계층 | HBM2, 8단 적층(PG276) | HBM3 |
|------|------|------|
| channel | 8개, 128-bit | 16개, 64-bit |
| pseudo channel | channel마다 2개, 64-bit | channel마다 2개, 32-bit |
| pseudo channel 하나의 bank | 32개. 4단 적층은 16개 | 최대 64개 |

HBM2의 bank 32개는 16개씩 두 벌이고, 어느 벌인지는 SID(stack ID) bit가 정합니다. HBM3의 최대 64개는 [Synopsys의 HBM3 설명](https://www.synopsys.com/articles/hbm3-ip-dwtb.html)에 나오는 16단 적층의 값입니다. 여기서도 SID가 벌을 고릅니다. Linux 커널은 MI300의 DRAM 주소를 [bank 4 bit와 SID 2 bit](https://github.com/torvalds/linux/blob/v6.12/drivers/ras/amd/atl/umc.c#L227)로 나누므로 `16 × 4 = 64`입니다. 주소에 마련된 자리의 수이므로, 제품마다 64개를 모두 쓴다는 뜻은 아닙니다.

</details>

<details>
<summary>DRAM 명령과 최소 간격</summary>

| 명령 | 하는 일 |
|---|---|
| ACT(activate) | row를 연다 |
| RD / WR | 열린 row에서 읽는다 / 쓴다 |
| PRE(precharge) | row를 닫는다 |
| REF(refresh) | 데이터를 다시 채운다 |

명령 사이에는 지켜야 할 최소 간격이 있습니다. 헷갈리기 쉬운 것이 tCCD_S와 tCCD_L입니다. 연속한 읽기의 간격인데, bank group이 다르면 짧은 tCCD_S, 같으면 긴 tCCD_L을 씁니다. 짧은 쪽이 다른 group입니다. HBM2에서는 2 ns와 4 ns입니다([Fine-Grained DRAM 논문](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems) 표 2). U280의 기본 규칙이 bank group의 bit를 가장 아래에 둔 이유가 이것입니다. 64 B를 읽으면 32 B씩 다른 group으로 갑니다.

</details>

<details>
<summary>row를 열어 둘까, 바로 닫을까</summary>

읽고 난 row를 어떻게 할지도 컨트롤러의 정책입니다. Rixner 논문의 정의는 다음과 같습니다.

| 정책 | 언제 닫나 | 맞는 상황 |
|------|------|------|
| open page | 같은 bank의 다른 row를 기다리는 요청이 있고, 열린 row를 기다리는 요청이 없을 때 | 다음 요청도 같은 row일 때가 많다 |
| closed page | 열린 row를 기다리는 요청이 없어지면 바로 | 다음 요청이 같은 row일 때가 드물다 |

어느 쪽이 늘 좋은 것은 아닙니다. 순서대로 읽는 작업에는 open page가, 여기저기 흩어진 짧은 읽기에는 closed page가 맞습니다. AMD의 IP에서는 Enable Close Page Reorder가 closed page 쪽 옵션입니다. 명령이 끝날 때마다 row를 닫으므로, 이 옵션을 켜면 이 글의 계산과 2 KB 띄우기의 효과는 그대로 성립하지 않습니다.

오래된 요청이 계속 밀리지 않게 하는 장치도 있습니다. Rixner 논문은 일정 시간을 넘긴 요청에 우선권을 주었습니다. AMD의 IP는 나중에 온 요청이 앞지를 수 있는 횟수를 제한하고, 기본값은 128입니다.

</details>

<details>
<summary>작은 쓰기, 정렬, ECC</summary>

HBM2의 전송 단위는 `64-bit × 4회 = 32 B`입니다. 이보다 작거나 어긋나면 나머지를 버립니다([PG276 AXI Considerations](https://docs.amd.com/r/en-US/pg276-axi-hbm/AXI-Considerations)).

| 경우 | 결과 |
|------|------|
| 8 B 쓰기 | 32 B 쓰기와 같은 시간이 걸려 공칭의 25% |
| 32 B 경계에 어긋난 읽기 | 두 번 읽어 50% 이하 |
| ECC를 켜고 어긋난 쓰기 | 읽고, 고치고, 다시 쓴다(read-modify-write) |

이 IP의 ECC는 선택 기능입니다. 1 bit 오류를 고치고 2 bit 오류를 찾아내며, 틈틈이 메모리를 읽어 고칠 수 있는 오류를 미리 고칩니다. HBM3가 DRAM 안에 넣은 on-die ECC와는 별개입니다([Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)).

</details>

<details>
<summary>FPGA의 HBM 컨트롤러 IP</summary>

이 IP를 쓰는 AMD FPGA(U280, U55C 등)에서 사용자 회로는 stack마다 256-bit AXI3 포트 16개로 HBM에 접근합니다. stack 두 개면 포트가 32개입니다. 메모리 주소를 주고받는 방식이고 AXI-Stream이 아니므로, stream이 필요하면 변환 회로를 직접 붙여야 합니다. 포트 사이의 스위치 덕분에 어느 포트에서든 전체 주소에 접근합니다.

[U55C](https://docs.amd.com/r/en-US/ds978-u55c/Product-Details)의 공칭 대역폭은 460 GB/s입니다. pseudo channel 32개로 나누면 평균 14.375 GB/s입니다. 배열 하나를 포트 하나로 읽으면 이 값이 천장입니다.

임의의 위치를 짧게 읽는 회로라면 [RAMA IP](https://docs.amd.com/r/en-US/pg310-rama)도 살펴볼 만합니다. 요청 앞에 붙어 크기와 순서를 조정하고, ID를 하나만 쓰는 회로의 요청에 다른 ID를 붙여 막힘을 풀어 줍니다.

</details>

## 자주 하는 실수

- **순서대로 읽으니 메모리에도 순서대로 간다고 생각합니다.** 배열이 둘 이상이면 메모리는 섞인 순서를 봅니다.
- **배열을 큰 2의 거듭제곱 경계에 맞추면 언제나 빠르다고 생각합니다.** 여러 배열이 같은 경계에 놓이면 같은 bank에 몰립니다. 32 B 정렬은 지키고, 시작 위치는 서로 어긋나게 둡니다.
- **컨트롤러가 알아서 해 준다고 믿습니다.** 큐에 함께 들어온 요청만 바꿀 수 있습니다. 한 바퀴의 요청 수가 큐보다 많으면 도움이 없습니다.
- **다른 장치의 2 KB를 그대로 씁니다.** 주소 규칙이 다르면 띄울 거리도 다릅니다.

## 정리

- U280의 기본 주소 규칙에서는 시작 위치가 16 KB의 배수만큼 떨어진 배열이 같은 bank에서 부딪힙니다.
- 순서를 바꾸지 않으면 배열 두 개로도 13.4 GB/s가 1.3 GB/s가 됩니다. 계산으로는 32 B 요청 12개짜리 큐가 배열 두 개를 8.5 GB/s까지 되살리지만 여덟 개에는 거의 도움이 되지 않습니다. 실물의 큐가 이만큼 하는지는 확인하지 못했습니다.
- 같은 U280에서 시작 위치를 2 KB씩 띄우면 여덟 개도 13 GB/s 이상입니다. 못 띄우면 배열마다 한 번에 1 KB 이상 읽습니다.
- 읽기와 쓰기가 섞이면 한 방향으로 1 KB 이상 묶어야 80%를 넘깁니다.
- 주소를 섞는 컨트롤러에서도 겹치는 거리는 남습니다. 시작 위치를 바꿔 재 보는 것이 확인 방법입니다.

## 다음 편

[Ch 8: NPU·GPU에서의 활용](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)에서는 LLM의 weight와 KV cache가 HBM을 어떻게 채우는지 봅니다.

## 참고 자료

- [Shuhai: Benchmarking High Bandwidth Memory on FPGAs](https://arxiv.org/abs/2005.04324) — U280의 주소 규칙(표 II)과 실측(그림 6)
- [Ramulator 2](https://github.com/CMU-SAFARI/ramulator2/tree/7bead6cb7c4b03e095c6d4769ae3181a8e0bf6da) — 비교에 쓴 버전. 설정은 HBM2_2Gb, HBM2_2000Mbps, FR-FCFS, open page, all-bank refresh
- [DRAMsim3](https://github.com/umd-memsys/DRAMsim3) — turnaround를 비교한 설정
- [AMD PG276: AXI High Bandwidth Memory Controller](https://docs.amd.com/r/en-US/pg276-axi-hbm/HBM-Performance-Concepts) — 큐, 주소 규칙, refresh 옵션
- [Rixner 등, Memory Access Scheduling](http://cva.stanford.edu/publications/2000/mas.pdf), ISCA 2000
- [Linux v6.12 `drivers/ras/amd/atl/umc.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/ras/amd/atl/umc.c) — MI300의 bank 번호 계산

## 관련 항목

- [Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — 배열 하나를 간격을 두고 읽을 때
- [Ch 6: HBM의 열과 냉각](/blog/embedded/hardware/hbm/chapter06-thermal-power) — 온도와 refresh
- [Ch 8: NPU·GPU 활용](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage) — 큰 덩어리로 읽는 작업의 예인 weight와 KV cache
- [메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) — 배치를 바꾼 뒤 대역폭을 다시 재는 방법
