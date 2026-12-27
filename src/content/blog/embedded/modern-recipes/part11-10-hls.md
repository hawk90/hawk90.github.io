---
title: "Vitis HLS 분석 — Pragma·Pipeline II·Dataflow 실전 감각"
slug: "embedded/modern-recipes/part11-10-hls"
date: 2026-04-20T09:09:00
description: "PC에서 맞던 C++ 필터를 Vitis HLS로 옮길 때 C 시뮬레이션이 잡는 실수와 놓치는 실수를 나눕니다. 넘치는 출력을 통과시키는 testbench와 FIFO가 얕아 멈추는 회로를 직접 돌리고, 필요한 속도에서 pragma를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 132
tags: [recipes, hls, vitis, fpga, pipeline, dataflow]
topics: ["embedded"]
---

## 한 줄 요약

> **C 시뮬레이션은 계산이 맞는지만 봅니다. 회로가 제때 끝나는지, 멈추지 않는지는 보지 않습니다.** 계산도 정답을 다른 방법으로 구하고 큰 입력까지 넣어야 믿을 수 있습니다. 속도는 합성 보고서에서, 멈춤은 C/RTL co-simulation에서 확인합니다.

## PC에서 맞던 필터를 회로로 옮깁니다

ADC가 보내는 16비트 샘플에서 DC 성분을 빼고 저역 통과 필터를 거는 코드가 있습니다. PC에서 결과를 확인했고, 이제 FPGA에 넣으려고 합니다. 회로는 100 MHz로 돌고 샘플도 초당 1억 개, 곧 클록마다 하나씩 들어옵니다.

HLS(High-Level Synthesis)는 C++ 함수를 RTL(Register Transfer Level, 레지스터와 그 사이의 논리로 적은 회로)로 바꿔 줍니다. AMD의 도구가 Vitis HLS입니다. 순서는 이렇습니다.

1. **C 시뮬레이션**: C++ 코드를 PC에서 그냥 실행해 답을 봅니다.
2. **C synthesis**: RTL을 만들고, 속도와 자원의 추정값을 보고서로 냅니다.
3. **C/RTL co-simulation**: 같은 testbench(입력을 넣고 답을 비교하는 시험 프로그램)로 만들어진 RTL을 돌립니다.

1번이 통과하면 거의 끝난 것처럼 보입니다. 그런데 이 필터에 흔한 실수 두 개를 넣고 1번을 돌리면 둘 다 통과할 수 있습니다.

| 실수 | C 시뮬레이션 | 실제로 일어나는 일 |
|---|---|---|
| 출력을 16비트로 자를 때 넘침 | 정답을 같은 식으로 구하면 **0개 틀림** | 2,048개 중 378개가 틀리고, 가장 큰 오차는 65,357 |
| 갈라진 길의 FIFO가 얕음 | **통과** | 직접 쓴 Verilog 모델에서 샘플 2개를 받고 영원히 멈춤 |

이 글은 두 실수를 따라가며 단계마다 무엇을 믿을 수 있는지 정리합니다. II(Initiation Interval)가 목표대로 안 나올 때의 해결법은 [다음 편](/blog/embedded/modern-recipes/part11-11-hls-optimization)에서 다룹니다.

### 무엇으로 돌렸나

