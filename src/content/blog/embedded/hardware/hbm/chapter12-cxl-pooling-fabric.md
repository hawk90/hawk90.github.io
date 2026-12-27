---
title: "메모리 풀링과 데이터센터 토폴로지 — 용량을 서버 밖에서 빌리는 일"
slug: "embedded/hardware/hbm/chapter12-cxl-pooling-fabric"
date: 2026-06-15T09:04:00
description: "서버마다 메모리를 따로 사는 대신 CXL 풀에 모으면 얼마나 덜 사도 되는지, 서버의 사용량 기록으로 계산합니다. 로컬 메모리를 얼마나 남길지, 풀이 커질 때 늘어나는 지연과 할당 단위까지 넣어 도입할지 정합니다."
series: "HBM·GDDR 심화"
seriesOrder: 12
tags: [cxl, memory-pooling, datacenter]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **풀은 서버들이 바쁜 시각이 서로 다를 때만 메모리를 아껴 줍니다.** 아끼는 양은 각 서버의 최대 사용량을 더한 값과, 같은 시각에 함께 쓴 양의 차이에서 나옵니다. 그 대신 풀에 둔 데이터는 더 느리게 읽힙니다. 그래서 자주 쓰는 데이터가 들어갈 만큼은 서버에 남기고 나머지만 풀에 둡니다.

## 어떤 문제를 푸는가

서버 네 대를 운영한다고 합시다. 웹 서버는 아침에 메모리를 64 GB까지 쓰고, 데이터베이스는 낮에, 배치 작업은 저녁에 64 GB까지 씁니다. 캐시 서버는 32 GB면 됩니다. 메모리가 모자라지 않으려면 서버마다 최대치만큼 사야 하므로 모두 224 GB가 필요합니다. 그런데 어느 시각에 재도 실제로 쓰는 양은 120 GB입니다. 104 GB는 늘 어딘가에서 놀고 있고, 옆 서버가 모자라도 빌려줄 수 없습니다.

[Ch 11](/blog/embedded/hardware/hbm/chapter11-cxl-device-types)까지는 카드를 서버 한 대에 꽂았습니다. 메모리 풀링(memory pooling)은 CXL 메모리를 여러 서버에 연결해 두고 필요한 서버에 나눠 주는 방법입니다. 이 글은 위의 네 서버로 풀을 만들면 메모리를 얼마나 덜 사도 되는지, 무엇을 대가로 치르는지 계산합니다.

풀이 늘려 주는 것은 CPU가 쓰는 메모리입니다. GPU의 HBM이 모자란 문제는 풀로 바로 풀리지 않습니다([Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)). 대역폭이 모자란 문제도 마찬가지입니다. 풀의 용량을 두 배로 늘려도 서버와 풀을 잇는 링크의 대역폭은 그대로입니다.

이 시리즈에서 본 메모리가 각각 무엇에 막히는지 모으면 풀의 자리가 보입니다.

| 메모리 | 용량을 막는 것 | 늘리려면 |
|---|---|---|
| GPU의 HBM | 패키지에 올린 스택 수와 스택 용량 | 다른 제품으로 바꾸거나 모델을 나눔 |
| 서버의 DIMM | CPU의 채널과 슬롯 수 | DIMM을 더하거나 서버를 바꿈 |
| 서버에 꽂은 CXL 카드 | 그 서버의 슬롯 수와 카드 용량 | 그 서버에 카드를 더함 |
| CXL 풀 | 풀 전체의 용량과 연결할 포트 수 | 풀에 장치를 더함 |

## 용량을 나눠 주는 것이지 데이터를 나눠 쓰는 것이 아닙니다

