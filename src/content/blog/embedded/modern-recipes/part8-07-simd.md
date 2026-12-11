---
title: "SIMD 적용 점검 — Vectorizer 보고·Tail 처리·OpenMP SIMD"
slug: "embedded/modern-recipes/part8-07-simd"
date: 2026-04-17T09:06:00
description: "GCC 16·Clang 23의 vectorizer 보고와 생성 assembly로 자동 벡터화가 실제로 무엇을 했는지 확인하고, NEON scalar tail과 MVE predicate tail, OpenMP SIMD reduction의 계약을 실행·컴파일 결과와 함께 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 95
tags: [recipes, simd, vectorization, intrinsics, openmp]
topics: ["embedded"]
---

## 한 줄 요약

> **SIMD를 적용할 때는 "vectorize됐다"는 보고가 아니라 생성된 명령, 남은 원소(tail) 처리, 호출자가 지킬 계약을 확인합니다.** vector 폭만으로 실제 처리량이나 가속 배수를 알 수는 없습니다.

## 어떤 상황에서 쓰나

SIMD(Single Instruction, Multiple Data)는 명령 하나로 여러 원소에 같은 연산을 하는 방식입니다. Arm의 NEON은 128-bit register 하나에 `float` 넷을 담아 한 번에 더하고, 이 칸 하나하나를 lane이라고 부릅니다. 오디오 샘플 변환, 픽셀 처리, 센서 배열처럼 원소마다 계산이 독립적인 작업이 SIMD 후보입니다.

- 원소별 계산 loop가 profile에서 병목으로 나왔을 때
- 같은 loop를 Cortex-A(NEON)와 Cortex-M(MVE)용으로 함께 빌드해야 할 때
- 최적화 옵션을 바꿨더니 결과 숫자가 미세하게 달라졌을 때

NEON intrinsic(C 함수 모양으로 SIMD 명령 하나를 직접 부르는 컴파일러 내장 함수)의 기본과 dot product 측정, SVE(Arm의 가변 길이 vector 확장)의 컴파일 결과는 [Embedded Performance Engineering 2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)가 다룹니다. 이 글은 그 위에서 *적용할 때 확인할 것*을 정리합니다. 예제는 macOS arm64 host에서 Homebrew GCC 16.2.0과 Clang 23.1.7로 컴파일했고(아래 `clang`은 Homebrew LLVM의 `$(brew --prefix llvm)/bin/clang`입니다. macOS 기본 `clang`인 Apple clang은 register 번호가 다른 assembly를 냅니다), Cortex-M55용 MVE 예제는 arm-none-eabi-gcc 16.2.0과 Clang 23.1.7로 컴파일만 했습니다. 실행 시간은 재지 않았습니다. host는 대상 보드가 아니기 때문입니다.

## 세 가지 적용 방법

| 방법 | 코드의 역할 | 확인할 점 |
|---|---|---|
| 자동 벡터화 | 일반 C loop와 올바른 alias 계약을 제공 | vectorizer 보고, 생성된 assembly, scalar로 남은 경로 |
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

- **4행 `add_arrays`**: vectorize됐지만 "loop versioned … because of possible aliasing"이 붙었습니다. 세 pointer가 겹칠지 모르므로, 컴파일러가 실행 중에 겹침을 검사해 vector 경로와 scalar 경로 중 하나를 고르는 코드를 만든 것입니다.
- **9행 `add_arrays_restrict`**: `restrict`로 겹치지 않는다고 약속하자 검사 없이 vectorize됐습니다.
- **13행 `prefix_sum_in_place`**: `values[i]`가 바로 앞 반복이 쓴 `values[i - 1]`을 읽으므로 vectorize하지 않았습니다. 반복 사이 의존성은 lane으로 나눌 수 없습니다.
- **18행 `sum_array`**: `float` 합은 vectorize하지 않았습니다. lane마다 부분합을 만들면 덧셈 순서가 바뀌는데, 부동소수점은 결합법칙이 성립하지 않아 GCC는 그렇게 바꿀 수 없습니다. 그래서 순서를 그대로 지키는 합(in-order reduction)만 검토했고, 그 방식은 이득이 없다고 비용 모델이 판단했습니다. 보고의 "Loop costings may not be worthwhile"이 그 뜻입니다. `-ffast-math`로 순서 변경을 허락하면 같은 GCC가 "loop vectorized using 16 byte vectors"를 냅니다.

