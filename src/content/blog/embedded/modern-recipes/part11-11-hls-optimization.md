---
title: "HLS 최적화 기법 — Pipeline·Unroll·Partition·Dataflow"
slug: "embedded/modern-recipes/part11-11-hls-optimization"
date: 2026-04-20T09:10:00
description: "PIPELINE II=1을 적었는데 II가 2로 나올 때 메모리 포트와 앞 결과를 기다리는 의존성 중 무엇이 막는지 가려냅니다. DEPENDENCE false로 경고만 없애면 C 시뮬레이션은 맞고 회로는 틀릴 수 있다는 것도 직접 쓴 RTL로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 133
tags: [recipes, fpga, hls, vitis]
topics: ["embedded"]
---

## 한 줄 요약

> **II=1이 안 나오면 먼저 이유가 메모리 포트인지, 앞 결과를 기다리는 의존성인지 가립니다.** 포트는 배열을 나누거나 읽는 횟수를 줄이면 풀립니다. 진짜 의존성은 `cyclic`으로 나눠도 남으므로 최근 결과를 기억하거나 합을 나눠야 합니다. 진짜 의존성에 `DEPENDENCE false`를 붙이면 경고는 사라지지만 틀린 회로가 나올 수 있습니다.

## II=1을 적었는데 2가 나옵니다

이미지의 밝기별 화소 수를 세는 histogram 커널입니다. loop의 일은 한 줄뿐입니다.

```cpp
for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
    hist[px[i]]++;
}
```

매 클록 화소 하나를 받고 싶어 `II=1`을 적었습니다. II(Initiation Interval)는 새 iteration을 시작하는 간격입니다. 그런데 이 loop는 메모리에서 읽고, 더하고, 다시 쓰는 데 2클록이 걸리면 II가 2가 됩니다. 검색하면 고치는 방법이 여럿 나옵니다. 배열을 나누라고도 하고, `DEPENDENCE` pragma를 붙이라고도 합니다. 화소 4,096개로 비교하면 이렇습니다.

| 방법 | II | C 시뮬레이션 | 회로가 잃은 화소(잡음) | 회로가 잃은 화소(단색) |
|---|---:|---|---:|---:|
| 그대로 두기 | 2 | 맞음 | 0 | 0 |
| `ARRAY_PARTITION type=cyclic` | 2 | 맞음 | 0 | 0 |
| `DEPENDENCE ... false` | 1 | **맞음** | **16** | **2,048** |
| 직전 결과를 레지스터에 두기 | 1 | 맞음 | 0 | 0 |

`cyclic`이나 `block`으로 나누는 방법은 이 loop의 II를 바꾸지 못합니다. 256칸을 모두 레지스터로 만드는 `complete`만 예외이고, 아래에서 다시 봅니다. `DEPENDENCE false`는 기다림을 없애 II를 1로 만들 수 있지만 화소를 잃고, C 시뮬레이션은 그것을 알려 주지 않습니다. 이 글은 왜 그런지, 그리고 내 loop가 어느 쪽인지 어떻게 아는지를 다룹니다. pragma가 각각 무엇인지는 [11-10](/blog/embedded/modern-recipes/part11-10-hls)에 있습니다.

### 무엇으로 돌렸나

**Vitis HLS는 이 글을 쓴 Mac에서 돌리지 못했습니다. 직접 합성해서 얻은 숫자는 이 글에 없습니다.**

- 표의 II는 아래의 짧은 계산기로 구했습니다.
- C 시뮬레이션은 `g++`로 돌렸습니다. `g++`는 HLS pragma를 무시합니다.
- 사라진 화소는 같은 일을 하는 Verilog 회로를 직접 써서 Icarus Verilog 13.0으로 셌습니다. HLS가 만드는 회로와 같다는 뜻은 아닙니다. 배열을 나눈 줄만은 회로를 따로 만들지 않았고, II가 2이면 순서가 그대로라는 데서 적은 값입니다.
- 사라진 화소 수는 메모리를 어떻게 놓았는지에 달려 있습니다. 읽기 1클록, 쓰기 1클록이고, 같은 클록에 같은 칸을 읽고 쓰면 옛 값이 읽힌다고 놓았습니다. 새 값이 읽히는 메모리라면 셋째 줄도 0개를 잃습니다. 거꾸로 읽기가 2클록이면 단색 이미지에서 2,730개를 잃습니다. 마지막 줄은 읽기가 1클록이면 어느 값이 읽혀도 맞습니다.
- 마지막 줄의 코드가 실제 Vitis HLS에서 II=1로 합성되는지는 확인하지 못했습니다.
- 도구의 동작과 로그는 AMD 문서 UG1399(Vitis HLS 사용 설명서)와 UG1448(메시지 설명서)의 2026.2판에서 확인했습니다.

## 이유는 둘이고 계산도 둘입니다

pipeline에서 II를 늘리는 대표적인 이유는 두 가지입니다.

- **포트가 모자랍니다.** 한 iteration이 배열을 세 번 읽는데 메모리에 포트가 둘이면, 접근을 다 하는 데 2클록이 듭니다. `접근 횟수 ÷ 포트 수`를 올림한 값이 II의 하한입니다.
- **앞 결과를 기다립니다.** 이번 iteration이 쓴 값을 다음 iteration이 읽는다면, 그 값이 나올 때까지 시작할 수 없습니다. `값이 나오는 데 걸리는 클록 ÷ 몇 iteration 뒤에 필요한지`를 올림한 값이 하한입니다. 뒤의 수를 거리(distance)라고 부릅니다.

둘 가운데 큰 쪽이 실제 하한입니다. UG1448의 "Cyclic Dependence" 절도 의존성 쪽을 같은 나눗셈으로 설명하고, LLVM의 pipeline 스케줄러도 두 값의 최댓값에서 시작합니다. 이 계산을 짧은 스크립트로 옮겼습니다.

