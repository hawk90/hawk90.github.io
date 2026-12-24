---
title: "Speculative Execution 분석 — OoO·Reorder Buffer·Register Renaming"
slug: "embedded/performance-engineering/part2-04-speculative-execution"
date: 2026-04-24T09:03:00
description: "같은 레코드를 같은 순서로 읽는데 한 루프는 29배 빠릅니다. 코어가 cache miss를 겹쳐 기다리는 조건을 재고, 내 루프가 하나씩 기다리는지 알아내어 고치는 순서를 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 12
tags: [cpu, speculative, ooo, reorder-buffer, renaming]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **cache miss가 많은 루프의 속도는 miss를 몇 개나 겹쳐 기다리는지로 갈립니다.** 다음에 읽을 주소를 앞에서 읽은 값 없이 알 수 있으면 코어가 겹쳐 기다립니다. 알 수 없으면 하나씩 기다립니다.

## 같은 레코드를 읽는데 29배 차이

센서 기록 200만 개가 256 MB에 흩어져 있고, 정해진 순서로 하나씩 들러 값을 더합니다. 순서를 기억하는 방법만 두 가지로 했습니다. **리스트**는 다음 레코드의 번호를 레코드 안에 적어 두고, **번호표**는 들를 번호를 배열 `order[]`에 차례로 모아 둡니다. 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다.

```c
/* list: the next number is inside the record */
for (uint32_t i = order[0], n = 0; n < N; n++) { sum += r[i].value; i = r[i].next; }

/* table: the next number comes from another array */
for (uint32_t n = 0; n < N; n++) sum += r[order[n]].value;
```

두 루프는 똑같은 레코드를 똑같은 순서로 읽습니다. 레코드 하나가 128바이트로 이 코어의 cache line 하나와 같으므로, 레코드에서 나는 miss의 수도 같습니다. M2 Pro에서 다섯 번 잰 값의 중앙값입니다.

| 루프 | 레코드 하나당 |
|---|---:|
| 리스트: 다음 번호가 레코드 안에 있음 | 130 ns |
| 번호표: 다음 번호가 따로 있음 | 4.5 ns |

번호표 쪽은 배열을 하나 더 읽는데도 29배 빠릅니다. miss 하나가 짧아진 것이 아닙니다. 차이는 **기다리는 방식**에 있습니다. 이 글의 질문은 이것입니다. 내 루프는 miss를 하나씩 기다릴까요, 겹쳐 기다릴까요? 하나씩 기다린다면 무엇을 고쳐야 할까요?

2-01의 [out-of-order](/blog/embedded/performance-engineering/part2-01-pipeline) 설명과 캐시가 무엇인지 알면 읽을 수 있습니다. 측정값은 노트북용 코어의 것이므로 보드의 값으로 쓰지 않습니다. 가져갈 것은 비교하는 방법과 순서입니다.

## 겹쳐 기다린다는 것

out-of-order 코어는 앞 명령이 메모리를 기다리는 동안 뒤의 명령을 미리 봅니다. 입력이 준비된 명령이 있으면 먼저 시작합니다. 번호표 루프에서는 다음 레코드의 번호가 `order[]`에 이미 있으므로, 첫 레코드가 오기 전에 둘째, 셋째 레코드를 요청할 수 있습니다.

리스트에서는 그럴 수 없습니다. 둘째 레코드의 번호가 첫 레코드 안에 들어 있기 때문입니다. 첫 레코드가 도착해야 비로소 둘째를 요청합니다. 이렇게 앞 결과가 다음 입력으로 이어지는 것이 의존 사슬입니다.

![레코드 네 개를 읽는 시간표. 리스트는 앞 레코드가 도착한 뒤에야 다음 요청을 보내 네 번의 대기가 한 줄로 이어진다. 번호표는 요청 네 개를 잇달아 보내 대기가 거의 겹친다](/images/blog/perf-eng/diagrams/part2-04-overlap.svg)

같은 리스트라도 시작점을 여러 개 알고 있으면 겹칠 수 있습니다. 리스트를 같은 길이의 K개로 나누고, 한 바퀴에 K개를 한 걸음씩 나아가게 했습니다.

| 나눈 수 K | 레코드 하나당 | 줄어든 배수 |
|---:|---:|---:|
| 1 | 130 ns | |
| 2 | 63.5 ns | 2.0 |
| 4 | 31.6 ns | 4.1 |
| 8 | 16.7 ns | 7.8 |
| 16 | 8.3 ns | 16 |

나눈 만큼 거의 그대로 줄었습니다. 각 miss는 여전히 130 ns쯤 걸리지만, 16개가 함께 기다리므로 한 개의 몫이 16분의 1이 됩니다. 동시에 나가 있는 요청의 수가 처리량을 정하는 이 관계가 [1-07](/blog/embedded/performance-engineering/part1-07-modeling)의 Little의 법칙입니다.

130 ns에는 주소를 변환하는 시간(TLB miss)도 들어 있습니다. TLB miss가 적도록 64개 페이지를 돌아가며 들르게 하면 리스트는 105 ns, 번호표는 5.5 ns였습니다. 그래도 19배 차이가 남으므로, 겹치기의 효과를 TLB로 설명할 수는 없습니다.

## 분기가 있으면 예측에 기댑니다

코어는 분기의 결과가 나오기 전에도 멈추지 않습니다. 어느 쪽일지 [예측해서](/blog/embedded/performance-engineering/part2-03-branch-prediction) 그쪽 명령을 미리 실행합니다. 이것이 **추측 실행**(speculative execution)입니다. 예측이 맞으면 결과를 그대로 쓰고, 틀리면 버리고 다시 합니다.

