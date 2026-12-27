---
title: "Ch 4: Pooling·GFAM·Fabric — Multi-host 메모리 공유"
slug: "embedded/hardware/cxl/chapter04-pooling-gfam"
date: 2026-05-16T09:04:00
description: "두 서버가 CXL 메모리 하나를 나누어 쓸 때와 함께 쓸 때의 차이를 설명합니다. 캐시에 남은 예전 값을 읽는 문제를 작은 모델로 재현하고, 누가 언제 캐시를 비워야 하는지와 하드웨어에 맡길 조건을 정리합니다."
series: "CXL 4.0 Internals"
seriesOrder: 4
tags: [cxl, memory-pooling, gfam, fabric, fabric-manager]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL 메모리를 나누어 쓰면(pool) 구역마다 주인이 하나라 평소처럼 읽고 쓰면 됩니다. 함께 쓰면(share) 다른 서버의 캐시에 남은 예전 값을 누군가 치워야 합니다.** 장치가 이 일을 하지 않는다면 쓰는 쪽은 쓴 뒤에, 읽는 쪽은 읽기 전에 캐시를 비웁니다. 한쪽만 하면 틀린 값을 읽을 수 있습니다.

## 어떤 문제를 푸는가

서버 A와 B가 CXL 메모리 장치 하나에 연결돼 있습니다. A가 계산 결과를 메모리에 쓰고, 다 썼다는 표시로 `flag`를 1로 바꿉니다. B는 `flag`가 1이 되기를 기다렸다가 결과를 읽습니다. 한 서버의 두 스레드 사이에서 늘 하는 방식입니다. 그런데 서버가 둘이면 B는 영원히 0만 볼 수도 있고, 1을 본 뒤에 예전 결과를 읽을 수도 있습니다.

네트워크로 보내던 데이터를 load와 store로 주고받으려고 CXL을 찾는 사람이 가장 먼저 부딪히는 문제입니다. 이 글은 이 A와 B를 끝까지 따라가며 다음에 답합니다. **나누어 쓰기와 함께 쓰기는 무엇이 다른가**, **함께 쓸 때 예전 값은 누가 막는가**, **내 장치에서는 어느 쪽을 골라야 하는가**입니다.

## 나누어 쓰기와 함께 쓰기

여러 host(메모리를 쓰는 쪽, 여기서는 서버)가 연결할 수 있는 CXL 메모리를 FAM(Fabric-Attached Memory)이라고 합니다. CXL Consortium의 [2023년 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)(27쪽)은 이를 쓰는 방식에 따라 둘로 나눕니다. 구역마다 host 하나에 전용으로 주면 pooled FAM, 여러 host가 한 구역에 동시에 접근하면 shared FAM입니다.

![왼쪽은 host A와 B가 CXL 장치의 서로 다른 전용 구역에 연결된 나누어 쓰기. 오른쪽은 두 host가 같은 구역에 연결된 함께 쓰기로, A의 캐시는 flag가 1인데 B의 캐시와 장치에는 0이 남아 있음](/images/blog/cxl/diagrams/ch04-pool-vs-share.svg)

왼쪽은 공유 오피스에서 회사마다 다른 방을 쓰는 것과 같습니다. A의 구역을 캐시에 담는 서버는 A뿐이므로 소프트웨어는 평소처럼 쓰면 됩니다. 목적은 비용입니다. 서버마다 최대 사용량에 맞춰 DRAM을 꽂는 대신, 남는 용량을 필요한 서버로 옮깁니다. CXL 2.0부터 가능합니다.

오른쪽은 한 방을 여러 회사가 쓰는 것입니다. 목적은 데이터 전달입니다. 문제는 CPU가 메모리에 직접 쓰지 않는다는 데 있습니다. A가 쓴 1은 A의 캐시에 머물고, B는 자기 캐시에 있는 0을 다시 읽습니다. 한 서버 안의 코어끼리는 하드웨어가 이 차이를 없애 줍니다. 서버가 다르면 그 하드웨어가 서로 연결돼 있지 않습니다.

## 어디서 틀리는지 작은 모델로 보기

두 서버의 캐시를 흉내 낸 Python 모델입니다. 실제 CXL 장치가 아니라 규칙을 보여 주는 계산입니다. `store`는 자기 캐시에만 쓰고, `flush`는 바뀐 내용을 장치에 돌려보낸 뒤 캐시에서 지웁니다. B가 예전에 한 번 읽어서 0을 캐시에 갖고 있는 상태로 시작합니다.

