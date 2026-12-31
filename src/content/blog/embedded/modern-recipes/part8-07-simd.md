---
title: "SIMD 적용 점검 — Vectorizer 보고·Tail 처리·OpenMP SIMD"
slug: "embedded/modern-recipes/part8-07-simd"
date: 2026-04-17T09:06:00
description: "Clang은 배열 합을 벡터화했다고 보고했지만 시간은 그대로였습니다. 보고, 생성된 명령, 실행 시간을 차례로 보며 이유를 찾아 20배 빠르게 고치고, 남은 원소(tail)와 `restrict`가 틀리는 조건을 NEON과 QEMU의 Cortex-M55에서 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 95
tags: [recipes, simd, vectorization, intrinsics, openmp]
topics: ["embedded"]
---

## 한 줄 요약

> **"vectorized" 보고는 빨라졌다는 뜻이 아닙니다.** 핵심 연산이 정말 여러 개씩 실행되는지 생성된 명령에서 보고, 시간을 재고, 남은 원소와 겹치는 버퍼에서도 답이 맞는지 확인합니다.

## 보고는 성공인데 시간은 그대로

센서 샘플 1,024개의 평균을 구하려고 `float` 배열을 더하는 함수가 있습니다. 프로파일에서 이 함수가 눈에 띄어 Clang의 `-O3`로 빌드했더니 보고에 `vectorized loop`가 나왔습니다. 비교하려고 같은 파일을 GCC의 `-O3`로 빌드하니 이번에는 `couldn't vectorize loop`입니다. 시간을 재면 이렇습니다.

| 코드 | 보고 | 1,024개를 더하는 시간 |
|---|---|---:|
| Clang `-O3`, 그대로 | `vectorized loop` | 762 ns |
| GCC `-O3`, 그대로 | `couldn't vectorize loop` | 823 ns |
| Clang `-O3 -fopenmp-simd`, 한 줄을 더함 | `vectorized loop` | **39 ns** |

벡터화했다는 쪽과 못 했다는 쪽이 거의 같습니다. 반면 첫째 줄과 셋째 줄은 보고가 똑같은데 20배 차이가 납니다. **보고만 봐서는 알 수 없습니다.** 이 글은 셋째 줄로 가는 길을 따라가고, 그렇게 고친 코드가 틀린 답을 내는 조건까지 확인합니다.

SIMD(Single Instruction, Multiple Data)는 명령 하나로 여러 원소에 같은 연산을 하는 방식입니다. Arm의 NEON은 128-bit 레지스터 하나에 `float` 넷을 담아 한 번에 더하고, 이 칸 하나하나를 lane이라고 부릅니다. 컴파일러가 일반 loop를 이런 명령으로 바꾸는 일이 자동 벡터화입니다.

측정은 Apple M2 Pro에서 했습니다. NEON을 실제로 실행하지만 대상 보드는 아닙니다. 배수는 코어마다 다르므로 숫자 대신 확인하는 순서를 가져갑니다. 코어에서 기대할 배수를 계산하는 법은 [Embedded Performance Engineering 2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)에 있습니다. 컴파일러는 Homebrew GCC 16.2.0과 Clang 23.1.8입니다. 아래의 `clang`은 `$(brew --prefix llvm)/bin/clang`입니다. macOS에 들어 있는 Apple clang은 레지스터 번호가 다른 명령을 냅니다.

## 세 가지 적용 방법

| 방법 | 코드의 역할 | 확인할 점 |
|---|---|---|
| 자동 벡터화 | 일반 C loop를 쓰고, 버퍼가 겹치지 않으면 그렇다고 약속 | vectorizer 보고, 생성된 assembly, scalar로 남은 경로 |
| Intrinsic | 특정 ISA(명령어 집합) 연산을 직접 지정 | 대상 ISA 지원, tail, 정렬, overflow 때 값이 감기는지 최댓값에 멈추는지(saturation) |
| OpenMP SIMD | loop를 SIMD로 실행해도 된다고 표시 | 반복 사이 의존성, reduction(여러 값을 합 하나로 모으는 연산), `aligned` 전제, 컴파일러 지원 |

세 방법은 순서대로 시험합니다. 먼저 일반 loop를 컴파일러에 맡기고, 그 결과가 부족하다는 것이 측정으로 확인된 loop에만 intrinsic이나 데이터 배치 변경을 검토합니다. intrinsic은 ISA에 묶여 대상 코어가 바뀌면 다시 써야 하기 때문입니다.

## 컴파일러가 실제로 한 일 확인하기