레코드의 값을 보고 더할지 말지를 정하는 분기를 번호표 루프에 넣었습니다.

| 분기 | 레코드 하나당 |
|---|---:|
| 언제나 같은 쪽 | 6.2 ns |
| 값에 따라 무작위 | 9.5 ns |

무작위 분기를 절반쯤 틀린다고 보겠습니다. 틀린 것은 레코드가 도착한 130 ns 뒤에야 알 수 있습니다. 그동안 한 일이 모두 헛일이었다면 평균 65 ns는 들어야 하는데, 결과는 9.5 ns입니다.

**틀린 길에서 시작한 load도 도움이 됐기 때문입니다.** 이 분기는 더할지 말지만 정하므로, 어느 길로 가든 다음에 읽을 레코드는 같습니다. 계산한 값은 버려도 캐시에 가져온 line은 남습니다. 이 사실은 뒤에서 보안 문제로 다시 나옵니다.

### 분기가 사슬을 끊어 주기도 합니다

그러면 miss가 많은 곳에서는 무작위 분기를 없애는 편이 나을까요? 이진 탐색으로 확인했습니다. 정렬된 256 MB 배열에서 숫자를 찾습니다. 한 걸음은 `if (a[b + h] <= k) b += h;`이고, `b`가 다음에 읽을 자리를 정합니다. 이 `if`만 분기(`b.hi`)와 조건부 선택(`csel`)으로 달리했습니다.

| 숫자 하나를 찾는 시간 | 분기 | `csel` |
|---|---:|---:|
| 앞의 답을 알아야 다음 숫자를 찾음 | **687 ns** | 1,175 ns |
| 찾을 숫자들을 미리 다 앎 | 683 ns | **382 ns** |

첫 줄에서는 예측이 자주 틀리는 분기가 1.7배 빠릅니다. `csel`은 비교 결과를 입력으로 받으므로, 배열 값이 와야 다음 주소가 나옵니다. 리스트와 똑같은 사슬입니다. 분기는 한쪽을 골라 다음 load를 미리 시작하고, 맞으면 그만큼을 법니다.

둘째 줄에서는 뒤집힙니다. 한 번의 탐색 안에서는 사슬이어도 다른 탐색과는 상관이 없습니다. `csel` 쪽은 틀릴 예측이 없으니 다음 탐색까지 겹쳐 진행합니다. 분기 쪽은 예측이 틀릴 때마다 미리 한 일을 버립니다.

그래서 "무작위 분기는 없앤다"는 규칙만으로는 부족합니다. **데이터가 메모리에 있고 분기가 다음 주소를 고른다면 두 가지를 모두 잽니다.**

## 겹치기를 막는 것

번호표를 써도 겹치지 않을 때가 있습니다.

### 레코드 사이에 일이 많으면

코어가 미리 볼 수 있는 명령의 수에는 한도가 있습니다. 확정을 기다리는 명령과 그 결과를 담아 둘 자리가 정해져 있기 때문입니다. 레코드 하나마다 상관없는 덧셈을 넣어 한도를 찾았습니다. 덧셈 자체의 시간을 빼려고, 같은 루프를 L1 캐시에 들어가는 레코드 128개로도 돌렸습니다.

| 레코드마다 덧셈 | 256 MB에서 | L1 안에서 | 차이 = 메모리 대기 |
|---:|---:|---:|---:|
| 0 | 4.5 ns | 0.2 ns | 4.3 ns |
| 48 | 21.1 ns | 3.2 ns | 18 ns |
| 96 | 36.0 ns | 6.3 ns | 30 ns |
| 200 | 72.5 ns | 13.1 ns | 59 ns |
| 400 | 145.7 ns | 26.1 ns | 120 ns |
| 800 | 162.6 ns | 53.7 ns | 109 ns |

덧셈이 200개면 대기가 59 ns로, 두 개쯤만 겹칩니다. 400개부터는 리스트와 비슷하게 하나씩 기다립니다.

겹친 수는 리스트의 130 ns를 메모리 대기로 나눠 구합니다. 덧셈 48개면 7.2개, 96개면 4.4개, 200개면 2.2개입니다. 여기에 레코드당 명령 수를 곱하면 모두 400~460입니다. 그래서 이 코드에서 M2 Pro가 앞서 보는 범위는 덧셈 400개 남짓으로 어림할 수 있습니다.

**명령의 종류가 달라지면 이 범위도 크게 달라집니다.** 같은 자리에 `cmp`를 48개만 넣어도 레코드당 72 ns로, 덧셈 200개를 넣은 것과 같았습니다. `nop`은 200개를 넣어도 17 ns였습니다. 그러니 이 값을 reorder buffer의 크기로 읽지 않습니다.

처리할 일이 길다면 앞의 몇 레코드를 먼저 요청해 두는 prefetch를 씁니다. 덧셈 400개인 루프에서 8개 앞의 레코드를 요청하자 139 ns가 36 ns로 줄었습니다. 일이 짧아 코어가 이미 겹치는 루프에서는 이득이 작습니다. 거리를 정하는 방법은 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line)에 있습니다.

### `isb`를 넣으면

