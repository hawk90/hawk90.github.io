---
title: "센서값이 튈 때 어떤 필터를 쓸까 — 이동 평균·IIR·중앙값의 비용과 지연"
slug: "embedded/modern-recipes/part5-15-sensor-filters"
date: 2026-12-31T12:20:00
description: "센서값이 흔들리거나 한 번씩 크게 튈 때 고를 필터를 비교합니다. 만들어 낸 신호 하나로 이동 평균, 1차 IIR, 중앙값의 흔들림과 지연을 재고, 정수 계산이 목표값 앞에서 멈추는 문제와 오버샘플링이 통하지 않는 조건을 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 163
tags: [recipes, sensor, adc, filter, fixed-point]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **한 번씩 크게 튀면 중앙값, 늘 잔잔하게 흔들리면 이동 평균이나 IIR입니다.** 어느 쪽이든 매끈해진 만큼 늦어집니다. 필터를 고르기 전에 얼마나 늦어도 되는지부터 정합니다.

## 어떤 상황에서 쓰나

온도 조절기가 1 ms마다 ADC를 읽습니다. 값은 1000 근처에서 늘 몇 칸씩 흔들리고, 릴레이가 켜질 때 한 번씩 4095로 튑니다. 화면의 숫자가 떨리고 가끔 과열 경보가 울립니다. 평균을 내면 될 것 같은데, 몇 개를 평균 내야 할까요?

두 증상은 원인이 다르고 맞는 필터도 다릅니다. 이 글은 같은 신호를 필터 세 가지에 넣어 흔들림, 튄 값, 늦어지는 정도를 비교합니다.

필터는 마지막 수단입니다. 튀는 값의 원인이 샘플 시간 부족이나 배선이라면 [1-07의 순서](/blog/embedded/modern-recipes/part1-07-adc-principles)로 먼저 고칩니다. 필터를 넣으면 증상이 가려져 원인을 찾기 어려워집니다.

### 이 글의 신호는 만들어 낸 것입니다

실제 센서가 아니라 PC에서 난수로 만든 신호를 씁니다. 처음에는 1000, 2000번째 샘플부터 2000으로 뛰고, 표준편차 8의 잡음이 늘 섞여 있습니다. 1000번째 샘플 하나만 4095입니다. 정답을 알고 있으니 필터를 비교하기에는 좋지만, **결과의 숫자는 이 신호의 것입니다.** 실제 센서의 잡음은 샘플끼리 관련이 있거나 특정 주파수에 몰려 있어 이보다 덜 줄어들 수 있습니다.

## 세 필터

**이동 평균**은 최근 16개의 합을 유지합니다. 새 값을 더하고 가장 오래된 값을 뺍니다.

```c
/* sum of the last 16 samples, divided with rounding */
static int32_t moving_average(int32_t x) {
    static int32_t buf[W], sum;
    static int at;
    sum += x - buf[at];
    buf[at] = x;
    at = (at + 1) % W;
    return (sum + W / 2) / W;
}
```

**1차 IIR**(Infinite Impulse Response)은 지금까지의 값을 새 값 쪽으로 조금 당깁니다. 옛 값을 저장하지 않고 상태 하나만 둡니다. 여기서는 차이의 1/8씩 움직입니다.

```c
/* y += (x - y) / 8, the state holds 8 times the value */
static int32_t iir(int32_t x) {
    static int32_t s;
    s += x - ((s + 4) >> 3);
    return (s + 4) >> 3;
}
```

**중앙값**은 최근 5개를 정렬해 가운데 값을 고릅니다. 5개 가운데 둘까지는 아무리 크게 튀어도 가운데로 오지 못합니다.

```c
/* middle value of the last 5 samples */
static int32_t median5(int32_t x) {
    static int32_t buf[5];
    static int at;
    int32_t v[5];
    buf[at] = x;
    at = (at + 1) % 5;
    for (int i = 0; i < 5; i++) {           /* insertion sort */
        int j = i;
        for (; j > 0 && v[j - 1] > buf[i]; j--) v[j] = v[j - 1];
        v[j] = buf[i];
    }
    return v[2];
}
```

함수마다 상태가 `static`이라 채널 하나에만 쓸 수 있습니다. 센서가 여럿이면 상태를 구조체로 빼서 채널마다 하나씩 둡니다.

## 매끈함과 지연을 함께 봅니다

`noise`는 평평한 구간의 표준편차, `spike`는 튄 샘플 뒤에 출력이 1000에서 가장 멀어진 정도, 마지막은 1000에서 2000으로 뛴 뒤 1900을 넘을 때까지 걸린 샘플 수입니다.