같은 파일을 `-O2`로 빌드하면 GCC 16.2.0은 네 loop 모두 "couldn't vectorize loop"를 냅니다. `-O2`도 `-ftree-loop-vectorize`를 켜지만 비용 모델이 `-fvect-cost-model=very-cheap`입니다(`gcc-16 -O2 -Q --help=optimizers`로 확인). GCC 문서에 따르면 이 모델은 실행 중 의존성·정렬 검사가 필요한 loop를 vectorize하지 않으므로, 4행은 "would need a runtime alias check"로 빠집니다. 9행은 검사가 필요 없는데도 "Loop costings not worthwhile"로 빠졌습니다. very-cheap은 vector loop 한 번이 같은 수의 scalar 반복보다 싸야 한다는 조건을 더 두는데, 덧셈 하나짜리 본문은 이를 넘지 못합니다. 13행은 `-O3`와 같은 의존성, 18행은 같은 비용 판단 때문입니다. 그래서 같은 코드도 `-O2`와 `-O3`에서 생성 결과가 다릅니다.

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

`q1`·`q2`는 128-bit vector register이고, `v1[3]`은 `q1`의 네 번째 lane, `s0`·`s1`은 32-bit scalar `float` register입니다. load는 vector register로 한 번에 하지만, 꺼낸 원소를 `s0`에 원래 순서대로 하나씩 더합니다. 덧셈 순서를 지키느라 합산 자체는 병렬로 하지 않은 것입니다. vectorizer 보고만으로 빨라졌다고 판단하지 말고 생성된 명령을 함께 봐야 하는 이유입니다. GCC와 Clang 진단 옵션은 [GCC Developer Options](https://gcc.gnu.org/onlinedocs/gcc/Developer-Options.html)와 [Clang 사용자 매뉴얼의 optimization remark](https://clang.llvm.org/docs/UsersManual.html#options-to-emit-optimization-reports)에 있습니다.

## 임의 길이에서 안전한 vector loop

vector loop는 lane 수만큼씩 처리하므로, 길이가 그 배수가 아니면 마지막에 원소가 남습니다. 이 남은 부분을 tail이라고 부르고, 처리하는 방법은 두 가지입니다.

![위쪽은 원소 10개를 NEON lane 4개로 처리할 때 vector 두 번과 scalar 두 번으로 나누는 방식, 아래쪽은 MVE·SVE에서 세 번째 vector 명령이 predicate로 lane 두 개만 켜서 처리하고 나머지 두 lane은 읽지도 쓰지도 않는 방식](/images/blog/modern-recipes/diagrams/part8-07-simd-tail.svg)

위쪽은 vector로 처리할 수 있는 만큼 처리한 뒤 남은 원소를 scalar loop로 처리합니다. 아래쪽은 predicate(lane마다 켜고 끄는 mask)로 마지막 vector 명령의 일부 lane만 켜서, 남은 원소까지 vector 명령으로 처리합니다. 꺼진 lane은 메모리를 읽지도 쓰지도 않으므로 배열 끝을 넘지 않습니다.

NEON은 위쪽 방식을 씁니다. 다음 함수는 입력 두 배열을 더해 별도 출력 배열에 씁니다. 세 pointer가 가리키는 범위는 겹치지 않아야 하고, `count`개 원소를 모두 읽고 쓸 수 있어야 합니다.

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

`restrict`는 "겹쳐도 처리한다"는 표지가 아니라 호출자가 지킬 약속입니다. 겹치는 버퍼를 넘기면 C의 alias 규칙을 어긴 것이 되고, 컴파일러는 겹치지 않는다고 가정한 코드를 그대로 실행합니다. 제자리 연산이나 부분 겹침이 필요한 API라면 이 intrinsic 함수를 쓰지 않습니다. intrinsic 코드에서 `restrict`만 빼도 겹침 검사가 생기지는 않습니다. 컴파일러가 실행 중 검사를 넣는 것은 위 `add_arrays`처럼 자동 vectorize하는 C loop뿐입니다.

## Cortex-M의 MVE — predicate tail

MVE(M-profile Vector Extension, 상품명 Helium)는 Cortex-M55·M85 같은 Cortex-M용 SIMD입니다. NEON과 이름이 비슷한 intrinsic이 있지만 별도 ISA이고 header도 `arm_mve.h`로 따로입니다. MVE는 그림 아래쪽의 predicate tail을 쓸 수 있습니다. 아래 함수는 signed 16-bit 두 배열을 더하고, 마지막 1~7개 원소도 vector 명령으로 처리합니다. 호출자는 모든 합이 `int16_t` 범위 안에 든다는 조건을 지켜야 합니다.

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

`vctp.16`이 predicate를 만들고, `vpst` 다음의 `t`가 붙은 명령(`vldrht`, `vaddt`, `vstrht`)이 켜진 lane에만 동작합니다. scalar tail loop는 없습니다. Clang 23.1.7(`--target=arm-none-eabi`)도 같은 `vctp.16`·`vldrht.u16`·`vaddt.i16`·`vstrht.16`을 내고, loop 끝을 low-overhead loop 명령 `le`로 닫습니다. 이 결과는 컴파일만 한 것이고 Cortex-M55 보드나 QEMU에서 실행하지는 않았습니다. `-ffreestanding`은 이 toolchain에 C 라이브러리 header가 없어 `stdint.h`를 GCC 자체 header로 쓰기 위해 붙였습니다.

Cortex-A의 SVE도 같은 predicate 방식(`svwhilelt_b32`)을 쓰며, 예제와 생성 명령은 [Performance Engineering 2-09의 SVE 절](/blog/embedded/performance-engineering/part2-09-simd-neon)에 있습니다.

## OpenMP SIMD와 계약

OpenMP `simd` 지시문은 "이 loop는 SIMD lane으로 나눠 실행해도 된다"고 컴파일러에 알려 줍니다. thread를 만드는 `parallel for`와는 다른 지시문입니다. 위 `sum_array`처럼 덧셈 순서를 지켜야 해서 lane별 부분합을 쓸 수 없던 loop에, `reduction(+:sum)`으로 lane별 부분합을 허락할 수 있습니다.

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

`-fopenmp-simd`는 thread runtime 없이 `simd`·`declare simd` 같은 SIMD 관련 지시문만 처리하고 나머지 OpenMP 지시문은 무시하는 GCC 옵션입니다. `-ffast-math`를 파일 전체에 거는 대신 이 loop에만 순서 변경을 허락한 셈이므로, 결과가 scalar 합과 마지막 자리에서 다를 수 있다는 점을 받아들일 때만 씁니다.

`#pragma omp simd aligned(values:64)`처럼 쓰는 `aligned` 절도 같은 성격입니다. 컴파일러에게 `values`가 64-byte 경계에 있다고 *약속*하는 것이지, 정렬을 만들어 주지 않습니다. allocator와 offset이 실제로 그 정렬을 보장할 때만 적습니다. 정렬을 만드는 방법은 [8-02: 메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다. 지시문의 정확한 조건은 [OpenMP 5.2 `simd` construct](https://www.openmp.org/spec-html/5.2/openmpse60.html)에서 확인합니다.

## 측정 순서

vector 폭은 명령 하나에 담기는 원소 수이지 프로그램 전체의 가속 배수가 아닙니다. 메모리 대역폭, cache miss, tail 비율, 호출 비용이 결과를 바꿉니다. 그래서 측정은 다음 순서로 합니다.

1. scalar 기준 코드와 바꾼 코드를 같은 입력·컴파일러·target으로 빌드합니다.
2. 길이 0, 1, lane 수 바로 아래·같음·위, 큰 입력에서 결과를 비교합니다. `float`라면 허용 오차를, 정수라면 overflow·saturation 의미를 먼저 정합니다.
3. 대상 보드에서 실행 시간을 반복 측정합니다. host나 다른 코어에서 잰 값은 대상의 성능을 대신하지 않습니다.

## 자주 보는 함정

- **tail을 빠뜨립니다.** 테스트 입력 길이가 우연히 lane 수의 배수면 통과하고, 실제 데이터에서만 배열 끝을 넘습니다. 위 `neon_test.c`처럼 lane 수 근처의 길이를 모두 넣습니다.
- **`restrict`를 겹칠 수 있는 버퍼에 붙입니다.** 컴파일러는 실행 중 겹침 검사를 빼고 vectorize하므로, 겹치는 버퍼가 들어오면 결과가 틀립니다. 겹칠 수 있다면 `restrict`를 빼고 4행 loop처럼 컴파일러의 검사 코드에 맡깁니다.
- **"vectorized" 보고를 가속으로 읽습니다.** 위 Clang `sum_array`처럼 보고는 vectorized인데 핵심 연산은 scalar로 남을 수 있습니다. assembly와 대상 보드 측정으로 확인합니다.

## 정리

- 일반 C loop로 시작하고, GCC `-fopt-info-vec-*`나 Clang `-Rpass*`로 보고를 받은 뒤 assembly까지 확인합니다.
- `restrict`가 없으면 GCC는 실행 중 겹침 검사를 넣고, 반복 사이 의존성이 있는 loop는 vectorize하지 않습니다.
- `float` 합은 덧셈 순서를 바꾸지 않는 한 lane별 부분합으로 나눌 수 없으며, `-ffast-math`나 OpenMP `reduction`으로 순서 변경을 허락해야 합니다. 보고가 "vectorized"여도 assembly에서 확인합니다.
- GCC `-O2`는 very-cheap 비용 모델이라 실행 중 alias 검사가 필요한 loop는 vectorize하지 않고, 나머지 loop도 `-O3`보다 엄격한 이득 기준을 넘어야 합니다.
- tail은 NEON에서는 scalar loop로, MVE·SVE에서는 predicate로 처리하고, lane 수 근처의 길이로 검사합니다.

다음 편 [8-08: ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon)는 행렬 곱·FFT·이미지 필터를 NEON과 CMSIS-DSP로 구현하면서 이 글의 확인 절차를 실제 알고리즘에 적용합니다.

## 관련 항목

- [Embedded Performance Engineering 2-09: SIMD·NEON 활용](/blog/embedded/performance-engineering/part2-09-simd-neon) — NEON intrinsic 기초, dot product 측정, SVE 예제
- [8-08: ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon) — 행렬 곱·FFT·이미지 필터에 NEON 적용
- [8-02: 메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment) — OpenMP `aligned`가 전제하는 정렬을 실제로 만드는 방법
- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — SoA 배치로 SIMD가 연속 메모리를 읽게 만드는 방법
- [8-06: NUMA Memory Topology](/blog/embedded/modern-recipes/part8-06-numa) — 이전 편. 여러 core가 메모리를 나눠 쓸 때 데이터를 어느 node에 둘지

## 1차 자료

- [GCC 16 `-fvect-cost-model`](https://gcc.gnu.org/onlinedocs/gcc-16.2.0/gcc/Optimize-Options.html): `dynamic`·`cheap`·`very-cheap` 비용 모델의 정의입니다.
- [GCC Developer Options](https://gcc.gnu.org/onlinedocs/gcc/Developer-Options.html), [Clang optimization remark](https://clang.llvm.org/docs/UsersManual.html#options-to-emit-optimization-reports): `-fopt-info`·`-Rpass` 보고 옵션입니다.
- [Arm ACLE](https://github.com/ARM-software/acle): MVE intrinsic의 `_z`·`_p`·`_x` suffix와 `vctp16q`의 정의입니다.
- [OpenMP 5.2 `simd` construct](https://www.openmp.org/spec-html/5.2/openmpse60.html), [`aligned` clause](https://www.openmp.org/spec-html/5.2/openmpse33.html): `reduction`·`aligned`의 계약입니다.
