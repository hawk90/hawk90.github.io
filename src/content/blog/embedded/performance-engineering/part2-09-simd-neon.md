---
title: "SIMD·NEON 활용 — 128-bit Vector·Auto-Vectorization·SVE/SVE2"
slug: "embedded/performance-engineering/part2-09-simd-neon"
date: 2026-04-24T09:08:00
description: "NEON은 float 네 개를 한 번에 계산하는데 왜 어떤 루프는 12배, 어떤 루프는 2.5배일까요? 내적을 고쳐 가며 사슬·연산기·load 가운데 무엇이 배수를 정하는지 재고, Cortex-A55·A72에서 기대할 배수가 원래 스칼라 코드에 따라 어떻게 달라지는지 계산합니다."
series: "Embedded Performance Engineering"
seriesOrder: 17
tags: [simd, neon, sve, helium, intrinsics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **NEON의 배수는 4로 정해져 있지 않습니다.** 사슬을 풀면 더 커지고, load나 연산기가 막으면 작아집니다. 원래 스칼라 코드가 코어를 얼마나 채우고 있었는지도 배수를 바꿉니다. 고치기 전에 어느 쪽이 한계인지 계산하면 얼마나 빨라질지, 언제 멈출지를 알 수 있습니다.

## NEON으로 바꾸면 몇 배 빨라져야 하나

SIMD(Single Instruction, Multiple Data)는 명령 하나로 여러 값에 같은 계산을 합니다. Arm의 Cortex-A에 있는 SIMD가 NEON이고, `float` 네 개를 한꺼번에 다룹니다. 그래서 4배를 기대하게 됩니다.

센서 신호가 기준 파형과 얼마나 닮았는지 볼 때 두 배열을 곱해 더합니다. 이 계산이 내적(dot product)입니다.

```c
float s = 0;
for (int i = 0; i < N; i++) s += a[i] * b[i];
```

Apple M2 Pro에서 원소 4,096개로 여러 버전을 쟀습니다. 누산기(accumulator)는 위의 `s`처럼 더한 값을 쌓아 두는 변수입니다.

| 버전 | 원소당 cycle | 배수 |
|---|---:|---:|
| 위 코드 그대로, `clang -O2` | 2.98 | |
| NEON, 누산기 1개 | 0.94 | 3.2배 |
| NEON, 누산기 4개 | 0.24 | **12.5배** |
| NEON, 누산기 8개 | 0.18 | 16.6배 |

어느 것도 4배가 아닙니다. 반대로 [1-07](/blog/embedded/performance-engineering/part1-07-modeling)의 16차 다항식은 메모리에 막히지 않는데도 NEON으로 2.5배에 그쳤습니다. 이 글은 이 숫자들이 어디서 나오는지 따라가며, **내 코드와 내 코어에서 기대할 배수를 계산하는 법**을 다룹니다.

## 레지스터 하나를 네 칸으로 쓰기

NEON 레지스터는 128-bit이고 AArch64에는 `v0`부터 `v31`까지 32개가 있습니다. 한 레지스터를 몇 칸으로 나눌지는 명령이 정합니다. 이 칸을 lane이라고 합니다.

![NEON 128-bit 레지스터 하나를 float 4칸, int16 8칸, int8 16칸으로 나누어 쓰는 모습](/images/blog/perf-eng/diagrams/part2-09-neon-register.svg)

C에서는 `float` 네 칸을 `float32x4_t`, `int16_t` 여덟 칸을 `int16x8_t`라는 타입으로 다룹니다. 명령 하나를 부르는 함수 모양의 내장 기능을 intrinsic이라고 합니다. 이 글의 코드에는 다음이 나옵니다.

| Intrinsic | 하는 일 |
|---|---|
| `vdupq_n_f32(0)` | 네 칸을 모두 0으로 |
| `vld1q_f32(p)` | `float` 네 개를 읽음 |
| `vst1q_f32(p, x)` | 네 칸을 메모리에 씀 |
| `vaddq_f32(x, y)`, `vmulq_f32(x, y)` | 칸마다 더함, 곱함 |
| `vfmaq_f32(s, x, y)` | 칸마다 `s + x * y` |
| `vaddvq_f32(s)` | 네 칸을 더해 값 하나로 |

누산기 하나로 쓴 내적입니다. `N`은 4의 배수라고 가정합니다.

```c
float32x4_t s = vdupq_n_f32(0);
for (int i = 0; i < N; i += 4)
    s = vfmaq_f32(s, vld1q_f32(&a[i]), vld1q_f32(&b[i]));
float dot = vaddvq_f32(s);
```

## 첫째 한계: 사슬

이 코드가 0.94 cycle인 이유부터 봅니다. `vfmaq_f32`는 앞 `vfmaq_f32`의 결과 `s`를 기다립니다. [2-01](/blog/embedded/performance-engineering/part2-01-pipeline)에서 본 의존 사슬이 벡터 단위로 그대로 남았습니다. 이 코어에서 곱셈 누적 하나의 결과가 다음 누적으로 넘어가는 데 4 cycle이 걸리고, 그동안 네 원소를 처리하니 원소당 1 cycle입니다.

NEON 없이 합만 넷으로 나눈 코드와 비교하면 분명해집니다.

| 버전 | 동시에 나아가는 합 | 원소당 cycle |
|---|---:|---:|
| 스칼라, 합 1개 | 1 | 3.97 |
| 스칼라, 합 4개 | 4 | 0.98 |
| NEON, 누산기 1개 (네 칸) | 4 | 0.94 |
| NEON, 누산기 2개 | 8 | 0.46 |
| NEON, 누산기 4개 | 16 | 0.24 |
| NEON, 누산기 8개 | 32 | 0.18 |

**합 넷으로 나눈 스칼라와 누산기 하나짜리 NEON은 속도가 같습니다.** 둘 다 합 네 개가 4 cycle마다 한 걸음씩 나아갑니다. 여기서는 NEON이 한 일이 "합을 넷으로 나눈 것"과 다르지 않습니다. NEON의 힘을 쓰려면 벡터 누산기도 나눠야 합니다.

벡터 누산기를 넷으로 나누고, 어떤 길이에도 쓸 수 있게 남는 원소까지 처리한 함수입니다.

```c
#include <arm_neon.h>

float dot(const float *a, const float *b, int n) {
    float32x4_t s0 = vdupq_n_f32(0), s1 = s0, s2 = s0, s3 = s0;
    int i = 0;
    for (; i + 16 <= n; i += 16) {
        s0 = vfmaq_f32(s0, vld1q_f32(&a[i]),      vld1q_f32(&b[i]));
        s1 = vfmaq_f32(s1, vld1q_f32(&a[i + 4]),  vld1q_f32(&b[i + 4]));
        s2 = vfmaq_f32(s2, vld1q_f32(&a[i + 8]),  vld1q_f32(&b[i + 8]));
        s3 = vfmaq_f32(s3, vld1q_f32(&a[i + 12]), vld1q_f32(&b[i + 12]));
    }
    float sum = vaddvq_f32(vaddq_f32(vaddq_f32(s0, s1), vaddq_f32(s2, s3)));
    for (; i < n; i++) sum += a[i] * b[i];       /* the 0 to 15 left over */
    return sum;
}
```

`float sum` 줄이 누산기 넷을 하나로 합칩니다. 마지막 루프는 16개씩 묶고 남은 원소를 하나씩 더하므로 배열 밖을 읽지 않습니다. 길이 0부터 40까지 스칼라 결과와 같은지 AddressSanitizer와 UndefinedBehaviorSanitizer를 켜고 확인했습니다. 표의 측정에는 길이가 고정된 `dot.c`의 `neon4`를 썼습니다.

첫 표의 "그대로"가 3.97이 아니라 2.98인 까닭은 clang이 곱셈만 `fmul.4s`로 묶고 덧셈은 순서대로 하나씩 이어 놓았기 때문입니다. 덧셈만 하는 사슬은 한 단계가 3 cycle입니다.

## 둘째 한계: load와 연산기

누산기를 1, 2, 4개로 늘릴 때는 정확히 그만큼 빨라졌습니다. 그런데 8개에서는 절반인 0.12가 아니라 0.18에 멈춥니다. 사슬이 아닌 다른 것이 막은 것입니다.

서로 기다리지 않는 명령만 반복해서 이 코어가 cycle당 몇 개를 처리하는지 쟀습니다. 128-bit 곱셈 누적 `fmla`는 약 4개, 128-bit load는 약 2.8개입니다. 내적은 벡터 하나마다 load가 둘이므로 `2 ÷ 2.8 = 0.71` cycle이 들고, 원소로 나누면 0.18입니다. 측정값과 같습니다. **이제는 load가 한계이므로 누산기를 16개로 늘려도 소용없습니다.**

필요한 누산기 수도 여기서 나옵니다. 사슬 한 단계의 4 cycle을 벡터 하나에 드는 0.71 cycle로 나누면 5.6, 곧 여섯 개입니다. 넷이면 사슬에 막히고 여덟이면 load에 막힌 결과와 맞습니다.

### 다항식이 2.5배에 그친 이유

1-07의 16차 다항식은 원소마다 `y = y * x + c`를 16번 합니다. 값 하나를 한 번 읽어 16번 계산하므로 load는 한계가 아닌데도 배수가 작습니다. 캐시에 들어가는 30 KB에서 다시 쟀습니다.

| 버전 | 원소당 cycle | cycle당 시작한 곱셈 누적 명령 |
|---|---:|---:|
| 스칼라 | 5.31 | 3.0 |
| NEON, 벡터 1개씩 | 2.03 | 2.0 |
| NEON, 벡터 8개를 나란히 | 1.55 | 2.6 |

스칼라 코드가 이미 빨랐습니다. 원소끼리는 독립이라 out-of-order 코어가 여러 원소를 겹쳐, 곱셈 누적을 cycle당 세 개씩 시작합니다. NEON은 명령 하나가 네 배의 일을 하지만 cycle당 두 개만 시작했습니다. `4 × 2.0 ÷ 3.0`이면 약 2.7배이고, 잰 값은 2.6배입니다. NEON이 스칼라보다 덜 겹친 까닭은 이 측정만으로 가려내지 못했습니다.

벡터 하나는 16번을 차례로 해야 하니 적어도 64 cycle이 걸립니다. 벡터 여덟 개를 한 단계씩 번갈아 진행하도록 코드를 쓰면 서로 독립인 명령이 가까이 모입니다. 그러자 1.55 cycle, 3.4배로 올랐습니다. 벡터를 둘이나 넷만 묶었을 때는 거의 그대로였으므로, 몇 개가 좋은지는 재서 정합니다. NEON의 `fmla`는 더해질 값이 든 레지스터를 덮어써서 `c`를 매번 복사하는 명령도 하나씩 더 듭니다.

## 내 코어에서 기대할 배수 계산하기

같은 계산을 Arm의 Software Optimization Guide에 적힌 값으로 해 봅니다. M2 Pro 줄은 잰 값이고(명령은 [전체 코드](#전체-코드)에 있습니다) 나머지는 문서의 값입니다.

| 코어 | 누적 한 단계(cycle) | cycle당 `fmla`(128-bit) | cycle당 스칼라 `fmadd` | cycle당 load(128-bit) |
|---|---:|---:|---:|---:|
| M2 Pro | 4 | 4 | 4 | 2.8 |
| Cortex-A72 | 3 | 1 | 2 | 1 |
| Cortex-A55 | 4 | 1 | 2 | 1/2 |

A72의 3은 결과가 다음 누적의 *더해질 값*으로 갈 때만 맞습니다. 내적의 `s`가 그렇습니다. 다항식 `y = y * x + c`처럼 결과를 다시 *곱하면* 7 cycle입니다(3.10, 3.15).

A72와 A55는 스칼라 곱셈 누적을 cycle당 둘 시작하지만 128-bit `fmla`는 하나만 시작합니다. 스칼라 코드가 **이미 연산기 둘을 꽉 채우고 있다면** NEON으로 얻는 것은 `4 × 1 ÷ 2`, 2배까지입니다.

스칼라가 사슬에 묶여 연산기를 놀리고 있었다면 배수가 달라집니다. 16차 다항식을 in-order인 A55에서 원소마다 차례로 계산한다고 보고 하한을 셉니다.

| 16차 다항식, A55 | 사슬 하한 | 연산기 하한 | 원소당 하한 (cycle) |
|---|---:|---:|---:|
| 스칼라, 원소 1개씩 | 16 × 4 = 64 | 16 ÷ 2 = 8 | 64 |
| NEON, 벡터 1개씩 | 64 ÷ 4 = 16 | 16 ÷ 4 = 4 | 16 |
| 스칼라, 원소 8개를 나란히 | 64 ÷ 8 = 8 | 8 | 8 |
| NEON, 벡터 4개를 나란히 | 64 ÷ 16 = 4 | 4 | 4 |

위 두 줄을 비교하면 4배, 아래 두 줄을 비교하면 2배입니다. 그래서 "NEON이 몇 배인가"를 말할 때는 **어떤 스칼라 코드와 비교하는지**를 함께 적습니다. 원소를 나란히 놓기만 한 스칼라의 하한이 벡터 하나짜리 NEON보다 낮다는 점도 눈여겨봅니다.

내적처럼 load가 많은 코드는 더 줄어듭니다. 벡터 하나(원소 네 개)에 드는 최소 cycle을 셉니다.

| 코어 | load 둘 | `fmla` 하나 | 원소당 하한 | 합을 잘 나눈 스칼라의 하한 | 배수 | 누산기 수 |
|---|---:|---:|---:|---:|---:|---:|
| Cortex-A72 | 2 | 1 | 0.5 | 1 | 2배 | 2 |
| Cortex-A55 | 4 | 1 | 1 | 1 | **1배** | 1 |

A55는 128-bit load를 두 cycle에 하나씩만 처리합니다. `ldp`로 `float` 두 개씩 읽는 스칼라와 읽는 속도가 같아서, L1 안의 내적은 NEON으로 바꿔도 하한이 그대로입니다. 합 하나로 쓴 원래 코드는 사슬 때문에 하한이 원소당 4 cycle이라 하한끼리 비교하면 4배입니다. 스칼라로도 같은 하한을 얻을 수 있지만, in-order 코어에서는 합을 나누는 것만으로 부족하고 load도 `ldp`로 묶어 계산보다 앞에 모아야 합니다. 스칼라의 하한 1 cycle은 [2-01](/blog/embedded/performance-engineering/part2-01-pipeline#cortex-코어의-값-넣기)에서 센 값입니다.

두 표는 문서의 값으로 계산한 바닥이고 보드에서 잰 결과가 아닙니다. in-order인 A55는 명령을 함께 시작하는 조건까지 걸려 이보다 느릴 수 있습니다. 그래도 고치기 전에 **무엇이 막을지**를 알려 줍니다. A55에서 NEON의 이득은 읽은 값 하나로 계산을 많이 하는 코드, 그리고 `int16_t`나 `int8_t`처럼 한 벡터에 더 많이 담기는 데이터에서 찾습니다.

## 셋째 한계: 데이터가 캐시를 넘을 때

배열을 키우며 같은 코드를 다시 쟀습니다. 크기는 두 배열의 합입니다.

| 크기 | 그대로 | NEON 1개 | NEON 4개 | 배수 (4개) |
|---|---:|---:|---:|---:|
| 32 KB (L1) | 2.98 | 0.94 | 0.24 | 12.5배 |
| 2 MB (L2) | 3.02 | 1.01 | 0.32 | 9.3배 |
| 128 MB (DRAM) | 3.02 | 1.02 | 0.52 | 5.8배 |

느린 코드는 크기가 커져도 거의 같습니다. 계산이 느려서 메모리가 기다려 주는 셈입니다. 빠른 코드일수록 데이터가 오는 속도에 막힙니다. DRAM에서는 누산기를 둘로 하든 여덟으로 하든 약 0.5 cycle이었습니다. 스레드를 늘리면 메모리를 나눠 쓰므로 이득은 더 줄고, 1-07의 1차 보정에서는 스레드 네 개일 때 NEON의 효과가 거의 사라졌습니다. 그때는 [메모리를 덜 오가게 고치는 일](/blog/embedded/performance-engineering/part1-07-modeling#메모리에-막혔다면-덜-오가게-고칩니다)이 먼저입니다.

## 손으로 쓰기 전에 컴파일러에 맡기기

앞의 누산기 네 개짜리 코드를 직접 쓸 필요가 있었을까요? 원래 루프에 "덧셈 순서를 바꿔도 된다"는 허락만 준 버전을 함께 쟀습니다.

```c
for (int i = 0; i < N; i++) {
#pragma clang fp reassociate(on)
    s += a[i] * b[i];
}
```

0.23 cycle로 누산기 네 개짜리와 같습니다. 어셈블리를 보면 clang이 벡터 누산기 네 개를 스스로 만들었습니다. 허락이 필요한 이유는 실수 덧셈의 순서를 바꾸면 결과가 달라지기 때문입니다. 위 측정에서도 그랬습니다. 원소 1,677만 개의 정확한 합은 14,942,208인데 버전마다 이렇게 나왔습니다.

| 버전 | 결과 | 오차 |
|---|---:|---:|
| 그대로, 합 1개 | 13,897,642 | −7.0% |
| NEON 1개 | 15,389,338 | +3.0% |
| NEON 4개 | 15,009,214 | +0.4% |
| NEON 8개 | 14,977,916 | +0.2% |

`float` 하나에 계속 더하면 합이 커질수록 작은 값의 아랫자리가 잘립니다. 여기서는 나눌수록 정확해졌지만 늘 그런 것은 아닙니다. 32 KB와 2 MB에서는 모든 버전의 결과가 같았습니다. 그 크기에서는 반올림할 일이 없는 입력을 골랐기 때문이므로, 시험할 때는 실제 크기와 실제 데이터로 비교합니다.

### 컴파일러가 했는지 확인합니다

GCC는 `-fopt-info-vec-all`로 루프마다 벡터화 여부와 이유를 알려 줍니다. 배열에 상수를 곱하는 `scale`, 합을 구하는 `sum`, 두 배열을 더하는 `add`를 GCC 16.2로 컴파일했습니다.

```c title="vec.c"
void scale(float *a, float k, int n) {
    for (int i = 0; i < n; i++) a[i] *= k;
}
float sum(const float *a, int n) {
    float s = 0;
    for (int i = 0; i < n; i++) s += a[i];
    return s;
}
void add(const float *a, const float *b, float *c, int n) {
    for (int i = 0; i < n; i++) c[i] = a[i] + b[i];
}
```

보고가 길어서 결론이 적힌 줄만 `grep`으로 골랐습니다.

```bash
aarch64-elf-gcc -O3 -fopt-info-vec-all -c vec.c 2>&1 | grep -E "optimized|worth|couldn't"
```

```text
vec.c:2:23: optimized: loop vectorized using 16 byte vectors and unroll factor 4
vec.c:6:23: missed: couldn't vectorize loop
vec.c:6:23: missed: Loop costings may not be worthwhile.
vec.c:10:23: optimized: loop vectorized using 16 byte vectors and unroll factor 4
vec.c:10:23: optimized:  loop versioned for vectorization because of possible aliasing
```

`vec.c:6`으로 시작하는 두 줄이 `sum`입니다. 덧셈 순서를 지키면서 벡터로 만들면 이득이 없다고 보고 그만뒀습니다. 마지막 줄은 `add`의 배열이 겹치는지 실행할 때 검사하는 코드가 붙었다는 뜻입니다. 겹치지 않는다고 `restrict`로 약속하면 이 검사가 사라집니다.

보고에 `vectorized`가 있어도 끝이 아닙니다. 첫 표의 "그대로"처럼 곱셈만 묶이고 덧셈은 하나씩일 수 있으니 역어셈블리에서 `fmla`와 서로 다른 누산기 레지스터가 있는지 봅니다. 보고를 읽는 법, `restrict`를 붙여도 되는 조건, OpenMP로 허락을 주는 법은 [Modern Recipes 8-07](/blog/embedded/modern-recipes/part8-07-simd)에 있습니다.

AArch64 GCC에는 NEON이 처음부터 켜져 있습니다. 예전 글에 나오는 `-mfpu=neon`은 32-bit Arm용이라, 주면 `unrecognized command-line option` 오류가 납니다.

## 기대한 배수가 안 나올 때

| 재 보니 | 뜻 | 다음에 할 일 |
|---|---|---|
| 합·최댓값을 구하는 루프가 4배에서 멈춤 | 사슬 | 벡터 누산기를 나눔 |
| 누산기를 늘려도 그대로 | load나 연산기 | 앞의 표처럼 하한을 계산하고, 닿았으면 멈춤 |
| 작은 배열에서만 빠름 | 캐시 밖의 대역폭 | 단계를 묶거나 자료형을 줄임 |
| 처음부터 차이가 없음 | 이미 벡터화됐거나, 전혀 안 됐음 | 컴파일러 보고와 역어셈블리 확인 |
| 계산이 많은 코드인데 스칼라의 2배쯤 | 스칼라가 이미 연산기를 채우고 있었음 | 그 코어의 Software Optimization Guide에서 128-bit `fmla`와 스칼라 `fmadd`의 throughput을 비교 |

칸마다 다른 일을 하는 코드는 배수를 따지기 전에 구조부터 바꿔야 합니다.

- **칸마다 갈라지는 조건:** 두 결과를 모두 계산하고 비교 결과로 하나를 고릅니다. 버리는 계산만큼 이득이 줄어듭니다.
- **`a[idx[i]]`처럼 흩어진 읽기:** NEON의 `vld1q`는 이어진 네 개만 읽습니다. 데이터를 [모아 두는 배치](/blog/embedded/performance-engineering/part2-07-cache-line)를 먼저 봅니다.
- **`a[i] = a[i-1] + x[i]`처럼 앞 결과를 쓰는 계산:** 칸으로 나눌 수 없습니다. 채널이 여러 개라면 채널을 칸에 나눠 담습니다.

> ⚠️ `int16_t`를 `float`로 바꾸는 비용을 빼먹기

ADC 값은 `int16_t`이고 계산은 `float`인 코드가 많습니다. NEON에는 이 변환을 한 번에 하는 intrinsic이 없습니다. `vcvtq_f32_s16`은 있을 법한 이름이지만 `arm_neon.h`에 없어 컴파일되지 않습니다. `vmovl_s16`으로 32-bit로 넓히고 `vcvtq_f32_s32`로 바꿔야 해서 `sshll`과 `scvtf` 두 명령이 듭니다. 담는 수도 여덟에서 넷으로 줄어듭니다. 정수로 끝까지 계산할 수 있으면 변환도 없고 한 번에 여덟 개를 처리합니다.

> ⚠️ 남는 원소를 잊기

`dot`의 마지막 루프를 빼면 길이가 16의 배수일 때만 맞습니다. 길이가 10이면 하나도 더하지 않습니다. 반대로 조건을 `i < n`으로 쓰면 배열 밖을 읽습니다. 0, 1, 15, 16, 17처럼 경계 근처의 길이를 꼭 시험합니다. `vld1q_f32` 자체는 16바이트로 정렬되지 않은 주소도 읽을 수 있습니다.

## Cortex-M과 SVE에서는

Cortex-M에는 NEON이 없습니다. 대신 Cortex-M52·M55·M85가 **MVE**(M-profile Vector Extension, 제품 이름 Helium)를 지원합니다. Arm의 제품 페이지는 M55와 M85에서 이것을 선택 사항으로 적으므로, 쓰려는 칩에 들어 있는지 데이터시트에서 확인합니다. 128-bit 벡터를 쓰지만 NEON과 다른 명령이라 intrinsic과 헤더(`arm_mve.h`)도 따로입니다. 남는 원소까지 벡터로 처리하는 코드와 어셈블리는 [Modern Recipes 8-07의 MVE 절](/blog/embedded/modern-recipes/part8-07-simd#cortex-m의-mve--predicate-tail)에 있습니다.

**SVE**(Scalable Vector Extension)는 벡터 길이를 코드에 적지 않는 Cortex-A용 확장입니다. 길이는 코어마다 다르고, 128-bit부터 2048-bit까지 128-bit의 배수입니다. 루프는 이 하드웨어의 칸 수만큼 나아가고, 켜진 칸만 계산합니다.

```c
#include <arm_sve.h>

void add_sve(float *a, float *b, float *c, int N) {
    int i = 0;
    svbool_t pg = svwhilelt_b32(i, N);
    while (svptest_first(svptrue_b32(), pg)) {
        svfloat32_t va = svld1(pg, &a[i]);
        svfloat32_t vb = svld1(pg, &b[i]);
        svst1(pg, &c[i], svadd_z(pg, va, vb));
        i += svcntw();
        pg = svwhilelt_b32(i, N);
    }
}
```

`svwhilelt_b32(i, N)`은 i부터 N 앞까지의 칸만 켜고, `svcntw()`는 벡터 하나에 `float`가 몇 개 담기는지 알려 줍니다. 마지막에 남는 원소도 같은 루프가 처리하므로 뒤처리 코드가 없습니다. GCC 16.2의 `-O2 -march=armv8.2-a+sve`로 컴파일하면 `whilelt`, `ld1w`, `fadd`, `st1w`가 나옵니다. 이 코드는 컴파일만 했고 실행하지는 않았습니다.

벡터가 길어져도 이 글의 계산은 같습니다. 사슬, 연산기, load 가운데 가장 큰 것이 배수를 정합니다.

## 전체 코드

M2 Pro, Apple clang 21.0.0에서 쟀습니다. 표의 값은 한 번 실행한 결과에서 15회의 중앙값입니다. 1분 load average가 65~110인 바쁜 상태였습니다. 세 번 실행한 중앙값은 32 KB에서 3% 안에서 맞았고, 2 MB와 128 MB의 빠른 버전은 최대 23%, 다항식은 최대 14% 벌어졌습니다. [2-01의 `cycles.h`](/blog/embedded/performance-engineering/part2-01-pipeline#전체-코드로-재현하기)를 같은 폴더에 둡니다. macOS에서만 돕니다.

```bash
clang -O2 -Wall -o dot dot.c && ./dot
clang -O2 -Wall -DN=262144 -o dotL2 dot.c && ./dotL2       # 2 MB
clang -O2 -Wall -DN=16777216 -o dotM dot.c && ./dotM       # 128 MB
clang -O2 -Wall -o poly poly.c && ./poly
```

<details>
<summary>dot.c: 내적 여덟 버전</summary>

```c title="dot.c"
#include <arm_neon.h>
#include <stdio.h>
#include "cycles.h"                    /* the file from part 2-01 */

#ifndef N
#define N 4096                         /* a multiple of 32 */
#endif
enum { CALLS = 40000000 / N };
static float a[N], b[N];
static volatile float result;
#define VERSION __attribute__((noinline)) static void
/* Compile the loop as written: no vectors, no extra unrolling. */
#define AS_WRITTEN _Pragma("clang loop vectorize(disable) interleave(disable) unroll(disable)")

VERSION scalar1(void) {
    float s = 0;
    AS_WRITTEN for (int i = 0; i < N; i++) s += a[i] * b[i];
    result = s;
}
VERSION scalar4(void) {
    float s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    AS_WRITTEN for (int i = 0; i < N; i += 4) {
        s0 += a[i] * b[i];         s1 += a[i + 1] * b[i + 1];
        s2 += a[i + 2] * b[i + 2]; s3 += a[i + 3] * b[i + 3];
    }
    result = (s0 + s1) + (s2 + s3);
}

/* neonV: V vector accumulators, 4 * V elements per pass */
#define NEON(V)                                                            \
VERSION neon##V(void) {                                                    \
    float32x4_t s[V];                                                      \
    for (int v = 0; v < V; v++) s[v] = vdupq_n_f32(0);                     \
    AS_WRITTEN for (int i = 0; i < N; i += 4 * V)                          \
        _Pragma("clang loop unroll(full)") for (int v = 0; v < V; v++)     \
            s[v] = vfmaq_f32(s[v], vld1q_f32(&a[i + 4 * v]),               \
                                   vld1q_f32(&b[i + 4 * v]));              \
    for (int v = 1; v < V; v++) s[0] = vaddq_f32(s[0], s[v]);              \
    result = vaddvq_f32(s[0]);                                             \
}
NEON(1) NEON(2) NEON(4) NEON(8)

VERSION plain(void) {                  /* whatever -O2 does on its own */
    float s = 0;
    for (int i = 0; i < N; i++) s += a[i] * b[i];
    result = s;
}
VERSION allowed(void) {                /* the same loop, sum order released */
    float s = 0;
    for (int i = 0; i < N; i++) {
#pragma clang fp reassociate(on)
        s += a[i] * b[i];
    }
    result = s;
}

static void measure(const char *name, void (*f)(void)) {
    double t[RUNS];
    for (int r = 0; r < RUNS; r++) {
        count_t p = now();
        for (int k = 0; k < CALLS; k++) f();
        count_t q = now();
        t[r] = (q.cycles - p.cycles) / CALLS / N;
    }
    sort_runs(t);
    printf("%-8s %6.3f (%.3f-%.3f)  result %.9g\n",
           name, t[RUNS / 2], t[0], t[RUNS - 1], result);
}

int main(void) {
    prefer_fast_core();
    for (int i = 0; i < N; i++) { a[i] = (i % 16) * 0.25f; b[i] = 1.0f - (i % 8) * 0.125f; }
    measure("scalar1", scalar1);
    measure("scalar4", scalar4);
    measure("neon1", neon1);
    measure("neon2", neon2);
    measure("neon4", neon4);
    measure("neon8", neon8);
    measure("plain", plain);
    measure("allowed", allowed);
}
```

</details>

<details>
<summary>poly.c: 16차 다항식</summary>

```c title="poly.c"
#include <arm_neon.h>
#include <stdio.h>
#include "cycles.h"                    /* the file from part 2-01 */

enum { N = 7680, DEG = 16, CALLS = 1500 };   /* 30 KB */
static float x[N];
#define VERSION __attribute__((noinline)) static void
#define UNROLL _Pragma("clang loop unroll(full)")

VERSION scalar(void) {
#pragma clang loop vectorize(disable) interleave(disable) unroll(disable)
    for (int i = 0; i < N; i++) {
        float y = 0.5f;
        for (int k = 0; k < DEG; k++) y = y * x[i] + 0.25f;
        x[i] = y;
    }
}
/* neonV: V vectors go through the 16 steps side by side */
#define NEON(V)                                                            \
VERSION neon##V(void) {                                                    \
    const float32x4_t c = vdupq_n_f32(0.25f);                              \
    _Pragma("clang loop unroll(disable)")                                  \
    for (int i = 0; i < N; i += 4 * V) {                                   \
        float32x4_t in[V], y[V];                                           \
        UNROLL for (int v = 0; v < V; v++) {                               \
            in[v] = vld1q_f32(&x[i + 4 * v]);                              \
            y[v] = vdupq_n_f32(0.5f);                                      \
        }                                                                  \
        UNROLL for (int k = 0; k < DEG; k++)                               \
            UNROLL for (int v = 0; v < V; v++) y[v] = vfmaq_f32(c, y[v], in[v]); \
        UNROLL for (int v = 0; v < V; v++) vst1q_f32(&x[i + 4 * v], y[v]); \
    }                                                                      \
}
NEON(1) NEON(2) NEON(4) NEON(8)

static void measure(const char *name, int lanes, void (*f)(void)) {
    double t[RUNS];
    for (int i = 0; i < N; i++) x[i] = 0.5f;
    for (int r = 0; r < RUNS; r++) {
        count_t p = now();
        for (int k = 0; k < CALLS; k++) f();
        count_t q = now();
        t[r] = (q.cycles - p.cycles) / CALLS / N;
    }
    sort_runs(t);
    printf("%-7s %6.2f (%.2f-%.2f)  multiply-adds started per cycle %.1f\n",
           name, t[RUNS / 2], t[0], t[RUNS - 1], DEG / t[RUNS / 2] / lanes);
}

int main(void) {
    prefer_fast_core();
    measure("scalar", 1, scalar);
    measure("neon1", 4, neon1);
    measure("neon2", 4, neon2);
    measure("neon4", 4, neon4);
    measure("neon8", 4, neon8);
}
```

</details>

cycle당 `fmla`, 스칼라 `fmadd`, load의 수는 2-01의 `run.c`에 독립 명령만 넣어 쟀습니다. `fmla` 16개는 4.12 cycle, load 8개는 2.84 cycle이었습니다. `fmadd` 16개는 가장 빠를 때 4.0 cycle입니다. 바쁜 컴퓨터라 `fmadd`의 중앙값은 실행마다 4.0에서 8.0 사이로 흔들렸고, 코어의 능력을 보는 값이므로 최솟값을 썼습니다.

```bash
{ for k in $(seq 0 15); do echo "fmla v$k.4s, v30.4s, v31.4s"; done
  echo 'subs x2, x2, #1'; echo 'b.ne 1b'; } > fmla16.s
{ for k in $(seq 0 15); do echo "fmadd s$k, s30, s31, s29"; done
  echo 'subs x2, x2, #1'; echo 'b.ne 1b'; } > fmadd16.s
{ for k in $(seq 0 7); do echo "ldr q$k, [x4]"; done
  echo 'subs x2, x2, #1'; echo 'b.ne 1b'; } > ldq8.s
for f in fmla16 fmadd16 ldq8; do clang -O2 -DBODY="\"$f.s\"" -o run run.c && ./run; done
```

## 정리

- 누산기 하나짜리 NEON은 합을 넷으로 나눈 스칼라와 속도가 같았습니다. 벡터 누산기까지 나눠야 NEON의 연산기를 씁니다.
- 필요한 누산기 수는 사슬 한 단계의 cycle을 벡터 하나에 드는 load·연산 cycle로 나눈 값입니다. M2 Pro의 내적은 여섯 개쯤이고, 그 뒤로는 load가 막습니다.
- 칸이 넷이라고 늘 4배는 아닙니다. Cortex-A55와 A72에서는 스칼라가 이미 연산기 둘을 채우고 있으면 2배까지이고, 사슬에 묶여 있었으면 4배도 나올 수 있습니다. A55에서 L1 안의 내적은 합을 나눈 스칼라보다 빨라지지 않는다는 계산이 나옵니다.
- 덧셈 순서를 바꿔도 되면 허락만 줘도 컴파일러가 같은 코드를 만듭니다. intrinsic은 그것으로 부족할 때 씁니다.

다음 편에서는 **PMU**를 다룹니다. 여기서 cycle로 짐작한 원인을 하드웨어 카운터로 직접 셉니다.

## 관련 항목

- [2-01: CPU 파이프라인 분석](/blog/embedded/performance-engineering/part2-01-pipeline) — 사슬과 latency, 합을 몇 개로 나눌지 정하는 식
- [2-08: 메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) — 데이터가 DRAM에 있을 때 배수를 묶는 상한
- [2-10: PMU](/blog/embedded/performance-engineering/part2-10-pmu) — IPC가 높은 스칼라가 NEON보다 느린 예
- [Modern Recipes 8-07: SIMD 적용 점검](/blog/embedded/modern-recipes/part8-07-simd) — 벡터화 보고, 남는 원소, MVE, OpenMP SIMD를 제품 코드에 적용할 때의 확인 목록

## 참고 자료

- [Arm AAPCS64](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst) (SIMD and Floating-Point registers)
- [Cortex-A72 Software Optimization Guide (UAN 0016A)](https://documentation-service.arm.com/static/5ed75eeeca06a95ce53f93c7) 3.10, 3.12, 3.15; [Cortex-A55 Software Optimization Guide (EPM-128372 Issue 4.0)](https://documentation-service.arm.com/static/6385cb83ff39817c1136abd8) 4.11, 4.13, 4.16
- Arm 제품 페이지 [Cortex-M52](https://www.arm.com/products/silicon-ip-cpu/cortex-m/cortex-m52), [Cortex-M55](https://www.arm.com/products/silicon-ip-cpu/cortex-m/cortex-m55), [Cortex-M85](https://www.arm.com/products/silicon-ip-cpu/cortex-m/cortex-m85) (Helium)
- Linux v6.12 `Documentation/arch/arm64/sve.rst`
