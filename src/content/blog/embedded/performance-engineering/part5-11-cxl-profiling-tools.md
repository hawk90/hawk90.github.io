---
title: "CXL 성능 프로파일링 도구 — cxl-cli·DAMON·perf-mem 활용"
slug: "embedded/performance-engineering/part5-11-cxl-profiling-tools"
date: 2026-06-16T09:02:00
description: "CXL 메모리로 옮긴 작업이 계산보다 느릴 때, numastat·perf stat·DAMON·perf mem을 어떤 순서로 써서 잘못 옮긴 데이터와 붐비는 장치를 가려내는지 정리합니다."
series: "Embedded Performance Engineering"
seriesOrder: 55
tags: [cxl, cxl-cli, damon, perf-mem, numastat, profiling]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CXL로 옮긴 작업이 계산보다 느리면 도구를 고르기 전에 miss의 몇 %가 CXL로 가는지부터 셉니다.** 계획보다 많으면 자주 읽는 데이터를 잘못 옮긴 것이고, 계획대로라면 장치가 예상보다 느리게 답하는 것입니다. 앞의 경우에는 자주 읽는 데이터만 되돌리면 되지만, 뒤의 경우에는 옮긴 데이터를 다 되돌리거나 장치의 부담을 줄여야 합니다.

## 어떤 문제를 푸는가

메모리가 모자란 서버에서 잘 안 쓰는 데이터 2 GB를 CXL 메모리로 옮겼습니다. [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)의 식으로 미리 계산도 했습니다.

- 이 작업은 실행 시간의 30%를 메모리를 기다리며 보냅니다.
- CXL의 지연 시간은 로컬의 1.93배입니다.
- 옮긴 데이터는 드물게 읽으므로, 캐시에 없어 메모리까지 가는 읽기(miss)의 5%만 CXL로 간다고 보았습니다.

계산으로는 `0.30 × 0.05 × 0.93`, 곧 1.4%만 느려져야 합니다. 그런데 재 보니 12% 느려졌습니다. **어디가 틀렸을까요?**

CXL을 들여다보는 도구는 많습니다. 하지만 저마다 보는 것이 달라서, 아무거나 돌리면 숫자만 쌓입니다.

| 도구 | 답하는 질문 | 답하지 못하는 것 |
|---|---|---|
| `cxl` (cxl-cli) | 장치가 메모리로 올라왔나, 오류가 있나 | 얼마나 자주 읽나 |
| `numastat` | 메모리가 어느 노드에 있나 | 얼마나 자주 읽나 |
| `perf stat` | miss의 몇 %가 CXL로 가나 | 어느 데이터인가 |
| DAMON | 어느 주소를 자주 쓰나 | 캐시에서 읽었나, 메모리에서 읽었나 |
| `perf mem` | 어느 코드가 CXL을 읽나 | 전체로 얼마나 읽나 |

이 글은 틀린 가정을 하나씩 확인하는 순서로 도구를 씁니다.

12%와 아래의 카운터 값은 설명을 위해 정한 예입니다. 실제 CXL 장치에서 잰 값이 아닙니다. 명령과 이벤트 이름은 Linux v6.12의 소스와 문서에서 확인했습니다.

## 12%가 나오려면 무엇이 달라야 하나

식을 거꾸로 풀면 의심할 곳이 둘로 줄어듭니다. 나머지는 계획대로라고 두고 하나만 바꿔 봅니다.

- **CXL로 가는 miss가 더 많다.** `0.12 / (0.30 × 0.93)`이므로 5%가 아니라 43%여야 합니다.
- **CXL이 더 느리다.** miss가 정말 5~6%뿐이라면, 지연 시간이 로컬의 1.93배가 아니라 8~9배가 되어야 합니다.

두 답은 고치는 방법이 다릅니다. 앞의 것이라면 자주 읽는 데이터만 골라 로컬로 되돌리면 됩니다. 뒤의 것이라면 골라낼 데이터가 따로 없습니다. 2 GB를 모두 되돌려도 이 작업은 빨라지지만, 모자란 로컬 메모리를 다시 쓰게 되고 장치는 다른 프로그램에게 여전히 느립니다. 그래서 장치가 왜 느린지를 찾습니다.