`-O3`를 붙였다고 loop가 vectorize됐다고 볼 수는 없습니다. 아래 네 loop를 GCC와 Clang에 넣고 vectorizer 보고를 받아 보았습니다.

```c title="loops.c"
#include <stddef.h>

void add_arrays(const float *a, const float *b, float *out, size_t n) {
    for (size_t i = 0; i < n; ++i) out[i] = a[i] + b[i];
}

void add_arrays_restrict(const float *restrict a, const float *restrict b,
                         float *restrict out, size_t n) {
    for (size_t i = 0; i < n; ++i) out[i] = a[i] + b[i];
}

void prefix_sum_in_place(float *values, size_t n) {
    for (size_t i = 1; i < n; ++i) values[i] += values[i - 1];
}

float sum_array(const float *values, size_t n) {
    float sum = 0.0f;
    for (size_t i = 0; i < n; ++i) sum += values[i];
    return sum;
}
```

```bash
gcc-16 -O3 -fopt-info-vec-optimized -fopt-info-vec-missed -c loops.c
```

```text
loops.c:4:26: optimized: loop vectorized using 16 byte vectors and unroll factor 4
loops.c:4:26: optimized:  loop versioned for vectorization because of possible aliasing
loops.c:9:26: optimized: loop vectorized using 16 byte vectors and unroll factor 4
loops.c:13:26: missed: couldn't vectorize loop
loops.c:13:55: missed: not vectorized, possible dependence between data-refs *_5 and *_2
loops.c:18:26: missed: couldn't vectorize loop
loops.c:18:26: missed: Loop costings may not be worthwhile.
```

줄 번호별로 읽으면 이렇습니다.

- **4행 `add_arrays`**: vectorize됐지만 "loop versioned … because of possible aliasing"이 붙었습니다. 세 포인터가 겹칠지 모르므로, 컴파일러가 실행 중에 겹침을 검사해 vector 경로와 scalar 경로 중 하나를 고르는 코드를 만든 것입니다.
- **9행 `add_arrays_restrict`**: `restrict`로 겹치지 않는다고 약속하자 검사 없이 vectorize됐습니다.
- **13행 `prefix_sum_in_place`**: `values[i]`가 바로 앞 반복이 쓴 `values[i - 1]`을 읽으므로 vectorize하지 않았습니다. 반복 사이 의존성은 lane으로 나눌 수 없습니다.
- **18행 `sum_array`**: `float` 합은 벡터화하지 않았습니다. lane마다 부분합을 만들면 덧셈 순서가 바뀌는데, 부동소수점은 결합법칙이 성립하지 않아 GCC는 그렇게 바꿀 수 없습니다. 그래서 순서를 그대로 지키는 합(in-order reduction)만 검토했고, 그 방식은 이득이 없다고 비용 모델이 판단했습니다. 보고의 "Loop costings may not be worthwhile"이 그 뜻입니다. `-ffast-math`로 순서 변경을 허락하면 같은 GCC가 "loop vectorized using 16 byte vectors"를 냅니다.

같은 파일을 `-O2`로 빌드하면 GCC 16.2.0은 네 loop 모두 "couldn't vectorize loop"를 냅니다. **같은 코드도 `-O2`와 `-O3`에서 결과가 다릅니다.** `-O2`도 `-ftree-loop-vectorize`를 켜지만 비용 모델이 `-fvect-cost-model=very-cheap`입니다(`gcc-16 -O2 -Q --help=optimizers`로 확인). GCC 문서에 따르면 이 모델은 실행 중 의존성·정렬 검사가 필요한 loop를 vectorize하지 않으므로, 4행은 "would need a runtime alias check"로 빠집니다.

겹치지 않는다고 약속한 9행도 벡터로 바뀌지 않았습니다. 보고는 "Loop costings not worthwhile"입니다. very-cheap은 vector loop를 한 번 도는 비용이 같은 수의 scalar 반복보다 싸야 한다는 조건을 더 둡니다(GCC 16.2.0 `tree-vect-loop.cc:1915`). 덧셈 하나짜리 본문은 이 조건을 넘지 못합니다. 그렇다고 이득이 없는 것은 아닙니다. 1,024개에서 9행 함수는 `-O2`가 301 ns, `-O3`가 82 ns였습니다. 13행과 18행이 빠진 이유는 `-O3`와 같습니다.

Clang은 보고 방식이 다릅니다.

```bash
clang -O3 -Rpass=loop-vectorize -Rpass-missed=loop-vectorize -c loops.c
```