풀은 메모리를 조각으로 나누고, 조각마다 주인을 한 서버만 둡니다. 웹 서버가 쓰던 조각을 돌려주면 그다음에 데이터베이스가 받아 갑니다. 두 서버가 같은 데이터를 동시에 읽는 것은 공유(sharing)라는 다른 기능입니다. 공유에서는 한 서버가 값을 고쳤을 때 다른 서버의 캐시에 남은 옛 값을 처리하는 문제가 따라옵니다. 이 글은 공유가 아니라 풀링만 다룹니다. CXL로 공유하면 캐시가 저절로 맞는다는 오해와, 틀린 코드가 시험을 우연히 통과하는 이유는 [CXL 4.0 Internals Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam#자주-하는-실수)에 있습니다.

CXL 1.1은 카드를 서버 한 대에 직접 꽂는 구성이고, 스위치를 거친 풀은 CXL 2.0에서 들어왔습니다. CXL 3.0에서는 스위치를 여러 단으로 잇고 여러 서버가 같은 데이터를 공유하는 구성이 더해집니다. 풀을 연결하는 방법은 크게 둘입니다. [CXL 해설 논문](https://arxiv.org/abs/2306.11227) 4.1절과, Microsoft Azure의 메모리 풀을 설계한 [Pond 논문](https://arxiv.org/abs/2203.00241) 4.1절을 정리하면 이렇습니다.

| 방법 | 연결 | 나누는 단위 |
|---|---|---|
| 스위치 뒤에 카드를 둠 | 서버와 카드 사이에 CXL 스위치 | 카드 한 장, 또는 카드를 최대 16개로 나눈 논리 장치(Logical Device) |
| 포트가 여럿인 메모리 장치 | 서버마다 장치의 포트에 직접 연결 | 장치가 정함. Pond의 설계는 1 GB 조각 |

카드를 나누지 않으면 한 서버가 카드 한 장을 통째로 받습니다. 나누는 단위가 왜 중요한지는 아래 계산에서 드러납니다.

## 네 서버로 계산하면

서버에 메모리를 하나도 두지 않고 120 GB를 모두 풀에 두면 가장 많이 아낍니다. 하지만 모든 데이터가 느린 쪽에 놓입니다. 그래서 서버에 얼마를 남길지를 바꿔 가며 계산합니다.

![09시의 네 서버. 각자 사면 64, 64, 64, 32 GB로 224 GB를 사고 일부만 쓴다. 서버마다 16 GB만 사고 넘치는 web 48 GB와 batch 16 GB를 풀에 두면 풀 64 GB를 더해 128 GB로 끝난다](/images/blog/hardware/hbm/diagrams/ch12-own-or-pool.svg)

막대의 높이는 산 용량이고, 색칠한 부분이 09시에 쓰는 양입니다. 다른 시각에는 풀을 쓰는 서버가 바뀝니다. 낮에는 데이터베이스와 캐시 서버가, 저녁에는 배치와 웹 서버가 풀을 씁니다.

시각마다 서버별 사용량을 GB로 적은 파일을 준비합니다.

```text title="demand.csv"
time,web,db,batch,cache
09:00,64,16,32,8
12:00,16,64,8,32
18:00,32,8,64,16
```

아래 스크립트는 서버에 남길 용량(`local`)을 바꿔 가며 풀의 크기를 구합니다. 볼 곳은 `over`와 `pool`입니다. 서버마다 로컬 용량을 넘친 양을 할당 단위로 올림하고, 시각별로 더해 가장 큰 값을 풀의 크기로 잡습니다.

```js title="pool-size.mjs"
// node pool-size.mjs demand.csv 1      (GB in use, one row per time, one column per server)
import { readFileSync } from 'node:fs';

const [file, slice = '1'] = process.argv.slice(2);
const step = Number(slice);                          // pool memory is handed out in this unit
const [head, ...lines] = readFileSync(file, 'utf8').trim().split('\n');
const width = head.split(',').length;
const rows = lines.map((line) => line.split(',').slice(1)
  .map((x) => (x.trim() ? Number(x) : NaN)));          // an empty cell is missing, not 0
if (!(step > 0) || !rows.length ||
    rows.some((r) => r.length !== width - 1 || r.some((x) => !(x >= 0)))) {
  throw new Error('need a positive slice and one number per server in every row');
}

const sum = (list) => list.reduce((a, b) => a + b, 0);
const peak = rows[0].map((_, s) => Math.max(...rows.map((r) => r[s])));
const alone = sum(peak);
console.log(`each server buys its own peak: ${alone} GB`);
console.log(`most in use at one time:       ${Math.max(...rows.map(sum))} GB`);

console.log('\nlocal/server   pool   total   saved   worst share in pool');
for (const local of [0, 8, 16, 32, 48, 64]) {
  const dimm = peak.map((p) => Math.min(p, local));  // never buy more than the peak
  const over = (r) => r.map((used, s) => Math.ceil(Math.max(0, used - dimm[s]) / step) * step);
  const pool = Math.max(...rows.map((r) => sum(over(r))));
  const total = sum(dimm) + pool;
  const far = Math.max(...peak.map((p, s) => (p - dimm[s]) / p));
  console.log([`${local} GB`.padStart(12), `${pool}`.padStart(7), `${total}`.padStart(8),
    `${Math.round(100 * (1 - total / alone))}%`.padStart(8), `${Math.round(100 * far)}%`.padStart(10)].join(''));
}
```

할당 단위를 1 GB로 두고 실행한 결과입니다.

```text
$ node pool-size.mjs demand.csv 1
each server buys its own peak: 224 GB
most in use at one time:       120 GB

local/server   pool   total   saved   worst share in pool
        0 GB    120     120     46%      100%
        8 GB     88     120     46%       88%
       16 GB     64     128     43%       75%
       32 GB     32     160     29%       50%
       48 GB     16     192     14%       25%
       64 GB      0     224      0%        0%
```

`total`은 서버에 산 용량과 풀을 더한 값이고, `saved`는 224 GB보다 얼마나 덜 사는지입니다. 마지막 열은 풀에 가장 많이 기대는 서버가 최대 사용량의 몇 %를 풀에 두는지 보여 줍니다.

맨 위 두 줄은 아끼는 양이 같습니다. 네 서버 모두 어느 시각에나 8 GB는 쓰고 있어서, 그만큼은 풀에 두어도 다른 서버가 빌려 갈 수 없기 때문입니다. **늘 쓰는 양은 서버에 두어도 손해가 없습니다.** 로컬 메모리는 여기서부터 늘려 봅니다.

서버마다 16 GB만 남기면 43%를 덜 사지만, 가장 바쁜 서버는 데이터의 75%를 풀에 둡니다. 32 GB를 남기면 절반만 풀에 가고 29%를 덜 삽니다. 아끼는 양과 느려지는 양을 맞바꾸는 것이므로, 이 표만으로는 답이 나오지 않습니다. 풀에 간 데이터를 얼마나 자주 읽는지를 더 알아야 합니다. [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에서 본 것처럼 용량의 비율과 읽기의 비율은 다릅니다.

### 카드 단위로만 나눌 수 있다면

같은 기록에 할당 단위만 32 GB로 바꿉니다. 카드를 32 GB씩만 떼어 줄 수 있는 경우입니다.

```text
$ node pool-size.mjs demand.csv 32
each server buys its own peak: 224 GB
most in use at one time:       120 GB

local/server   pool   total   saved   worst share in pool
        0 GB    160     160     29%      100%
        8 GB    128     160     29%       88%
       16 GB     96     160     29%       75%
       32 GB     32     160     29%       50%
       48 GB     32     208      7%       25%
       64 GB      0     224      0%        0%
```

16 GB를 남기는 줄이 43%에서 29%로 떨어졌습니다. 16 GB가 모자란 서버도 32 GB를 받아 가기 때문입니다. 이때는 서버에 32 GB를 남기는 쪽이 낫습니다. 똑같이 29%를 아끼면서 풀에 두는 데이터는 더 적습니다. **할당 단위가 크면 로컬 용량을 다시 계산합니다.** 로컬을 넘친 양이 할당 단위를 꽉 채우는 지점이 가장 유리합니다. 여기서는 64 GB 서버가 32 GB를 남기고 32 GB 조각 하나를 채우는 경우입니다.

### 바쁜 시각이 겹친다면

네 서버가 모두 09시에 가장 바쁘다면 결과가 달라집니다. `demand.csv`를 `09:00,64,64,64,32` 한 줄로 바꿔 실행하면 어느 줄에서도 `saved`가 0%입니다. 같은 시각에 224 GB를 쓰므로 224 GB를 사야 합니다. 같은 서비스를 똑같이 나눠 맡은 서버들이 이런 모양이 되기 쉽습니다. 풀을 검토한다면 바쁜 시각이 다른 서버끼리 묶습니다.

## 데이터센터의 사용 기록으로 계산하면

위의 43%를 그대로 기대하면 안 됩니다. 바쁜 시각이 깔끔하게 엇갈리도록 만든 예이기 때문입니다. 큰 규모의 기록으로 계산한 자료가 앞의 Pond 논문(ASPLOS 2023)입니다. 풀을 실제로 운영한 결과가 아니라, 클러스터 100곳의 사용 기록으로 풀이 있었다면 어땠을지 시뮬레이션한 값입니다.

| 조건 | 덜 사도 되는 DRAM |
|---|---:|
| CPU 소켓 16개가 풀 하나를 씀. 접근 지연이 로컬의 1.82배 | 9% |
| 같음. 접근 지연이 로컬의 2.22배 | 7% |
| VM(가상 머신)마다 무조건 15%를 풀에 둠 | 3% |

앞의 두 줄은 VM마다 풀에 둘 양을 예측하고, 성능이 5% 넘게 떨어지는 VM을 2% 안으로 묶은 결과입니다. 뒤에 나올 설계 추정에서 소켓 16개 풀의 지연은 로컬의 2.12배(180 ÷ 85)로 두 조건 사이에 있으므로, 9%를 기대하지 말고 7~9%로 읽습니다. 셋째 줄은 예측 없이 같은 비율을 적용한 결과입니다. 풀을 연결하는 것보다 무엇을 풀에 둘지 고르는 쪽이 절감량을 더 크게 갈랐습니다.

7%는 서버 값이 아니라 DRAM의 양입니다. 논문은 이것을 서버 비용의 3.5%로 환산합니다. DRAM이 서버 값의 절반이라고 볼 때의 값입니다.

### 풀에 두면 느려지는 프로그램

같은 논문은 지연이 긴 메모리를 흉내 내어 프로그램 158개를 돌렸습니다. 메모리를 전부 느린 쪽에 두었을 때의 결과입니다.

| 느린 쪽의 지연 | 5% 안으로만 느려진 프로그램 | 25% 넘게 느려진 프로그램 |
|---|---:|---:|
| 142 ns(로컬 78 ns) | 43% | 21% |
| 255 ns(로컬 115 ns) | 37% | 37%를 넘음 |

열에 넷은 풀에 다 두어도 거의 티가 나지 않았고, 열에 둘에서 넷은 크게 느려졌습니다. 같은 종류의 프로그램끼리도 결과가 갈렸으므로 이름만 보고 고를 수 없습니다. 직접 재야 합니다. LLM의 KV cache를 CXL 메모리에 둘 만한지 계산한 예는 [CXL.mem과 LLM inference KV cache](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache)에 있습니다.

VM에는 더 쉬운 후보도 있었습니다. Azure의 VM 절반가량은 빌린 메모리의 절반도 건드리지 않았습니다. 한 번도 쓰지 않는 메모리는 느린 곳에 있어도 손해가 없습니다. Pond는 이 몫을 CPU 없는 NUMA 노드로 VM에 보여 주고, 운영체제가 로컬 메모리부터 쓰게 합니다.

## 풀이 커질수록 멀어집니다

서버를 많이 묶을수록 바쁜 시각이 엇갈릴 기회는 늘어납니다. 대신 연결할 포트가 모자라 스위치가 들어가고, 스위치를 지날 때마다 시간이 더 걸립니다. Pond 논문은 설계 단계에서 풀 크기에 따른 지연을 이렇게 추정했습니다. 로컬 DRAM은 85 ns로 잡았습니다.

| 풀을 쓰는 CPU 소켓 | 연결 | 추정 지연 |
|---:|---|---:|
| 8개 | 포트가 여럿인 장치에 직접 | 155 ns |
| 16개 | 같음. 신호를 되살리는 리타이머(retimer) 추가 | 180 ns |
| 32~64개 | 스위치 추가 | 270 ns 초과 |

반면 절감량은 풀이 커질수록 천천히 늘어납니다. VM 메모리의 절반을 풀에 두는 조건에서 소켓 32개는 12%, 64개는 13%였습니다. 두 배로 키워 1%포인트를 더 얻은 셈입니다. 그래서 논문은 소켓 8~16개의 작은 풀을 권합니다.

실제 장치로 잰 값도 방향이 같습니다. 포트가 둘인 풀 장치는 267 ns, 스위치를 거친 경로는 490~600 ns였습니다. 다만 스위치를 거치고도 220.5 ns를 보고한 논문이 있어 장치마다 차이가 큽니다. 조건과 출처는 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency#공개된-측정값을-한자리에-놓기)에 모아 두었습니다. 카탈로그 값 하나로 정하지 말고 살 장치로 직접 잽니다.

## 빌린 메모리를 돌려받으려면

메모리를 주는 일은 쉽고 돌려받는 일은 어렵습니다. 서버가 조각을 돌려주려면 그 안의 페이지가 모두 비어 있어야 합니다. 1 GB 조각에 커널이 쓰는 페이지 하나만 남아도 돌려줄 수 없습니다.

Pond의 측정에서 조각을 붙이는 데는 GB당 마이크로초 단위가, 떼어 내는 데는 GB당 10~100 ms가 걸렸습니다. 그래서 필요할 때 급히 회수하지 않고, VM이 끝나면 미리 떼어 여유분을 만들어 둡니다. 또 풀의 메모리는 VM에만 주고 드라이버나 관리 프로그램은 쓰지 못하게 막습니다. 작은 할당이 섞여 조각이 묶이는 일을 피하기 위해서입니다.

앞의 계산은 돌려받는 시간이 0이라고 가정했습니다. 사용량이 몇 초 만에 오르내리는 서버라면 풀을 계산보다 크게 잡아야 합니다.

고장의 범위도 달라집니다. DIMM이 고장 나면 그 서버 한 대의 문제로 끝나지만, 풀 장치가 고장 나면 그 장치에 메모리를 둔 여러 서버의 VM이 함께 영향을 받습니다.

Linux의 지원도 아직 완성되지 않았습니다. v7.3의 [기능 성숙도 문서](https://github.com/torvalds/linux/blob/v7.3/Documentation/driver-api/cxl/maturity-map.rst)에서 논리 장치를 붙이고 떼는 기능은 3점 만점에 1점, 용량을 실행 중에 늘리고 줄이는 DCD(Dynamic Capacity Device)와 서버 사이의 공유는 0점입니다. 0점은 아직 없는 기능이라는 뜻입니다. 도입한다면 제조사가 어떤 커널과 관리 소프트웨어로 시험했는지 묻습니다.

## 내 서버에 적용하기

1. **같은 시각의 사용량을 모읍니다.** 서버마다 아래 명령을 1분마다 실행하고, 시각을 맞춰 `demand.csv` 형식으로 합칩니다.

   ```bash
   # GB in use now: total minus what the kernel could still give out
   awk '/MemTotal/ {t=$2} /MemAvailable/ {a=$2} END {printf "%.1f\n", (t-a)/1048576}' /proc/meminfo
   ```

   하루가 아니라 월말 작업처럼 드문 최대치가 들어가도록 기간을 잡습니다. 빠진 시각을 0으로 채우면 사용량이 적게 나오므로, 한 서버라도 값이 없으면 그 시각을 뺍니다. `MemAvailable`은 커널의 추정값입니다.

2. **`saved`를 봅니다.** 늘 쓰는 양에서 시작해 로컬을 늘려 가며 몇 %가 남는지 확인합니다. 바쁜 시각이 겹쳐 0%에 가까우면 여기서 끝냅니다.

3. **느려져도 되는지 잽니다.** CPU 소켓이 둘인 서버가 있다면 먼저 `lscpu`의 `NUMA node0 CPU(s)`와 `Socket(s)` 줄로 노드 1이 다른 소켓인지 확인합니다. 소켓 하나를 노드 여러 개로 나누는 설정이면 노드 1도 같은 소켓일 수 있습니다. 노드 1이 다른 소켓이면 `numactl --cpunodebind=0 --membind=1`로 프로그램을 실행해 봅니다. 옆 소켓의 메모리를 쓰게 되므로 카드를 사기 전에 느린 메모리의 영향을 어림할 수 있습니다. Pond 논문도 이 방법으로 지연을 흉내 냈습니다. 실제 풀이 원격 소켓보다 느리면 손해는 더 큽니다.

4. **값을 비교합니다.** 서버에서 덜 사는 DIMM의 값이 풀을 만드는 데 드는 값보다 커야 합니다. 네 서버의 예에서 16 GB씩 남기면 DIMM은 224 GB에서 64 GB로 160 GB 줄고, 그 대신 64 GB가 든 풀 장치를 삽니다. DIMM 160 GB의 값이 메모리를 포함한 풀 장치, 스위치, 케이블, 관리 소프트웨어의 값보다 작다면 메모리를 따로 사는 편이 쌉니다.

| 결과 | 결정 |
|---|---|
| 바쁜 시각이 겹침 | 풀을 만들지 않음 |
| 한 서버만 늘 모자람 | 그 서버에 DIMM이나 [CXL 카드](/blog/embedded/hardware/hbm/chapter09-cxl-mem)를 더함 |
| 바쁜 시각이 엇갈리고, 원격 메모리로 돌려도 거의 느려지지 않음 | 작은 풀부터 시험 |
| 바쁜 시각이 엇갈리지만 많이 느려짐 | 자주 읽는 데이터가 들어갈 만큼 로컬을 늘려 다시 계산 |

마지막 줄에서 자주 읽는 데이터를 로컬에 모으는 일은 운영체제에 맡길 수도 있습니다. Meta의 [TPP(Transparent Page Placement) 논문](https://arxiv.org/abs/2206.02878)은 프로그램을 고치지 않고 커널이 페이지를 옮기는 방식으로 당시의 기본 Linux보다 최대 18%, 다른 두 자동 배치 방식(NUMA Balancing, AutoTiering)보다 5~17% 나은 성능을 얻었습니다. 논문의 서버와 프로그램에서 나온 값이므로 3번처럼 직접 잽니다.

## 정리

- 풀이 아끼는 양은 `서버별 최대치의 합`과 `동시에 쓴 최대치`의 차이를 넘지 못합니다.
- 늘 쓰는 양까지는 로컬에 두어도 아끼는 양이 줄지 않습니다. 그보다 많이 남기면 덜 느려지는 대신 덜 아낍니다. 할당 단위가 크면 아끼는 양이 줄어듭니다.
- Azure의 기록으로 계산한 절감은 소켓 16개 풀에서 DRAM의 7~9%였습니다.
- 풀을 키우면 지연은 계단처럼 늘고 절감은 천천히 늘어납니다. 소켓 8~16개가 논문의 권고입니다.
- 풀은 CPU 메모리의 용량 문제를 풉니다. 대역폭과 GPU의 HBM 용량은 따로 풀어야 합니다.

## 다음 편

HBM·GDDR 심화 시리즈는 여기서 끝납니다. [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)은 같은 DRAM 셀에서 왜 HBM과 GDDR이 갈라졌는지 물었습니다. 그 뒤로 [스택의 구조](/blog/embedded/hardware/hbm/chapter02-hbm-stack)와 [세대별 대역폭](/blog/embedded/hardware/hbm/chapter03-hbm-generations)을 보고, [공칭 대역폭이 다 나오지 않는 이유](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)와 [열](/blog/embedded/hardware/hbm/chapter06-thermal-power), [컨트롤러](/blog/embedded/hardware/hbm/chapter07-memory-controller)를 살폈습니다.

[Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)부터는 용량이 문제가 됐습니다. 메모리를 고를 때는 대역폭이 모자란지 용량이 모자란지를 먼저 가립니다. 둘은 서로를 대신하지 못합니다.

CXL의 프로토콜과 구현이 궁금하면 [CXL 4.0 Internals](/blog/embedded/hardware/cxl/chapter01-cxl-position)로, 장치를 직접 재 보려면 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)으로 이어 가면 됩니다. 보안은 [Embedded Security의 PCIe·CXL 장](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)이, 부팅 때 PCIe 장치를 찾는 과정은 [Bootloader Internals Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)가 다룹니다.

## 관련 항목

- [Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — 넘친 데이터가 어느 메모리로 가는지 페이지 단위로 세는 실험
- [Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 스위치를 지나는 왕복 경로
- [Ch 11: CXL Type 1·2·3 디바이스 분류](/blog/embedded/hardware/hbm/chapter11-cxl-device-types) — 카드의 메모리가 서버의 RAM이 되는 조건
- [CXL 4.0 Internals Ch 4: Pooling·GFAM·Fabric](/blog/embedded/hardware/cxl/chapter04-pooling-gfam) — 나누어 쓰기와 함께 쓰기의 차이
- [CXL 4.0 Internals Ch 13: Switching·Fabric Manager](/blog/embedded/hardware/cxl/chapter13-switching-fabric) — 조각을 서버에 배정하는 관리 계층