```python title="two_hosts.py"
LINE = 64
shared = {}                       # the CXL device: line number -> 64 bytes

class Host:
    def __init__(self):
        self.cache = {}           # line number -> (bytes, dirty)

    def _line(self, addr):
        n = addr // LINE
        if n not in self.cache:   # miss: fetch the whole line
            self.cache[n] = (bytearray(shared.get(n, bytes(LINE))), False)
        return n

    def load(self, addr):
        return self.cache[self._line(addr)][0][addr % LINE]

    def store(self, addr, value): # stays in this host's cache
        n = self._line(addr)
        self.cache[n][0][addr % LINE] = value
        self.cache[n] = (self.cache[n][0], True)

    def flush(self, addr):        # write back if dirty, then drop the line
        data, dirty = self.cache.pop(addr // LINE, (None, False))
        if dirty:
            shared[addr // LINE] = bytes(data)

DATA, FLAG = 0, 64                # two different lines

def start():
    shared.clear()
    a, b = Host(), Host()
    b.load(DATA), b.load(FLAG)    # B has looked before, so it holds old copies
    return a, b

a, b = start()
a.store(DATA, 42); a.store(FLAG, 1)
print("1 no flush           flag", b.load(FLAG), "data", b.load(DATA))

a, b = start()
a.store(DATA, 42); a.flush(DATA)
a.store(FLAG, 1);  a.flush(FLAG)
print("2 writer flushes     flag", b.load(FLAG), "data", b.load(DATA))

b.flush(FLAG); flag = b.load(FLAG)
print("3 reader drops flag  flag", flag, "data", b.load(DATA))

b.flush(DATA)
print("4 reader drops both  flag", flag, "data", b.load(DATA))

a, b = start()
a.store(0, 10); b.store(8, 20)    # different bytes, same line
a.flush(0); b.flush(0)
print("5 same line          a's", a.load(0), " b's", a.load(8))
```

실행하면 다음과 같이 나옵니다. `flag`는 1, `data`는 42가 나와야 맞습니다.

```text
1 no flush           flag 0 data 0
2 writer flushes     flag 0 data 0
3 reader drops flag  flag 1 data 0
4 reader drops both  flag 1 data 42
5 same line          a's 0  b's 20
```

- **1번**: 아무도 비우지 않으면 B는 0만 봅니다. 기다려도 바뀌지 않습니다.
- **2번**: A가 제대로 내보냈는데도 B는 여전히 0을 봅니다. 장치에는 42가 있지만 B가 장치까지 가지 않기 때문입니다. 쓰는 쪽만 고쳐서는 소용이 없습니다.
- **3번**: 가장 위험합니다. B가 `flag`만 새로 읽어 1을 봤고, 그래서 결과가 준비됐다고 믿고 예전 `data`를 읽습니다. 오류도 나지 않습니다.
- **4번**: B가 `flag`와 `data`를 모두 비우고 읽어야 맞습니다.
- **5번**: 서로 다른 바이트에 썼는데도 A가 쓴 10이 사라졌습니다. 캐시는 64 B 줄 단위로 움직이므로, B가 자기 값 20을 내보낼 때 옆에 있던 예전 0까지 함께 덮었습니다.