```text
none         noise  8.1   spike 3095   90% of the step after  0 samples
average 16   noise  2.1   spike  194   90% of the step after 14 samples
iir 1/8      noise  2.1   spike  386   90% of the step after 17 samples
median 5     noise  4.4   spike    9   90% of the step after  2 samples
median+iir   noise  2.1   spike    3   90% of the step after 19 samples
```

**잔잔한 잡음에는 평균 계열이 낫습니다.** 이동 평균 16개와 IIR 1/8은 흔들림을 똑같이 1/4로 줄였습니다. 서로 관련이 없는 잡음이면 N개 평균은 흔들림을 √N로 나눕니다. 네 배 매끈하게 하려면 16개, 여덟 배면 64개가 필요하고 지연도 그만큼 길어집니다.

**튄 값에는 평균이 통하지 않습니다.** 튄 샘플 하나가 이동 평균을 194만큼 끌어올리고 16샘플 동안 남습니다. IIR은 386만큼 올라갔다가 서서히 내려옵니다. 중앙값은 그 샘플을 아예 고르지 않았습니다.

**지연은 공짜로 줄지 않습니다.** 1 kHz로 읽는 이 예에서 14샘플은 14 ms입니다. 화면에 표시할 값이라면 아무 문제가 없습니다. 1 ms마다 도는 모터 제어의 되먹임이라면 14 ms 전의 값을 보고 움직이는 셈이라 흔들릴 수 있습니다.

처음의 온도 조절기는 두 증상이 모두 있으므로 중앙값을 먼저 놓고 IIR을 뒤에 둡니다. 순서가 중요합니다. IIR을 먼저 지나면 튄 값이 여러 샘플로 퍼져서 중앙값이 거르지 못합니다.

### 비용

| 필터 | 상태로 쓰는 RAM | 샘플마다 하는 일 |
|---|---|---|
| 이동 평균 N개 | `int32_t` N개와 합, 위치 | 덧셈, 뺄셈, 나눗셈 한 번. N과 무관 |
| 1차 IIR | `int32_t` 하나 | 덧셈과 시프트 |
| 중앙값 N개 | `int32_t` N개와 위치 | 정렬. N이 크면 급히 늘어남 |

코드에서 센 것이며 MCU에서 사이클을 재지는 않았습니다. 나눗셈 명령이 없는 Cortex-M0+에서는 이동 평균의 개수를 2의 거듭제곱으로 잡아 시프트로 끝나게 합니다. 12비트 ADC 값은 `uint16_t`로 저장하면 RAM이 절반입니다.

## 정수로 계산하면 목표값 앞에서 멈춥니다

IIR을 식 그대로 정수로 옮기면 이렇게 됩니다.

```c
up += (1000 - up) / 16;               /* the fraction is thrown away */
```

입력을 1000으로 고정하고 1000번 돌렸습니다. 한 번은 0에서, 한 번은 2000에서 시작했습니다.

```text
target 1000
fraction lost  from below 985  from above 1015
fraction kept  from below 1000  from above 1000
```

**영원히 1000에 닿지 못합니다.** 차이가 15 이하가 되면 16으로 나눈 몫이 0이라 더 움직이지 않습니다. 같은 입력인데 어느 쪽에서 왔느냐에 따라 985와 1015로 갈립니다. 센서를 보정하다가 "늘 조금 낮게 나온다"며 오프셋을 더하면, 온도가 내려갈 때는 반대로 틀립니다. 필터를 세게 할수록 멈추는 폭도 넓어집니다.

버린 소수를 상태에 남기면 해결됩니다. 상태에 값의 16배를 담고, 꺼낼 때만 반올림해 나눕니다. 앞의 `iir`도 이 방식입니다.

```c
s_up += 1000 - ((s_up + 8) >> 4);     /* the state keeps it */
```