```text
loops.c:4:5: remark: vectorized loop (vectorization width: 4, interleaved count: 4) [-Rpass=loop-vectorize]
loops.c:9:5: remark: vectorized loop (vectorization width: 4, interleaved count: 4) [-Rpass=loop-vectorize]
loops.c:13:5: remark: loop not vectorized [-Rpass-missed=loop-vectorize]
loops.c:18:5: remark: vectorized loop (vectorization width: 4, interleaved count: 4) [-Rpass=loop-vectorize]
```

vectorization width 4는 한 번에 lane 4개를 처리한다는 뜻이고, interleaved count 4는 그런 vector 연산 4묶음을 한 반복에 펼쳐 넣었다는 뜻입니다. GCC의 "unroll factor"도 비슷하게 한 vector 반복이 원래 반복 몇 개를 처리하는지를 말합니다.

Clang은 18행 `sum_array`를 "vectorized loop"라고 보고합니다. 그런데 `clang -O3 -S loops.c`로 assembly를 뽑아 `sum_array`의 loop 본문을 보면 덧셈은 여전히 하나씩입니다.

```text
ldp	q1, q2, [x10, #-32]
mov	s3, v1[3]
mov	s4, v1[2]
mov	s5, v1[1]
...
fadd	s0, s0, s1
fadd	s0, s0, s5
fadd	s0, s0, s4
```

