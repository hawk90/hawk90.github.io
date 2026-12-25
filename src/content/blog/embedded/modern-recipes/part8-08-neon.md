---
title: "ARM NEON 심화 — Matrix Multiply·FFT·Image Filter 적용"
slug: "embedded/modern-recipes/part8-08-neon"
date: 2026-04-17T09:07:00
description: "회색조 변환·Sobel·4×4 행렬 곱·FFT를 C와 NEON으로 각각 만들어 재고, 손으로 쓴 NEON이 컴파일러에 지는 경우와 이기는 경우를 생성된 명령으로 가려냅니다."
series: "Modern Embedded Recipes"
seriesOrder: 96
tags: [recipes, neon, matrix, fft, image]
topics: ["embedded"]
---

## 한 줄 요약

> **NEON을 손으로 쓰기 전에, 같은 일을 하는 C를 `-O2`로 컴파일해서 먼저 이겨야 할 상대를 확인합니다.** 이 글의 네 예제 가운데 회색조 변환은 처음 쓴 NEON이 C보다 느렸고, 4×4 행렬 곱은 NEON이 식을 그대로 옮긴 C보다 2배 넘게 빨랐습니다.

## 어떤 상황에서 쓰나

카메라 영상을 회색조로 바꾸는 loop가 병목으로 나왔습니다. NEON은 명령 하나로 8픽셀을 처리한다고 하니, 하루를 들여 intrinsic(명령 하나를 C 함수처럼 부르는 방법)으로 옮겼습니다. 결과는 맞는데 시간이 줄지 않습니다. 오히려 조금 늘었습니다.

드문 일이 아닙니다. NEON이 기본으로 켜진 AArch64에서는 컴파일러도 NEON을 씁니다. 그래서 비교할 상대는 "한 픽셀씩 도는 C"가 아니라 "컴파일러가 이미 vectorize한 C"입니다. 이 글은 **어떤 loop를 손으로 쓸 가치가 있는가**를 네 예제로 답합니다.

lane, tail, `restrict`, vectorizer 보고를 읽는 법은 앞 편 [8-07](/blog/embedded/modern-recipes/part8-07-simd)에서 다뤘습니다. intrinsic을 처음 본다면 [Performance Engineering 2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)의 덧셈 예제부터 보는 편이 쉽습니다.

측정은 Apple M2 Pro에서 했습니다. Armv8 NEON을 실제로 실행하는 CPU지만 대상 Cortex-A 보드는 아닙니다. 코어마다 명령을 동시에 처리하는 능력이 다르므로 **여기 나온 배율을 보드에 옮기지 말고, 비교하는 방법을 옮깁니다.** 컴파일러는 Homebrew Clang 23.1.8과 GCC 16.2.0이고, 다른 작업이 돌고 있던 컴퓨터라 25번 가운데 가장 빠른 값을 적었습니다.

## 결과부터 봅니다

단위는 회색조와 Sobel이 픽셀당 ns, 행렬 곱이 한 번에 ns입니다. 영상은 320×240입니다. `8 lane`과 `16 lane`은 명령 하나가 다루는 픽셀 수이고, `C`로 시작하는 행은 intrinsic 없이 쓴 코드입니다. 각 행의 코드는 아래 절에서 차례로 나옵니다.

| 예제 | 코드 | Clang `-O2` | GCC `-O2` | GCC `-O3` |
|---|---|---:|---:|---:|
| 회색조 | C | 0.058 | 0.069 | 0.069 |
| | C, `restrict` 없음 | 0.058 | **0.625** | 0.069 |
| | NEON, 8 lane | 0.077 | 0.078 | 0.078 |
| | NEON, 16 lane | 0.058 | 0.058 | 0.058 |
| Sobel | C | 0.196 | 0.127 | 0.100 |
| | C, 16-bit로 계산 | 0.092 | 0.157 | 0.126 |
| | NEON | 0.127 | 0.113 | 0.109 |
| 4×4 행렬 곱 | C | 3.37 | 8.30 | 3.38 |
| | C, 행 단위 | 2.00 | 3.39 | 2.77 |
| | NEON | 1.54 | 3.10 | 1.38 |

이 표에서 두 가지를 읽을 수 있습니다. NEON은 상대가 되는 C와 컴파일러에 따라 이기기도 지기도 합니다. 그리고 가장 큰 차이는 intrinsic이 아니라 `restrict` 한 단어에서 났습니다. 이제 이유를 하나씩 봅니다.

## 회색조 변환 — 손으로 쓴 NEON이 진 경우