상태가 커지므로 자료형을 확인합니다. 12비트 값에 16을 곱하면 16비트라 `int16_t`에는 들어가지 않습니다. 음수가 나오는 센서도 조심합니다. 음수의 `>>`는 C 표준이 결과를 컴파일러에 맡기고, GCC는 [부호를 유지하는 시프트](https://gcc.gnu.org/onlinedocs/gcc-16.1.0/gcc/Integers-implementation.html)로 정해 두었습니다.

## 많이 읽으면 더 정밀해질까

ADC가 낼 수 있는 가장 작은 칸(LSB)보다 자세히 알고 싶을 때 여러 번 읽어 평균을 냅니다. 이것이 오버샘플링입니다. 비트 하나를 더 얻으려면 네 배로 읽어야 하므로 n비트에는 4ⁿ배가 필요합니다([AVR121](https://ww1.microchip.com/downloads/en/AppNotes/doc8003.pdf)).

이 방법에는 **잡음이 있어야 한다**는 조건이 붙습니다. 참값 1000.30을 정수로 반올림하는 ADC를 흉내 내고 256번 읽어 평균을 냈습니다.

```text
noise 0.0 LSB   average of 256 = 1000.00
noise 0.1 LSB   average of 256 = 1000.01
noise 0.5 LSB   average of 256 = 1000.29
noise 2.0 LSB   average of 256 = 1000.33
```

잡음이 없으면 256번 모두 1000이 나오니 평균도 1000입니다. 잡음이 가끔 1001을 만들어 줘야 그 비율에서 0.30이 드러납니다. AVR121도 1 LSB 이상의 잡음을 요구합니다.

잡음이 있어도 오버샘플링이 고치지 못하는 것이 있습니다. 기준 전압이 틀렸거나 오프셋이 있으면 256번 모두 같은 쪽으로 틀리므로 평균도 그만큼 틀립니다. 샘플링보다 빠른 신호가 만들어 낸 [가짜 신호](/blog/embedded/modern-recipes/part1-07-adc-principles#너무-드물게-읽으면-없는-신호가-보입니다)도 나중에 평균으로 지우기 어렵습니다. 그런 신호는 ADC 앞의 아날로그 필터로 막습니다.

## 어떤 필터를 고를까

| 증상이나 조건 | 고를 것 |
|---|---|
| 한두 샘플만 크게 튐 | 중앙값 3개나 5개 |
| 튐이 여러 샘플 이어짐 | 중앙값으로는 부족함. 원인을 찾거나 그동안의 값을 버림 |
| 늘 잔잔하게 흔들림, RAM이 적음 | 1차 IIR |
| 늘 흔들림, 지연을 정확히 알아야 함 | 이동 평균. N개면 N샘플 뒤에는 옛 값이 완전히 사라짐 |
| 50 Hz나 60 Hz가 섞임 | 평균 구간을 그 주기의 정수배로. 1 kHz에서 50 Hz면 20개 |
| 빠른 제어의 되먹임 | 가장 약한 필터. 부족하면 더 빨리 읽어 평균 |
| 두 센서가 서로의 약점을 메움 | [상보 필터](/blog/embedded/modern-recipes/part5-09-imu-sensor) |

샘플 주기를 바꾸면 필터도 다시 정합니다. IIR의 1/8은 시간이 아니라 샘플 수로 정한 값이라, 두 배 빨리 읽으면 같은 코드가 절반의 시간만 평균 냅니다.

중앙값이 진짜 신호를 지울 수도 있습니다. 두 샘플만에 끝나는 충격을 재는 센서라면 5개 중앙값이 그 충격을 튄 값으로 보고 버립니다. **지우려는 것이 정말 잡음인지** 필터를 거치지 않은 값을 한 번 저장해 눈으로 확인하고 고릅니다.

## 직접 돌려 보기

파일 세 개를 저장하고 빌드합니다. Apple clang 21, macOS에서 실행했습니다. 난수의 시작값을 고정했으므로 다시 돌려도 같은 결과가 나옵니다.

```bash
for f in filters stuck over; do
  clang -std=c11 -O2 -Wall -Wextra $f.c -o $f -lm && ./$f
done
```

<details>
<summary>filters.c 전체</summary>

```c title="filters.c"
/* filters.c: four filters on the same made-up ADC signal */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

enum { N = 4000, STEP_AT = 2000, W = 16 };

/* sum of the last 16 samples, divided with rounding */
static int32_t moving_average(int32_t x) {
    static int32_t buf[W], sum;
    static int at;
    sum += x - buf[at];
    buf[at] = x;
    at = (at + 1) % W;
    return (sum + W / 2) / W;
}

/* y += (x - y) / 8, the state holds 8 times the value */
static int32_t iir(int32_t x) {
    static int32_t s;
    s += x - ((s + 4) >> 3);
    return (s + 4) >> 3;
}

/* middle value of the last 5 samples */
static int32_t median5(int32_t x) {
    static int32_t buf[5];
    static int at;
    int32_t v[5];
    buf[at] = x;
    at = (at + 1) % 5;
    for (int i = 0; i < 5; i++) {           /* insertion sort */
        int j = i;
        for (; j > 0 && v[j - 1] > buf[i]; j--) v[j] = v[j - 1];
        v[j] = buf[i];
    }
    return v[2];
}

static int32_t none(int32_t x) { return x; }
static int32_t median_iir(int32_t x) {      /* its own IIR state */
    static int32_t s;
    s += median5(x) - ((s + 4) >> 3);
    return (s + 4) >> 3;
}

static uint32_t rng = 1;
static double uniform(void) {               /* xorshift32, 0..1 */
    rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
    return rng / 4294967296.0;
}
static double noise(void) {                 /* about normal, sigma 1 */
    double s = 0;
    for (int i = 0; i < 12; i++) s += uniform();
    return s - 6;
}

static void measure(const char *name, int32_t (*f)(int32_t)) {
    double sum = 0, sum2 = 0;
    int n = 0, spike = 0, rise = -1;
    rng = 1;
    for (int i = 0; i < N; i++) {
        double x = (i < STEP_AT ? 1000 : 2000) + 8 * noise();
        if (i == 1000) x = 4095;                    /* one bad sample */
        int32_t y = f((int32_t)lround(x));
        if (i >= 200 && i < 1000) { sum += y; sum2 += (double)y * y; n++; }
        if (i >= 1000 && i < 1100 && abs(y - 1000) > spike) spike = abs(y - 1000);
        if (i >= STEP_AT && rise < 0 && y >= 1900) rise = i - STEP_AT;
    }
    printf("%-12s noise %4.1f   spike %4d   90%% of the step after %2d samples\n",
           name, sqrt(sum2 / n - sum / n * (sum / n)), spike, rise);
}

int main(void) {
    measure("none", none);
    measure("average 16", moving_average);
    measure("iir 1/8", iir);
    measure("median 5", median5);
    measure("median+iir", median_iir);
    return 0;
}
```

</details>

<details>
<summary>stuck.c와 over.c 전체</summary>

```c title="stuck.c"
/* stuck.c: a one-pole filter that never arrives, and one that does */
#include <stdint.h>
#include <stdio.h>

int main(void) {
    int32_t up = 0, down = 2000, s_up = 0, s_down = 2000 * 16;
    for (int i = 0; i < 1000; i++) {
        up   += (1000 - up) / 16;               /* the fraction is thrown away */
        down += (1000 - down) / 16;
        s_up   += 1000 - ((s_up + 8) >> 4);     /* the state keeps it */
        s_down += 1000 - ((s_down + 8) >> 4);
    }
    printf("target 1000\n");
    printf("fraction lost  from below %d  from above %d\n", up, down);
    printf("fraction kept  from below %d  from above %d\n", (s_up + 8) >> 4, (s_down + 8) >> 4);
    return 0;
}
```

```c title="over.c"
/* over.c: average 256 readings of 1000.30, with and without noise */
#include <math.h>
#include <stdint.h>
#include <stdio.h>

static uint32_t rng = 1;
static double noise(void) {
    double s = 0;
    for (int i = 0; i < 12; i++) {
        rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
        s += rng / 4294967296.0;
    }
    return s - 6;
}

int main(void) {
    static const double sigma[] = { 0.0, 0.1, 0.5, 2.0 };
    for (int k = 0; k < 4; k++) {
        long sum = 0;
        for (int i = 0; i < 256; i++) sum += lround(1000.30 + sigma[k] * noise());
        printf("noise %.1f LSB   average of 256 = %.2f\n", sigma[k], sum / 256.0);
    }
    return 0;
}
```

</details>

## 정리

- 크게 튀는 값은 중앙값으로, 잔잔한 흔들림은 이동 평균이나 IIR로 줄입니다. 둘 다 있으면 중앙값이 먼저입니다.
- 매끈해진 만큼 늦어집니다. 허용할 수 있는 지연을 먼저 정합니다.
- 정수 IIR은 소수를 상태에 남겨야 목표값에 닿습니다.
- 오버샘플링은 잡음이 1 LSB 이상 있을 때 통하고, 오프셋은 고치지 못합니다.

## 참고 자료

- [AVR121: Enhancing ADC resolution by oversampling](https://ww1.microchip.com/downloads/en/AppNotes/doc8003.pdf) — 3.1절은 비트마다 네 배, 3.2절은 필요한 잡음의 크기
- [GCC 16.1 매뉴얼, Integers implementation](https://gcc.gnu.org/onlinedocs/gcc-16.1.0/gcc/Integers-implementation.html) — 음수의 오른쪽 시프트

## 관련 항목

- [1-07: ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles) — 필터를 넣기 전에 값이 틀린 원인을 찾는 순서
- [5-08: 환경 센서](/blog/embedded/modern-recipes/part5-08-environmental-sensors) — 흔들림이 아니라 놓인 자리 때문에 값이 다를 때
- [5-09: IMU 센서](/blog/embedded/modern-recipes/part5-09-imu-sensor) — 센서 안의 저역 통과 필터와 두 값을 섞는 비율