`isb`는 뒤의 명령을 새로 가져오게 하는 barrier입니다([Modern Recipes 2-10](/blog/embedded/modern-recipes/part2-10-memory-barrier)). 레코드마다 하나씩 넣고 쟀습니다. 여기서는 첫 줄과 `isb` 줄을 비교합니다. 함께 넣은 범위 검사와 마스크, `csdb`는 다음 절에서 설명합니다.

| 번호표 루프에 넣은 것 | 256 MB에서 | L1 안에서 |
|---|---:|---:|
| 없음 | 4.5 ns | 0.2 ns |
| 범위 검사와 마스크(`cmp`, `sbc`) | 5.9 ns | 0.7 ns |
| 범위 검사와 마스크, `csdb` | 21.1 ns | 11.5 ns |
| 범위 검사와 마스크, `isb` | 139.9 ns | 13.1 ns |
| 범위 검사와 마스크, `dsb sy`와 `isb` | 145.7 ns | 16.2 ns |

`isb` 하나로 번호표가 리스트만큼 느려졌습니다. L1 안에서는 13 ns인 비용이 256 MB에서는 135 ns가 됐습니다. 겹치기가 사라졌기 때문입니다. 캐시에 든 작은 데이터로 재면 이 손해가 보이지 않습니다.

barrier가 모두 이런 것은 아닙니다. 번호표 루프에 `dmb ish`나 `dsb sy`만 넣으면 256 MB에서도 7 ns를 넘지 않았습니다. 이것은 M2 Pro의 결과이므로 다른 코어에서는 다시 잽니다.

## 추측을 막아야 하는 곳

그런데도 추측을 막는 코드가 필요한 곳이 있습니다. 다음은 [Linux 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/staging/speculation.rst)의 예입니다.

```c
if (index >= MAX_ARRAY_ELEMS)
	return 0;
else
	return array[index];
```

`index`가 범위를 벗어나도 분기 예측이 틀리면 `array[index]`를 미리 읽을 수 있습니다. 읽은 값은 버려지지만, 앞에서 본 것처럼 캐시에는 흔적이 남습니다. 그 흔적으로 비밀을 알아내는 공격이 **Spectre** variant 1(CVE-2017-5753, bounds check bypass)입니다.

Linux 커널은 이런 자리에 `array_index_nospec()`을 씁니다.

```c
index = array_index_nospec(index, MAX_ARRAY_ELEMS);
return array[index];
```