이 작업은 miss가 전부 CXL로 가도 `0.30 × 0.93`, 곧 28% 느려지는 것이 끝입니다. 35% 느려졌다면 miss의 비율만으로는 설명할 수 없으므로 곧바로 뒤쪽을 의심합니다.

![CXL로 옮긴 작업이 느릴 때 확인하는 순서. numastat으로 메모리의 위치, perf stat으로 CXL로 가는 miss, DAMON으로 자주 읽는 곳, numa_maps와 perf mem으로 데이터와 코드를 차례로 확인하고, 아니면 다른 원인이나 장치의 대역폭을 봄. 로컬로 옮긴 뒤에도 계획보다 느리면 장치를 봄](/images/blog/perf-eng/diagrams/part5-11-slowdown-path.svg)

## 먼저 메모리가 어디 있는지 봅니다

CXL 메모리는 보통 CPU가 없는 NUMA(Non-Uniform Memory Access) 노드로 보입니다. 이 글에서는 노드 0이 로컬 DRAM, 노드 1이 CXL입니다.

```bash
numactl -H                    # node 1: memory but no CPUs
numastat -p $(pidof job)      # where this process's memory is, in MB
```

`numastat -p`의 노드 1 칸이 옮긴 크기와 비슷한지 봅니다. 이 값은 프로세스의 주소 공간에 연결된 page만 셉니다. 파일을 `mmap()` 없이 `read()`로만 읽으면 그 내용이 담긴 page cache는 빠집니다. 파일을 많이 읽는 작업이라면 `numastat -m`에서 노드 1의 `FilePages`도 봅니다. 서버 전체의 값이라 누구의 파일인지는 나오지 않습니다. 둘 다 0에 가까우면 이 작업은 CXL을 쓰지 않으므로 다른 원인을 찾습니다.

2 GB보다 훨씬 크다면 일부러 옮기지 않은 메모리까지 넘어간 것입니다. 로컬 DRAM이 꽉 차면 커널이 다른 노드에서 메모리를 줍니다. `numastat`을 옵션 없이 두 번 실행해 그사이의 차이를 봅니다. 노드 1의 `numa_miss`가 늘었다면 다른 노드를 원했다가 노드 1에서 받은 page가 늘었다는 뜻입니다. 같은 일이 원래 원한 노드에는 `numa_foreign`으로 적힙니다.

| 카운터 | 이 노드에서 늘어나는 때 |
|---|---|
| `numa_hit` | 이 노드를 원했고 여기서 받음 |
| `numa_miss` | 다른 노드를 원했지만 여기서 받음 |
| `numa_foreign` | 이 노드를 원했지만 다른 노드에서 받음 |

모두 새로 받은 page의 수입니다. 이미 있던 page를 다른 노드로 옮길 때도 옮겨 갈 자리는 새로 받지만, 옮긴 것인지 처음 받은 것인지는 구분되지 않습니다. `numa_miss`의 'miss'는 캐시 miss와 관계가 없습니다.