```bash
python3 ii.py
```

```text
sum += m[i]+m[i-1]+m[i-2], one array               2
  m in 3 cyclic pieces                             1
8 reads in a row, 32 elements, one array           4
  8 block pieces                                   2
  4 cyclic pieces                                  1
m[i+1] = r*a; r = m[i]                             2
r = m[i]; m[i+1] = r*a                             4
hist[px]++                                         2
  last sum kept                                    1
  last sum kept, read takes 2 clocks               2
  all 256 bins in registers                        1
sum += x, 5 clocks, 1 partial sum(s)               5
sum += x, 5 clocks, 4 partial sum(s)               2
sum += x, 5 clocks, 5 partial sum(s)               1
clocks, 1000 rows x 8, II=1, depth 12          21000
  as one loop of 8000                           8013
```

들여쓴 줄은 바로 위 loop를 고친 결과입니다. 문서와 맞춰 볼 수 있는 줄이 셋 있습니다. UG1399는 첫 줄의 loop에 `Final II: 2`, `m[i+1] = r*a`의 두 순서에 각각 `Final II: 2`와 `Final II: 4`라는 로그를 싣습니다. 계산도 2, 2, 4입니다. 첫 줄은 두 포트를 모두 쓴 로그("Array Partitioning" 절)와 맞춘 것입니다. 둘째 loop의 로그에는 `distance = 1`이 찍히지만, 값이 `m`과 `r`을 차례로 거쳐 두 iteration 뒤의 곱셈으로 돌아오므로 계산에는 2를 넣었습니다. 곱셈 2클록은 문서가 두 예 가운데 하나에 적은 값입니다. 읽기와 쓰기 1클록씩은 이 글에서 정한 값이고, 셋째 로그의 4와 맞는 값이기도 합니다.

의존성 쪽 나눗셈은 회로로도 확인했습니다. 아래의 `tally.v`에서 클록 수를 2~5로, 기억하는 개수와 부분합의 수를 바꿔 가며 166가지를 돌렸습니다. II가 계산한 값 이상일 때만 모든 입력에서 결과가 맞았고, 그보다 작으면 틀리는 입력이 반드시 있었습니다.

이 값은 **하한**입니다. 실제 II는 더 클 수 있고, 클록 수는 디바이스와 목표 주파수에 따라 달라집니다. 읽기가 2클록이 되면 histogram의 계산도 3으로 바뀝니다.

### 로그에서 어느 쪽인지 봅니다

계산하기 전에 로그의 문장이 이유를 말해 줍니다. 번호는 버전마다 다르므로 문장으로 찾습니다.

| 로그의 문장 | 이유 | 먼저 해 볼 일 |
|---|---|---|
| `due to limited memory ports` (HLS 200-885, 옛 로그는 SCHED 204-69) | 포트 | 배열을 나누거나 읽는 횟수를 줄임 |
| `Unable to enforce a carried dependence constraint` (HLS 200-880). 옛 로그(SCHED 204-68)는 `carried dependency constraint` | 의존성 | 그 의존성이 진짜인지 확인 |
| `Potential resource conflict between fifo read operation` (HLS 200-2199) | stream 포트. 읽기 하나, 쓰기 하나뿐 | 한 번에 넓은 묶음으로 읽음 |

의존성 메시지에는 충돌한 두 연산의 줄 번호가, 포트 메시지에는 자리를 얻지 못한 연산의 줄 번호가 나옵니다. Schedule Viewer에서 같은 연산을 찾으면 초록색 점선은 iteration 사이의 데이터 의존성이고, 금색 선은 메모리 의존성입니다.

## 포트가 모자라면 배열을 나눕니다

연속한 원소 여덟 개를 한 iteration에 읽는 필터를 보겠습니다.

```cpp
for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
    int sum = 0;
    for (int j = 0; j < 8; j++)               // unrolled by the outer PIPELINE
        sum += coef[j] * buf[(i + j) & 31];
    out[i] = sum;
}
```

`PIPELINE`은 그 아래의 loop를 모두 펼칩니다. 안쪽 loop에 `UNROLL`을 적지 않아도 곱셈 여덟 개가 함께 돌고, 그만큼 `buf`와 `coef`도 한꺼번에 여덟 번 읽습니다. 그래서 펼치기와 배열 나누기는 늘 같이 봅니다. 작은 `coef`는 `complete`로 나눕니다.

`PIPELINE`은 데이터를 훑는 loop에 답니다. 함수 맨 위에 달면 `N`번 도는 loop까지 펼치려 합니다. `N`이 변수라면 펼칠 수 없어 pipeline을 만들지 못합니다.

`buf`는 나누는 방식에 따라 여덟 번의 읽기가 몰리는 정도가 다릅니다.

| `ARRAY_PARTITION` | 여덟 번의 읽기가 가는 곳 | 계산한 II |
|---|---|---:|
| 없음 | 배열 하나에 8번 | 4 |
| `type=block factor=8` | 네 개씩 이어진 조각이라 한 조각에 최대 4번 | 2 |
| `type=cyclic factor=4` | 돌아가며 나눈 조각마다 2번 | 1 |

조각마다 포트가 둘이라고 놓은 값입니다. 이어진 원소를 함께 읽을 때는 `cyclic`이 맞고, 조각 수는 `읽는 수 ÷ 포트 수`면 됩니다. `complete`는 원소마다 레지스터로 만들기 때문에 작은 배열에만 씁니다. `int` 1,024개를 `complete`로 나누면 레지스터가 32,768비트이고, 그 가운데 하나를 고르는 회로도 붙습니다.

나누기 전에 확인할 것이 세 가지 있습니다.