arm64에서는 [범위를 벗어난 번호를 0으로 만드는 마스크](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/barrier.h#L83-L102)를 `cmp`와 `sbc`로 계산하고 `csdb`를 실행합니다. 앞의 barrier 표에서 셋째 줄이 그 명령들입니다. 분기가 아니라 계산이므로 예측이 틀려도 범위를 벗어나지 않습니다. `csdb`는 예측한 값으로 뒤의 명령을 미리 실행하는 것을 제한하는 barrier입니다(Arm A64 명령어 문서).

공짜는 아니지만 `isb`보다 훨씬 쌉니다. 이 측정에서 레코드당 시간은 `csdb`를 쓰면 21 ns, `isb`를 쓰면 140 ns였습니다. 쓸 자리는 이렇게 고릅니다.

| 상황 | 할 일 |
|---|---|
| 커널이나 드라이버가 사용자가 준 번호로 배열을 읽음 | 범위 검사 뒤에 `array_index_nospec()` |
| 번호를 내 프로그램이 만들고, 권한이 다른 쪽의 입력이 번호에 영향을 주지 못함 | 범위 검사만 |
| Linux가 아닌 곳에서 권한이 다른 쪽의 번호를 받음 | 그 OS나 칩 제조사가 주는 방법. 직접 만든 barrier로 대신하지 않음 |

마스크에서 `csdb`를 빼면 더 빠르지만 커널이 쓰는 방법이 아닙니다. barrier 표의 둘째 줄은 비용을 나눠 보려고 잰 것입니다.

## in-order 코어라면

많은 임베디드 코어는 명령을 적힌 순서대로 시작합니다. Cortex-A53이 그렇습니다(TRM DDI 0500E 1.3절). 이런 코어에서는 번호표로 바꾸는 것만으로 부족할 수 있습니다. `sum += r[order[n]].value`에서 load 바로 뒤의 덧셈이 값을 기다리며 멈추고, 그 뒤의 load까지 함께 멈추기 때문입니다.

작은 모델([글 끝](#전체-코드로-재현하기)의 `model.py`)로 비교했습니다. miss는 150 cycle, 나머지는 1 cycle이고, 명령은 cycle마다 하나씩 시작합니다. in-order 쪽은 miss를 동시에 셋까지, out-of-order 쪽은 16개까지 기다립니다. 셋은 A53의 L1 데이터 캐시가 지원하는 수이고(TRM 6.1절), 나머지는 예로 고른 값입니다.

```text
$ python3 model.py
list                     in-order  151.0   out-of-order  150.0
table, one at a time     in-order  152.0   out-of-order    9.5
table, three at a time   in-order   52.0   out-of-order    9.5
```

덧셈이 load 바로 뒤에 오는 순서라면, in-order에서는 번호표만으로 아무것도 줄지 않았습니다. **load 셋을 먼저 모으고 덧셈을 뒤로 미루자** 3분의 1이 됐습니다.

```c
for (uint32_t n = 0; n + 2 < N; n += 3) {
    uint32_t a = r[order[n]].value, b = r[order[n + 1]].value, c = r[order[n + 2]].value;
    __asm__ volatile("" : "+r"(a), "+r"(b), "+r"(c));   /* keep the three loads together */
    sum += a; sum += b; sum += c;           /* then the last one or two records */
}
```

빈 `__asm__` 줄은 컴파일러가 덧셈을 load 사이로 옮기지 못하게 합니다. 이 줄이 없으면 GCC 16 `-O2`는 첫 덧셈을 셋째 load보다 앞에 놓았고, 그 순서를 모델에 넣으면 52가 아니라 102 cycle입니다. 반대로 clang 23.1.8 `-O2`는 평범한 번호표 루프도 펼쳐서 load 넷을 먼저 모읍니다. 그래서 고치기 전과 후의 역어셈블리를 모두 봅니다.

이 모델은 A53의 하드웨어 prefetch와 L2 캐시를 넣지 않았고, 보드에서도 돌리지 않았습니다. 3배는 miss 셋을 끝까지 겹쳤을 때의 한계로 읽습니다.

## 내 루프에서 확인하고 고치기

RAM에 있는 데이터를 읽는 루프에 쓰는 방법입니다. 주변장치 레지스터를 읽는 루프에는 쓰지 않습니다. 다음 주소가 방금 읽은 값에서 나온다면 재 볼 것도 없이 하나씩 기다리는 루프입니다.

그 밖의 루프는 먼저 잽니다. 필요한 값은 셋입니다.

1. **내 루프의 항목당 시간 T**를 실제 크기의 데이터로 잽니다.
2. **같은 루프를 L1에 들어가는 작은 데이터로** 재서 T에서 뺍니다. 남는 것이 메모리 대기입니다.
3. **같은 레코드를 내 루프와 같은 순서로 이은 리스트를** 따라가 miss 하나의 시간 L을 잽니다. 글 끝의 `overlap.c`에서 `order[]`를 내 루프의 순서로 채우면 됩니다.

순서를 맞추는 까닭은 L이 순서에 따라 크게 달라지기 때문입니다. 256 MB를 완전히 무작위로 들르면 130 ns였지만, 16 KB 페이지 안에서만 섞으면 38 ns였습니다. 이런 루프를 130 ns와 비교하면 하나씩 기다리는데도 겹친 것처럼 보입니다.

항목마다 miss가 하나라면 `L ÷ 메모리 대기`가 겹친 수입니다. 항목마다 miss가 m개라면 m을 곱합니다. m은 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line)처럼 항목 하나가 옮기는 line을 세어 구합니다.

| 겹친 수 | 뜻 | 다음에 볼 것 |
|---|---|---|
| 1 근처 | 하나씩 기다림 | 아래 순서 |
| 2~3 | 조금 겹침 | 항목당 명령 수, 자주 틀리는 분기, in-order라면 miss 한도 |
| 그보다 큼 | 이미 겹치고 있거나 하드웨어 prefetch가 미리 가져옴 | miss의 수([2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)), 대역폭([2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)) |

하나씩 기다린다면 다음 순서로 고칩니다.

1. **miss 자체를 없앨 수 있는지 봅니다.** 값만 필요하다면 값을 순서대로 이어 놓습니다. 값만 차례로 모은 배열로 같은 합을 구하면 레코드당 0.1 ns였습니다(`overlap.c`의 `values`). 겹치기보다 훨씬 큽니다.
2. **다음 주소가 어디서 오는지 봅니다.** 방금 읽은 값에서 온다면 번호표를 따로 두거나, 시작점을 여러 개 기억해 K개로 나눕니다.
3. **주소가 이미 따로 있는데도 겹치지 않는다면** 루프 안의 `isb`와 레코드마다 하는 긴 일을 찾습니다. 다른 barrier는 빼고 재서 확인합니다.
4. **in-order 코어라면** load를 모으거나 prefetch를 씁니다.

고치는 데 드는 비용도 있습니다. 번호표는 레코드마다 4바이트를 더 쓰고, 레코드를 넣거나 뺄 때 함께 고쳐야 합니다. 중간에 끼워 넣는 일이 많다면 뒤의 번호를 한 칸씩 옮기는 시간 때문에 손해일 수 있습니다. K개로 나누면 들르는 순서가 달라지므로, 순서가 결과를 바꾸는 계산에는 쓰지 못합니다.

**데이터가 캐시에 다 들어가도 배수는 남습니다.** M2 Pro에서 2 MB 리스트는 레코드당 6.7 ns, 번호표는 0.8 ns였습니다. 다만 레코드 하나에서 아끼는 시간이 130 ns가 아니라 6 ns쯤입니다. 이 루프가 전체 시간에서 차지하는 몫이 작다면 고치지 않습니다.

## 자주 하는 실수

> ⚠️ 작은 데이터로 재고 결론을 냄

`isb`의 손해는 캐시에 든 데이터로 잴 때 10분의 1로 줄어 보였습니다. 제품이 쓰는 크기로 잽니다.

> ⚠️ 관측한 최댓값을 최악 실행 시간으로 씀

추측 실행이 있는 코어에서는 한 곳이 빨라진 탓에 전체가 느려지는 일도 있습니다(timing anomaly). Motorola ColdFire 5307에서는 명령이 캐시에 있을 때 오히려 더 오래 걸린 적이 있습니다. miss를 기다리지 않은 만큼 틀린 쪽 명령을 미리 가져와 캐시를 망쳤기 때문입니다([Wilhelm 외](https://www.es.mdu.se/pdf_publications/1258.pdf) 2.1.3절). 그래서 잰 값 가운데 가장 큰 것이 최악이라고 할 수 없습니다. 최악을 다루는 방법은 [1-05](/blog/embedded/performance-engineering/part1-05-realtime)에 있습니다.

> ⚠️ MCU에는 추측이 없다고 생각함

Cortex-M7은 명령이 요청하지 않은 cacheable 주소도 미리 캐시에 가져올 수 있습니다. DMA 버퍼에서 이것이 만드는 문제는 [Modern Embedded Recipes 2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)에서 다룹니다.

<details>
<summary>코어 안에서 일어나는 일 — 순서를 바꾸고도 결과가 맞는 이유</summary>

![Out-of-order 코어의 흐름. Fetch한 명령을 decode와 rename을 거쳐 issue queue에 넣고, 준비된 것부터 실행 유닛 여러 개로 보낸 뒤, reorder buffer에서 프로그램 순서대로 확정한다](/images/blog/perf-eng/diagrams/part2-04-ooo-structure.svg)

- **Register renaming:** 같은 이름의 레지스터를 다시 써도 실제로는 다른 저장 공간을 줍니다. `add x0, x1, x2` 뒤에 `add x0, x5, x6`이 오면 두 `x0`은 서로 다른 자리에 담깁니다. 그래서 이름만 겹친 명령은 서로 기다리지 않고, 값을 정말 받아야 하는 명령만 기다립니다.
- **ROB(Reorder Buffer):** 실행은 순서를 바꿔도 결과를 확정하는 것은 프로그램 순서대로입니다. 앞의 load가 예외를 일으키면 뒤의 명령은 없던 일이 됩니다. 확정을 기다리는 명령이 여기 쌓이므로, 자리가 차면 더 앞을 볼 수 없습니다.
- **Store와 load:** 앞의 store가 같은 주소에 쓰는지 알아야 뒤의 load를 먼저 할 수 있습니다. 같은 주소라면 쓸 값을 바로 넘겨받습니다(store-to-load forwarding).

Cortex-A72의 [Software Optimization Guide](https://developer.arm.com/documentation/uan0016/a/)(UAN 0016A)에 공개된 값입니다.

| 항목 | 값 | 절 |
|---|---|---|
| Dispatch(명령을 실행 대기열로 보내기) | cycle마다 최대 3 µop(명령을 나눈 실행 단위) | 4.1 |
| 실행 파이프라인 | 8개. 분기 1, 정수 2, 여러 cycle 정수 1, FP/ASIMD 2, load 1, store 1 | 2.1 |
| L1에서 맞은 load | 즉시 오프셋 `LDR` 4 cycle | 3.8 |
| Store | 주소가 준비되면 데이터를 기다리지 않고 issue할 수 있음 | 3.9 |
| Rename | 범용 레지스터는 함. 특수 목적 레지스터 대부분은 하지 않음 | 4.9 |
| ROB와 issue queue의 크기 | 나오지 않음 | |

앞서 보는 범위가 문서에 없는 코어에서는 위의 덧셈 실험처럼 재되, 내 루프에 있는 종류의 명령으로 잽니다.

</details>

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. 측정은 M2 Pro에서 clang 23.1.8 `-O2`로 했습니다. 세 C 프로그램 모두 arm64 명령을 쓰고, 메모리를 약 270 MB 씁니다. 다른 일이 도는 PC에서 쟀습니다. 다섯 번 가운데 가장 느린 값은 중앙값의 두 배를 넘기도 했습니다. PC가 바쁘면 중앙값도 달라지므로, 최솟값과 중앙값이 가까울 때의 결과만 씁니다.

```bash
clang -O2 -Wall -Wextra overlap.c -o overlap && ./overlap
clang -O2 -Wall -Wextra search.c -o search && ./search
clang -O2 -Wall -Wextra extra.c -o extra && ./extra
python3 model.py
```

`overlap`은 한 줄에 최소, 중앙, 최대를 찍습니다. 본문의 표는 중앙값입니다. `extra`는 표에 없는 확인 실험(작은 데이터, 다른 순서, `dmb`·`dsb`, `cmp`·`nop`, prefetch)이고, 프로그램이 CPU를 쓴 시간의 최솟값을 찍습니다.

<details>
<summary>overlap.c — 리스트, 번호표, 분기, 덧셈, barrier</summary>

```c title="overlap.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define N (1u << 21)                        /* 2 M records x 128 B = 256 MB */
struct rec { uint32_t next, value; char rest[120]; };

static struct rec *r;
static uint32_t *order;                     /* record numbers in visiting order */
static uint32_t *plain;                     /* the values themselves, in the same order */

static uint64_t list(void)                  /* the next number is inside the record */
{
    uint64_t sum = 0;
    for (uint32_t i = order[0], n = 0; n < N; n++) { sum += r[i].value; i = r[i].next; }
    return sum;
}

static uint64_t table(void)                 /* the next number comes from another array */
{
    uint64_t sum = 0;
    for (uint32_t n = 0; n < N; n++) sum += r[order[n]].value;
    return sum;
}

static uint64_t values(void)
{
    uint64_t sum = 0;
    for (uint32_t n = 0; n < N; n++) sum += plain[n];
    return sum;
}

static inline uint64_t lists(uint32_t k)    /* the same list, entered at k places */
{
    uint32_t i[16];
    uint64_t sum = 0;
    for (uint32_t j = 0; j < k; j++) i[j] = order[j * (N / k)];
    for (uint32_t n = 0; n < N / k; n++)
        for (uint32_t j = 0; j < k; j++) { sum += r[i[j]].value; i[j] = r[i[j]].next; }
    return sum;
}
static uint64_t lists2(void)  { return lists(2); }
static uint64_t lists4(void)  { return lists(4); }
static uint64_t lists8(void)  { return lists(8); }
static uint64_t lists16(void) { return lists(16); }

/* Adds v when the tested bit is 1. The asm keeps it a real branch. */
#define ADD_IF(sum, v, bit) \
    __asm__ volatile("tbz %w1, #" #bit ", 1f\n\tadd %0, %0, %w1, uxtw\n1:" : "+r"(sum) : "r"(v))
static uint64_t branch_never(void)          /* values stay below 2^31: always the same way */
{
    uint64_t sum = 0;
    for (uint32_t n = 0; n < N; n++) { uint32_t v = r[order[n]].value; ADD_IF(sum, v, 31); }
    return sum;
}
static uint64_t branch_random(void)
{
    uint64_t sum = 0;
    for (uint32_t n = 0; n < N; n++) { uint32_t v = r[order[n]].value; ADD_IF(sum, v, 0); }
    return sum;
}

/* k additions that do not depend on the record */
#define WORK(k) \
    static uint64_t work##k(void) \
    { \
        uint64_t sum = 0; \
        for (uint32_t n = 0; n < N; n++) { \
            sum += r[order[n]].value; \
            __asm__ volatile(".rept " #k " / 8\n\t" \
                "add w8, w8, #1\n\tadd w9, w9, #1\n\tadd w10, w10, #1\n\tadd w11, w11, #1\n\t" \
                "add w12, w12, #1\n\tadd w13, w13, #1\n\tadd w14, w14, #1\n\tadd w15, w15, #1\n\t.endr" \
                ::: "w8", "w9", "w10", "w11", "w12", "w13", "w14", "w15"); \
        } \
        return sum; \
    }
WORK(48) WORK(96) WORK(200) WORK(400) WORK(800)

/* What the Linux arm64 array_index_nospec() executes, with and without csdb (hint #20). */
#define GUARDED(name, last) \
    static uint64_t name(void) \
    { \
        uint64_t sum = 0; \
        for (uint32_t n = 0; n < N; n++) { \
            uint64_t i = order[n], mask; \
            if (i >= N) continue; \
            __asm__ volatile("cmp %1, %2\n\tsbc %0, xzr, xzr\n\t" last \
                             : "=r"(mask) : "r"(i), "r"((uint64_t)N) : "cc"); \
            sum += r[i & mask].value; \
        } \
        return sum; \
    }
GUARDED(mask_only, "")
GUARDED(mask_csdb, "hint #20")
GUARDED(full_isb, "isb")
GUARDED(full_dsb, "dsb sy\n\tisb")

static double now(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec * 1e-9;
}
static volatile uint64_t sink;
static void run(const char *name, uint64_t (*f)(void))
{
    double t[5];
    for (int k = 0; k < 5; k++) { double a = now(); sink = f(); t[k] = (now() - a) * 1e9 / N; }
    for (int i = 1; i < 5; i++)             /* sort: print min, median, max */
        for (int j = i; j && t[j] < t[j - 1]; j--) { double x = t[j]; t[j] = t[j - 1]; t[j - 1] = x; }
    printf("%-14s %6.1f %6.1f %6.1f  sum %llu\n", name, t[0], t[2], t[4], (unsigned long long)sink);
    fflush(stdout);
}
#define RUN(f) run(#f, f)

int main(void)
{
    uint64_t s = 1;
    r = aligned_alloc(16384, (size_t)N * sizeof *r);
    order = malloc(N * 4);
    plain = malloc(N * 4);
    if (!r || !order || !plain) return 1;
    memset(r, 0, (size_t)N * sizeof *r);
#define RND() (s ^= s << 13, s ^= s >> 7, s ^= s << 17, (uint32_t)(s >> 33))
    for (uint32_t i = 0; i < N; i++) { order[i] = i; r[i].value = RND(); }
    for (uint32_t i = N - 1; i; i--) { uint32_t j = RND() % (i + 1), x = order[i]; order[i] = order[j]; order[j] = x; }
    for (uint32_t n = 0; n < N; n++) { r[order[n]].next = order[(n + 1) % N]; plain[n] = r[order[n]].value; }

    puts("ns per record     min median    max");
    RUN(list); RUN(table); RUN(values);
    RUN(lists2); RUN(lists4); RUN(lists8); RUN(lists16);
    RUN(branch_never); RUN(branch_random);
    RUN(work48); RUN(work96); RUN(work200); RUN(work400); RUN(work800);
    RUN(mask_only); RUN(mask_csdb); RUN(full_isb); RUN(full_dsb);
    puts("-- the same loops over 128 records that stay in the L1 cache");
    for (uint32_t n = 0; n < N; n++) order[n] = n % 128;
    RUN(table); RUN(work48); RUN(work96); RUN(work200); RUN(work400); RUN(work800);
    RUN(mask_only); RUN(mask_csdb); RUN(full_isb); RUN(full_dsb);
}
```

</details>

<details>
<summary>search.c — 분기와 csel로 하는 이진 탐색</summary>

```c title="search.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#define M (1u << 26)                        /* 64 M sorted numbers x 4 B = 256 MB */
#define Q (1u << 17)
static uint32_t *a, key[Q];

/* Last position whose value is <= k. Same steps, same loads; only the last two lines differ. */
static inline uint32_t find_branch(uint32_t k)
{
    uint32_t b = 0;
    for (uint32_t h = M / 2; h; h /= 2)
        __asm__ volatile("cmp %w1, %w2\n\tb.hi 1f\n\tadd %w0, %w0, %w3\n1:"
                         : "+r"(b) : "r"(a[b + h]), "r"(k), "r"(h) : "cc");
    return b;
}
static inline uint32_t find_csel(uint32_t k)
{
    uint32_t b = 0;
    for (uint32_t h = M / 2; h; h /= 2)
        __asm__ volatile("cmp %w1, %w2\n\tcsel %w0, %w0, %w3, hi"
                         : "+r"(b) : "r"(a[b + h]), "r"(k), "r"(b + h) : "cc");
    return b;
}

#define LOOP(name, find, link) \
    static uint64_t name(void) \
    { \
        uint64_t sum = 0; \
        uint32_t last = 0; \
        for (uint32_t q = 0; q < Q; q++) sum += last = find(key[q] ^ (link)); \
        return sum; \
    }
LOOP(alone_branch, find_branch, last >> 31)     /* always 0, but the core has to wait for last */
LOOP(alone_csel, find_csel, last >> 31)
LOOP(batch_branch, find_branch, 0)
LOOP(batch_csel, find_csel, 0)

static double now(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec * 1e-9;
}
static void run(const char *name, uint64_t (*f)(void))
{
    printf("%-14s", name);
    uint64_t sum = 0;
    for (int i = 0; i < 5; i++) { double t = now(); sum = f(); printf(" %6.0f", (now() - t) * 1e9 / Q); }
    printf("  ns/search, sum %llu\n", (unsigned long long)sum);
}

int main(void)
{
    uint64_t s = 1;
    a = malloc((size_t)M * 4);
    if (!a) return 1;
    for (uint32_t i = 0; i < M; i++) a[i] = i * 64;
    for (uint32_t q = 0; q < Q; q++) { s ^= s << 13; s ^= s >> 7; s ^= s << 17; key[q] = (uint32_t)(s >> 32); }
    run("alone branch", alone_branch);
    run("alone csel", alone_csel);
    run("batch branch", batch_branch);
    run("batch csel", batch_csel);
}
```

</details>

<details>
<summary>extra.c — 데이터 크기, 들르는 순서, 다른 barrier와 명령, prefetch</summary>

```c title="extra.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define N (1u << 21)                        /* 2 M visits in every test */
struct rec { uint32_t next, value; char rest[120]; };
static struct rec *r;
static uint32_t *order;

static uint64_t list(void)
{
    uint64_t sum = 0;
    for (uint32_t i = order[0], n = 0; n < N; n++) { sum += r[i].value; i = r[i].next; }
    return sum;
}
/* The table loop with one extra asm statement and an optional prefetch `ahead` records early. */
#define TABLE(name, ahead, ins) \
    static uint64_t name(void) \
    { \
        uint64_t sum = 0; \
        for (uint32_t n = 0; n < N; n++) { \
            if (ahead && n + ahead < N) __builtin_prefetch(&r[order[n + ahead]]); \
            sum += r[order[n]].value; \
            __asm__ volatile(ins ::: "w8", "w9", "w10", "w11", "cc"); \
        } \
        return sum; \
    }
#define ADD400 ".rept 100\n\tadd w8, w8, #1\n\tadd w9, w9, #1\n\tadd w10, w10, #1\n\tadd w11, w11, #1\n\t.endr"
TABLE(table, 0, "")
TABLE(dmb_ish, 0, "dmb ish")
TABLE(dsb_sy, 0, "dsb sy")
TABLE(isb, 0, "isb")
TABLE(cmp48, 0, ".rept 48\n\tcmp w8, w9\n\t.endr")
TABLE(nop200, 0, ".rept 200\n\tnop\n\t.endr")
TABLE(add400, 0, ADD400)
TABLE(add400_ahead8, 8, ADD400)

static double now(void)                     /* CPU time of this program, not wall time */
{
    struct timespec t;
    clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t);
    return t.tv_sec * 1e9 + t.tv_nsec;
}
static volatile uint64_t sink;
static void run(const char *name, uint64_t (*f)(void))
{
    double best = 1e18;
    for (int k = 0; k < 7; k++) { double t = now(); sink = f(); t = (now() - t) / N; if (t < best) best = t; }
    printf("  %-14s %6.1f\n", name, best);
    fflush(stdout);
}
#define RUN(f) run(#f, f)

static uint64_t s = 1;
static uint32_t rnd(void) { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return (uint32_t)(s >> 33); }
static void shuffle(uint32_t *a, uint32_t n)
{
    for (uint32_t i = n - 1; i; i--) { uint32_t j = rnd() % (i + 1), x = a[i]; a[i] = a[j]; a[j] = x; }
}
static void link_records(uint32_t count)    /* chain the first `count` visits, repeat them up to N */
{
    for (uint32_t n = 0; n < count; n++) r[order[n]].next = order[(n + 1) % count];
    for (uint32_t n = count; n < N; n++) order[n] = order[n % count];
}

int main(void)
{
    const uint32_t pages = N / 128;         /* 128 records fill one 16 KB page */
    uint32_t *page = malloc(pages * 4);
    r = aligned_alloc(16384, (size_t)N * sizeof *r);
    order = malloc(N * 4);
    if (!page || !r || !order) return 1;
    memset(r, 0, (size_t)N * sizeof *r);

    const uint32_t sizes[] = { 128, 16384, N };
    for (int k = 0; k < 3; k++) {
        printf("random order, %u KB\n", sizes[k] / 8);
        for (uint32_t i = 0; i < sizes[k]; i++) order[i] = i;
        shuffle(order, sizes[k]);
        link_records(sizes[k]);
        RUN(list); RUN(table);
    }
    RUN(dmb_ish); RUN(dsb_sy); RUN(isb); RUN(cmp48); RUN(nop200); RUN(add400); RUN(add400_ahead8);

    puts("256 MB, random only inside each page");
    for (uint32_t p = 0; p < pages; p++) page[p] = p;
    shuffle(page, pages);
    for (uint32_t p = 0; p < pages; p++) {
        for (uint32_t i = 0; i < 128; i++) order[p * 128 + i] = page[p] * 128 + i;
        shuffle(order + p * 128, 128);
    }
    link_records(N);
    RUN(list); RUN(table);

    puts("256 MB, 64 pages in turn (few TLB misses)");
    for (uint32_t n = 0; n < N; n++) order[n] = page[n / 8192 * 64 + n % 64] * 128 + (n / 64 % 128) * 37 % 128;
    link_records(N);
    RUN(list); RUN(table);
}
```

</details>

<details>
<summary>model.py — in-order와 out-of-order의 대기 모델</summary>

out-of-order 쪽은 앞선 명령 128개까지를 봅니다. 이 수도 예로 고른 값입니다.

```python title="model.py"
"""Cycles per record on two toy cores. A miss takes 150 cycles, everything else 1."""
MISS = 150

def cycles(prog, window, misses):
    ready, retired, busy, start = {}, [], [], 0
    for n, (dst, src, kind) in enumerate(prog):
        t = n if window else start + 1                  # one new instruction per cycle
        if window and n >= window:
            t = max(t, retired[n - window])             # no room until the oldest one is done
        t = max([t] + [ready.get(s, 0) for s in src])   # wait for the inputs
        if kind == "miss":
            busy = sorted(b for b in busy if b > t)
            if len(busy) >= misses:
                t = busy[len(busy) - misses]            # wait for a free miss slot
            busy.append(t + MISS)
        start = t
        ready[dst] = t + (MISS if kind == "miss" else 1)
        retired.append(max(ready[dst], retired[-1] if retired else 0))
    return retired[-1]

def table(group, n=600):                                # `group` loads, then `group` additions
    prog = []
    for g in range(0, n, group):
        for i in range(g, g + group):
            prog += [(f"i{i}", [], "hit"), (f"v{i}", [f"i{i}"], "miss")]
        prog += [("sum", ["sum", f"v{i}"], "add") for i in range(g, g + group)]
    return prog

def chain(n=600):
    return [x for i in range(n) for x in ((f"i{i + 1}", [f"i{i}"], "miss"), ("sum", ["sum", f"i{i + 1}"], "add"))]

for name, prog in (("list", chain()), ("table, one at a time", table(1)), ("table, three at a time", table(3))):
    print(f"{name:24s} in-order {cycles(prog, 0, 3) / 600:6.1f}   out-of-order {cycles(prog, 128, 16) / 600:6.1f}")
```

</details>

## 정리

- miss의 수가 같아도 겹쳐 기다리는지에 따라 29배까지 달라졌습니다.
- 겹치려면 다음 주소를 앞에서 읽은 값 없이 알아야 합니다. 번호표를 두거나 시작점을 여러 개 둡니다.
- 분기가 다음 주소를 고르면 예측이 맞을 때만 겹칩니다. `csel`로 바꾸면 사슬이 되므로 둘 다 잽니다.
- 레코드마다 명령이 수백 개이거나 `isb`가 있으면 겹치지 않았습니다.
- in-order 코어에서는 load를 모아 놓아야 겹칠 수 있습니다. 한도는 동시에 기다릴 수 있는 miss의 수입니다.
- 밖에서 온 번호를 다루는 커널 코드는 `isb`가 아니라 `array_index_nospec()`을 씁니다.

다음 편은 [Cache 기초](/blog/embedded/performance-engineering/part2-05-cache-basics)입니다. 여기서 하나로 다룬 "메모리 대기"가 데이터의 크기에 따라 어떻게 달라지는지 봅니다.

## 관련 항목

- [2-03: Branch Prediction](/blog/embedded/performance-engineering/part2-03-branch-prediction) — 예측이 틀렸을 때의 비용
- [2-07: Cache Line 최적화](/blog/embedded/performance-engineering/part2-07-cache-line) — 배치를 바꿔 miss를 줄이는 방법과 prefetch 거리
- [3-01: Bus Architecture](/blog/embedded/performance-engineering/part3-01-bus-architecture) — 겹친 요청이 버스에서 얻는 대역폭

## 참고 자료

- Cortex-A72 Software Optimization Guide (UAN 0016A) 2.1, 3.8, 3.9, 4.1, 4.9절
- Cortex-A53 MPCore Technical Reference Manual (DDI 0500E) 1.3, 6.1절
- Linux v6.12 [`Documentation/staging/speculation.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/staging/speculation.rst), [`Documentation/admin-guide/hw-vuln/spectre.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/hw-vuln/spectre.rst), [`arch/arm64/include/asm/barrier.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/barrier.h)
- Arm A64 Instruction Set Architecture 2026-03, CSDB
- R. Wilhelm et al., "The Worst-Case Execution-Time Problem—Overview of Methods and Survey of Tools," *ACM TECS* 7(3), 2008 ([PDF](https://www.es.mdu.se/pdf_publications/1258.pdf)) 2.1.3절