`q1`·`q2`는 128-bit vector 레지스터이고, `v1[3]`은 `q1`의 네 번째 lane, `s0`·`s1`은 32-bit scalar `float` 레지스터입니다. load는 vector 레지스터로 한 번에 하지만, 꺼낸 원소를 `s0`에 원래 순서대로 하나씩 더합니다. 덧셈 순서를 지키느라 합산 자체는 병렬로 하지 않았습니다. 처음의 762 ns는 여기서 나옵니다. 앞 덧셈이 끝나야 다음 덧셈을 시작할 수 있으므로, 읽기를 묶어도 시간은 줄지 않습니다. 확인할 것은 `fadd` 뒤의 레지스터입니다. `s0`이면 하나씩, `v0.4s`나 `fadd.4s`면 넷씩 더합니다. GCC와 Clang 진단 옵션은 [GCC Developer Options](https://gcc.gnu.org/onlinedocs/gcc/Developer-Options.html)와 [Clang 사용자 매뉴얼의 optimization remark](https://clang.llvm.org/docs/UsersManual.html#options-to-emit-optimization-reports)에 있습니다.

### 보고에서 다음 할 일로

| 본 것 | 뜻 | 할 일 |
|---|---|---|
| `possible aliasing` | 벡터화됐고, 실행 중 겹침 검사가 붙음 | 짧은 배열로 자주 부르고 절대 겹치지 않으면 `restrict`. 긴 배열에서는 차이가 작음 |
| `possible dependence` | 앞 반복의 결과를 씀 | 계산 방법을 바꾸지 않으면 나눌 수 없음 |
| `float` 합에서 `Loop costings` | 덧셈 순서를 지키면 이득이 없음 | 마지막 자리 차이를 받아들이면 [`omp simd reduction`](#openmp-simd와-계약) |
| 보고는 `vectorized`, 명령은 `fadd s0` 반복 | 읽기만 벡터로 함 | 위와 같음 |
| `-O2`에서만 `missed` | 비용 모델이 더 엄격함 | 그 파일만 `-O3`로 빌드해 시간을 비교 |

겹침 검사의 값은 길이에 달렸습니다. GCC `-O3`에서 `add_arrays()`와 `restrict`를 붙인 함수를 비교하면 15개에서는 3.10 ns와 2.75 ns, 1,024개에서는 81.9 ns와 81.7 ns였습니다.

## 임의 길이에서 안전한 vector loop

vector loop는 lane 수만큼씩 처리하므로, 길이가 그 배수가 아니면 마지막에 원소가 남습니다. 이 남은 부분을 tail이라고 부르고, 처리하는 방법은 두 가지입니다.

![위쪽은 원소 10개를 NEON lane 4개로 처리할 때 vector 두 번과 scalar 두 번으로 나누는 방식, 아래쪽은 MVE·SVE에서 세 번째 vector 명령이 predicate로 lane 두 개만 켜서 처리하고 나머지 두 lane은 읽지도 쓰지도 않는 방식](/images/blog/modern-recipes/diagrams/part8-07-simd-tail.svg)

위쪽은 vector로 처리할 수 있는 만큼 처리한 뒤 남은 원소를 scalar loop로 처리합니다. 아래쪽은 predicate(lane마다 켜고 끄는 mask)로 마지막 vector 명령의 일부 lane만 켜서, 남은 원소까지 vector 명령으로 처리합니다. 꺼진 lane은 메모리를 읽지도 쓰지도 않으므로 배열 끝을 넘지 않습니다.

NEON은 위쪽 방식을 씁니다. 다음 함수는 입력 두 배열을 더해 별도 출력 배열에 씁니다. 세 포인터가 가리키는 범위는 겹치지 않아야 하고, `count`개 원소를 모두 읽고 쓸 수 있어야 합니다.

```c title="simd-add-neon.c"
#include <arm_neon.h>
#include <stddef.h>

void add_f32_neon(const float * restrict a, const float * restrict b,
                  float * restrict out, size_t count) {
    while (count >= 4) {
        const float32x4_t va = vld1q_f32(a);
        const float32x4_t vb = vld1q_f32(b);
        vst1q_f32(out, vaddq_f32(va, vb));
        a += 4; b += 4; out += 4; count -= 4;
    }
    while (count != 0) {
        *out++ = *a++ + *b++;
        --count;
    }
}
```

tail은 속도에도 영향을 줍니다. Clang이 만든 `add_arrays()`는 한 반복에 16개를 처리합니다. 그래서 16개를 더하는 데 2.2 ns, 15개를 더하는 데 5.3 ns가 걸렸습니다. 하나 적은 쪽이 두 배 넘게 느립니다. 늘 짧은 배열만 넘기는 함수라면 1,024개의 배수를 기대할 수 없으므로 실제 길이로 잽니다.

tail 처리가 맞는지는 lane 수 근처의 길이에서 확인합니다. 아래 검사는 길이 0부터 17까지 scalar 결과와 비교하고, 출력 배열의 `n`번째 칸(쓰면 안 되는 칸)이 그대로인지도 봅니다.

```c title="neon_test.c"
/* Compare add_f32_neon with a scalar loop for every length 0..17. */
#include <stdio.h>
#include <string.h>
#include "simd-add-neon.c"

int main(void) {
    float a[17], b[17], out[18], ref[18];
    for (int i = 0; i < 17; ++i) { a[i] = (float)i * 0.5f; b[i] = (float)(17 - i); }
    int bad = 0;
    for (size_t n = 0; n <= 17; ++n) {
        memset(out, 0x7f, sizeof out);       /* poison, including one past n */
        memcpy(ref, out, sizeof ref);
        for (size_t i = 0; i < n; ++i) ref[i] = a[i] + b[i];
        add_f32_neon(a, b, out, n);
        if (memcmp(out, ref, sizeof out) != 0) { printf("mismatch at n=%zu\n", n); bad = 1; }
    }
    printf("%s\n", bad ? "FAIL" : "lengths 0..17 match scalar, element n untouched");
    return bad;
}
```

```bash
clang -O2 -Wall -Wextra -fsanitize=address,undefined neon_test.c -o neon_test && ./neon_test
```

```text
lengths 0..17 match scalar, element n untouched
```

### `restrict`가 거짓말이 되면

`restrict`는 컴파일러가 검사해 주는 표시가 아니라 호출자가 지킬 약속입니다. 어기면 무슨 일이 생기는지 봅니다. 출력이 입력보다 한 칸 뒤에서 시작하도록 겹쳐 넘깁니다. 모두 1을 더하므로 차례로 계산하면 1, 2, 3, …이 나와야 합니다.

```c title="overlap.c"
/* out starts one element after a: each result feeds the next one. */
#include <stddef.h>
#include <stdio.h>

void add_arrays(const float *a, const float *b, float *out, size_t n);
void add_arrays_restrict(const float *restrict a, const float *restrict b,
                         float *restrict out, size_t n);

int main(void) {
    float one[8] = { 1, 1, 1, 1, 1, 1, 1, 1 };
    float x[9] = { 0 }, y[9] = { 0 };
    add_arrays(x, one, x + 1, 8);
    add_arrays_restrict(y, one, y + 1, 8);
    printf("no restrict: ");
    for (int i = 1; i <= 8; i++) printf(" %g", x[i]);
    printf("\nrestrict:    ");
    for (int i = 1; i <= 8; i++) printf(" %g", y[i]);
    puts("");
    return 0;
}
```

```bash
gcc-16 -O3 overlap.c loops.c -o overlap && ./overlap
```

```text
no restrict:  1 2 3 4 5 6 7 8
restrict:     1 1 1 1 2 1 1 1
```

`restrict`를 붙인 함수는 앞 결과를 쓰기 전에 네 개를 먼저 읽어 틀린 답을 냈습니다. 오류도 경고도 없습니다. Clang `-O3`도 같은 답을 냈습니다. 그런데 GCC `-O2`로 빌드하면 두 줄이 같습니다. 이 loop를 벡터로 바꾸지 않기 때문입니다. Clang은 `-O2`에서도 틀립니다. **`-O2`에서 통과한 시험은 `-O3`에서 지킬 약속을 확인해 주지 않습니다.** 겹칠 수 있는 API라면 `restrict`를 빼고 컴파일러의 겹침 검사에 맡깁니다.

intrinsic으로 쓴 `add_f32_neon()`은 `restrict`를 빼도 안전해지지 않습니다. 실행 중 검사는 컴파일러가 C loop를 자동으로 바꿀 때만 넣기 때문입니다. 겹치는 입력이 필요하면 함수 앞에서 직접 검사해 scalar loop로 보냅니다.

## Cortex-M의 MVE — predicate tail

MVE(M-profile Vector Extension, 상품명 Helium)는 Cortex-M55·M85 같은 Cortex-M용 SIMD입니다. 두 코어에서도 선택 사항이므로 쓰려는 칩에 들어 있는지 데이터시트에서 먼저 확인합니다. NEON과 이름이 비슷한 intrinsic이 있지만 별도 ISA이고 헤더도 `arm_mve.h`로 따로입니다. MVE는 그림 아래쪽의 predicate tail을 쓸 수 있습니다. 아래 함수는 signed 16-bit 두 배열을 더하고, 마지막 1~7개 원소도 vector 명령으로 처리합니다. 호출자는 모든 합이 `int16_t` 범위 안에 든다는 조건을 지켜야 합니다.

```c title="simd-add-mve.c"
#include <arm_mve.h>
#include <stddef.h>
#include <stdint.h>

void add_i16_mve(const int16_t * restrict a, const int16_t * restrict b,
                 int16_t * restrict out, size_t count) {
    while (count != 0) {
        const uint32_t lanes = count >= 8 ? 8u : (uint32_t)count;
        const mve_pred16_t pg = vctp16q(lanes);
        const int16x8_t va = vld1q_z_s16(a, pg);
        const int16x8_t vb = vld1q_z_s16(b, pg);
        vst1q_p_s16(out, vaddq_x_s16(va, vb, pg), pg);
        if (count >= 8) { a += 8; b += 8; out += 8; count -= 8; }
        else { a += count; b += count; out += count; count = 0; }
    }
}
```

`vctp16q(lanes)`는 앞쪽 `lanes`개 lane만 켠 predicate를 만들고, `_z`가 붙은 load는 꺼진 lane을 0으로 채우고, `_p`가 붙은 store는 꺼진 lane을 메모리에 쓰지 않으며, `_x`가 붙은 연산은 꺼진 lane의 결과 값을 정하지 않습니다(Arm ACLE의 predication suffix 정의). 이 예제에서는 꺼진 lane의 값이 store에서 버려지므로 `_x`로 충분합니다. GCC로 컴파일한 결과에서 loop 본문을 보면 이렇습니다.

```bash
arm-none-eabi-gcc -ffreestanding -mcpu=cortex-m55 -mfloat-abi=hard -O2 -c simd-add-mve.c
arm-none-eabi-objdump -d --no-show-raw-insn simd-add-mve.o
```

```text
  1c:	vctp.16	lr
  20:	vpst
  24:	vldrht.u16	q2, [r0, #0]
  28:	vpst
  2c:	vldrht.u16	q1, [r1, #0]
  30:	vpst
  34:	vaddt.i16	q3, q2, q1
  ...
  3c:	vpst
  40:	vstrht.16	q3, [r2, #0]
```

`vctp.16`이 predicate를 만들고, `vpst` 다음의 `t`가 붙은 명령(`vldrht`, `vaddt`, `vstrht`)이 켜진 lane에만 동작합니다. scalar tail loop는 없습니다. `-ffreestanding`은 이 도구에 C 라이브러리 헤더가 없어 GCC 자체의 `stdint.h`를 쓰려고 붙였습니다.

명령이 나왔다고 답이 맞는 것은 아니므로 NEON과 같은 검사를 합니다. 보드 대신 QEMU 11.2.0의 Cortex-M55 보드 모델에서 실행합니다. `semihost()`는 UART 대신 `bkpt 0xAB`로 QEMU에 출력과 종료를 부탁합니다. 디버거가 없는 보드에서 부르면 fault가 나므로 UART 출력으로 바꿉니다. MVE는 리셋 직후 꺼져 있어서, `reset()`이 `CPACR` 레지스터에서 먼저 켭니다. 이 줄이 없으면 첫 vector 명령에서 fault가 납니다.

```c title="mve_test.c"
/* Compare add_i16_mve with a scalar loop for every length 0..17, on QEMU's Cortex-M55. */
#include <stdint.h>
#include "simd-add-mve.c"

static int semihost(int op, const void *arg) {
    register int r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xAB" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

static int16_t a[17], b[17], out[18];

int main(void) {
    for (int i = 0; i < 17; ++i) { a[i] = (int16_t)(i * 100); b[i] = (int16_t)(17 - i); }
    int bad = 0;
    for (int n = 0; n <= 17; ++n) {
        for (int i = 0; i < 18; ++i) out[i] = 0x7f7f;      /* poison, including one past n */
        add_i16_mve(a, b, out, (size_t)n);
        for (volatile int i = 0; i < 18; ++i) {            /* volatile: keep this loop scalar */
            int want = i < n ? a[i] + b[i] : 0x7f7f;
            if (out[i] != want) bad = 1;
        }
    }
    semihost(0x04, bad ? "FAIL\n" : "MVE: lengths 0..17 match scalar, element n untouched\n");
    semihost(0x18, (const void *)0x20026);                 /* SYS_EXIT, application exit */
    return 0;
}

static void reset(void) {
    *(volatile uint32_t *)0xE000ED88 |= 0xFu << 20;        /* CPACR: allow FP and MVE */
    __asm__ volatile("dsb\n isb");
    main();
    for (;;) {}
}
static void fault(void) { semihost(0x04, "fault\n"); semihost(0x18, (const void *)0x20023); for (;;) {} }

__attribute__((section(".vectors"), used))
static void (*const vectors[16])(void) = {
    (void (*)(void))0x20008000, reset, fault, fault, fault, fault, fault, fault,
};
```

```bash
arm-none-eabi-gcc -ffreestanding -nostdlib -mcpu=cortex-m55 -mfloat-abi=hard -O2 -Wall -Wextra \
  -Wl,-Ttext=0x100,-Tdata=0x20000000,--section-start=.vectors=0x0,-e,main \
  -o mve_test.elf mve_test.c
qemu-system-arm -M mps3-an547 -display none -semihosting -kernel mve_test.elf
```

```text
MVE: lengths 0..17 match scalar, element n untouched
```

`vctp16q(lanes)`를 `vctp16q(8)`로 바꿔 마지막에도 lane을 모두 켜면 같은 검사가 `FAIL`을 냅니다. 이 실행으로 알 수 있는 것은 값이 맞다는 것까지입니다. QEMU는 걸리는 시간을 흉내 내지 않으므로 속도는 Cortex-M55 보드에서 재야 합니다.

Cortex-A의 SVE도 같은 predicate 방식(`svwhilelt_b32`)을 쓰며, 예제와 생성 명령은 [Performance Engineering 2-09의 SVE 절](/blog/embedded/performance-engineering/part2-09-simd-neon)에 있습니다.

## OpenMP SIMD와 계약

OpenMP `simd` 지시문은 "이 loop는 SIMD lane으로 나눠 실행해도 된다"고 컴파일러에 알려 줍니다. 스레드를 만드는 `parallel for`와는 다른 지시문입니다. 위 `sum_array`처럼 덧셈 순서를 지켜야 해서 lane별 부분합을 쓸 수 없던 loop에, `reduction(+:sum)`으로 lane별 부분합을 허락할 수 있습니다. 처음 표에서 "한 줄을 더함"이라고 적은 코드입니다.

```c title="omp.c"
#include <stddef.h>

float sum_array_omp(const float *values, size_t n) {
    float sum = 0.0f;
    #pragma omp simd reduction(+:sum)
    for (size_t i = 0; i < n; ++i) sum += values[i];
    return sum;
}
```

```bash
gcc-16 -O3 -fopenmp-simd -fopt-info-vec-optimized -c omp.c
```

```text
omp.c:6:49: optimized: loop vectorized using 16 byte vectors and unroll factor 4
```

고치기 전후의 합 함수를 길이별로 쟀습니다. 측정 코드 `simd_bench.c`는 [글 끝](#측정-코드)에 있습니다.

| 원소 수 | Clang, 그대로 | Clang, `reduction` | GCC, 그대로 | GCC, `reduction` |
|---:|---:|---:|---:|---:|
| 7 | 4.40 ns | 4.35 ns | 4.75 ns | 2.30 ns |
| 15 | 5.55 ns | 5.30 ns | 6.95 ns | 2.75 ns |
| 64 | 16.70 ns | 3.85 ns | 28.85 ns | 6.25 ns |
| 1,024 | 762 ns | 39 ns | 823 ns | 168 ns |

GCC와 Clang의 차이는 부분합의 수입니다. 보고의 "interleaved count: 4"가 벡터 부분합 네 개를 뜻하고, GCC는 하나만 씁니다. 그 이유와 직접 나누는 법은 [Performance Engineering 2-09](/blog/embedded/performance-engineering/part2-09-simd-neon#첫째-한계-사슬)에 있습니다. 배열이 7개뿐이라면 Clang에서는 얻은 것이 없습니다.

답도 달라집니다. 1,024개의 합은 순서대로 더하면 4799.100586, GCC의 `reduction`은 4799.100098입니다. Clang의 `reduction`은 순서대로 더한 값과 같았습니다. 여기서는 소수점 넷째 자리에서 갈렸습니다. 결과를 미리 저장한 값과 비트까지 비교하는 시험이 있다면 허용 오차를 정하는 일이 먼저입니다.

`-fopenmp-simd`는 스레드 runtime 없이 `simd`·`declare simd` 같은 SIMD 관련 지시문만 처리하고 나머지 OpenMP 지시문은 무시하는 옵션입니다. GCC와 Clang에 모두 있습니다. `-ffast-math`를 파일 전체에 거는 대신 이 loop에만 순서 변경을 허락한 셈입니다. **이 옵션을 빼면 `#pragma omp simd`는 무시됩니다.** GCC는 `-Wall`을 켜야 경고하고, Clang은 `-Wall`에서도 알려 주지 않습니다. Clang의 보고는 옵션을 빼도 똑같이 `vectorized loop`이므로, 어셈블리에 `fadd.4s`가 나왔는지 확인합니다.

`#pragma omp simd aligned(values:64)`처럼 쓰는 `aligned` 절도 같은 성격입니다. 컴파일러에게 `values`가 64-byte 경계에 있다고 *약속*하는 것이지, 정렬을 만들어 주지 않습니다. allocator와 offset이 실제로 그 정렬을 보장할 때만 적습니다. 정렬을 만드는 방법은 [8-02: 메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다. 지시문의 정확한 조건은 [OpenMP 5.2 `simd` construct](https://www.openmp.org/spec-html/5.2/openmpse60.html)에서 확인합니다.

## 고친 뒤 확인하는 순서

1. **보고:** 바꾸려던 loop의 줄 번호에 `vectorized`가 나왔는지 봅니다. 릴리스 빌드와 같은 최적화 옵션을 씁니다.
2. **명령:** 핵심 연산이 `.4s`처럼 여러 lane을 쓰는지 봅니다. `s0`만 반복되면 1번의 보고는 무시합니다.
3. **답:** 길이 0, 1, lane 수의 바로 아래와 위, 큰 입력을 scalar와 비교합니다. 배열 끝 다음 칸이 그대로인지도 봅니다. 정수라면 넘칠 때 감기는지 최댓값에 멈추는지도 정합니다.
4. **시간:** 대상 보드에서 실제로 쓰는 길이로 반복해서 잽니다.

2번까지 맞는데 4번이 줄지 않았다면 계산이 아니라 다른 것이 막고 있습니다. 배열이 캐시보다 크다면 메모리, 짧다면 tail과 호출 비용입니다. 가려내는 표는 [Performance Engineering 2-09](/blog/embedded/performance-engineering/part2-09-simd-neon#기대한-배수가-안-나올-때)에 있습니다.

## 측정 코드

<details>
<summary><code>simd_bench.c</code></summary>

```c title="simd_bench.c"
/* ns per call, best of 25 runs. Link with loops.c and omp.c built the way you want to compare. */
#include <stdio.h>
#include <time.h>
#include <stddef.h>

void add_arrays(const float *a, const float *b, float *out, size_t n);
void add_arrays_restrict(const float *restrict a, const float *restrict b,
                         float *restrict out, size_t n);
float sum_array(const float *values, size_t n);
float sum_array_omp(const float *values, size_t n);

static float a[4096], b[4096], out[4096];
static volatile float sink;

static double now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e9 + t.tv_nsec;
}

#define BEST(result, call) do {                                 \
    result = 1e30;                                              \
    for (int r = 0; r < 25; r++) {                              \
        double t0 = now_ns();                                   \
        for (int k = 0; k < 20000; k++) { call; }               \
        double t = (now_ns() - t0) / 20000;                     \
        if (t < result) result = t;                             \
    }                                                           \
} while (0)

int main(void) {
    static const size_t lengths[] = { 3, 7, 15, 16, 31, 64, 1024 };
    for (int i = 0; i < 4096; i++) { a[i] = 0.1f * (float)(i % 97); b[i] = 1.0f; }
    puts("     n   sum_array  sum_omp  add_arrays  add_restrict   (ns per call)");
    for (size_t i = 0; i < sizeof lengths / sizeof lengths[0]; i++) {
        size_t n = lengths[i];
        double s, o, p, q;
        BEST(s, sink = sum_array(a, n));
        BEST(o, sink = sum_array_omp(a, n));
        BEST(p, add_arrays(a, b, out, n));
        BEST(q, add_arrays_restrict(a, b, out, n));
        printf("%6zu %10.2f %8.2f %11.2f %13.2f\n", n, s, o, p, q);
    }
    printf("sum of 1024: in order %.6f, lanes %.6f\n", sum_array(a, 1024), sum_array_omp(a, 1024));
    return 0;
}
```

</details>

비교할 컴파일러와 옵션으로 `loops.c`와 `omp.c`만 다시 빌드합니다. 이 글의 표는 `clang -O3`와 `gcc-16 -O3`로 만든 값이고, 25번 가운데 가장 빠른 것을 적었습니다. 다섯 번 실행했고 1,024개의 값은 1% 안에서 같았습니다. 짧은 배열은 첫 실행만 크게 벌어져서 그 실행은 뺐습니다.

```bash
gcc-16 -O3 -fopenmp-simd -c loops.c omp.c
clang -O1 simd_bench.c loops.o omp.o -o simd_bench && ./simd_bench
```

## 정리

- 일반 C loop로 시작하고, GCC `-fopt-info-vec-*`나 Clang `-Rpass*`로 보고를 받은 뒤 assembly까지 확인합니다.
- `float` 합은 덧셈 순서를 바꿔도 된다고 허락해야 벡터로 더할 수 있습니다. 허락은 그 loop에만 `omp simd reduction`으로 줍니다.
- `restrict`의 약속이 틀리면 GCC의 `-O2`에서는 맞고 `-O3`에서만 틀린 답이 나올 수 있습니다.
- tail은 NEON에서는 scalar loop로, MVE·SVE에서는 predicate로 처리하고, lane 수 근처의 길이로 검사합니다.

다음 편 [8-08: ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon)는 회색조 변환, 이미지 필터, 행렬 곱에서 손으로 쓴 NEON과 컴파일러가 만든 코드를 겨루게 하고, FFT는 CMSIS-DSP의 C와 NEON 버전을 비교합니다. 이 글의 확인 순서를 실제 알고리즘에 적용하는 편입니다.

## 관련 항목

- [Embedded Performance Engineering 2-09: SIMD·NEON 활용](/blog/embedded/performance-engineering/part2-09-simd-neon) — NEON intrinsic 기초, dot product 측정, SVE 예제
- [8-08: ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon) — 행렬 곱·FFT·이미지 필터에 NEON 적용
- [8-02: 메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment) — OpenMP `aligned`가 전제하는 정렬을 실제로 만드는 방법
- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — SoA 배치로 SIMD가 연속 메모리를 읽게 만드는 방법
- [8-06: NUMA Memory Topology](/blog/embedded/modern-recipes/part8-06-numa) — 이전 편. 스레드가 쓸 데이터를 가까운 노드에 두고, 놓인 자리를 세기

## 1차 자료

- [GCC 16 `-fvect-cost-model`](https://gcc.gnu.org/onlinedocs/gcc-16.2.0/gcc/Optimize-Options.html): `dynamic`·`cheap`·`very-cheap` 비용 모델의 정의입니다.
- [GCC Developer Options](https://gcc.gnu.org/onlinedocs/gcc/Developer-Options.html), [Clang optimization remark](https://clang.llvm.org/docs/UsersManual.html#options-to-emit-optimization-reports): `-fopt-info`·`-Rpass` 보고 옵션입니다.
- [Arm ACLE](https://github.com/ARM-software/acle): MVE intrinsic의 `_z`·`_p`·`_x` suffix와 `vctp16q`의 정의입니다.
- [OpenMP 5.2 `simd` construct](https://www.openmp.org/spec-html/5.2/openmpse60.html), [`aligned` clause](https://www.openmp.org/spec-html/5.2/openmpse33.html): `reduction`·`aligned`의 계약입니다.