- **읽는 횟수를 줄일 수 있는지.** `m[i]`, `m[i-1]`, `m[i-2]`를 더하는 loop라면 앞의 두 값을 변수에 들고 있으면 됩니다. 그러면 iteration마다 한 번만 읽습니다. UG1399도 이 코드를 해결책으로 보여 줍니다.
- **인덱스가 변수 하나인지.** Vitis HLS는 두 접근의 거리가 상수일 때만 서로 다른 조각이라고 판단합니다. `A[i]`와 `A[i+3]`은 구분하지만 `A[i]`와 `A[j+1]`은 구분하지 못합니다.
- **정말 동시에 읽는지.** 배열을 나눠도 loop를 펼치지 않아 한 번에 하나씩 읽는다면 II는 그대로입니다.

## 의존성은 배열을 조각내도 남습니다

histogram으로 돌아갑니다. iteration마다 읽기 한 번과 쓰기 한 번이라, 읽기 포트와 쓰기 포트가 하나씩 있으면 포트는 모자라지 않습니다. 문제는 같은 밝기가 연달아 올 때입니다.

![같은 밝기의 화소 두 개를 셀 때, II=1이면 화소 0이 1을 쓰는 클록에 화소 1이 아직 0을 읽어 결과가 1이 된다. II=2이면 화소 1이 1을 읽어 결과가 2가 된다](/images/blog/modern-recipes/diagrams/part11-11-lost-pixel.svg)

그림에서 상자 안의 수는 그 칸에서 읽거나 쓴 값입니다. 화소 1은 화소 0이 쓴 값을 읽어야 합니다. `cyclic`으로 나눠도 같은 밝기는 같은 조각으로 가므로 기다리는 시간이 그대로입니다. 도구는 어떤 화소가 올지 모르니, 늘 이런 경우가 온다고 보고 II를 2로 잡습니다.

배열을 나눠서 풀리는 예외도 있습니다. 256칸을 `complete`로 모두 레지스터에 두면 읽기를 기다리지 않아 계산상 1이 됩니다. 대신 레지스터와 고르는 회로가 커집니다. 포트가 모자라서 기다리는 시간까지 길어진 경우에도 배열을 나누면 도움이 됩니다.

### `DEPENDENCE false`는 약속이지 해결이 아닙니다

```cpp
#pragma HLS DEPENDENCE variable=hist type=inter direction=RAW dependent=false
```

이 줄은 "앞 iteration이 쓴 값을 뒤 iteration이 읽는 일은 없다"고 도구에 약속합니다. histogram에서는 거짓 약속입니다. UG1399는 이럴 때 틀린 하드웨어가 나올 수 있다고 경고합니다. 기다리지 않는 회로를 만들어 네 가지 이미지를 넣어 봤습니다.

```bash
run() { iverilog -g2012 "${@/#/-Ptb.}" -o tally.vvp tally_tb.v tally.v && vvp -n tally.vvp; }
run II=2 D=2
run II=1 D=2
run II=1 D=2 KEEP=1
run II=1 D=3 KEEP=1
run II=2 D=3 KEEP=1
run II=1 D=3 KEEP=2
```

```text
II=2 D=2 KEEP=0: missing ramp 0, noise 0, stripes 0, flat 0, 8192 clocks
II=1 D=2 KEEP=0: missing ramp 0, noise 16, stripes 0, flat 2048, 4097 clocks
II=1 D=2 KEEP=1: missing ramp 0, noise 0, stripes 0, flat 0, 4097 clocks
II=1 D=3 KEEP=1: missing ramp 0, noise 22, stripes 2048, flat 0, 4098 clocks
II=2 D=3 KEEP=1: missing ramp 0, noise 0, stripes 0, flat 0, 8193 clocks
II=1 D=3 KEEP=2: missing ramp 0, noise 0, stripes 0, flat 0, 4098 clocks
```

`D`는 읽기를 시작한 뒤 새 합을 읽을 수 있을 때까지의 클록, `KEEP`은 레지스터에 남겨 두는 최근 결과의 수입니다. `missing`이 사라진 화소입니다. 둘째 줄이 `DEPENDENCE false`에 해당합니다.

- 단색 이미지(`flat`)는 절반을 잃습니다. 두 화소가 같은 값을 읽고 같은 값을 쓰기 때문입니다.
- 잡음 이미지(`noise`)는 4,096개 가운데 16개만 잃습니다. 이웃한 두 화소의 밝기가 우연히 같을 확률이 256분의 1이라 `4,095 ÷ 256`, 약 16번 일어납니다. 결과를 눈으로 보면 지나치기 쉽습니다.
- 0부터 255까지 반복하는 이미지(`ramp`)는 하나도 잃지 않습니다. **시험 입력이 이것뿐이면 틀린 회로도 통과합니다.**

C 시뮬레이션은 네 이미지에서 모두 맞습니다. C 코드는 한 화소를 끝내고 다음 화소로 가기 때문입니다.

```bash
g++ -std=c++17 -Wall -Wno-unknown-pragmas hist.cpp -o hist && ./hist
```

```text
ramp    wrong bins: hist_false 0, hist_keep 0
noise   wrong bins: hist_false 0, hist_keep 0
stripes wrong bins: hist_false 0, hist_keep 0
flat    wrong bins: hist_false 0, hist_keep 0
```

C/RTL co-simulation은 다릅니다. UG1399에 따르면 `false`로 적은 의존성이 실제로 거짓인지 검사해 경고를 냅니다. 다만 시뮬레이션에 넣은 입력에서만 볼 수 있으므로, 같은 값이 이어지는 입력을 시험에 꼭 넣습니다.