노드 1이 아예 안 보이면 장치가 아직 메모리로 올라오지 않은 것입니다. `cxl list -R -i`로 region이 있는지부터 봅니다. `-i`가 있어야 꺼져 있는 region도 나옵니다. 올리는 순서는 [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

## miss의 몇 %가 CXL로 가는지 셉니다

크기로는 답이 나오지 않습니다. 2 GB 가운데 64 MB만 쉴 새 없이 읽어도 miss의 절반이 거기서 나올 수 있습니다. 그래서 캐시를 채운 데이터가 어디서 왔는지를 셉니다.

AMD Zen 4와 Zen 5라면 프로세스 하나만 골라 셀 수 있습니다.

```bash
perf stat -p $(pidof job) \
  -e ls_dmnd_fills_from_sys.alternate_memories \
  -e ls_dmnd_fills_from_sys.dram_io_near \
  -e ls_dmnd_fills_from_sys.dram_io_far -- sleep 10
```

첫 이벤트가 CXL 같은 확장 메모리에서, 나머지 둘이 DRAM에서 캐시를 채운 횟수입니다. `near`는 같은 NUMA 노드의 DRAM이고 `far`는 다른 노드의 DRAM입니다. 첫 값을 셋의 합으로 나누면 비율이 나옵니다.

이름의 `dmnd`는 demand, 곧 프로그램이 달라고 한 읽기입니다. CPU를 멈추게 하는 것이 주로 이쪽이라 느려짐을 따질 때 이 값을 씁니다. CPU가 미리 읽어 온 것(prefetch)은 들어 있지 않으므로, 이 값으로 구한 대역폭은 실제보다 작습니다. 미리 읽기까지 세려면 세 이벤트의 `dmnd`를 `any`로 바꿔 한 번 더 셉니다. 그래도 이 이벤트는 L1 데이터 캐시를 채운 것만 세므로, L2까지만 미리 가져온 데이터는 CXL에서 온 것으로 잡히지 않습니다.

다른 CPU에서는 셀 수 있는 것이 다릅니다.

| CPU | 쓸 수 있는 것 | 주의할 점 |
|---|---|---|
| AMD Zen 4, Zen 5 | 위의 세 이벤트 | `dram_io`에는 장치 레지스터를 읽은 것도 들어감 |
| Intel Xeon 5세대 | `unc_cha_tor_inserts.ia_miss_drd_cxl_exp_local`과 `ia_miss_drd_ddr` | 프로세스별로 셀 수 없음. `-a`로 서버 전체를 셈. 미리 읽기는 `ia_miss_drd_pref_cxl_exp_local`이 따로 셈 |
| Intel Xeon 4세대 | v6.12의 이벤트 목록에 위의 `cxl_exp` 이벤트가 없음 | 아래 줄의 장치 카운터를 씀 |
| 그 밖의 CPU | 장치의 카운터 `cxl_pmu_mem*` | 장치와 커널이 지원해야 함. 서버 전체의 값 |

서버 전체를 세는 방법을 쓸 때는 다른 프로그램을 멈추고 셉니다. 그러지 않으면 남의 miss가 섞여 이 작업의 비율이 아닙니다.

이벤트 이름은 `perf list`에 나오는 것만 씁니다. 커널보다 오래된 `perf`에는 없을 수 있습니다.

센 값을 계획과 견주는 계산은 짧습니다. A와 B는 10초 동안 센 값을 다르게 둔 두 경우입니다.

```python title="why_slow.py"
# why_slow.py - does the measured slowdown match the plan?
LINE = 64                                  # bytes per cache line

def check(name, stall, ratio, planned, slower, cxl, local, seconds):
    """stall, ratio: from 3-12. planned: share of misses sent to CXL.
    slower: measured slowdown. cxl, local: demand fills counted in `seconds`."""
    expected = stall * planned * (ratio - 1)
    needed = slower / (stall * (ratio - 1))    # share that would explain it
    counted = cxl / (cxl + local)
    real_ratio = 1 + slower / (stall * counted)
    print(f"{name}\n  planned {planned:.0%} of misses on CXL -> +{expected:.1%}, measured +{slower:.0%}"
          f"\n  explained by a share of {needed:.0%}, counted {counted:.0%}"
          f"\n  or by CXL being {real_ratio:.1f} times slower than local, planned {ratio:.1f}"
          f"\n  demand misses alone read {cxl * LINE / seconds / 1e9:.1f} GB/s from CXL")

job = dict(stall=0.30, ratio=1.93, planned=0.05, slower=0.12, seconds=10)
check("A", **job, cxl=410e6, local=590e6)
check("B", **job, cxl=60e6, local=940e6)
```

```text
A
  planned 5% of misses on CXL -> +1.4%, measured +12%
  explained by a share of 43%, counted 41%
  or by CXL being 2.0 times slower than local, planned 1.9
  demand misses alone read 2.6 GB/s from CXL
B
  planned 5% of misses on CXL -> +1.4%, measured +12%
  explained by a share of 43%, counted 6%
  or by CXL being 7.7 times slower than local, planned 1.9
  demand misses alone read 0.4 GB/s from CXL
```

**A는 센 값 41%가 필요한 43%와 비슷합니다.** 계획의 5%가 틀렸습니다. 드물게 읽는다고 본 2 GB 안에 자주 읽는 데이터가 섞여 있습니다. 다음 절에서 그것을 찾습니다.

**B는 6%라서 계획과 거의 같습니다.** 이 작업은 잘못 옮긴 것이 없습니다. 대신 한 번 읽을 때마다 로컬의 7.7배가 걸려야 12%가 설명됩니다. 로컬이 111 ns인 서버라면 약 850 ns입니다. 한가한 장치의 지연 시간으로는 나오기 어려운 값이므로 장치가 붐비는지 봅니다.

마지막 줄의 초당 0.4 GB는 미리 읽기를 뺀 값입니다. 큰 배열을 차례로 훑는 작업은 대부분을 미리 읽으므로, 비율은 B처럼 보이면서 자기가 장치를 붐비게 만들 수도 있습니다. `any`로 센 횟수에 64를 곱하고 10초로 나눠 이 작업의 몫부터 확인하고, 그 값도 작으면 다른 프로그램을 봅니다.

**둘 사이의 값이면 원인도 둘일 수 있습니다.** 센 값이 20%라면 miss로 설명되는 것은 `0.30 × 0.20 × 0.93`, 곧 5.6%뿐입니다. 12%가 모두 설명되려면 CXL도 1.93배가 아니라 로컬의 3.0배만큼 느려야 합니다. 이때는 먼저 A의 방법으로 데이터를 되돌리고, 그래도 계획보다 느리면 B로 갑니다.

두 값이 딱 떨어지지 않는다고 틀린 것은 아닙니다. 식은 miss 하나하나가 똑같이 CPU를 멈춘다고 봅니다. 갈림길을 고르는 데만 쓰고, 답은 고친 뒤에 다시 재서 확인합니다.

## A: 자주 읽는 곳을 찾습니다

### CXL 노드에 뜨거운 곳이 얼마나 있나

DAMON(Data Access MONitor)은 커널에 들어 있는 기능입니다. 이웃한 page를 region으로 묶고, region마다 page 하나를 골라 그사이 접근이 있었는지 확인합니다. `cxl list -R`이 보여 주는 CXL의 region과는 이름만 같고 다른 것입니다. 물리 주소를 보게 하면 노드 1만 감시할 수 있습니다. 사용자 공간 도구 [damo](https://github.com/damonitor/damo) 3.4.5로 기록합니다.

```bash
damo record --ops paddr --numa_node 1 -o node1.data   # stop with Ctrl+C
damo report access -i node1.data --access_rate 50% 100%
```

둘째 명령은 확인할 때마다 절반 넘게 접근이 있었던 region만 보여 줍니다. [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에 답을 아는 프로그램을 기록한 결과가 있습니다. 512 MB 가운데 64 MB만 계속 쓰게 했더니 그 64 MB는 200 Hz, 나머지는 0 Hz로 나왔습니다. 이렇게 갈리면 위의 조건에는 64 MB만 남습니다.

마지막의 `total size`가 CXL 노드에 있는 뜨거운 메모리의 크기입니다. 64 MB처럼 작게 나오면 좋은 소식입니다. 그만큼만 로컬로 되돌리면 되기 때문입니다.

### DAMON의 '뜨겁다'는 miss가 아닙니다

DAMON은 page table의 Accessed 비트를 봅니다. 이 비트는 CPU가 그 page를 썼다는 표시일 뿐, 데이터가 캐시에서 왔는지 메모리에서 왔는지는 구분하지 않습니다. 작은 데이터를 캐시에 올려 둔 채 계속 읽어도 뜨겁게 나오지만, 그 읽기는 CXL까지 가지 않습니다.

그래서 순서가 중요합니다. **카운터로 CXL로 가는 miss가 많다는 것을 먼저 확인하고, 그다음에 DAMON으로 위치를 찾습니다.** B처럼 카운터가 6%라면 DAMON에 뜨거운 region이 보여도 그것 때문에 느려졌다고 할 수 없습니다.

빈도에도 끝이 있습니다. 기본값은 5 ms마다 확인하므로 초당 200번이 최대입니다. 초당 300번 읽는 page와 100만 번 읽는 page가 똑같이 200 Hz로 나옵니다. 또 region 하나에서 page 하나만 보므로, 큰 region 속의 작은 뜨거운 곳은 묻힐 수 있습니다. 뜨거운 곳이 없다고 나왔는데 카운터는 높다면 region 수의 상한을 늘려 다시 기록합니다. damo의 기본값은 10~1,000개이고 `--monitoring_nr_regions_range 10 5000`처럼 바꿉니다. 확인할 page가 region 수만큼 늘어나므로 DAMON이 쓰는 CPU 시간도 함께 늘어납니다.

### 어느 데이터인가

이번에는 같은 프로세스를 가상 주소로 기록합니다. 가상 주소라야 코드의 변수와 이어집니다.

```bash
damo record -o job.data $(pidof job)
damo report access -i job.data --access_rate 50% 100%
grep 'N1=' /proc/$(pidof job)/numa_maps
```

`numa_maps`에는 메모리 구역마다 시작 주소와 노드별 page 수가 나옵니다. `N1=`이 있는 줄이 CXL에 page를 둔 구역입니다. 뜨거운 region의 주소가 이 구역 안에 들면 후보입니다. 한 구역이 `N0=`과 `N1=`을 함께 가지면 뜨거운 쪽이 어느 노드인지는 이것만으로 알 수 없습니다. 프로그램이 큰 버퍼를 만들 때 주소를 로그로 남겨 두면 어느 데이터인지 바로 찾습니다.

### 어느 코드인가

CPU가 지원하면 `perf mem`이 메모리를 읽은 명령을 골라 기록하고, 데이터가 온 곳을 함께 적습니다.

```bash
perf mem record -a -- sleep 10
perf mem report --sort=mem,symbol
```

`mem` 열이 `CXL`인 줄의 함수가 찾던 코드입니다. 다만 v6.12에서 이 표시를 채우는 커널 코드는 AMD의 IBS(Instruction-Based Sampling) 쪽에만 있고, 데이터의 출처를 자세히 알려 주는 CPU(커널의 이름으로 `IBS_CAPS_ZEN4`)에서만 동작합니다. 다른 CPU에서는 `CXL`이 안 나온다고 CXL을 읽지 않은 것이 아닙니다. `--phys-data`로 물리 주소를 함께 기록하고, `/proc/iomem`에 나온 CXL 메모리의 범위와 견줍니다.

### 되돌리고 다시 셉니다

찾은 데이터를 로컬에 둡니다. 가장 확실한 방법은 프로그램에서 그 버퍼만 `numa_alloc_onnode(size, 0)`으로 잡는 것입니다. 코드를 고치기 전에 효과부터 보고 싶고 로컬에 2 GB가 잠깐 빈다면, 노드 1의 page를 모두 옮겨 볼 수 있습니다.

```bash
sudo migratepages $(pidof job) 1 0   # without root, shared pages stay
numastat -p $(pidof job)             # node 1 should be close to 0
```

일부가 노드 1에 남았다면 그만큼은 빼고 결과를 읽습니다.

그래도 느리다면 CXL 말고 다른 원인을 찾습니다. 빨라졌다면 뜨거운 데이터만 로컬에 두고 나머지를 다시 옮긴 뒤 `perf stat`부터 되풀이합니다. 비율이 5% 근처로 내려가고 느려진 폭이 1~2%가 되면 끝난 것입니다. 뜨거운 곳이 자꾸 바뀐다면 사람이 고르는 대신 커널이 옮기게 합니다. 그 방법은 [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)에 있습니다.

뜨거운 region이 하나도 없는데 카운터가 높을 수도 있습니다. 넓은 범위를 조금씩 고르게 읽는 작업입니다. 이때는 로컬에 남길 부분을 고를 수 없으므로 그 데이터를 통째로 로컬에 두거나 DRAM을 늘립니다.

## B: 장치가 붐비는지 봅니다

메모리 장치는 붐비면 지연 시간이 늘어납니다. 3-12에서 본 측정에서는 CXL 장치 여럿이 최대 대역폭의 50~86%에서 이미 느려지기 시작했습니다. 그래서 이 작업이 아니라 **장치 전체의** 대역폭을 봅니다.

견줄 최대 대역폭은 다른 프로그램을 멈추고 3-12의 `memlat`으로 구합니다. `-t`로 읽는 스레드를 늘려 가며, 더 오르지 않는 대역폭을 최댓값으로 잡습니다.

```bash
for t in 1 2 3 4 5 6 7; do numactl --cpunodebind=0 --membind=1 ./memlat -H -t $t; done
```

이제 평소처럼 프로그램을 모두 돌리고 지금 쓰는 대역폭을 셉니다.

장치에 성능 카운터가 있고 커널이 `CONFIG_CXL_PMU`로 빌드됐다면 `perf list`에 `cxl_pmu_mem0.0/…/`이 나옵니다.

```bash
perf list | grep cxl_pmu
perf stat -a -e cxl_pmu_mem0.0/s2m_drs_memdata/ \
             -e cxl_pmu_mem0.0/m2s_rwd_memwr/ -- sleep 10
```

앞의 것은 장치가 돌려준 데이터, 뒤의 것은 호스트가 쓴 데이터를 셉니다. 한 번에 캐시 라인 하나, 곧 64 byte를 옮긴다고 보면 횟수에 64를 곱하고 10초로 나누면 대역폭입니다. 이 PMU는 세기만 합니다. `perf record`로 코드를 찾거나 프로세스 하나만 셀 수는 없습니다.

카운터가 없다면 지연 시간으로 짐작합니다. `-t` 없이 `memlat`을 노드 1에 묶어, 다른 프로그램이 도는 동안 한 번, 모두 멈춘 뒤 한 번 돌립니다. 멈췄을 때만 계획한 지연 시간이 나오면 장치가 붐볐을 가능성이 큽니다. CPU를 빼앗겨도 값이 커지므로 `memlat`이 쓸 CPU는 비워 둡니다.

- **최대 대역폭에 가까우면** 함께 쓰는 프로그램을 줄이거나, 많이 읽는 작업을 로컬로 옮기거나, 장치를 늘려 나눕니다. 이 작업만 급하고 로컬에 2 GB가 남는다면 데이터를 모두 되돌리는 것도 답입니다.
- **여유가 있는데도 느리면** 계획에 넣은 지연 시간이 틀렸을 수 있습니다. 3-12의 `memlat`으로 이 서버의 이 장치를 직접 잽니다. 장치가 다른 소켓에 꽂혀 있으면 길이 하나 더 붙습니다.
- **오류가 난 장치도 확인합니다.** `cxl monitor`를 켜 두면 장치가 보고한 이벤트가 나옵니다. 이름이 비슷한 `tracepoint:cxl:*`도 v6.12에서는 모두 오류와 이벤트 기록용이고 읽기 횟수를 세지 않습니다.

## 아무것도 안 나올 때

빈 출력은 '문제없음'일 수도 있고 '볼 수 없음'일 수도 있습니다. 다음은 '볼 수 없음'인 경우입니다.

| 보이는 것 | 뜻 | 확인할 곳 |
|---|---|---|
| `cxl list -R -i`가 비어 있음 | region이 없음. 장치는 보여도 메모리로는 못 씀 | `cxl list -E`의 `decoders_committed`가 0인지 |
| `cxl list`에 장치가 안 보임 | 꺼진 장치는 기본 출력에서 빠짐 | `cxl list -i` |
| `failed: no PMU supports the memory events` | `perf mem`이 쓸 장치가 없음 | Arm은 SPE, AMD는 IBS가 있는지. 가상머신에서는 흔함 |
| `perf list`에 `cxl_pmu`가 없음 | 장치에 카운터가 없거나 커널에서 꺼짐 | `/boot/config-$(uname -r)`의 `CONFIG_CXL_PMU` |
| `perf stat`에 `<not supported>` | 이 CPU에 없는 이벤트 | `perf list`에서 이름을 다시 찾음 |
| `damo record`가 시작하지 못함 | 커널에 DAMON이 없거나 root가 아님 | `CONFIG_DAMON_PADDR`, `CONFIG_DAMON_VADDR` |

셋째 줄의 문구는 SPE(Statistical Profiling Extension)가 없는 arm64 가상머신에서 `perf` 6.12.117로 직접 본 것입니다. 이런 환경에서 `perf mem`에 CXL이 안 나왔다고 CXL을 안 쓴다고 말할 수는 없습니다.

## 정리

- 느려진 폭을 식에 거꾸로 넣어, CXL로 가는 miss가 몇 %여야 설명되는지 먼저 구합니다.
- 센 비율이 그만큼 높으면 데이터를 잘못 옮긴 것입니다. DAMON으로 위치를, `numa_maps`와 `perf mem`으로 주인을 찾아 로컬로 되돌립니다.
- 센 비율이 계획대로면 장치가 느린 것입니다. 장치 전체의 대역폭과 지연 시간을 재서 까닭을 찾습니다. 2 GB를 모두 되돌려도 이 작업은 빨라지지만 로컬 메모리가 그만큼 듭니다. 둘 사이의 값이면 데이터부터 되돌리고 남은 만큼을 장치에서 찾습니다.
- DAMON에 뜨겁게 나온 메모리가 모두 CXL까지 가는 것은 아닙니다. 카운터를 먼저 봅니다.
- 빈 출력은 도구가 볼 수 있는 환경인지 확인한 뒤에 읽습니다.

다음 글 [6-05](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache)에서는 LLM의 KV cache를 CXL 메모리에 둘 만한지 용량과 전송 시간으로 따져 봅니다.

## 관련 항목

- [3-12: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — 이 글이 되짚는 계산식과, 답을 아는 프로그램으로 DAMON을 시험한 결과
- [5-01: Linux perf 기초](/blog/embedded/performance-engineering/part5-01-perf-basics) — `perf stat`과 `perf record`가 처음이라면
- [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — region을 만들어 노드로 올리는 과정과 오류 기록 읽기
- [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics) — 커널이 page를 올리고 내리게 하는 설정

## 참고 자료

- Linux v6.12 `perf` 이벤트 목록 — [AMD Zen 4](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/x86/amdzen4/cache.json), [AMD Zen 5](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/x86/amdzen5/load-store.json), [Xeon 5세대](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/x86/emeraldrapids/uncore-cache.json), [Xeon 4세대](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/x86/sapphirerapids/uncore-cache.json)
- Linux v6.12 [`ibs.c`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/events/amd/ibs.c#L721-L757), [`cxl_pmu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L339-L422), [`cxl.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf/cxl.rst) — `CXL` 표시와 장치 카운터
- Linux v6.12 [DAMON 설계 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/mm/damon/design.rst), [`numastat.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/numastat.rst), [`proc.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/proc.rst), [`task_mmu.c`](https://github.com/torvalds/linux/blob/v6.12/fs/proc/task_mmu.c#L2854-L3060) — `numa_maps`가 세는 page
- [numactl v2.0.19 `numastat.c`](https://github.com/numactl/numactl/blob/v2.0.19/numastat.c#L951-L1141) — `-p`는 `numa_maps`를, `-m`은 노드의 `meminfo`를 읽음. [`migratepages(8)`](https://github.com/numactl/numactl/blob/v2.0.19/migratepages.8)
- [damo v3.4.5 사용법](https://github.com/damonitor/damo/blob/v3.4.5/USAGE.md), [ndctl v81 `cxl-list`](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt)