실제 CPU는 캐시가 차면 줄을 스스로 내보내거나 버리므로, 비우는 코드를 빠뜨려도 가끔은 맞는 값이 나옵니다. 시험 몇 번을 통과했다는 것이 안전하다는 근거가 되지 않는 이유입니다. 반대로 고치지 않은 줄까지 되쓰는 CPU라면, 비우는 순서를 지켜도 상대의 새 값을 덮을 수 있습니다. 비운 값이 다른 서버에 보이는지도 CPU와 장치에 따라 다릅니다. 두 조건은 [Ch 2의 Shared FAM 절](/blog/embedded/hardware/cxl/chapter02-system-architecture#shared-fam--같은-영역을-다중-host-공유)에서 다룹니다.

### 메시지를 계속 보내려면 답이 필요합니다

지금까지는 값을 한 번만 보냈습니다. 같은 자리로 계속 보내면 문제가 하나 더 생깁니다. 표시를 1, 2, 3으로 늘려도 B가 읽기 전에 A가 다음 값을 쓸 수 있습니다. 앞의 프로그램에 이어 붙여 확인합니다.

```python title="two_hosts.py에 이어서"
def publish(host, value, seq):
    host.store(DATA, value); host.flush(DATA)
    host.store(FLAG, seq);   host.flush(FLAG)

def fresh(host, addr):            # drop the old copy, then load
    host.flush(addr)
    return host.load(addr)

a, b = start()
publish(a, 42, 1)
seq = fresh(b, FLAG)              # B sees message 1 ...
publish(a, 43, 2)                 # ... but A overwrites it first
print("6 no ack             seq", seq, "data", fresh(b, DATA))

ACK = 128                         # a third line, written by B only
a, b = start()
publish(a, 42, 1)
seq = fresh(b, FLAG)
if fresh(a, ACK) == 1:            # not yet, so A keeps message 1
    publish(a, 43, 2)
print("7 with ack           seq", seq, "data", fresh(b, DATA))
b.store(ACK, seq); b.flush(ACK)
print("  A may send next    ack", fresh(a, ACK))
```

```text
6 no ack             seq 1 data 43
7 with ack           seq 1 data 42
  A may send next    ack 1
```

6번에서 B는 1번 메시지를 확인했지만 읽은 값은 2번 메시지의 43입니다. A가 더 빨라 표시가 이미 2로 넘어갔다면, 1을 기다리는 B는 영원히 기다립니다. 캐시는 제대로 비웠으므로 캐시 문제가 아니라 순서 문제입니다.

그래서 7번처럼 B가 다 읽었다는 답(`ack`)을 보내고, A는 답을 받은 뒤에만 다음 값을 씁니다. `ack`는 B만 쓰므로 `data`, `seq`와 다른 줄에 둡니다. 읽는 서버가 여럿이면 서버마다 `ack` 줄을 하나씩 둡니다.

### x86 코드로 옮기면

장치가 일관성을 맡지 않는 shared FAM에서 메시지를 하나씩 주고받는 코드입니다. `put()`은 쓴 뒤에 비우고, `get()`은 비운 뒤에 읽습니다. 변수마다 쓰는 서버가 하나이고 줄도 따로인 점을 눈여겨봅니다.

```c title="channel.c"
#include <immintrin.h>
#include <stdint.h>

struct channel {                  /* all zero before the first message */
    _Alignas(64) uint64_t data;   /* written by host A only */
    _Alignas(64) uint64_t seq;    /* written by host A only */
    _Alignas(64) uint64_t ack;    /* written by host B only */
};

static void put(uint64_t *p, uint64_t value)
{
    *(volatile uint64_t *)p = value;
    _mm_clflushopt(p);
    _mm_sfence();                 /* leaves before the next store */
}

static uint64_t get(uint64_t *p)
{
    _mm_mfence();
    _mm_clflushopt(p);            /* drop the old copy */
    _mm_mfence();
    return *(volatile uint64_t *)p;
}

/* Host A: seq is 1, 2, 3, ... Returns 0 while B still needs the last one. */
int publish(struct channel *c, uint64_t value, uint64_t seq)
{
    if (get(&c->ack) != seq - 1)
        return 0;
    put(&c->data, value);
    put(&c->seq, seq);
    return 1;
}

/* Host B: returns 1 and fills *out when message seq has arrived. */
int consume(struct channel *c, uint64_t seq, uint64_t *out)
{
    if (get(&c->seq) != seq)
        return 0;
    *out = get(&c->data);
    put(&c->ack, seq);            /* A may overwrite data from here on */
    return 1;
}
```

`clflushopt`는 해당 줄을 캐시에서 비우고, 바뀐 내용이 있으면 메모리로 돌려보내는 명령입니다. fence는 앞의 비우기가 끝나기 전에 뒤의 접근이 앞지르지 못하게 합니다. A에서 `data`보다 `seq`가 먼저 나가면 3번과 같은 일이 생깁니다.

`clflushopt`를 켜는 옵션이 없으면 컴파일 오류가 납니다. x86-64가 아닌 컴퓨터에서도 다음 명령으로 문법까지는 확인할 수 있습니다.

```bash
clang -target x86_64-linux-gnu -ffreestanding -O2 -mclflushopt -c channel.c
```

이 코드는 이렇게 컴파일만 했고, 두 서버가 함께 쓰는 CXL 메모리에서 실행하지는 않았습니다. 비우기와 fence의 순서는 실제 장치로 메시지 전달을 구현한 [cMPI 논문](https://arxiv.org/abs/2510.05476v2)(3.5절)을 따랐습니다. 논문의 장치는 서버 네 대까지 스위치 없이 연결하는 FPGA 기반 장치이고 서버 사이의 일관성을 지원하지 않습니다. 저자들은 쓸 때마다 비우고 fence를, 읽기 전마다 fence를 걸고 비웁니다. 다만 표시나 큐의 위치 같은 정수는 캐시를 거치지 않는 non-temporal 명령으로 읽고 씁니다. 여기서는 규칙을 하나로 보이려고 `seq`와 `ack`도 같은 방법으로 비웠습니다.

### lock으로 막으면 되지 않을까

한 서버에서 쓰던 `atomic_fetch_add`나 mutex를 그대로 가져오면 안 됩니다. x86의 atomic 명령은 보통 캐시 안에서 한 줄을 독점해 처리하는데, 그 독점이 다른 서버에는 통하지 않습니다. A와 B가 동시에 같은 lock을 얻을 수 있습니다. cMPI의 저자들도 여러 서버 사이에서는 atomic이 효과가 없어, 보내는 쪽과 받는 쪽의 조합마다 큐를 따로 두었습니다. 변수마다 쓰는 서버를 하나로 정하면 lock 없이도 됩니다. 위 코드에서 `data`와 `seq`는 A만, `ack`는 B만 쓰는 이유입니다.

## 장치가 대신 막아 주는 경우

CXL 3.0부터는 장치가 이 일을 맡을 수도 있습니다. 튜토리얼 28쪽은 shared FAM의 일관성을 두 방식으로 나누고, 어느 쪽인지는 관리 소프트웨어인 FM(Fabric Manager)이 정한다고 설명합니다.

| | 소프트웨어가 맡음 | 하드웨어가 맡음 |
|---|---|---|
| 장치가 하는 일 | 누가 캐시에 담았는지 모름 | 줄마다 담아 간 host를 기록 |
| 프로그램이 하는 일 | 위 코드처럼 직접 비움 | 평소처럼 읽고 씀 |
| 필요한 조건 | 소유권을 정하는 약속을 직접 만듦 | HDM-DB 구역과 Back-Invalidate 지원 |

하드웨어 방식에서 A가 어떤 줄을 쓰려 하면, 장치는 그 줄을 갖고 있는 다른 서버들에 버리라는 요청(Back-Invalidate)을 보내고 **모두의 응답을 기다린 뒤에** A에게 소유권을 줍니다([CXL 소개 논문](https://arxiv.org/abs/2306.11227), 5.3절). 프로그램은 편해지지만 비용은 남습니다. 많은 서버가 읽던 줄을 쓸수록 기다릴 응답이 늘고, 장치는 줄마다 기록할 공간이 필요합니다. 그래서 같은 논문은 하드웨어 방식이 대부분 읽기인 데이터에서 잘 확장되고, 경우에 따라 소프트웨어 방식이 나을 수 있다고 적습니다.

CXL 3.0 장치라고 해서 모두 하드웨어 방식인 것은 아닙니다. 제품 설명에 "memory sharing"만 있다면 **서버 사이의 하드웨어 일관성(multi-host hardware coherency)을 지원하는지** 따로 확인해야 합니다. HDM-DB와 Back-Invalidate의 동작은 [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 다룹니다.

## 서버가 늘면 연결 방식이 바뀝니다

A와 B 둘이면 포트가 여러 개인 장치에 직접 꽂아도 됩니다. 서버가 수십 대가 되면 스위치가 필요하고, 그때 만나는 용어가 G-FAM과 PBR입니다. 어느 방식이든 앞의 일관성 문제는 그대로 남습니다.

| 연결 | 규모 | 메모리 읽기 지연(논문의 추정값) |
|---|---|---|
| 포트가 여러 개인 장치에 직접 연결 | 장치의 포트 수까지 | 약 170 ns |
| 스위치 한 단 + MLD | 장치 하나를 host 최대 16대에 나눔 | 약 250 ns |
| PBR fabric + G-FAM 장치 | 노드 최대 4096개 | 스위치를 더 거칠수록 늘어남 |

지연은 [소개 논문](https://arxiv.org/abs/2306.11227) 표 2의 추정값이며 제품을 잰 값이 아닙니다. MLD(Multi-Logical Device)는 장치 하나를 논리 장치(LD) 최대 16개로 나눈 것으로, [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture)에서 설명합니다.

G-FAM(Global FAM)은 PBR 링크로 연결해 더 많은 서버가 접근하게 한 메모리입니다. 서버에 LD로 보이지 않고, 설정 공간은 FM만 접근하며, 용량은 실행 중에 늘리고 줄이는 Dynamic Capacity로 관리합니다(튜토리얼 27쪽, 35쪽). 함께 쓸 때의 일관성은 여기서도 소프트웨어 방식일 수도, 하드웨어 방식일 수도 있습니다. 이름에 Global이 있다고 자동으로 맞춰 주지 않습니다.

## PBR — Port-Based Routing

CXL 2.0의 스위치는 HBR(Hierarchy-Based Routing)로 요청을 보냅니다. 주소를 보고 나무 모양의 계층을 따라 내려가므로 서버와 장치 사이의 길이 하나뿐입니다. PBR은 요청마다 목적지 번호(DPID, Destination PBR-ID)를 붙이고, 스위치는 그 번호로 길을 찾습니다.

| | HBR | PBR |
|---|---|---|
| 길을 찾는 기준 | 주소 | 목적지 번호 |
| 링크 하나에 실리는 host | 한 host의 계층만 | 스위치 사이 링크는 여러 host |
| 연결 모양 | 나무 모양 | mesh, ring, star 등도 가능 |
| flit | 68B, 256B | 256B만 |

표의 앞 두 줄과 마지막 줄은 [튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 72~73쪽, 연결 모양은 [CXL 3.1 발표 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf)에 있습니다. 길이 여럿이면 링크 하나가 고장 나도 FM이 경로 표를 바꿔 돌아가게 할 수 있습니다. 서버와 일반 장치는 PBR을 몰라도 됩니다. 가장자리 스위치가 형식을 바꿔 주기 때문입니다(소개 논문 5.5절). 대신 PBR 스위치와 경로 표를 관리할 FM이 필요하므로, 스위치 한 단으로 충분한 규모라면 고를 이유가 적습니다. 메모리를 실제로 붙이고 떼는 절차와 FM 명령은 [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric)에서 다룹니다.

## 무엇을 고를까

처음의 A와 B로 돌아갑니다. 데이터를 실제로 주고받아야 하는지부터 묻습니다.

| 상황 | 고를 것 | 이유 |
|---|---|---|
| 서버마다 메모리가 모자라거나 남음 | 나누어 쓰기 | 일관성을 신경 쓸 필요가 없음 |
| 한 서버가 쓰고 다른 서버들이 읽음 | 함께 쓰기 + 소프트웨어 방식 | 쓰는 쪽이 하나라 lock이 필요 없음. `channel.c`의 순서에 읽는 서버마다 `ack`를 둠. CPU가 고치지 않은 줄을 되쓰지 않는지 먼저 확인([Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture#shared-fam--같은-영역을-다중-host-공유)) |
| 대부분 읽고 가끔 여러 서버가 씀 | 함께 쓰기 + 하드웨어 방식 | 직접 비우는 코드를 모든 접근에 넣기 어려움 |
| 여러 서버가 같은 변수를 자주 씀 | 서버마다 변수를 나누는 설계부터 | 하드웨어 방식이어도 쓸 때마다 다른 서버의 응답을 기다림 |
| 서버 사이의 최저 지연이 목표 | 지금 쓰는 네트워크와 직접 비교 | CXL이 늘 빠르지는 않음 |

마지막 줄에는 근거가 있습니다. cMPI의 측정에서 캐시를 비우자 지연이 2.8배가 됐습니다. 같은 환경에서 잰 TCP보다는 7~8배 짧았습니다. InfiniBand보다는 길었는데, InfiniBand의 값은 저자들이 재지 않고 제조사 자료에서 가져온 것이라 대략의 비교로만 봅니다. 스위치 없는 FPGA 장치와 PCIe 4.0 ×8 연결에서 나온 결과이므로 다른 제품에서는 다시 재야 합니다.

캐시를 아예 끄면(uncacheable) 비울 일도 없지만 좋은 지름길은 아닙니다. 같은 논문에서 2 KB가 넘는 데이터를 쓸 때 지연이 4,000 µs를 넘었습니다.

## 자주 하는 실수

### "CXL이니까 캐시는 알아서 맞는다"

서버 한 대와 장치 사이의 이야기입니다. 여러 서버가 한 구역을 함께 쓸 때는 하드웨어 방식으로 지정된 구역에서만 맞습니다. 그렇지 않은 장치에서는 1~3번이 일어날 수 있습니다.

### "서버 한 대에서 시험했는데 잘 된다"

한 서버의 두 프로세스는 같은 하드웨어로 캐시를 맞추므로, 비우는 코드가 없어도 통과합니다. [QEMU](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)도 캐시를 흉내 내지 않아 마찬가지입니다. 실제로 두 서버를 연결해, B가 먼저 한 번 읽어 예전 값을 캐시에 담은 뒤 A가 쓰는 순서로 시험해야 합니다.

### "예전 값이 보이면 쓰는 쪽을 고친다"

2번처럼 읽는 쪽이 원인일 수 있습니다. B에서 해당 줄을 비우고 다시 읽어 봅니다. 새 값이 나오면 읽는 쪽에 비우기가 빠진 것입니다. 그래도 예전 값이면 A의 비우기나 fence를 봅니다. 맞던 값이 나중에 옆 변수의 쓰기와 함께 되돌아가면 5번처럼 두 서버가 한 줄을 나눠 쓰는지 확인합니다.

### "장치 하나를 붙이면 NUMA node가 하나 생긴다"

나누어 받은 메모리가 Linux에서 어떻게 보이는지 확인할 때 헷갈리는 점입니다. QEMU 게스트(커널 6.12.118)에서 Type 3 두 대를 그대로 두고 CXL용 주소 구간만 한 개에서 두 개로 늘리자, CPU 없는 node도 하나에서 둘로 늘었습니다. 둘 다 용량은 0이었습니다. 펌웨어의 SRAT 표에 없는 주소 구간마다 커널이 node를 만들기 때문입니다. node가 보인다고 메모리를 받은 것은 아니므로 용량을 확인합니다. 커널 코드는 [Bootloader Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)에서 다룹니다.

## 정리

- 나누어 쓰기는 구역마다 서버가 하나이고 용량을 옮기는 기술입니다. 함께 쓰기는 한 구역을 여러 서버가 쓰며 데이터를 전달하는 기술입니다.
- 함께 쓸 때 장치가 일관성을 맡지 않으면, 쓰는 쪽은 데이터를 비운 뒤 표시를 쓰고 비웁니다. 읽는 쪽은 표시와 데이터를 각각 비우고 읽습니다. 같은 자리로 계속 보내려면 읽는 쪽의 답을 받은 뒤에 다음 값을 씁니다.
- 서로 다른 서버가 쓰는 변수는 다른 64 B 줄에 둡니다. 한 서버용 lock과 atomic은 그대로 쓸 수 없습니다.
- 하드웨어 방식은 편하지만 여러 서버가 함께 읽고 쓰는 줄에서는 기다림이 남습니다. 장치를 고를 때 서버 사이의 하드웨어 일관성을 지원하는지 따로 묻습니다.
- G-FAM과 PBR은 더 많은 서버를 연결하는 방법이며, 일관성 문제를 저절로 풀어 주지는 않습니다.

## 다음 편

[Ch 5: CXL 4.0의 핵심 새 기능](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서는 링크 속도가 128 GT/s로 오를 때 메모리에서 실제로 얻는 대역폭이 얼마나 되는지 따집니다.

## 관련 항목

- [Ch 3: Coherency Model](/blog/embedded/hardware/cxl/chapter03-coherency-model) — 장치가 host의 캐시를 비우게 하는 Back-Invalidate의 동작
- [Ch 13: Switching·Fabric Manager](/blog/embedded/hardware/cxl/chapter13-switching-fabric) — 메모리를 다른 host로 옮기는 절차와 FM 명령
- [HBM·GDDR 심화 Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — 나누어 쓰기로 얼마를 아끼는지, Pond와 TPP 연구의 수치

## 시리즈 자료 출처 안내

- [CXL Consortium FMS 2023 Tutorial](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 27~28쪽(pooled, shared, 일관성 방식), 29쪽(LD 16개), 35쪽(G-FAM), 72~73쪽(HBR, PBR)
- [An Introduction to the Compute Express Link Interconnect](https://arxiv.org/abs/2306.11227) 4.1절, 5.3절, 5.5절, 표 2
- [CXL 3.1 Webinar(2024년 2월)](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf) — PBR의 연결 모양
- [cMPI: Using CXL Memory Sharing for MPI One-Sided and Two-Sided Inter-Node Communications](https://arxiv.org/abs/2510.05476v2) 2절, 3.5절, 4.5절

시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