`false`가 맞는 경우도 있습니다. 두 접근이 코드 구조상 절대 겹치지 않는데 도구가 알아내지 못할 때입니다. UG1399의 histogram 예제가 그렇습니다. 같은 밝기가 이어지는 동안은 변수에만 세고, 밝기가 바뀔 때 이전 밝기의 칸에 쓰고 새 밝기의 칸을 읽습니다. 두 칸은 `if (old == val)`의 `else` 안에서만 쓰이므로 한 iteration 안에서는 늘 다릅니다. 그래서 `type=intra`에 `dependent=false`를 적습니다. iteration 사이의 의존성(`inter`)은 그대로 둡니다. "이 데이터에서는 아마 안 겹친다"는 이유가 되지 않습니다.

### 직전 결과를 들고 있으면 기다릴 필요가 없습니다

메모리에서 읽은 값이 낡았을 수 있는 경우는 직전 화소와 밝기가 같을 때뿐입니다. 그때는 방금 구한 합을 레지스터에서 가져옵니다.

```cpp
void hist_keep(const uint8_t px[N], uint32_t hist[256]) {
#pragma HLS DEPENDENCE variable=hist type=inter direction=RAW distance=2 dependent=true
    int last_bin = -1;
    uint32_t last_sum = 0;
    for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
        int bin = px[i];
        uint32_t sum = hist[bin];
        if (bin == last_bin) sum = last_sum;      // the memory may still hold the old value
        sum++;
        hist[bin] = sum;
        last_bin = bin;
        last_sum = sum;
    }
}
```

도구는 이 코드를 봐도 직전 화소의 문제가 풀렸다는 것을 모를 수 있어 pragma로 알려 줍니다. 여기서 `false` 대신 **`distance=2`와 `true`** 를 적었습니다. "바로 앞은 걱정하지 않아도 되지만, 두 개 앞이 쓴 값은 꼭 지켜라"라는 뜻입니다.

이 차이는 메모리가 예상보다 느릴 때 드러납니다. 주파수를 높여 읽기가 2클록이 되면 `D`는 3이고, 결과 하나만 기억해서는 두 화소 앞의 값이 아직 메모리에 없습니다. 위 출력의 넷째 줄이 그 경우입니다. 두 밝기가 번갈아 나오는 줄무늬(`stripes`)에서 절반이 사라집니다.

- `false`였다면 도구는 이 회로를 그대로 만들 수 있습니다.
- `distance=2`라면 의존성이 남아 있으므로 II를 2로 늘려야 합니다. 다섯째 줄처럼 느리지만 맞습니다. 이것은 이 글의 회로와 pragma의 뜻에서 끌어낸 결론이고, 도구로 합성해 본 것은 아닙니다.
- 다시 1로 만들려면 최근 결과를 두 개 기억하고 `distance=3`을 적습니다. 여섯째 줄입니다.

기억할 개수는 `D - 1`입니다. 개수가 늘수록 비교하고 고르는 회로가 길어져 타이밍이 나빠질 수 있으므로, 합성 보고서에서 II와 Slack을 함께 봅니다.

### 덧셈 자체가 느리면 합을 나눕니다

float 덧셈처럼 더하는 데 여러 클록이 걸리면 직전 결과도 아직 없으므로 들고 있을 수가 없습니다. 이때는 합을 여러 개로 나눠 거리를 늘립니다. 읽어서 더하고 다시 쓰기까지 5클록이 걸리는 회로로 1부터 64까지 더했습니다. 앞에서 정한 `run`을 이어서 씁니다.

```bash
run II=5 D=5 LANES=1
run II=2 D=5 LANES=4
run II=1 D=5 LANES=4
run II=1 D=5 LANES=5
```

```text
II=5 D=5 LANES=1: missing 0 of 2080, 320 clocks
II=2 D=5 LANES=4: missing 0 of 2080, 131 clocks
II=1 D=5 LANES=4: missing 976 of 2080, 68 clocks
II=1 D=5 LANES=5: missing 0 of 2080, 68 clocks
```

부분합이 넷이면 5 ÷ 4를 올림한 2가 II입니다. 1로 줄이면 합이 틀립니다. 다섯 이상이어야 매 클록 하나씩 받습니다. 코드로는 이렇게 씁니다.

```cpp
float acc[8] = {0};                           // more parts than the clocks of one addition
#pragma HLS ARRAY_PARTITION variable=acc type=complete
for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
    acc[i % 8] += x[i];
}
float sum = 0;
for (int k = 0; k < 8; k++) sum += acc[k];    // join the parts once at the end
```

8은 덧셈의 클록 수보다 크고 나머지를 구하기 쉬운 수입니다. 같은 칸은 여덟 iteration 뒤에야 다시 쓰므로, 도구가 이 거리를 알아내지 못하면 `distance=8`을 적을 수 있습니다.