**Vitis HLS는 이 글을 쓴 Mac에서 돌리지 못했습니다. 합성 결과와 co-simulation 결과는 이 글에 없습니다.** C 시뮬레이션은 AMD가 공개한 헤더 [`ap_int.h`·`ap_fixed.h`](https://github.com/Xilinx/HLS_arbitrary_Precision_Types)와 [`hls_stream.h`](https://github.com/Xilinx/hls-lib-stream)를 g++ 16.2로 빌드해 돌렸습니다. 멈추는 회로는 같은 구조를 Verilog로 직접 써서 Icarus Verilog 13.0으로 돌렸으므로, HLS가 만드는 회로와 클록 수까지 같지는 않습니다. 도구의 동작은 AMD UG1399(Vitis HLS 사용 설명서) 2026.2판에서 확인했습니다.

## C++ 함수는 이렇게 회로가 됩니다

필터의 최상위 함수는 네 단계를 stream으로 잇습니다. `split`이 샘플을 두 길로 복사하고(stream 하나는 쓰는 단계도 읽는 단계도 하나씩이어야 해서, 두 단계가 같은 stream을 함께 읽을 수 없습니다), `average`가 64개의 평균을 구하고, `subtract`가 원래 샘플에서 평균을 뺍니다. 마지막 `fir`가 필터입니다.

```cpp
void filter(hls::stream<int16_t> &in, hls::stream<int16_t> &out) {
#pragma HLS INTERFACE mode=axis port=in
#pragma HLS INTERFACE mode=axis port=out
#pragma HLS INTERFACE mode=s_axilite port=return
#pragma HLS DATAFLOW
    hls::stream<int16_t> copy, to_mean, mean;
    hls::stream<centred_t> centred;
#pragma HLS STREAM variable=copy depth=2
    split(in, copy, to_mean);
    average(to_mean, mean);
    subtract(copy, mean, centred);
    fir(centred, out);
}
```

일반 C++와 다른 점은 `#pragma HLS`로 시작하는 줄입니다. g++는 이 줄을 무시하고, Vitis HLS는 회로의 모양을 정하는 데 씁니다. 자주 쓰는 것은 다섯 가지입니다.

| pragma | 정하는 것 | 이 필터에서 |
|---|---|---|
| `INTERFACE` | 인자를 어떤 포트로 낼지 | 샘플은 AXI-Stream(`axis`), 시작·완료 신호는 레지스터(`s_axilite`) |
| `PIPELINE` | 새 입력을 몇 클록마다 받을지(II) | `II=1`이면 클록마다 하나 |
| `UNROLL` | loop 본문을 몇 벌 만들지 | 직접 적지 않음. `PIPELINE`이 안쪽 loop를 모두 펼침 |
| `ARRAY_PARTITION` | 배열을 몇 조각으로 나눌지 | 최근 샘플 32개를 한꺼번에 읽도록 전부 레지스터로 |
| `DATAFLOW` | 여러 함수를 동시에 돌릴지 | 네 단계가 함께 돌고, 사이는 FIFO로 이음 |

`INTERFACE`의 각 포트가 신호로는 어떻게 생겼는지는 [11-04](/blog/embedded/modern-recipes/part11-04-axi)에 있습니다. 커널이 DDR을 직접 읽어야 한다면 포인터 인자를 `m_axi`로 내고, 그 주소를 받을 `s_axilite` 레지스터도 둡니다. 그때는 burst와 외부 메모리 지연까지 봐야 합니다.

<details>
<summary>fir_mm.cpp — DDR에서 읽고 DDR에 쓰는 FIR</summary>

`bundle`이 다르면 서로 다른 AXI4 포트가 되어 읽기와 쓰기가 한 포트를 두고 다투지 않습니다. `n`과 두 주소는 `s_axilite` 레지스터로 받습니다. PC에서 난수 1,024개로 돌려 정수로 직접 계산한 값과 같은 것까지 확인했고, 합성은 하지 않았습니다. 주소 레지스터와 burst는 [11-04](/blog/embedded/modern-recipes/part11-04-axi#hls에서-axi4-lite-포트-만들기)에서 다룹니다.

```cpp title="fir_mm.cpp"
#include "filter.h"

void fir_mm(const int16_t *in, int16_t *out, int n, const int16_t coef[TAPS]) {
#pragma HLS INTERFACE mode=m_axi     port=in  offset=slave bundle=gmem0
#pragma HLS INTERFACE mode=m_axi     port=out offset=slave bundle=gmem1
#pragma HLS INTERFACE mode=s_axilite port=in
#pragma HLS INTERFACE mode=s_axilite port=out
#pragma HLS INTERFACE mode=s_axilite port=n
#pragma HLS INTERFACE mode=s_axilite port=coef
#pragma HLS INTERFACE mode=s_axilite port=return
#pragma HLS ARRAY_PARTITION variable=coef type=complete
    int16_t shift[TAPS] = {0};
#pragma HLS ARRAY_PARTITION variable=shift type=complete
    for (int i = 0; i < n; i++) {
#pragma HLS PIPELINE II=1
        for (int k = TAPS - 1; k > 0; k--) shift[k] = shift[k - 1];
        shift[0] = in[i];
        ap_int<37> acc = 0;                       // 16 + 16 bits, 32 products
        for (int k = 0; k < TAPS; k++) acc += shift[k] * coef[k];
        ap_int<22> y = acc >> 15;
        out[i] = y > 32767 ? 32767 : y < -32768 ? -32768 : y.to_int();
    }
}
```

</details>

### 필요한 속도에서 pragma를 정합니다

pragma를 많이 붙일수록 좋은 것은 아닙니다. 하드웨어를 몇 벌 만들지는 필요한 속도가 정합니다. `fir`는 샘플 하나에 곱셈을 32번 합니다. 클록이 100 MHz일 때 샘플 하나에 쓸 수 있는 클록과 필요한 곱셈기는 계산으로 나옵니다.

| 샘플 속도 | 샘플당 클록 | 필요한 곱셈기 | 코드 |
|---|---:|---:|---|
| 48 kS/s | 2,083 | 1 | 곱하는 loop에 `PIPELINE`. 한 벌로 32번 돎 |
| 10 MS/s | 10 | 4 | 샘플 loop에 `PIPELINE II=8`. 곱셈 32번을 곱셈기 4개가 8클록에 나눠 함 |
| 100 MS/s | 1 | 32 | 샘플 loop에 `PIPELINE II=1`. 안쪽을 모두 펼침 |

곱셈기 수는 `32 ÷ 샘플당 클록`을 올림한 값이고, 이보다 적으면 샘플을 따라가지 못합니다. 오디오라면 곱셈기 하나로 충분합니다.

계산으로 나온 수는 최소값입니다. 둘째 줄에서 샘플 loop 대신 곱하는 loop만 4개씩 펼치면 곱셈은 8클록에 끝나지만, 안쪽 loop에 들어가고 나오는 클록과 `shift`를 미는 loop의 클록이 더해져 10클록을 넘기 쉽습니다. 바깥의 샘플 loop에 `II=8`을 적으면 미는 loop까지 펼쳐지고 여유가 2클록 남습니다. 그 II가 실제로 나왔는지는 합성 보고서로 판단합니다.

이 필터는 마지막 줄에 해당합니다. 아래 코드에서 `TAPS`는 계수의 수 32, `BLOCK`은 한 번에 처리하는 샘플 수 64입니다. `centred_t`는 17비트 정수 `ap_int<17>`이고, 폭을 정하는 법은 뒤에서 봅니다.

```cpp
static void fir(hls::stream<centred_t> &in, hls::stream<int16_t> &out) {
    static centred_t shift[TAPS];
#pragma HLS ARRAY_PARTITION variable=shift type=complete
    for (int i = 0; i < BLOCK; i++) {
#pragma HLS PIPELINE II=1
        for (int k = TAPS - 1; k > 0; k--) shift[k] = shift[k - 1];   // unrolled by PIPELINE
        shift[0] = in.read();
        ap_int<33> acc = 0;
        for (int k = 0; k < TAPS; k++) acc += shift[k] * COEF[k];     // 32 multiplications
        out.write(to_sample(acc >> 15));
    }
}
```

`PIPELINE`이 샘플 loop에 있으므로 그 아래의 두 loop는 횟수만큼 펼쳐져 한꺼번에 계산합니다. 곱셈 32개가 함께 돌려면 `shift`의 값 32개도 함께 읽어야 합니다. 배열을 메모리 하나에 두면 한 클록에 한두 번만 읽을 수 있으므로 `complete`로 나눴습니다. 펼치기와 나누기는 이렇게 짝을 이룹니다.

17비트와 16비트의 곱은 7 series의 DSP 하나(25 × 18)에 들어갑니다. 곱셈마다 하나씩 쓴다면 32개이고, Z-7020의 220개 가운데 15%쯤입니다([11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)). 실제로 몇 개를 쓰는지는 합성 보고서에서 봅니다.

## 첫 번째 실수: testbench도 같이 틀립니다

`fir`의 마지막 줄은 누산 결과를 15비트 내리고 16비트로 자릅니다. 자르는 함수는 두 가지로 써 뒀습니다. `WRAP`을 정의한 쪽이 처음 쓴 코드이고, 아래쪽이 고친 코드입니다.

```cpp
inline int16_t to_sample(ap_int<18> v) {
#ifdef WRAP
    return v.to_int();                            // the bug: keeps the low 16 bits
#else
    return v > 32767 ? 32767 : v < -32768 ? -32768 : v.to_int();
#endif
}
```

testbench는 입력 두 가지를 넣습니다. 작은 사인파와, 거의 끝까지 올라가는 사각파입니다. 정답도 두 가지로 비교합니다. `cast like the code`는 정답을 구할 때도 커널과 똑같이 `int16_t`로 자른 경우이고, `limited`는 16비트 범위에서 멈춰야 한다고 본 경우입니다.

```bash
INC="-I HLS_arbitrary_Precision_Types/include -I hls-lib-stream"
g++-16 -std=c++17 -O1 -w $INC -DWRAP filter.cpp filter_tb.cpp -o first && ./first
g++-16 -std=c++17 -O1 -w $INC filter.cpp filter_tb.cpp -o fixed && ./fixed
```

```text
sine, level 3000       cast like the code:    0 wrong   limited:    0 wrong, worst     0
square, level 30000    cast like the code:    0 wrong   limited:  378 wrong, worst 65357
INFO [HLS SIM]: The maximum depth reached by any hls::stream() instance in the design is 64
sine, level 3000       cast like the code:    0 wrong   limited:    0 wrong, worst     0
square, level 30000    cast like the code:  378 wrong   limited:    0 wrong, worst     0
INFO [HLS SIM]: The maximum depth reached by any hls::stream() instance in the design is 64
```

앞의 세 줄이 처음 코드입니다. 정답을 같은 식으로 구하면 큰 사각파에서도 틀린 것이 하나도 없습니다. 커널과 정답이 똑같이 넘쳤기 때문입니다. 16비트에 32,800을 넣으면 -32,736이 되니, 가장 높아야 할 곳이 가장 낮은 값으로 뒤집힙니다.

이득이 1인 필터인데 왜 넘칠까요? 이득 1은 계수를 모두 **더한** 값이 32,768이라는 뜻이고, 입력이 일정할 때만 맞는 말입니다. 이 필터에는 음수 계수가 있습니다. 계수의 **절댓값**을 더하면 43,488이라서, 입력의 부호가 계수에 맞춰 바뀌면 출력이 최대 1.33배까지 커집니다. 사각파가 꺾이는 곳에서 이런 일이 생깁니다.

여기서 얻을 것은 두 가지입니다.

- **정답은 다른 방법으로 구합니다.** 이 testbench는 배열 전체를 `double`로 계산하고, 마지막에 범위를 제한합니다. 커널의 식을 복사하면 커널의 실수도 복사됩니다.
- **가장 큰 입력과 부호가 급히 바뀌는 입력을 넣습니다.** 작은 사인파만 넣었다면 어떤 정답과 비교해도 통과합니다.

### 비트 폭은 최댓값에서 구합니다

중간 값의 폭도 같은 방법으로 정합니다. HLS에서는 `ap_int<N>`으로 필요한 만큼만 쓸 수 있습니다. 좁으면 넘치고, 넓으면 회로만 커집니다.

| 값 | 가장 큰 크기 | 필요한 폭 |
|---|---|---:|
| 샘플 64개의 합 | 32,768 × 64 = 2²¹ | 22비트 |
| 평균을 뺀 값 | 65,535 | 17비트 |
| `fir`의 누산 | 65,535 × 43,488 ≈ 2.85 × 10⁹ | 33비트 |

평소처럼 `int`로 누산했다면 2.15 × 10⁹에서 넘칩니다. AMD의 헤더는 C 시뮬레이션에서도 `ap_int`를 정해진 폭으로 계산하므로, 폭이 모자란 실수는 큰 입력만 넣으면 PC에서 드러납니다.

소수를 쓸 때는 `ap_fixed<전체 비트, 정수 비트>`가 있습니다. 넘칠 때의 기본 동작은 여기서도 뒤집히는 쪽(`AP_WRAP`)입니다. 다음은 -1 이상 1 미만을 담는 타입에 1.0을 넣은 결과입니다.

```cpp
ap_fixed<16, 1> wrap = 1.0;
ap_fixed<16, 1, AP_TRN, AP_SAT> limit = 1.0;
```

```text
1.0 stored as -1.000000, with AP_SAT 0.999969
```

`AP_SAT`은 범위 끝에서 멈춥니다. 대신 비교 회로가 붙습니다. UG1399는 LUT가 많게는 20% 더 들 수 있다고 적습니다. 그래서 모든 변수에 붙이기보다, 넘칠 수 있다고 계산한 자리에 씁니다.

## 두 번째 실수: 갈라진 길이 서로를 기다립니다

출력을 고친 코드는 C 시뮬레이션을 완전히 통과합니다. 그런데 앞에서 본 최상위 함수의 `copy`는 깊이가 2입니다. `hls::stream`의 기본 깊이도 2입니다. 회로에서는 이렇게 됩니다.

![split이 샘플을 copy와 to_mean 두 FIFO에 넣는다. copy는 2칸이 찼고, subtract는 mean이 와야 copy를 읽는다. average는 샘플 64개를 받아야 mean을 내는데 split이 copy에 막혀 더 보내지 못한다](/images/blog/modern-recipes/diagrams/part11-10-fork-stall.svg)

그림의 빨간 점선은 기다리는 쪽에서 상대 쪽을 가리킵니다. 따라가면 한 바퀴를 돕니다. `subtract`는 평균을 기다리고, `average`는 샘플 64개를 기다리고, `split`은 `copy`에 빈칸이 나기를 기다리고, `copy`는 `subtract`가 읽어 가기를 기다립니다. 아무도 먼저 움직일 수 없습니다. 이런 상태를 deadlock이라고 합니다.

C 시뮬레이션에서는 함수가 하나씩 끝까지 실행됩니다. `split`이 64개를 모두 넣은 뒤에 `average`가 시작하고, PC의 `hls::stream`은 깊이가 무한한 큐입니다. pragma에 적은 `depth=2`는 g++가 읽지 않습니다. 그래서 멈출 일이 없습니다.

회로에서 정말 멈추는지, 몇 칸이면 되는지 보려고 앞의 세 단계를 Verilog로 써서 깊이를 바꿔 가며 돌렸습니다.

```bash
for depth in 2 63 64 66 67 68 128; do
    iverilog -g2012 -Ptb.DEPTH=$depth -o chain.vvp chain_tb.v chain.v && vvp -n chain.vvp
done
```

```text
depth   2: STOPPED after 2 in, 0 out. copy FULL, mean EMPTY
depth  63: STOPPED after 63 in, 0 out. copy FULL, mean EMPTY
depth  64: 2048 samples in 2208 clocks, 0 wrong
depth  66: 2048 samples in 2146 clocks, 0 wrong
depth  67: 2048 samples in 2115 clocks, 0 wrong
depth  68: 2048 samples in 2115 clocks, 0 wrong
depth 128: 2048 samples in 2115 clocks, 0 wrong
```

- 63칸까지는 멈춥니다. 샘플 64개를 다 모아야 평균이 나오므로, 그동안 원래 샘플을 담아 둘 곳이 64칸 필요합니다.
- 64칸이면 끝까지 돌지만 중간에 조금씩 기다립니다. 평균이 `subtract`까지 가는 동안에도 다음 묶음의 샘플은 계속 들어오기 때문입니다.
- 67칸부터는 더 늘려도 빨라지지 않습니다. 이 여유 3칸은 직접 쓴 회로의 값이고, HLS가 만든 회로에서는 단계마다 걸리는 클록에 따라 달라집니다.

### 내 코드의 깊이를 정하는 법

먼저 **길이 갈라졌다가 다시 만나는지** 봅니다. 한 줄로 이어진 구조에서 각 단계가 하나 읽고 하나 쓴다면, 깊이가 2여도 이런 식으로 멈추지는 않습니다. 갈라졌다면 한쪽 길이 첫 결과를 내기 전에 몇 개를 모으는지 셉니다. 다른 쪽 길의 FIFO에는 적어도 그만큼 필요합니다.

그다음은 UG1399의 권고대로 합니다. 오가는 데이터 전체를 담는 깊이로 시작해 co-simulation을 통과시키고, 줄여 가며 다시 돌립니다. co-simulation은 deadlock을 찾으면 `ERROR!!! DEADLOCK DETECTED`를 찍고, 어느 채널이 `FULL`이고 어느 채널이 `EMPTY`인지 보여 줍니다. 위 출력의 마지막 두 낱말과 같은 정보입니다. `FULL`인 채널이 늘릴 후보입니다. 이 필터에서는 `copy`입니다.

```cpp
#pragma HLS STREAM variable=copy depth=128    // two blocks of 64 samples
```

Verilog 모델에서는 67칸이면 충분했지만 HLS가 만들 회로의 여유는 아직 모릅니다. 그래서 두 묶음을 담는 128로 시작해 co-simulation을 보며 줄입니다.

C 시뮬레이션이 끝에 찍는 `maximum depth reached ... is 64`는 힌트가 되지 못합니다. PC에서는 앞 단계가 전부 넣은 뒤에 다음 단계가 읽으므로, 한 줄로 이어진 구조에서도 전체 개수가 나옵니다. 그만큼 잡으면 안전하지만 꼭 필요한 양은 아닙니다.

채널을 FIFO 대신 배열로 넘기는 방법도 있습니다. 그러면 PIPO(ping-pong 버퍼)가 됩니다. 한쪽에 쓰는 동안 다른 쪽을 읽는 두 벌의 버퍼라서 deadlock이 생기지 않습니다. 대신 메모리를 두 배로 씁니다.

## 합성한 뒤에 볼 것

여기까지 PC에서 확인했다면 Vitis HLS에서 이어서 볼 것은 이렇습니다.

| 단계 | 볼 것 | 이상하면 |
|---|---|---|
| C synthesis | loop마다 나온 II가 목표와 같은지 | 메모리 포트인지 의존성인지 가림([11-11](/blog/embedded/modern-recipes/part11-11-hls-optimization)) |
| | DSP 수가 계산한 곱셈기 수와 비슷한지 | 폭이 DSP 하나를 넘는지, 안쪽 loop가 펼쳐졌는지 |
| | Slack이 음수가 아닌지 | 한 클록에 하는 일을 줄이거나 목표 주파수를 낮춤 |
| | 포트가 의도한 `axis`·`s_axilite`인지 | `INTERFACE`의 `port` 이름 |
| co-simulation | 끝까지 도는지, 결과가 같은지 | `FULL`과 `EMPTY` 채널, 거짓 `DEPENDENCE` |
| | 측정한 II가 보고서와 같은지 | testbench가 함수를 두 번 이상 불렀는지 |

마지막 줄은 놓치기 쉽습니다. co-simulation은 함수를 한 번만 부르면 II를 계산하지 못합니다. 이 글의 testbench처럼 여러 번 부릅니다.

### 누적 loop가 II=1을 못 맞추는 경우

이 필터는 정수만 써서 `average`의 합이 한 클록에 끝납니다. float였다면 달라집니다. UG1399는 Versal이 아닌 디바이스에서 표준 정밀도 float 누적의 II가 보통 3에서 5 사이라고 적습니다. 앞 덧셈이 끝나야 다음 덧셈을 시작할 수 있기 때문입니다.

합을 여러 개로 나누면 II를 줄일 수 있습니다. 다만 도구가 알아서 해 주지는 않습니다. float는 더하는 순서가 바뀌면 답도 바뀌기 때문입니다. `1/(i+1)`을 10만 개 더해 봤습니다.

```cpp
for (int i = 0; i < N; i++) sum += b[i];
for (int i = 0; i < N; i++) part[i % 4] += b[i];     // four sums, joined at the end
```

```text
one sum 12.0908508   four sums 12.0901299   double 12.0901461954
```

소수 넷째 자리에서 갈렸고, 이 데이터에서는 나눠서 더한 쪽이 `double`에 더 가깝습니다. 그러니 합을 나누기 전의 결과와 똑같은지 비교하는 testbench는 실패합니다. 정답은 `double`로 구하고 허용 오차를 정해 둡니다. 합을 몇 개로 나눌지는 [11-11](/blog/embedded/modern-recipes/part11-11-hls-optimization)에서 계산합니다.

## 자주 보는 함정

> 함수가 읽는 개수와 testbench가 넣는 개수가 다름

`filter`는 한 번 부를 때 정확히 64개를 읽습니다. 40개만 넣고 부르면 빈 stream을 읽게 되고, 2022.2 이후의 Vitis HLS는 C 시뮬레이션에서 `an hls::stream is read while empty` 오류를 냅니다. 회로라면 나머지 24개가 올 때까지 기다립니다. 반대로 많이 넣으면 남은 데이터가 있다는 `contains leftover data` 경고가 나옵니다. 이 경고도 지나치지 않습니다.

> `static` 배열이 지난 신호를 기억함

`shift`는 `static`이라 함수가 끝나도 값이 남습니다. 샘플이 이어지려면 필요한 동작입니다. 하지만 testbench에서 다른 신호를 넣으면 앞 신호의 꼬리가 첫 31개에 섞입니다. 그래서 신호를 바꿀 때 0을 한 묶음 흘려 비웁니다. 회로에서도 같습니다. 기본 설정(`reset=control`)의 reset은 제어 레지스터만 되돌리고 `static` 변수는 그대로 둡니다. reset 때 비워야 한다면 `syn.directive.reset`으로 그 변수를 지정합니다.

> 같은 버퍼를 가리키는 두 `m_axi` 포인터

```cpp
void add_one(int *dst, const int *src, int n) {
    for (int i = 0; i < n; i++) {
#pragma HLS PIPELINE II=1
        dst[i] = src[i] + 1;
    }
}
```

C 컴파일러는 `dst`와 `src`가 겹칠 수 있다고 봅니다. Vitis HLS는 반대로 서로 다른 포인터를 독립된 통로로 보고, 대체로 의존성을 분석하지 않습니다. 호스트가 버퍼 하나를 겹치게 잘라 넘기면 C 시뮬레이션과 회로의 답이 달라질 수 있습니다. 겹치게 쓸 수밖에 없다면 `ALIAS` pragma로 두 포인터의 거리를 알려 줍니다. 최상위 함수의 `m_axi` 인자에만 쓸 수 있고, 두 인자의 `bundle`이 달라야 합니다.

> 안쪽 loop의 횟수가 변수임

`PIPELINE` 아래의 loop를 펼치려면 횟수를 컴파일할 때 알아야 합니다. `for (int k = 0; k < taps; k++)`처럼 인자로 받으면 펼치지 못해 pipeline이 만들어지지 않습니다. 최대 횟수로 고정하고, 안에서 `if (k < taps)`로 거릅니다.

> 합성할 수 없는 코드

`malloc()`과 재귀 함수는 회로로 만들 수 없습니다. 크기가 정해진 배열과 loop로 바꿉니다. `printf()`는 합성할 때 무시됩니다. 파일에 쓰는 디버그 코드는 `#ifndef __SYNTHESIS__`로 감쌉니다. 이 매크로로 계산을 바꾸면 PC에서 확인한 코드와 회로가 달라지므로, 디버그 출력에만 씁니다.

> `sqrt`나 `sin`을 `cmath`에서 가져옴

합성할 코드에서는 `hls_math.h`를 넣고 `hls::sqrt()`처럼 씁니다. UG1399에 따르면 C 시뮬레이션과 합성에서 모두 쓸 수 있고, 대부분의 함수에 고정소수점 버전도 있습니다. 회로가 얼마나 커지는지는 합성 보고서에서 봅니다.

## 전체 코드로 재현하기

파일을 한 디렉터리에 두고, 그 안에 AMD의 헤더를 받습니다. 앞의 결과는 커밋 `200a9ae`와 `e7e04ab`에서 얻었습니다.

```bash
git clone https://github.com/Xilinx/HLS_arbitrary_Precision_Types
git clone https://github.com/Xilinx/hls-lib-stream
```

아래 파일은 두 실수를 고친 뒤의 코드입니다. 넘치는 출력은 `-DWRAP`으로 되살릴 수 있고, 멈추는 회로는 `chain.v`의 `DEPTH`로 재현합니다.

macOS의 기본 `clang++`는 `ap_int_special.h`에서 `reference to 'complex' is ambiguous` 오류를 냅니다. Homebrew의 GCC를 씁니다. `-w`는 헤더 안에서 나오는 경고를 끄려고 넣었습니다.

<details>
<summary>filter.h, filter.cpp — 필터 전체</summary>

```cpp title="filter.h"
#pragma once
#include <ap_int.h>
#include <hls_stream.h>
#include <cstdint>
constexpr int BLOCK = 64, TAPS = 32;
typedef ap_int<17> centred_t;                     // the difference of two int16 values
void filter(hls::stream<int16_t> &in, hls::stream<int16_t> &out);

inline int16_t to_sample(ap_int<18> v) {
#ifdef WRAP
    return v.to_int();                            // the bug: keeps the low 16 bits
#else
    return v > 32767 ? 32767 : v < -32768 ? -32768 : v.to_int();
#endif
}
```

```cpp title="filter.cpp"
#include "filter.h"

static const int16_t COEF[TAPS] = {               // low-pass, sums to 32768 (gain 1.0)
    -17, 20, 73, 135, 164, 91, -129, -466, -783, -850, -435, 588, 2141, 3927, 5501, 6424,
    6424, 5501, 3927, 2141, 588, -435, -850, -783, -466, -129, 91, 164, 135, 73, 20, -17};

static void split(hls::stream<int16_t> &in, hls::stream<int16_t> &copy, hls::stream<int16_t> &to_mean) {
    for (int i = 0; i < BLOCK; i++) {
#pragma HLS PIPELINE II=1
        int16_t x = in.read();
        copy.write(x);
        to_mean.write(x);
    }
}

static void average(hls::stream<int16_t> &to_mean, hls::stream<int16_t> &mean) {
    ap_int<22> sum = 0;                           // 16 bits + 6 bits for 64 samples
    for (int i = 0; i < BLOCK; i++) {
#pragma HLS PIPELINE II=1
        sum += to_mean.read();
    }
    mean.write(sum >> 6);
}

static void subtract(hls::stream<int16_t> &copy, hls::stream<int16_t> &mean, hls::stream<centred_t> &out) {
    int16_t m = mean.read();                      // waits for the whole block
    for (int i = 0; i < BLOCK; i++) {
#pragma HLS PIPELINE II=1
        out.write(centred_t(copy.read()) - m);
    }
}

static void fir(hls::stream<centred_t> &in, hls::stream<int16_t> &out) {
    static centred_t shift[TAPS];
#pragma HLS ARRAY_PARTITION variable=shift type=complete
    for (int i = 0; i < BLOCK; i++) {
#pragma HLS PIPELINE II=1
        for (int k = TAPS - 1; k > 0; k--) shift[k] = shift[k - 1];   // unrolled by PIPELINE
        shift[0] = in.read();
        ap_int<33> acc = 0;
        for (int k = 0; k < TAPS; k++) acc += shift[k] * COEF[k];     // 32 multiplications
        out.write(to_sample(acc >> 15));
    }
}

void filter(hls::stream<int16_t> &in, hls::stream<int16_t> &out) {
#pragma HLS INTERFACE mode=axis port=in
#pragma HLS INTERFACE mode=axis port=out
#pragma HLS INTERFACE mode=s_axilite port=return
#pragma HLS DATAFLOW
    hls::stream<int16_t> copy, to_mean, mean;
    hls::stream<centred_t> centred;
#pragma HLS STREAM variable=copy depth=128        // two blocks; depth=2 stops in hardware
    split(in, copy, to_mean);
    average(to_mean, mean);
    subtract(copy, mean, centred);
    fir(centred, out);
}
```

</details>

<details>
<summary>filter_tb.cpp — 정답을 따로 계산하는 testbench</summary>

```cpp title="filter_tb.cpp"
#include "filter.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <vector>
constexpr int N = 32 * BLOCK;
extern const int16_t COEF_TB[TAPS];

// The answer computed another way: whole arrays, double, no narrow type.
static std::vector<double> reference(const std::vector<int16_t> &x) {
    std::vector<double> c(N), y(N);
    for (int b = 0; b < N; b += BLOCK) {
        double sum = 0;
        for (int i = b; i < b + BLOCK; i++) sum += x[i];
        for (int i = b; i < b + BLOCK; i++) c[i] = x[i] - std::floor(sum / BLOCK);
    }
    for (int n = 0; n < N; n++) {
        double acc = 0;
        for (int k = 0; k < TAPS && k <= n; k++) acc += COEF_TB[k] * c[n - k];
        y[n] = std::floor(acc / 32768);
    }
    return y;
}

static int run(const char *name, double level, bool square) {
    std::vector<int16_t> x(N);
    for (int n = 0; n < N; n++) {
        double s = square ? (n / 32 % 2 ? 1 : -1) : std::sin(2 * M_PI * n / 64);
        x[n] = std::lround(500 + level * s);      // 500: the DC offset of the ADC
    }
    hls::stream<int16_t> in, out;
    std::vector<double> want = reference(x);
    for (int i = 0; i < BLOCK; i++) in.write(0);  // clears what the last signal left in shift[]
    filter(in, out);
    while (!out.empty()) out.read();
    int same_cast = 0, wrong = 0, worst = 0;
    for (int b = 0; b < N; b += BLOCK) {
        for (int i = b; i < b + BLOCK; i++) in.write(x[i]);
        filter(in, out);
        for (int i = b; i < b + BLOCK; i++) {
            int got = out.read(), limited = std::clamp(want[i], -32768.0, 32767.0);
            same_cast += got != int16_t(int(want[i]));   // the cast of the first version
            wrong += got != limited;
            worst = std::max(worst, std::abs(got - limited));
        }
    }
    printf("%-22s cast like the code: %4d wrong   limited: %4d wrong, worst %5d\n", name, same_cast, wrong, worst);
    return wrong;
}

int main() {
    int wrong = run("sine, level 3000", 3000, false) + run("square, level 30000", 30000, true);
    return wrong != 0;
}

const int16_t COEF_TB[TAPS] = {
    -17, 20, 73, 135, 164, 91, -129, -466, -783, -850, -435, 588, 2141, 3927, 5501, 6424,
    6424, 5501, 3927, 2141, 588, -435, -850, -783, -466, -129, 91, 164, 135, 73, 20, -17};
```

</details>

<details>
<summary>chain.v, chain_tb.v — FIFO가 찰 수 있는 회로</summary>

`split`, `average`, `subtract`만 옮겼습니다. `fir`는 하나 읽고 하나 쓰는 단계라 멈춤과 상관이 없습니다. testbench는 샘플을 쉬지 않고 넣고, 1,000클록 동안 출력이 없으면 멈춘 것으로 봅니다.

```verilog title="chain.v"
// The first three stages of filter() by hand: one sample per clock, FIFOs that can be full.
module fifo #(parameter W = 16, DEPTH = 2) (
    input wire clk, input wire push, input wire [W-1:0] din, input wire pop,
    output wire [W-1:0] dout, output wire full, output wire empty
);
    reg [W-1:0] mem [0:DEPTH-1]; integer wr = 0, rd = 0, count = 0;
    assign dout = mem[rd]; assign full = count == DEPTH; assign empty = count == 0;
    always @(posedge clk) begin
        if (push) begin mem[wr] <= din; wr <= (wr + 1) % DEPTH; end
        if (pop) rd <= (rd + 1) % DEPTH;
        count <= count + push - pop;
    end
endmodule

module chain #(parameter DEPTH = 2) (
    input wire clk, input wire in_valid, input wire signed [15:0] in_data, output wire in_ready,
    output reg out_valid, output reg signed [16:0] out_data
);
    wire copy_full, copy_empty, tm_full, tm_empty, mean_full, mean_empty;
    wire signed [15:0] copy_q, tm_q, mean_q;

    // split: writes both FIFOs in the same clock, so it needs room in both
    assign in_ready = !copy_full && !tm_full;
    wire push = in_valid && in_ready;

    // average: writes the mean after the 64th sample
    reg signed [21:0] sum = 0; reg [5:0] n_avg = 0;
    wire signed [21:0] total = sum + tm_q;
    wire last = n_avg == 63;
    wire tm_pop = !tm_empty && !(last && mean_full);
    always @(posedge clk) if (tm_pop) begin n_avg <= n_avg + 1; sum <= last ? 0 : total; end

    // subtract: takes the mean first, then 64 samples from copy
    reg have_mean = 0; reg signed [15:0] m; reg [5:0] n_sub = 0;
    wire sub_pop = have_mean && !copy_empty;
    wire mean_pop = !mean_empty && (!have_mean || (sub_pop && n_sub == 63));
    initial out_valid = 0;
    always @(posedge clk) begin
        out_valid <= sub_pop; out_data <= copy_q - m;
        if (sub_pop) n_sub <= n_sub + 1;
        if (mean_pop) begin have_mean <= 1; m <= mean_q; end
        else if (sub_pop && n_sub == 63) have_mean <= 0;
    end

    fifo #(16, DEPTH) copy(clk, push, in_data, sub_pop, copy_q, copy_full, copy_empty);
    fifo #(16, 2) to_mean(clk, push, in_data, tm_pop, tm_q, tm_full, tm_empty);
    fifo #(16, 2) mean(clk, tm_pop && last, total[21:6], mean_pop, mean_q, mean_full, mean_empty);
endmodule
```

```verilog title="chain_tb.v"
// Offers a sample on every clock, checks each output, and reports a chain that stopped.
module tb;
    parameter DEPTH = 2, BLOCKS = 32;
    localparam N = BLOCKS * 64;
    reg clk = 0; always #5 clk = ~clk;
    reg signed [15:0] x [0:N-1]; reg signed [16:0] want [0:N-1];
    integer i, b, sum, sent = 0, got = 0, wrong = 0, idle = 0, clocks = 0, seed = 1;
    wire ready, valid; wire signed [16:0] y;
    chain #(DEPTH) dut(clk, sent < N, x[sent % N], ready, valid, y);
    initial for (b = 0; b < BLOCKS; b = b + 1) begin
        sum = 0;
        for (i = 0; i < 64; i = i + 1) begin x[b*64+i] = $random(seed); sum = sum + x[b*64+i]; end
        for (i = 0; i < 64; i = i + 1) want[b*64+i] = x[b*64+i] - (sum >>> 6);
    end
    always @(posedge clk) begin
        clocks <= clocks + 1; idle <= valid ? 0 : idle + 1;
        if (sent < N && ready) sent <= sent + 1;
        if (valid) begin got <= got + 1; if (y !== want[got]) wrong <= wrong + 1; end
        if (got == N) begin
            $display("depth %3d: %0d samples in %0d clocks, %0d wrong", DEPTH, got, clocks, wrong); $finish(0);
        end
        if (idle == 1000) begin
            $display("depth %3d: STOPPED after %0d in, %0d out. copy %0s, mean %0s", DEPTH, sent, got,
                     dut.copy_full ? "FULL" : "not full", dut.mean_empty ? "EMPTY" : "not empty"); $finish(0);
        end
    end
endmodule
```

</details>

<details>
<summary>accum.cpp, types.cpp — float 순서와 ap_fixed</summary>

```cpp title="accum.cpp"
#include <cstdio>
int main() {
    constexpr int N = 100000;
    static float b[N];
    double exact = 0;
    for (int i = 0; i < N; i++) { b[i] = 1.0f / (i + 1); exact += b[i]; }
    float sum = 0, part[4] = {};
    for (int i = 0; i < N; i++) sum += b[i];
    for (int i = 0; i < N; i++) part[i % 4] += b[i];
    printf("one sum %.7f   four sums %.7f   double %.10f\n",
           sum, (part[0] + part[1]) + (part[2] + part[3]), exact);
}
```

```cpp title="types.cpp"
#include <ap_fixed.h>
#include <cstdio>
int main() {
    ap_fixed<16, 1> wrap = 1.0;
    ap_fixed<16, 1, AP_TRN, AP_SAT> limit = 1.0;
    printf("1.0 stored as %f, with AP_SAT %f\n", wrap.to_double(), limit.to_double());
}
```

```bash
g++-16 -O2 accum.cpp -o accum && ./accum
g++-16 -std=c++17 -O1 -w -I HLS_arbitrary_Precision_Types/include types.cpp -o types && ./types
```

</details>

## 정리

- C 시뮬레이션이 통과했다는 말은 넣은 입력에서 계산이 맞았다는 뜻일 뿐입니다. 정답은 커널과 다른 방법으로 구하고, 가장 큰 입력도 넣습니다.
- 비트 폭은 최댓값에서, 필터의 최댓값은 계수의 절댓값 합에서 구합니다.
- 곱셈기 수는 필요한 샘플 속도에서 정하고, 그만큼 펼치고 배열도 그만큼 나눕니다.
- 길이 갈라졌다가 만나면 FIFO 깊이를 따로 계산합니다. PC에서는 큐가 무한해서 드러나지 않습니다.
- 속도는 합성 보고서에서, 멈춤은 co-simulation에서 봅니다.

다음 편은 [HLS 최적화 기법](/blog/embedded/modern-recipes/part11-11-hls-optimization)입니다. 합성 보고서의 II가 적은 값보다 크게 나왔을 때, 무엇이 막고 있는지 가려냅니다.

## 참고 자료

- AMD [UG1399, Vitis High-Level Synthesis User Guide](https://docs.amd.com/r/en-US/ug1399-vitis-hls) 2026.2: HLS Stream Library, C Modeling and RTL Implementation, Configuring Dataflow Memory Channels, Cosim Deadlock Detection, Writing a Test Bench, Pipelining Loops, Unroll, Working with Variable Loop Bounds, Overview of Arbitrary Precision Fixed-Point Data Types, Floats and Doubles, Tasks and Channels, Controlling Initialization and Reset Behavior, Alias, System Calls, Recursive Functions
- AMD [HLS_arbitrary_Precision_Types](https://github.com/Xilinx/HLS_arbitrary_Precision_Types), [hls-lib-stream](https://github.com/Xilinx/hls-lib-stream): C 시뮬레이션에 쓴 헤더

## 관련 항목

- [11-11: HLS 최적화](/blog/embedded/modern-recipes/part11-11-hls-optimization) — II가 목표보다 클 때 포트와 의존성 가리기
- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — `axis`·`s_axilite`·`m_axi` 포트의 신호와 burst
- [11-01: FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics) — DSP와 BRAM이 무엇이고 얼마나 있는지
- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — 값의 범위와 비트 폭을 신경망에서 정하는 법