RGB 픽셀을 밝기 하나로 바꿉니다. 사람 눈은 녹색에 민감해서 색마다 무게가 다릅니다. JPEG 라이브러리도 쓰는 [0.299, 0.587, 0.114](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/3.1.0/src/jccolor.c#L45)에 256을 곱해 반올림하면 77, 150, 29이고, 셋을 더하면 정확히 256입니다. 덕분에 나눗셈 대신 8-bit shift로 끝납니다.

입력은 R, G, B가 한 바이트씩 번갈아 놓인 배열입니다. `vld3_u8`이 이것을 색깔별 vector 셋으로 나눠 읽습니다.

![RGB가 번갈아 놓인 24바이트를 vld3_u8이 색깔별 8-bit lane 8개짜리 vector 셋으로 나누고, 77·150·29를 곱해 16-bit로 더한 뒤 vrshrn이 상위 8-bit만 남겨 회색조 8바이트를 만드는 과정](/images/blog/modern-recipes/diagrams/part8-08-vld3-gray.svg)

```c title="gray.c"
#include <arm_neon.h>
#include "kernels.h"

static inline uint8_t gray1(const uint8_t *p) {
    return (uint8_t)((77 * p[0] + 150 * p[1] + 29 * p[2] + 128) >> 8);
}

void gray_c(const uint8_t *restrict rgb, uint8_t *restrict gray, size_t pixels) {
    for (size_t i = 0; i < pixels; i++) gray[i] = gray1(rgb + 3 * i);
}

void gray_neon8(const uint8_t *restrict rgb, uint8_t *restrict gray, size_t pixels) {
    size_t i = 0;
    for (; i + 8 <= pixels; i += 8) {
        const uint8x8x3_t p = vld3_u8(rgb + 3 * i);
        uint16x8_t y = vmull_u8(p.val[0], vdup_n_u8(77));
        y = vmlal_u8(y, p.val[1], vdup_n_u8(150));
        y = vmlal_u8(y, p.val[2], vdup_n_u8(29));
        vst1_u8(gray + i, vrshrn_n_u16(y, 8));     /* (y + 128) >> 8 */
    }
    for (; i < pixels; i++) gray[i] = gray1(rgb + 3 * i);
}
```

곱한 값은 8-bit를 넘으므로 `vmull_u8`이 16-bit로 넓혀 곱하고 `vmlal_u8`이 더합니다. 최댓값은 255 × 256 = 65,280이고, 반올림할 128을 더해도 16-bit 최댓값 65,535를 넘지 않습니다. `vrshrn_n_u16(y, 8)`은 반올림한 뒤 상위 8-bit만 남깁니다. 남은 1~7픽셀은 C 함수가 처리합니다.

결과는 C와 똑같습니다. 그런데 Clang에서 C가 0.058 ns, 이 코드가 0.077 ns로 **NEON 쪽이 33% 느립니다.** Clang이 `gray_c`에서 만든 loop를 보면 이유가 보입니다.

```bash
clang -std=gnu11 -O2 -S gray.c -o -
```

```text
ld3.16b  { v16, v17, v18 }, [x9], #48     ; 16 pixels at once
umull2.8h  v7, v16, v0
umull.8h   v19, v16, v1
umlal.8h   v19, v17, v3
umlal2.8h  v7, v17, v2
...
```

명령 뒤의 `.16b`는 8-bit lane 16개, `.8h`는 16-bit lane 8개라는 뜻입니다. 이 출력은 macOS 표기이고, Linux에서는 `v16.16b`처럼 register 이름 뒤에 붙습니다.

컴파일러도 같은 `ld3`를 쓰되 128-bit register를 다 채워 16픽셀씩 읽었습니다. 손으로 쓴 쪽은 64-bit만 쓰는 `vld3_u8`이라 한 번에 8픽셀입니다. register의 절반을 비워 둔 셈입니다. 16 lane으로 고치면 비깁니다.

```c title="gray16.c"
#include <arm_neon.h>
#include "kernels.h"

void gray_neon16(const uint8_t *restrict rgb, uint8_t *restrict gray, size_t pixels) {
    const uint8x16_t kr = vdupq_n_u8(77), kg = vdupq_n_u8(150), kb = vdupq_n_u8(29);
    size_t i = 0;
    for (; i + 16 <= pixels; i += 16) {
        const uint8x16x3_t p = vld3q_u8(rgb + 3 * i);
        uint16x8_t lo = vmull_u8(vget_low_u8(p.val[0]), vget_low_u8(kr));
        uint16x8_t hi = vmull_high_u8(p.val[0], kr);
        lo = vmlal_u8(lo, vget_low_u8(p.val[1]), vget_low_u8(kg));
        hi = vmlal_high_u8(hi, p.val[1], kg);
        lo = vmlal_u8(lo, vget_low_u8(p.val[2]), vget_low_u8(kb));
        hi = vmlal_high_u8(hi, p.val[2], kb);
        vst1q_u8(gray + i, vrshrn_high_n_u16(vrshrn_n_u16(lo, 8), hi, 8));
    }
    gray_c(rgb + 3 * i, gray + i, pixels - i);
}

/* The same C loop without restrict: the buffers might overlap. */
void gray_alias(const uint8_t *rgb, uint8_t *gray, size_t pixels) {
    for (size_t i = 0; i < pixels; i++)
        gray[i] = (uint8_t)((77 * rgb[3 * i] + 150 * rgb[3 * i + 1]
                             + 29 * rgb[3 * i + 2] + 128) >> 8);
}
```

128-bit register에 8-bit 값은 16개가 들어가지만, 16-bit로 넓힌 곱은 8개만 들어갑니다. 그래서 `vmull_u8`이 앞쪽 여덟 개를, `vmull_high_u8`이 뒤쪽 여덟 개를 곱해 `lo`와 `hi`로 나누고, 마지막에 `vrshrn_high_n_u16`이 둘을 16바이트로 합칩니다.

코드는 두 배로 길어졌는데 Clang과는 같은 속도이고, GCC와 비교해도 시간이 16% 짧을 뿐입니다. GCC는 반올림용 128을 더하는 명령을 따로 만들어 loop가 조금 깁니다. 이 정도 이득으로 이 코드를 유지할지는 보드에서 재고 정합니다.

### 가장 큰 차이는 `restrict`였습니다

위 파일의 `gray_alias`는 `restrict`만 뺀 같은 C입니다. GCC `-O2`에서 0.625 ns로 **9배 느려졌습니다.** 보고를 받아 보면 까닭이 나옵니다.

```bash
gcc -std=gnu11 -O2 -fopt-info-vec-missed -c gray16.c
```

```text
gray16.c:22:26: missed: couldn't vectorize loop
gray16.c:22:26: missed: would need a runtime alias check
```

입력과 출력이 겹칠 수 있으면 실행 중에 검사하는 코드가 필요한데, GCC의 `-O2`는 그 검사를 넣지 않고 vectorize를 포기합니다. macOS의 `gcc`는 Apple Clang이므로 Homebrew GCC인 `gcc-16`으로 바꿔 실행합니다.

고치는 방법은 두 가지이고, 이 예제는 어느 쪽이든 0.069 ns로 돌아옵니다.

- **두 버퍼가 절대 겹치지 않는다면** `restrict`를 붙입니다. 부르는 쪽이 지켜야 하는 약속이라, 겹치는 버퍼를 넘기면 결과를 보장할 수 없습니다.
- **겹칠 수 있다면** `restrict` 없이 `-O3`로 올립니다. 컴파일러가 실행 중에 겹침을 검사하는 코드를 넣습니다.

loop가 한 픽셀씩 돌고 있다면 intrinsic보다 이 확인이 먼저입니다.

## Sobel — C를 고쳐도 되는 경우

Sobel은 밝기가 갑자기 변하는 곳, 곧 물체의 윤곽을 찾는 필터입니다. 가로 방향 `Gx`는 한 픽셀을 둘러싼 3×3 칸에서 오른쪽 열의 합에서 왼쪽 열의 합을 뺍니다. 가운데 행은 두 배로 셉니다. 여기서는 부호를 버리고 0~255로 줄여 저장합니다.

이웃을 읽어야 하므로 첫·마지막 행과 열은 계산할 수 없습니다. 이 코드는 그 자리를 건드리지 않습니다.

```c title="sobel.c"
#include <arm_neon.h>
#include "kernels.h"

static inline uint8_t gx1(const uint8_t *up, const uint8_t *mid, const uint8_t *down) {
    int g = (up[1] - up[-1]) + 2 * (mid[1] - mid[-1]) + (down[1] - down[-1]);
    if (g < 0) g = -g;
    return g > 255 ? 255 : (uint8_t)g;
}

void sobel_c(const uint8_t *restrict in, uint8_t *restrict out,
             size_t width, size_t height) {
    for (size_t y = 1; y + 1 < height; y++) {
        const uint8_t *mid = in + y * width;
        for (size_t x = 1; x + 1 < width; x++)
            out[y * width + x] = gx1(mid - width + x, mid + x, mid + width + x);
    }
}

/* Same result: |g| is at most 4 * 255, so 16 bits are enough. */
void sobel_c16(const uint8_t *restrict in, uint8_t *restrict out,
               size_t width, size_t height) {
    for (size_t y = 1; y + 1 < height; y++) {
        const uint8_t *mid = in + y * width, *up = mid - width, *down = mid + width;
        for (size_t x = 1; x + 1 < width; x++) {
            int16_t g = (int16_t)((up[x + 1] - up[x - 1]) + 2 * (mid[x + 1] - mid[x - 1])
                                  + (down[x + 1] - down[x - 1]));
            g = (int16_t)(g < 0 ? -g : g);
            out[y * width + x] = g > 255 ? 255 : (uint8_t)g;
        }
    }
}

static inline int16x8_t diff(const uint8_t *p) {   /* right minus left, 8 pixels */
    return vreinterpretq_s16_u16(vsubl_u8(vld1_u8(p + 1), vld1_u8(p - 1)));
}

void sobel_neon(const uint8_t *restrict in, uint8_t *restrict out,
                size_t width, size_t height) {
    for (size_t y = 1; y + 1 < height; y++) {
        const uint8_t *mid = in + y * width, *up = mid - width, *down = mid + width;
        size_t x = 1;
        for (; x + 8 < width; x += 8) {            /* reads up to column x + 8 */
            int16x8_t g = vaddq_s16(diff(up + x), diff(down + x));
            g = vaddq_s16(g, vshlq_n_s16(diff(mid + x), 1));
            vst1_u8(out + y * width + x, vqmovun_s16(vabsq_s16(g)));
        }
        for (; x + 1 < width; x++)
            out[y * width + x] = gx1(up + x, mid + x, down + x);
    }
}
```

`diff`의 `vsubl_u8`은 8-bit끼리 빼서 16-bit에 담습니다. 결과 타입에는 부호가 없지만, 차이가 음수일 때의 비트를 `int16_t`로 읽으면 맞는 값입니다. `vreinterpretq_s16_u16`은 비트를 바꾸지 않고 타입만 바꿉니다.

NEON loop의 조건이 `x + 8 < width`인 까닭은 `p + 1`부터 8바이트를 읽기 때문입니다. 마지막으로 읽는 열은 `x + 8`이고, 이 값이 `width - 1`을 넘으면 옆 행이나 버퍼 밖을 읽습니다.

Clang `-O2`에서는 NEON이 `sobel_c`보다 1.5배 빠릅니다. `sobel_c`에서 나온 명령을 보면 lane이 `.4s`, 곧 32-bit 네 개입니다. C는 `uint8_t`끼리 계산할 때 `int`로 넓히고, 이 코드는 결과도 `int`에 담았습니다. Clang은 그 폭을 그대로 따랐습니다. 하지만 `Gx`는 아무리 커도 4 × 255 = 1,020이라 16-bit면 충분합니다.

그 사실을 C에 적은 것이 `sobel_c16`입니다. 변수 하나를 `int16_t`로 바꾸자 lane이 `.8h` 여덟 개로 늘고 0.092 ns가 됐습니다. **손으로 쓴 NEON보다 빠릅니다.** 회색조와 마찬가지로 컴파일러는 한 번에 16픽셀을 처리하고, 손으로 쓴 코드는 8픽셀을 처리하기 때문입니다. NEON도 16픽셀로 고칠 수 있지만, Clang에서는 C 한 줄로 이미 얻은 속도라 더 쓰지 않았습니다.

다만 GCC에서는 같은 변경이 오히려 24~26% 느려졌습니다. C를 바꾸는 방법도 컴파일러마다 다시 재야 합니다. GCC만 쓴다면 처음의 `sobel_c`를 두는 편이 낫습니다. 그때 NEON은 `-O2`에서 시간을 11% 줄이고, `-O3`에서는 C보다 느립니다.

### 좁힐 때 값이 감기지 않게 합니다

16-bit 결과를 8-bit로 줄이는 명령은 두 종류입니다. `vmovn_s16`은 상위 비트를 버리고, `vqmovun_s16`은 범위를 넘는 값을 0이나 255로 묶습니다. 같은 값을 넣어 봤습니다. `vmovn_s16`의 결과 타입은 `int8x8_t`이므로, 표에는 같은 비트를 `uint8_t`로 읽은 값을 적었습니다.

| `Gx` | `vmovn_s16` | `vqmovun_s16` |
|---:|---:|---:|
| 255 | 255 | 255 |
| 256 | **0** | 255 |
| 300 | 44 | 255 |
| 1,020 | 252 | 255 |

`vmovn_s16`을 쓰면 윤곽이 뚜렷한 자리 일부가 검은 점으로 빠집니다. 대부분의 픽셀은 멀쩡해서 시험 영상만 눈으로 봐서는 놓치기 쉽습니다. 값이 넘치면 감겨야 하는 계산(checksum 등)이라면 반대로 `vmovn`이 맞습니다.

## 4×4 행렬 곱 — 손으로 쓸 만한 경우

자세 계산이나 좌표 변환에서 4×4 행렬을 곱합니다. 세 가지로 만들었습니다. 행렬은 행 순서로 놓인 `float` 16개이고, 출력은 입력과 겹치지 않아야 합니다.

```c title="matmul.c"
#include <arm_neon.h>
#include "kernels.h"

void matmul4_c(const float *restrict a, const float *restrict b,
               float *restrict out) {
    for (int r = 0; r < 4; r++)
        for (int c = 0; c < 4; c++) {
            float s = 0.0f;
            for (int k = 0; k < 4; k++) s += a[4 * r + k] * b[4 * k + c];
            out[4 * r + c] = s;
        }
}

void matmul4_rows(const float *restrict a, const float *restrict b,
                  float *restrict out) {
    for (int r = 0; r < 4; r++) {
        const float *w = a + 4 * r;            /* four weights for this row */
        for (int c = 0; c < 4; c++)
            out[4 * r + c] = w[0] * b[c] + w[1] * b[4 + c]
                           + w[2] * b[8 + c] + w[3] * b[12 + c];
    }
}

void matmul4_neon(const float *restrict a, const float *restrict b,
                  float *restrict out) {
    const float32x4_t b0 = vld1q_f32(b), b1 = vld1q_f32(b + 4);
    const float32x4_t b2 = vld1q_f32(b + 8), b3 = vld1q_f32(b + 12);
    for (int r = 0; r < 4; r++) {
        const float32x4_t w = vld1q_f32(a + 4 * r);
        float32x4_t v = vmulq_laneq_f32(b0, w, 0);
        v = vfmaq_laneq_f32(v, b1, w, 1);
        v = vfmaq_laneq_f32(v, b2, w, 2);
        v = vfmaq_laneq_f32(v, b3, w, 3);
        vst1q_f32(out + 4 * r, v);
    }
}
```

`matmul4_c`는 교과서 식 그대로 결과 한 칸을 네 번의 곱으로 구합니다. 한 칸에 필요한 `b`의 값이 세로로 떨어져 있어 vector로 읽기 나쁩니다. `matmul4_rows`와 NEON은 같은 계산을 행 단위로 봅니다. **결과의 한 행은 `b`의 네 행을 `a`의 네 값으로 섞은 것**입니다. 그러면 메모리에 이어진 네 개를 통째로 읽고 쓸 수 있습니다. `vfmaq_laneq_f32(v, b1, w, 1)`은 `v + b1 × w[1]`을 네 lane에 한꺼번에 계산합니다.

순서만 바꾼 C도 Clang에서 1.7배, GCC `-O2`에서 2.4배 빨라졌습니다. intrinsic 없이 얻은 이득입니다. 그래도 표의 세 열에서 모두 NEON이 가장 빠릅니다. Clang이 `matmul4_rows`에서 만든 명령을 보면 `a`의 값을 `ldp s3, s4`처럼 두 개씩 나눠 읽고, `b`의 같은 행을 두 번 읽는 곳도 있습니다. NEON 코드는 `a`의 한 행을 `ldp q4, q5`처럼 통째로 읽고 lane 번호로 골라 씁니다.

회색조와 다른 점은 loop의 모양입니다. 회색조는 76,800픽셀에 같은 일을 하는 긴 loop 하나라 묶을 방향이 뻔합니다. 행렬 곱은 네 번 돌고 끝나는 짧은 loop 셋이 겹쳐 있어, 어느 방향으로 묶을지를 컴파일러가 골라야 합니다. **이 글의 예제에서 손으로 쓸 여지가 남은 쪽은 짧고 모양이 정해진 계산이었습니다.**

### 이어서 곱하면 차이가 줄어듭니다

위 표는 서로 상관없는 곱셈을 되풀이해 잰 값입니다. 자세 계산처럼 앞 곱셈의 결과를 다음 곱셈에 넣으면, CPU가 여러 번의 곱셈을 겹쳐 실행하지 못합니다. 이렇게 이어서 다시 쟀습니다(한 번에 ns).

| 코드 | Clang `-O2` | GCC `-O2` | GCC `-O3` |
|---|---:|---:|---:|
| C | 10.9 | 8.1 | 10.8 |
| C, 행 단위 | 7.4 | 8.5 | 10.6 |
| NEON | 7.4 | 7.9 | 7.4 |

Clang에서는 행 단위로 바꾼 C와 NEON이 같아졌고, NEON이 뚜렷하게 빠른 쪽은 GCC `-O3`뿐입니다. 보드에서는 실제로 쓰는 순서대로 부르며 잽니다.


같은 NEON 코드가 GCC `-O2`에서 3.10 ns, `-O3`에서 1.38 ns인 것도 볼 만합니다. `-O2`는 네 번 도는 `for`를 그대로 두고 `-O3`는 펼칩니다. intrinsic은 계산 명령만 정하고, loop를 어떻게 돌지는 여전히 컴파일러가 정합니다.

### 마지막 자리는 달라질 수 있습니다

`vfmaq`는 곱하고 더한 뒤 한 번만 반올림합니다(fused multiply-add). 곱셈과 덧셈을 따로 하면 두 번 반올림합니다. Clang의 기본 설정은 C 코드도 한 명령으로 합쳐서 무작위 행렬 10만 쌍의 결과가 모두 같았습니다. 합치지 못하게 `-ffp-contract=off`를 주면 결과 160만 개 가운데 416,849개, 26%에서 끝자리가 최대 3단위까지 달랐습니다. 입력이 모두 0~1이라 차이는 10⁻⁶보다 작았습니다. 값이 크면 차이도 커지므로, 허용 오차는 값의 크기에 맞춰 정합니다.

그래서 `float` 결과를 `memcmp`나 `==`로 비교하는 시험은 컴파일러를 바꾸면 깨집니다. 정해 둔 허용 오차로 비교합니다.

## FFT — 직접 쓰지 않는 경우

FFT(Fast Fourier Transform)는 신호를 주파수별 크기로 나눕니다. 정의식을 그대로 계산하는 DFT(Discrete Fourier Transform)와 같은 값을 훨씬 적은 계산으로 구하므로, 아래에서는 DFT를 정답으로 놓고 비교합니다. 앞의 셋과 달리 데이터를 섞는 순서와 상수표가 복잡해서 직접 쓰지 않고 라이브러리를 씁니다. Arm의 [CMSIS-DSP](https://github.com/ARM-software/CMSIS-DSP/tree/v1.18.0) v1.18.0에는 NEON으로 만든 FFT가 들어 있습니다.

| CMSIS-DSP 빌드 | 512점 크기 스펙트럼 한 번 | 직접 계산한 DFT와의 최대 차이 |
|---|---:|---:|
| C만 사용, `clang -O2` | 1,111 ns | 2.4 × 10⁻⁵ |
| `-DNEON=ON` | 323 ns | 4.8 × 10⁻⁶ |

3.4배입니다. 직접 쓴 코드는 한 줄도 없습니다. 이미 만들어진 NEON 구현이 있는지 찾는 일이 intrinsic을 쓰는 일보다 먼저입니다. 다만 틀리기 쉬운 곳이 두 군데 있습니다.

**첫째, 출력의 처음 두 칸은 복소수가 아닙니다.** 실수 N개를 넣으면 뜻있는 결과는 N/2 + 1개이고, 그중 0번(평균값, DC)과 N/2번(표현할 수 있는 가장 높은 주파수, Nyquist)은 실수입니다. CMSIS-DSP는 이 둘을 맨 앞 두 칸에 채워 출력을 N칸으로 맞춥니다.

![arm_rfft_fast_f32 출력의 배치. index 0은 X[0], index 1은 X[256]인 실수 둘이고, index 2부터 511까지가 1번부터 255번까지의 실수부·허수부 쌍](/images/blog/modern-recipes/diagrams/part8-08-rfft-packed.svg)

평균 0.5, 10번 주파수에 크기 1, Nyquist에 0.25를 넣으면 0번은 256, 10번은 256, 256번은 128이 나와야 합니다. 출력을 그대로 `arm_cmplx_mag_f32`에 넘기면 0번이 √(256² + 128²) = 286.22로 부풀고 256번은 사라집니다. 오류는 나지 않습니다.

**둘째, NEON 버전은 인자가 다릅니다.** [헤더](https://github.com/ARM-software/CMSIS-DSP/blob/v1.18.0/Include/dsp/transform_functions.h#L835-L850)를 보면 `ARM_MATH_NEON`을 켰을 때 임시 버퍼가 하나 더 있습니다. 크기는 `float`일 때 N칸입니다. Cortex-M용 예제를 그대로 옮기면 "too few arguments"로 빌드가 멈춥니다. 다음 코드는 둘을 모두 받습니다.

```c title="spectrum.c"
#include <math.h>
#include "arm_math.h"

enum { N = 512 };
static arm_rfft_fast_instance_f32 fft;
static float packed[N];
#if defined(ARM_MATH_NEON)
static float tmp[N];                       /* the Neon version needs work space */
#endif

int spectrum_init(void) {
    return arm_rfft_fast_init_f32(&fft, N) == ARM_MATH_SUCCESS;
}

/* mag[0..N/2]; the Cortex-M version overwrites in[] */
void spectrum(float *in, float *mag) {
#if defined(ARM_MATH_NEON)
    arm_rfft_fast_f32(&fft, in, packed, tmp, 0);
#else
    arm_rfft_fast_f32(&fft, in, packed, 0);
#endif
    mag[0] = fabsf(packed[0]);             /* DC */
    mag[N / 2] = fabsf(packed[1]);         /* Nyquist */
    arm_cmplx_mag_f32(packed + 2, mag + 1, N / 2 - 1);
}
```

`arm_rfft_fast_init_f32()`는 지원하지 않는 길이에 오류를 돌려줍니다. 500을 넣으면 -1입니다. 이 값을 보지 않으면 초기화되지 않은 구조체로 변환을 시작합니다. 또 C 버전은 입력 배열을 덮어썼고, NEON 버전은 그대로 두었습니다. 원본이 필요하면 복사해 두고, 어느 버전에서든 돌도록 덮어쓴다고 가정합니다.

이 코드는 크기만 구합니다. 구간을 잘라 낼 때 생기는 번짐을 줄이는 window 함수와, 크기를 dB로 바꾸는 계산은 따로 넣습니다.

## 손으로 쓸지 정하는 순서

앞의 결과를 순서로 옮기면 이렇습니다. 위에서 해결되면 아래로 내려가지 않습니다.

| 순서 | 할 일 | 이 글의 예 |
|---|---|---|
| 1 | profile에서 그 loop가 정말 병목인지 확인 | |
| 2 | 이미 있는 라이브러리를 찾음 | FFT 3.4배 |
| 3 | vectorizer 보고를 보고 막힌 이유를 없앰 | `restrict`로 9배 |
| 4 | C의 계산 순서와 변수 폭을 데이터에 맞춤 | 행 단위 행렬 곱 1.2~2.4배, Sobel은 컴파일러마다 다름 |
| 5 | 생성된 명령에 남는 낭비가 보이면 intrinsic | 서로 독립인 행렬 곱에서 1.1~2.0배 더 |
| 6 | register를 다 채웠는지 보고, 보드에서 C와 다시 비교 | 8 lane 회색조는 여기서 탈락 |

5번까지 갔다면 C 버전을 지우지 않습니다. 결과를 맞춰 보는 기준이고, 다음 컴파일러에서 다시 겨룰 상대입니다.

## 검사하고 재기

NEON 코드의 오류는 대개 끝부분과 최댓값에서 납니다. 검사 프로그램은 다음을 C 결과와 비교합니다.

- **회색조:** 24-bit 색 16,777,216가지 전부와 길이 0~40
- **Sobel:** 폭 1~40, 높이 1~6. 255를 많이 섞고, 테두리에 넣어 둔 값이 그대로인지도 봅니다
- **행렬 곱:** 비대칭 행렬에 단위행렬을 양쪽에서 곱해 행과 열이 바뀌지 않았는지 보고, 무작위 10만 쌍을 오차 10⁻⁶으로 비교합니다

버퍼는 필요한 크기만큼만 할당하고 AddressSanitizer(ASan)로 빌드합니다. C 코드와 `vld1_u8`이 버퍼 끝을 넘겨 읽으면 바로 멈춥니다.

> ⚠️ ASan이 못 보는 load

이 두 컴파일러의 ASan은 `vld3_u8`과 `vld3q_u8`을 검사하지 않습니다. 22바이트만 할당하고 24바이트를 읽게 해도 멈추지 않았습니다. 그래서 회색조는 출력 버퍼의 남은 자리에 값을 채워 두고, 그 값이 바뀌었는지도 함께 비교합니다. loop 조건을 한 칸 잘못 쓰면 이 비교에서 걸립니다.

아래는 Clang으로 돌린 출력입니다.

```text
ok    matmul: identity on either side
ok    matmul: 100000 random pairs within 1e-6
      differing last bits: 0 of 1600000
ok    gray, 8 lanes: all colours, lengths 0..40
ok    gray, 16 lanes: all colours, lengths 0..40
ok    sobel, 16-bit C: widths 1..40, heights 1..6
ok    sobel, NEON: widths 1..40, heights 1..6
```

GCC로 돌리면 셋째 줄이 `416849 of 1600000`으로 나옵니다. `run.sh`는 검사 프로그램을 `-O1`로 빌드하는데, GCC는 `-O1`에서 곱셈과 덧셈을 한 명령으로 합치지 않기 때문입니다. 오차 안의 차이라 정상입니다. `rand()`의 값은 C 라이브러리마다 달라 보드에서는 개수도 달라집니다.

보드에서는 본문의 `gray.c`·`gray16.c`·`sobel.c`·`matmul.c`와 아래 네 파일을 한 폴더에 옮기고 `sh run.sh gcc`를 실행합니다. 위 표의 항목을 그 보드에서 다시 잽니다. AArch64 Linux의 GCC와 Clang은 NEON이 기본으로 켜져 있어 옵션을 더 주지 않아도 됩니다. sanitizer 라이브러리가 없는 보드라면 `run.sh`에서 `-fsanitize`를 뺍니다. `vmull_high_u8`과 `vfmaq_laneq_f32`는 [ACLE(Arm C Language Extensions) 표](https://arm-software.github.io/acle/neon_intrinsics/advsimd.html)에 A64(64-bit 명령어 집합) 전용으로 나오므로 32-bit Arm에서는 컴파일되지 않습니다.

<details>
<summary>kernels.h, check.c, bench.c, run.sh</summary>

```c title="kernels.h"
#ifndef KERNELS_H
#define KERNELS_H
#include <stddef.h>
#include <stdint.h>

typedef void matmul_fn(const float *restrict a, const float *restrict b,
                       float *restrict out);
typedef void gray_fn(const uint8_t *restrict rgb, uint8_t *restrict gray,
                     size_t pixels);
typedef void sobel_fn(const uint8_t *restrict in, uint8_t *restrict out,
                      size_t width, size_t height);

matmul_fn matmul4_c, matmul4_rows, matmul4_neon;
gray_fn gray_c, gray_neon8, gray_neon16;
sobel_fn sobel_c, sobel_c16, sobel_neon;
void gray_alias(const uint8_t *rgb, uint8_t *gray, size_t pixels);
#endif
```

```c title="check.c"
/* Compare every NEON kernel with its C version. Build with ASan and UBSan. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "kernels.h"

static int fail;
static void expect(int ok, const char *what) {
    printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    fail |= !ok;
}

static void check_matmul(void) {
    const float id[16] = {1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1};
    float a[16], b[16], c[16], n[16];
    int same = 1, off = 0;
    for (int i = 0; i < 16; i++) a[i] = (float)i;            /* asymmetric */
    matmul4_neon(a, id, n); same &= !memcmp(n, a, sizeof a);
    matmul4_neon(id, a, n); same &= !memcmp(n, a, sizeof a);
    expect(same, "matmul: identity on either side");
    double worst = 0;
    for (int t = 0; t < 100000; t++) {
        for (int i = 0; i < 16; i++) {
            a[i] = (float)rand() / (float)RAND_MAX;
            b[i] = (float)rand() / (float)RAND_MAX;
        }
        matmul4_c(a, b, c); matmul4_neon(a, b, n);
        for (int i = 0; i < 16; i++) {
            off += c[i] != n[i];
            worst = fmax(worst, fabs((double)c[i] - n[i]));
        }
    }
    expect(worst < 1e-6, "matmul: 100000 random pairs within 1e-6");
    printf("      differing last bits: %d of 1600000\n", off);
}

static void check_gray(gray_fn *f, const char *what) {
    enum { N = 256 };
    static uint8_t rgb[3 * N], ref[N + 1], out[N + 1];
    int bad = 0;
    for (int r = 0; r < 256; r++)                            /* all 2^24 colours */
        for (int g = 0; g < 256; g++) {
            for (int b = 0; b < 256; b++) {
                rgb[3 * b] = (uint8_t)r; rgb[3 * b + 1] = (uint8_t)g;
                rgb[3 * b + 2] = (uint8_t)b;
            }
            gray_c(rgb, ref, N); f(rgb, out, N);
            bad |= memcmp(ref, out, N);
        }
    for (int i = 0; i < 3 * N; i++) rgb[i] = (uint8_t)rand();
    for (size_t n = 0; n <= 40; n++) {                       /* every tail length */
        uint8_t *in = malloc(3 * n);                         /* ASan guards the end */
        memcpy(in, rgb, 3 * n);
        memset(out, 0xa5, sizeof out); memset(ref, 0xa5, sizeof ref);
        gray_c(in, ref, n); f(in, out, n);
        bad |= memcmp(ref, out, sizeof ref);
        free(in);
    }
    expect(!bad, what);
}

static void check_sobel(sobel_fn *f, const char *what) {
    int bad = 0;
    for (size_t w = 1; w <= 40; w++)
        for (size_t h = 1; h <= 6; h++) {
            uint8_t *in = malloc(w * h), *ref = malloc(w * h), *out = malloc(w * h);
            for (size_t i = 0; i < w * h; i++) in[i] = rand() & 1 ? 255 : (uint8_t)rand();
            memset(ref, 0xa5, w * h); memset(out, 0xa5, w * h);
            sobel_c(in, ref, w, h); f(in, out, w, h);
            bad |= memcmp(ref, out, w * h);
            free(in); free(ref); free(out);
        }
    expect(!bad, what);
}

int main(void) {
    check_matmul();
    check_gray(gray_neon8, "gray, 8 lanes: all colours, lengths 0..40");
    check_gray(gray_neon16, "gray, 16 lanes: all colours, lengths 0..40");
    check_sobel(sobel_c16, "sobel, 16-bit C: widths 1..40, heights 1..6");
    check_sobel(sobel_neon, "sobel, NEON: widths 1..40, heights 1..6");
    return fail;
}
```

```c title="bench.c"
/* Fastest of 25 rounds. The machine was busy, so the minimum is used. */
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include "kernels.h"

enum { W = 320, H = 240, N = W * H, ROUNDS = 25 };
static uint8_t rgb[3 * N], gray[N], edge[N];
static float a[16], b[16], c[16];

/* Each product feeds the next. b swaps rows, so the values stay the same. */
static void chain(matmul_fn *f, int n) {
    static const float swap[16] = {0,1,0,0, 0,0,1,0, 0,0,0,1, 1,0,0,0};
    float p[16], q[16];
    for (int i = 0; i < 16; i++) p[i] = a[i];
    for (int i = 0; i < n; i += 2) { f(p, swap, q); f(q, swap, p); }
    c[0] = p[0];
}

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e9 + t.tv_nsec;
}

#define TIME(label, items, reps, call) do {                                \
    double best = 1e18;                                                    \
    for (int r = 0; r < ROUNDS; r++) {                                     \
        const double start = now();                                        \
        for (int i = 0; i < (reps); i++) {                                 \
            call; __asm__ volatile("" ::: "memory");                       \
        }                                                                  \
        const double t = (now() - start) / (reps);                         \
        if (t < best) best = t;                                            \
    }                                                                      \
    printf("%-16s %9.3f ns\n", label, best / (items));                     \
} while (0)

int main(void) {
    for (int i = 0; i < 3 * N; i++) rgb[i] = (uint8_t)rand();
    for (int i = 0; i < 16; i++) {
        a[i] = (float)rand() / (float)RAND_MAX;
        b[i] = (float)rand() / (float)RAND_MAX;
    }
    TIME("matmul C", 1, 1000000, matmul4_c(a, b, c));
    TIME("matmul C, rows", 1, 1000000, matmul4_rows(a, b, c));
    TIME("matmul NEON", 1, 1000000, matmul4_neon(a, b, c));
    TIME("chained C", 1000000, 1, chain(matmul4_c, 1000000));
    TIME("chained C, rows", 1000000, 1, chain(matmul4_rows, 1000000));
    TIME("chained NEON", 1000000, 1, chain(matmul4_neon, 1000000));
    TIME("gray C", N, 200, gray_c(rgb, gray, N));
    TIME("gray C, no restr", N, 200, gray_alias(rgb, gray, N));
    TIME("gray NEON 8", N, 200, gray_neon8(rgb, gray, N));
    TIME("gray NEON 16", N, 200, gray_neon16(rgb, gray, N));
    TIME("sobel C", N, 200, sobel_c(gray, edge, W, H));
    TIME("sobel C, 16-bit", N, 200, sobel_c16(gray, edge, W, H));
    TIME("sobel NEON", N, 200, sobel_neon(gray, edge, W, H));
    return 0;
}
```

```bash title="run.sh"
# usage: sh run.sh [compiler]
CC=${1:-clang}
SRC="matmul.c gray.c gray16.c sobel.c"
W="-std=gnu11 -Wall -Wextra -Werror"
$CC $W -O1 -fsanitize=address,undefined check.c $SRC -o check && ./check
for o in -O2 -O3; do
    echo "== $o"
    $CC $W $o bench.c $SRC -o bench && ./bench
done
```

</details>

<details>
<summary>FFT 검사 프로그램과 빌드 명령</summary>

```c title="fft_check.c"
/* Compare spectrum() with a direct DFT, then time it. */
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include "arm_math.h"

enum { N = 512, REPS = 20000, ROUNDS = 25 };
int spectrum_init(void);
void spectrum(float *in, float *mag);
static float input[N], work[N], mag[N / 2 + 1];

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e9 + t.tv_nsec;
}

int main(void) {
    const double w = 2 * 3.14159265358979323846 / N;
    arm_rfft_fast_instance_f32 other;
    printf("init 500: %d\n", arm_rfft_fast_init_f32(&other, 500));
    if (!spectrum_init()) return 1;
    for (int i = 0; i < N; i++)            /* DC 0.5, bin 10 1.0, Nyquist 0.25 */
        input[i] = 0.5f + (float)cos(w * 10 * i) + (i & 1 ? -0.25f : 0.25f);
    memcpy(work, input, sizeof work);
    spectrum(work, mag);
    double worst = 0;
    for (int k = 0; k <= N / 2; k++) {
        double re = 0, im = 0;
        for (int i = 0; i < N; i++) {
            re += input[i] * cos(w * k * i);
            im -= input[i] * sin(w * k * i);
        }
        worst = fmax(worst, fabs(sqrt(re * re + im * im) - mag[k]));
    }
    printf("bin 0 %.2f  bin 10 %.2f  bin 256 %.2f  worst error %.1e\n",
           mag[0], mag[10], mag[N / 2], worst);
    printf("input %s\n", memcmp(work, input, sizeof work) ? "overwritten" : "unchanged");
    double best = 1e18;
    for (int r = 0; r < ROUNDS; r++) {
        const double start = now();
        for (int i = 0; i < REPS; i++) {
            memcpy(work, input, sizeof work);
            spectrum(work, mag);
        }
        const double t = (now() - start) / REPS;
        if (t < best) best = t;
    }
    printf("one spectrum: %.0f ns\n", best);
    return 0;
}
```

`__GNUC_PYTHON__`은 CMSIS-Core 헤더 없이 PC에서 빌드하는 스위치입니다. Cortex-M 프로젝트에서는 넣지 않습니다.

```bash title="fft.sh"
git clone --depth 1 --branch v1.18.0 https://github.com/ARM-software/CMSIS-DSP
D=CMSIS-DSP
cmake -S $D/Source -B scalar -DHOST=ON -DCMAKE_C_COMPILER=clang \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS_RELEASE=-O2
cmake -S $D/Source -B neon -DHOST=ON -DNEON=ON -DCMAKE_C_COMPILER=clang \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS_RELEASE=-O2
cmake --build scalar -j4 && cmake --build neon -j4
F="-O2 -D__GNUC_PYTHON__ -I$D/Include fft_check.c spectrum.c"
echo "== scalar"; clang $F scalar/libCMSISDSP.a -lm -o fft-scalar && ./fft-scalar
echo "== neon"; clang $F -DARM_MATH_NEON -I$D/ComputeLibrary/Include \
    neon/libCMSISDSP.a -lm -o fft-neon && ./fft-neon
```

```text
== scalar
init 500: -1
bin 0 256.00  bin 10 256.00  bin 256 128.00  worst error 2.4e-05
input overwritten
one spectrum: 1111 ns
== neon
init 500: -1
bin 0 256.00  bin 10 256.00  bin 256 128.00  worst error 4.8e-06
input unchanged
one spectrum: 323 ns
```

시간에는 입력을 복사하는 `memcpy`가 들어 있습니다.

</details>

## 자주 보는 함정

- **픽셀 배치를 확인하지 않습니다.** 카메라가 BGR로 주면 빨강과 파랑의 무게가 바뀝니다. 회색 영상은 그럴듯하게 나옵니다. 순수한 빨강 픽셀을 넣어 77이 나오는지 봅니다. 순서가 뒤바뀌었다면 29가 나옵니다.
- **행 끝의 빈 바이트를 잊습니다.** 카메라 버퍼는 한 행의 길이(stride)가 폭 × 3보다 길 때가 많습니다. 이 글의 함수는 빈 바이트가 없다고 봅니다. 회색조는 한 행씩 따로 부르면 됩니다. Sobel은 위아래 행을 함께 읽으므로 한 행씩 부르면 아무것도 쓰지 않습니다. 빈 바이트가 없는 회색조 영상을 먼저 만들어 넘기거나, 함수에 stride 인자를 더해 행 사이의 거리로 씁니다.
- **Cortex-M에 이 코드를 옮깁니다.** Cortex-M55·M85의 vector 명령(MVE)은 NEON과 다른 명령어 집합이고 헤더도 `arm_mve.h`입니다. [8-07의 MVE 절](/blog/embedded/modern-recipes/part8-07-simd#cortex-m의-mve--predicate-tail)에 예제가 있습니다.
- **낮은 최적화 옵션에서 비교합니다.** Clang `-O1`은 C를 vectorize하지 않습니다. 이 글의 8 lane 회색조도 `-O1`에서는 C의 0.624 ns에 견주어 0.077 ns로 8배 빠르게 보입니다. 배포할 옵션으로 잽니다.

## 정리

- AArch64에서 NEON의 상대는 컴파일러가 vectorize한 C입니다. 같은 옵션으로 둘을 재고 시작합니다.
- intrinsic을 썼다면 128-bit를 다 채웠는지 봅니다. 회색조의 8 lane 코드는 절반을 비워 C에 졌습니다.
- GCC `-O2`에서 `restrict`를 빼자 9배 느려졌습니다. intrinsic보다 vectorizer 보고가 먼저입니다.
- 4×4 행렬 곱처럼 짧고 모양이 정해진 계산은 서로 독립인 곱셈을 되풀이할 때 NEON이 가장 빨랐습니다. 계산 순서만 바꾼 C도 이득의 상당 부분을 얻었고, 곱셈을 이어서 하면 Clang에서는 둘이 같았습니다.
- FFT는 CMSIS-DSP를 쓰고, 출력의 처음 두 칸과 NEON 버전의 임시 버퍼를 확인합니다.

다음은 [스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis)입니다. 패턴 잔여량과 실제 스택 포인터 이동을 비교하고, 함수별 보고서를 호출 경로에 맞춰 읽습니다.

## 관련 항목

- [8-07: SIMD 적용 점검](/blog/embedded/modern-recipes/part8-07-simd) — vectorizer 보고를 읽고 tail을 처리하는 법
- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — vector가 이어진 메모리를 읽도록 데이터를 놓는 법
- [Performance Engineering 2-09: SIMD·NEON 활용](/blog/embedded/performance-engineering/part2-09-simd-neon) — intrinsic 기초와, 덧셈 사슬을 나눠 빨라지는 dot product
- [Performance Engineering 6-02: 행렬 곱 사례](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) — 1024×1024 행렬 곱에서 cache miss보다 덧셈 의존 사슬이 먼저 병목이 된 사례