UG1399는 Versal이 아닌 디바이스에서 표준 정밀도 float 누적의 II가 보통 3에서 5 사이라고 적습니다. float은 더하는 순서가 바뀌면 결과도 조금 달라지므로 도구가 알아서 나눠 주지 않습니다. 코드를 바꾸지 않는 길도 있습니다. Versal이 아닌 디바이스에는 정수 누산기를 쓰는 low-precision 누적이 있어 II=1이 됩니다. 대신 자원을 표준 정밀도의 약 3배 쓰고, 결과가 C 시뮬레이션과 다를 수 있습니다. 실제로 얼마나 달라지는지는 [11-10의 실행 결과](/blog/embedded/modern-recipes/part11-10-hls#누적-loop가-ii1을-못-맞추는-경우)에 있습니다.

이어지는 덧셈이 **한 iteration 안에만** 있다면 II와 상관이 없습니다. 필터의 곱 여덟 개를 차례로 더하는 식이라면 첫 결과가 늦게 나올 뿐입니다.

## II=1인데도 느리거나 타이밍이 안 맞습니다

보고서의 II가 1이어도 끝이 아닙니다. 네 가지를 이어서 봅니다.

**Slack이 음수인지 봅니다.** `II=1`을 적으면 도구는 II를 먼저 지키고 타이밍은 나중에 맞춥니다. UG1448에 따르면 이 상태에서는 타이밍 때문에 II가 늘지 않고, 대신 클록 주기가 길어집니다. 그래서 II=1이 나와도 목표 주파수로는 못 돌 수 있습니다. HLS의 추정은 보수적이므로 마지막 판단은 Vivado의 배치·배선 결과로 합니다([11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)).

**필요한 속도를 계산합니다.** 1080p60은 초당 1920 × 1080 × 60 = 124,416,000화소입니다. II=1이어도 100 MHz로는 모자라고, 약 124.4 MHz 이상이 필요합니다. 화면 밖 구간까지 처리하면 더 필요합니다.

**짧은 loop를 여러 번 도는지 봅니다.** pipeline은 들어갈 때마다 채우고 비우는 시간이 듭니다. iteration 하나가 끝나는 데 걸리는 클록을 깊이라고 합니다. 깊이가 12이고 8번 도는 loop는 `7 + 12 = 19`클록이고, 들어가고 나오는 데 1클록씩 더 든다고 놓으면 21클록입니다. 이것을 1,000줄 반복하면 21,000클록입니다. 8,000번 도는 loop 하나로 합치면 `7,999 + 12 + 2`로 8,013클록입니다. UG1399의 `LOOP_FLATTEN` 절은 바깥 loop 안에 안쪽 loop 하나만 있을 때 도구가 합칠 수 있다고 적습니다. 바깥 loop의 pipeline은 안쪽 loop를 모두 펼치므로, 큰 loop를 품은 함수 맨 위에 `PIPELINE`을 달아서 해결하려 하면 안 됩니다.

**데이터가 제때 오는지 봅니다.** 합성 보고서는 외부 메모리의 실제 지연을 모릅니다. `m_axi`의 지연은 정해 둔 값으로 가정하고 일정을 잡습니다. 기본값은 Vitis Kernel flow에서 64클록이고, Vivado IP flow에서는 0(자동)입니다. 실제 지연이 가정보다 길면 pipeline이 멈춥니다. 확인할 곳은 이렇습니다.

- `M_AXI Burst Information`에서 burst로 묶이지 못한 접근과 이유를 봅니다. 주소가 이어지지 않거나 접근이 `if` 안에 있으면 묶이지 않을 수 있습니다.
- 배열 두 개를 같은 `bundle`에 두면 읽기 통로 하나를 나눠 씁니다. iteration마다 둘 다 읽으면 여기서도 포트가 모자랍니다. `bundle`을 나눕니다.
- co-simulation 보고서는 넣은 데이터로 잰 지연과 II를 보여 줍니다. 합성 보고서와 다를 수 있습니다. 실제 DDR의 지연은 보드에서 확인합니다.

## line buffer와 DATAFLOW에도 같은 기준을 씁니다

### line buffer: 읽는 횟수를 줄입니다

이웃 화소를 읽는 3×3 필터를 화소마다 아홉 번 읽으면 포트가 크게 모자랍니다. 위의 두 줄과 최근 아홉 화소를 들고 있으면, 새로 읽는 것은 입력 하나와 저장해 둔 두 줄에서 하나씩입니다.

<details>
<summary>line buffer — 3×3 Sobel에서 읽는 횟수 줄이기</summary>

3×3 필터는 화소마다 아홉 값을 봅니다. 프레임을 메모리에서 아홉 번 읽는 대신, 위의 두 줄만 `line`에 두고 최근 아홉 화소는 레지스터 `win`에 둡니다. 새로 읽는 것은 입력 하나와 `line`의 두 줄에서 하나씩입니다.

```cpp title="sobel.cpp"
#include <cstdint>
#include <cstdlib>
#include <hls_stream.h>
constexpr int MAX_W = 1920;

void sobel(hls::stream<uint8_t> &in, hls::stream<uint8_t> &out, int H, int W) {
#pragma HLS INTERFACE mode=axis port=in
#pragma HLS INTERFACE mode=axis port=out
    static uint8_t line[2][MAX_W];                  // the two rows above
#pragma HLS ARRAY_PARTITION variable=line type=complete dim=1
    uint8_t win[3][3] = {};
#pragma HLS ARRAY_PARTITION variable=win type=complete dim=0
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) {
#pragma HLS PIPELINE II=1
            uint8_t p = in.read();
            for (int j = 0; j < 3; j++)             // shift the window left
                for (int i = 0; i < 2; i++) win[j][i] = win[j][i + 1];
            win[0][2] = line[0][x];                 // row y-2
            win[1][2] = line[1][x];                 // row y-1
            win[2][2] = p;                          // row y
            line[0][x] = win[1][2];
            line[1][x] = p;
            int gx = win[0][2] + 2 * win[1][2] + win[2][2] - win[0][0] - 2 * win[1][0] - win[2][0];
            int gy = win[2][0] + 2 * win[2][1] + win[2][2] - win[0][0] - 2 * win[0][1] - win[0][2];
            int g = std::abs(gx) + std::abs(gy);
            out.write(y < 2 || x < 2 ? 0 : g > 255 ? 255 : g);   // centre is (y-1, x-1)
        }
    }
}
```

- `line`은 `dim=1`로 나눠 두 줄을 따로 둡니다. 줄마다 iteration에 읽기 하나와 쓰기 하나입니다.
- 같은 열은 한 줄 뒤에야 다시 나옵니다. 거리가 `W`라서, 도구가 의존성 때문에 II를 늘린다면 `W`의 최솟값을 근거로 `distance`를 적을 수 있습니다.
- 출력은 중심 화소보다 한 줄, 한 칸 늦습니다. 출력 (y, x)의 중심은 (y-1, x-1)이고, 처음 두 줄과 두 칸에는 0을 냅니다.

이미지 전체로 직접 계산한 값과 비교했습니다. 아래의 `hls_stream.h`는 Vitis HLS 없이 돌리려고 짧게 만든 대체 파일입니다. 합성할 때는 AMD의 파일을 씁니다.

```bash
g++ -std=c++17 -Wall -Wno-unknown-pragmas -I. sobel.cpp sobel_tb.cpp -o sobel && ./sobel
```

```text
sobel 64x48: 2852 outputs checked, 0 wrong
```

```cpp title="hls_stream.h"
// Stand-in for a run without Vitis HLS. Use AMD's hls_stream.h for synthesis.
#pragma once
#include <cassert>
#include <queue>
namespace hls {
template <class T> struct stream {
    std::queue<T> q;
    void write(T v) { q.push(v); }
    T read() { assert(!q.empty()); T v = q.front(); q.pop(); return v; }
};
}
```

```cpp title="sobel_tb.cpp"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <hls_stream.h>
void sobel(hls::stream<uint8_t> &in, hls::stream<uint8_t> &out, int H, int W);

int main() {
    constexpr int H = 48, W = 64;
    static uint8_t img[H][W];
    hls::stream<uint8_t> in, out;
    for (auto &row : img) for (auto &p : row) in.write(p = rand());
    sobel(in, out, H, W);
    int checked = 0, wrong = 0;
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
        int got = out.read();
        if (y < 2 || x < 2) continue;
        int gx = 0, gy = 0;                          // the same filter on the whole image
        for (int d = -1; d <= 1; d++) {
            int k = d ? 1 : 2;
            gx += k * (img[y - 1 + d][x] - img[y - 1 + d][x - 2]);
            gy += k * (img[y][x - 1 + d] - img[y - 2][x - 1 + d]);
        }
        int want = std::abs(gx) + std::abs(gy);
        checked++;
        wrong += got != (want > 255 ? 255 : want);
    }
    printf("sobel %dx%d: %d outputs checked, %d wrong\n", W, H, checked, wrong);
}
```

</details>

### DATAFLOW: 가장 느린 단계가 속도를 정합니다

여러 단계를 동시에 돌리려면 함수에 `DATAFLOW`를 달고 단계 사이를 stream으로 잇습니다.

```cpp
void pipeline(hls::stream<rgb_t> &in, hls::stream<uint8_t> &out, int H, int W) {
#pragma HLS DATAFLOW
    hls::stream<uint8_t> s1, s2;
#pragma HLS STREAM variable=s1 depth=1024
#pragma HLS STREAM variable=s2 depth=1024
    rgb_to_gray(in, s1, H * W);
    blur(s1, s2, H, W);
    edge(s2, out, H, W);
}
```

- **전체 속도는 가장 느린 단계를 따릅니다.** 한 단계의 II가 2라면 다른 단계를 1로 만들어도 매 클록 받을 수 없습니다.
- **FIFO는 몰아서 나오는 양을 담아야 합니다.** 너무 얕으면 앞 단계가 멈추고, 갈라졌다가 다시 만나는 구조에서는 서로 기다리며 deadlock이 될 수 있습니다. UG1399는 오가는 데이터 전체를 담는 깊이에서 시작해 co-simulation이 통과하는 동안 줄이라고 권합니다. 위의 1024는 예시입니다.
- **배열과 stream 채널은 쓰는 쪽 하나, 읽는 쪽 하나입니다.** 배열 하나를 두 단계가 읽어야 한다면 `bind_storage`의 `type=ram_1wnr`로 지정합니다.
- **deadlock은 C 시뮬레이션에서 보이지 않습니다.** UG1399는 C/RTL co-simulation이나 완성된 시스템에서만 드러난다고 적습니다.

## 증상에서 거꾸로 찾기

| 증상 | 가능한 이유 | 할 일 | 소용없는 일 |
|---|---|---|---|
| II가 크고 `limited memory ports` | 한 iteration의 접근이 많음 | `cyclic`으로 나누기, 값을 변수에 들고 있기 | `DEPENDENCE` |
| II가 크고 `carried dependence`, 배열 | 앞 iteration이 쓴 칸을 읽음 | 최근 결과 기억, 작은 배열은 `complete` | `cyclic`, `block`으로 나누기 |
| II가 크고 `carried dependence`, 누적 변수 | 덧셈이 여러 클록 | 부분합, 고정소수점 | 입력 배열 나누기 |
| II=1, Slack 음수 | 한 클록에 할 일이 많음 | 경로 줄이기, 목표 II나 주파수 낮추기 | `PIPELINE`을 더 달기 |
| II=1, 전체는 느림 | 짧은 loop 반복, 외부 메모리 대기 | loop 합치기, burst 확인 | `UNROLL`을 더 달기 |
| C 시뮬레이션은 맞고 회로는 틀림 | 거짓 `DEPENDENCE`, 겹치는 `m_axi` 포인터 | pragma를 빼고 비교, 같은 값이 이어지는 입력. 포인터는 `ALIAS`로 거리를 알림([11-10](/blog/embedded/modern-recipes/part11-10-hls#자주-보는-함정)) | 최적화 단계 바꾸기 |

## 전체 코드로 재현하기

파일을 한 디렉터리에 두고 본문의 명령을 실행합니다.

<details>
<summary>ii.py — 포트와 의존성으로 II의 하한 계산</summary>

```python title="ii.py"
# Smallest II that the memory ports and the loop-carried dependencies allow.
from collections import Counter
from math import ceil

def ports(offsets, size, kind="cyclic", factor=1, per_bank=2):
    """An iteration reads array[i + o] for each offset o. per_bank: ports of one piece."""
    block = ceil(size / factor)
    bank = (lambda k: k % factor) if kind == "cyclic" else (lambda k: k // block)
    busiest = max(max(Counter(bank(i + o) for o in offsets).values()) for i in range(size - max(offsets)))
    return ceil(busiest / per_bank)

def loop(clocks, distance=1):
    """A value takes `clocks` to be ready and is needed `distance` iterations later."""
    return ceil(clocks / distance)

def total(outer, trip, ii, depth):
    """Clocks of a pipelined loop inside a plain loop: one clock to enter, one to leave."""
    return outer * ((trip - 1) * ii + depth + 2)

show = lambda text, value: print(f"{text:46}{value:>6}")
READ, MUL, WRITE = 1, 2, 1
show("sum += m[i]+m[i-1]+m[i-2], one array", ports(range(3), 120))
show("  m in 3 cyclic pieces", ports(range(3), 120, "cyclic", 3))
show("8 reads in a row, 32 elements, one array", ports(range(8), 32))
show("  8 block pieces", ports(range(8), 32, "block", 8))
show("  4 cyclic pieces", ports(range(8), 32, "cyclic", 4))
show("m[i+1] = r*a; r = m[i]", loop(MUL + WRITE + READ, 2))
show("r = m[i]; m[i+1] = r*a", loop(READ + MUL + WRITE, 1))
show("hist[px]++", loop(READ + WRITE))
show("  last sum kept", loop(READ + WRITE, 2))
show("  last sum kept, read takes 2 clocks", loop(2 + WRITE, 2))
show("  all 256 bins in registers", loop(WRITE))
for parts in 1, 4, 5:
    show(f"sum += x, 5 clocks, {parts} partial sum(s)", loop(5, parts))
show("clocks, 1000 rows x 8, II=1, depth 12", total(1000, 8, 1, 12))
show("  as one loop of 8000", total(1, 8000, 1, 12))
```

</details>

<details>
<summary>hist.cpp — 두 가지 histogram과 C 시뮬레이션</summary>

```cpp title="hist.cpp"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
constexpr int N = 4096;

// Wrong promise: "no iteration needs a sum written by another iteration".
void hist_false(const uint8_t px[N], uint32_t hist[256]) {
#pragma HLS DEPENDENCE variable=hist type=inter direction=RAW dependent=false
    for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
        hist[px[i]]++;
    }
}

// Keeps the last sum in registers, so memory is needed only from two pixels back.
void hist_keep(const uint8_t px[N], uint32_t hist[256]) {
#pragma HLS DEPENDENCE variable=hist type=inter direction=RAW distance=2 dependent=true
    int last_bin = -1;
    uint32_t last_sum = 0;
    for (int i = 0; i < N; i++) {
#pragma HLS PIPELINE II=1
        int bin = px[i];
        uint32_t sum = hist[bin];
        if (bin == last_bin) sum = last_sum;      // the memory may still hold the old value
        sum++;
        hist[bin] = sum;
        last_bin = bin;
        last_sum = sum;
    }
}

#ifndef __SYNTHESIS__
int main() {
    const char *name[] = {"ramp", "noise", "stripes", "flat"};
    for (int kind = 0; kind < 4; kind++) {
        static uint8_t px[N];
        uint32_t gold[256] = {}, a[256] = {}, b[256] = {};
        for (int i = 0; i < N; i++) {
            px[i] = kind == 0 ? i : kind == 1 ? rand() : kind == 2 ? (i % 2 ? 200 : 50) : 128;
            gold[px[i]]++;
        }
        hist_false(px, a);
        hist_keep(px, b);
        int wrong_a = 0, wrong_b = 0;
        for (int k = 0; k < 256; k++) { wrong_a += a[k] != gold[k]; wrong_b += b[k] != gold[k]; }
        printf("%-7s wrong bins: hist_false %d, hist_keep %d\n", name[kind], wrong_a, wrong_b);
    }
}
#endif
```

</details>

<details>
<summary>tally.v — 읽고 더해서 쓰는 회로</summary>

```verilog title="tally.v"
// bin[idx] += val. A new item may enter every clock; its sum can be read D clocks later.
// KEEP: the latest KEEP sums also stay in registers and are compared with idx.
module tally #(parameter D = 2, KEEP = 0) (
    input wire clk, input wire valid, input wire [7:0] idx, input wire [31:0] val
);
    reg [31:0] mem [0:255];                                         // one read port, one write port
    reg v [0:7]; reg [7:0] a [0:7]; reg [31:0] x [0:7], q [0:7];    // items on their way
    reg kv [0:7]; reg [7:0] ka [0:7]; reg [31:0] ks [0:7];          // latest sums, newest first
    reg [31:0] sum;
    integer i;
    initial for (i = 0; i < 8; i = i + 1) begin v[i] = 0; kv[i] = 0; end
    always @(posedge clk) begin
        v[1] <= valid; a[1] <= idx; x[1] <= val; q[1] <= mem[idx];  // read
        for (i = 2; i < 8; i = i + 1) begin
            v[i] <= v[i-1]; a[i] <= a[i-1]; x[i] <= x[i-1]; q[i] <= q[i-1];
        end
        if (v[D-1]) begin                                           // add and write
            sum = q[D-1];
            for (i = KEEP - 1; i >= 0; i = i - 1)
                if (kv[i] && ka[i] == a[D-1]) sum = ks[i];          // the newest match wins
            sum = sum + x[D-1];
            mem[a[D-1]] <= sum;
            kv[0] <= 1; ka[0] <= a[D-1]; ks[0] <= sum;
            for (i = 1; i < 8; i = i + 1) begin
                kv[i] <= kv[i-1]; ka[i] <= ka[i-1]; ks[i] <= ks[i-1];
            end
        end
    end
endmodule
```

같은 클록에 같은 칸을 읽고 쓰면 읽는 쪽은 옛 값을 받는다고 놓았습니다. 실제 block RAM에서는 설정에 따라 다를 수 있습니다.

</details>

<details>
<summary>tally_tb.v — II마다 하나씩 넣고 사라진 수를 세기</summary>

```verilog title="tally_tb.v"
// Sends one item every II clocks and reports how much is missing from the bins.
module tb;
    parameter II = 1, D = 2, KEEP = 0, LANES = 0;           // LANES: number of partial sums
    reg clk = 0, valid = 0; reg [7:0] idx = 0; reg [31:0] val = 0;
    always #5 clk = ~clk;
    tally #(.D(D), .KEEP(KEEP)) dut (.clk(clk), .valid(valid), .idx(idx), .val(val));
    integer kind, n, i, k, seed, clocks, missing [0:4], gold [0:255];
    initial begin
        for (kind = (LANES ? 4 : 0); kind < (LANES ? 5 : 4); kind = kind + 1) begin
            for (k = 0; k < 256; k = k + 1) begin gold[k] = 0; dut.mem[k] = 0; end
            for (k = 0; k < 8; k = k + 1) dut.kv[k] = 0;
            n = LANES ? 64 : 4096; seed = 1; clocks = 0; missing[kind] = 0;
            for (i = 0; i < n; i = i + 1) begin
                case (kind)
                    0: idx = i;                     // ramp: 0, 1, ... 255, 0, ...
                    1: idx = $urandom(seed);        // noise
                    2: idx = i % 2 ? 200 : 50;      // stripes: two values in turn
                    3: idx = 128;                   // flat
                    4: idx = i % LANES;             // running sum, split into LANES parts
                endcase
                val = LANES ? i + 1 : 1;
                gold[idx] = gold[idx] + val;
                valid = 1; tick(1); valid = 0;
                if (i < n - 1) tick(II - 1);
            end
            tick(D - 1);
            for (k = 0; k < 256; k = k + 1) missing[kind] = missing[kind] + gold[k] - dut.mem[k];
        end
        if (LANES) $display("II=%0d D=%0d LANES=%0d: missing %0d of 2080, %0d clocks", II, D, LANES, missing[4], clocks);
        else $display("II=%0d D=%0d KEEP=%0d: missing ramp %0d, noise %0d, stripes %0d, flat %0d, %0d clocks",
                      II, D, KEEP, missing[0], missing[1], missing[2], missing[3], clocks);
        $finish(0);
    end
    task tick(input integer count);
        repeat (count) begin @(posedge clk); #1 clocks = clocks + 1; end
    endtask
endmodule
```

</details>

## 정리

- II가 크면 로그 문장으로 포트인지 의존성인지 가립니다. 포트는 `접근 횟수 ÷ 포트 수`, 의존성은 `걸리는 클록 ÷ 거리`가 하한입니다.
- 이어진 원소를 함께 읽으면 `cyclic`으로 나눕니다. 같은 칸을 기다리는 의존성은 `cyclic`이나 `block`으로 나눠도 그대로입니다.
- 메모리가 늦으면 최근 결과를 레지스터에 두고, 덧셈이 늦으면 부분합으로 나눕니다.
- `DEPENDENCE`에는 `false`보다 `distance`를 먼저 검토합니다. 메모리가 예상보다 느려져도 틀리는 대신 느려집니다.
- C 시뮬레이션은 거짓 약속을 잡지 못합니다. 같은 값이 이어지는 입력으로 co-simulation을 돌립니다.
- II=1이면 Slack, 전체 클록, 외부 메모리 대기를 이어서 봅니다.

다음 편은 [Vitis AI](/blog/embedded/modern-recipes/part11-12-vitis-ai)입니다. loop마다 회로를 새로 만드는 대신, 정해진 가속기 하나에 명령을 바꿔 넣어 신경망을 돌리는 방법을 다룹니다.

## 참고 자료

- AMD [UG1399, Vitis High-Level Synthesis User Guide](https://docs.amd.com/r/en-US/ug1399-vitis-hls) 2026.2: Managing Pipeline Dependencies, Array Accesses and Performance, Array Partitioning, Floats and Doubles, Dependence, Loop_flatten, Schedule Viewer, Synthesis Summary, Options for Controlling AXI4 Burst Behavior, Preconditions and Limitations of Burst Transfer, Configuring Dataflow Memory Channels, WYSIWYG Coding Style, Verification of DATAFLOW and DEPENDENCE, Analyzing RTL Simulations
- AMD [UG1448, Vitis HLS Messaging](https://docs.amd.com/r/en-US/ug1448-hls-guidance) 2026.2: Cyclic Dependence, Pipeline II Violations
- R. Kastner, J. Matai, S. Neuendorffer, [Parallel Programming for FPGAs](https://arxiv.org/abs/1805.03648) 8.2~8.3절: histogram의 의존성과 `distance=2`
- LLVM 21.1.0 [`MachinePipeliner.cpp`](https://github.com/llvm/llvm-project/blob/llvmorg-21.1.0/llvm/lib/CodeGen/MachinePipeliner.cpp): `calculateResMII`, `calculateRecMII`, `setMII`

## 관련 항목

- [11-10: Vitis HLS](/blog/embedded/modern-recipes/part11-10-hls) — pragma의 뜻과 C 시뮬레이션
- [11-02: Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) — 타이밍 리포트가 검사하지 않은 것
- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — burst와 읽기·쓰기 통로
- [11-13: OpenCL on FPGA](/blog/embedded/modern-recipes/part11-13-opencl-fpga) — `ivdep`를 잘못 적었을 때 생기는 같은 함정
- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — float 모델을 INT8로 바꾼 뒤 답이 달라진 원인 찾기
- [CPU 파이프라인 분석](/blog/embedded/performance-engineering/part2-01-pipeline) — CPU에서 합을 몇 개로 나눌지 정하는 같은 계산
