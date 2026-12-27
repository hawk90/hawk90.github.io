---
title: "ARM Cortex-M 시리즈 비교 — M0·M3·M4·M7·M33·M55 분석"
slug: "embedded/modern-recipes/part2-01-cortex-m-comparison"
date: 2026-04-11T09:13:00
description: "48 kHz 음성 필터를 예로 Cortex-M 코어를 고릅니다. 필요한 기능으로 후보를 지우고, 컴파일된 루프와 TRM의 사이클 표로 필요한 클럭을 계산한 뒤, 고른 칩에 FPU·MPU가 실제로 있는지 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 13
tags: [recipes, arm, cortex-m]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **꼭 필요한 기능이 없는 코어를 먼저 지우고, 남은 코어에서는 가장 바쁜 루프가 몇 MHz를 쓰는지 계산합니다.** 코어 이름만으로는 정할 수 없습니다. 곱셈기·FPU(Floating-Point Unit)·MPU(Memory Protection Unit)는 같은 코어라도 칩마다 다를 수 있습니다.

## 어떤 상황에서 쓰나

배터리로 동작하는 음성 센서를 만든다고 하겠습니다. 마이크에서 초당 48,000개의 샘플이 들어오고, 샘플마다 64탭 필터를 한 번 계산합니다. 이미 쓰던 칩은 48 MHz Cortex-M0+입니다. 이 칩으로 충분할까요, 아니면 Cortex-M4나 M33으로 올라가야 할까요?

이 질문은 비교표만 봐서는 답할 수 없습니다. 이 글은 표에서 후보를 좁히고, 같은 C 함수를 코어마다 컴파일해 사이클을 센 다음, 필요한 클록으로 바꿔 판단합니다. 마지막에는 고른 칩에 그 기능이 실제로 들어 있는지 레지스터로 확인합니다.

코어의 기능은 [Arm Cortex-M Processor Comparison Table](https://documentation-service.arm.com/static/655e085f2c8b3557fee7048f)(문서 102787, Version 2023)을, 사이클은 각 코어의 TRM(Technical Reference Manual)을 기준으로 합니다. 컴파일에는 arm-none-eabi-gcc 16.2.0을 썼습니다.

## 핵심 개념

### 1) 없으면 안 되는 기능으로 먼저 지웁니다

느린 코어는 클록을 올려 볼 수 있지만, 없는 기능은 클록으로 생기지 않습니다. 그래서 성능보다 기능을 먼저 봅니다.

| 제품에 꼭 필요한 것 | 남는 코어 | 칩에서 더 확인할 것 |
| --- | --- | --- |
| 하드웨어로 비밀 키와 일반 코드를 분리 | M23, M33, M35P, M52, M55, M85 | M85를 뺀 나머지는 TrustZone이 옵션 |
| `double` 연산을 하드웨어로 처리 | M7, M52, M55, M85 | M7에는 `float`만 되는 구성도 있음 |
| `float` 연산을 하드웨어로 처리 | M4, M33, M35P와 위의 네 코어 | FPU 자체가 옵션 |
| 128-bit 벡터 연산(Helium) | M52, M55, M85 | Helium이 옵션 |
| 태스크마다 메모리 접근 제한(MPU) | M0과 M1을 뺀 나머지 | MPU가 없거나 region 수가 적은 구성 |

음성 센서에는 이 가운데 꼭 필요한 기능이 없습니다. 필터를 정수로 계산하고, 키를 보관하지도 않기 때문입니다. 그래서 M0+도 아직 후보입니다. 나중에 서버 인증용 키를 넣기로 했다면 M4는 여기서 빠지고 M33이 남습니다. 다만 키 분리가 요구 사항이라고 해서 반드시 TrustZone이어야 하는 것은 아닙니다. 외부 보안 칩에 키를 두는 설계라면 이 행은 적용하지 않습니다.

### 2) Cortex-M 패밀리 한눈에

아래는 Comparison Table에서 코어를 고를 때 자주 보는 행만 옮긴 것입니다. "옵션"은 칩 제조사가 넣을지 정하는 항목입니다. SP는 32-bit `float`, DP는 64-bit `double`, HP는 16-bit 부동소수점입니다. DSP(Digital Signal Processing) 확장은 레지스터 하나에 16-bit 값 두 개를 담아 함께 계산하는 명령 등을 더합니다.

| 코어 | 아키텍처 | TrustZone | DSP | FPU | Helium | MPU 최대 region | CoreMark/MHz |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| M0 | Armv6-M | X | X | X | X | 0 | 2.33 |
| M0+ | Armv6-M | X | X | X | X | 8 | 2.46 |
| M1 | Armv6-M | X | X | X | X | 0 | 1.83 |
| M23 | Armv8-M Baseline | 옵션 | X | X | X | 16 | 2.64 |
| M3 | Armv7-M | X | X | X | X | 8 | 3.45 |
| M4 | Armv7-M | X | O | SP (옵션) | X | 8 | 3.54 |
| M33 | Armv8-M Mainline | 옵션 | 옵션 | SP (옵션) | X | 16 | 4.10 |
| M35P | Armv8-M Mainline | 옵션 | 옵션 | SP (옵션) | X | 16 | 4.10 |
| M52 | Armv8.1-M Mainline | 옵션 | O | HP/SP/DP (옵션) | Single-beat (옵션) | 16 | 4.30 |
| M55 | Armv8.1-M Mainline | 옵션 | O | HP/SP/DP (옵션) | Dual-beat (옵션) | 16 | 4.40 |
| M7 | Armv7-M | X | O | SP/DP (옵션) | X | 16 | 5.29 |
| M85 | Armv8.1-M Mainline | O | O | HP/SP/DP (옵션) | Dual-beat (옵션) | 16 | 6.28 |

Helium 칸의 beat는 128-bit 벡터를 넷으로 나눈 32-bit 조각 하나의 계산입니다. Dual-beat인 M55는 한 사이클에 두 조각을 처리하므로 벡터 명령 하나에 두 사이클이 듭니다([M55 Software Optimization Guide](https://developer.arm.com/documentation/102692/latest/), 문서 102692). Single-beat인 M52는 한 조각씩입니다. 같은 Helium 코드라도 M52에서는 더 오래 걸릴 수 있다는 뜻입니다.

이름의 숫자는 성능 순서가 아닙니다. M7은 M33보다 먼저 나온 Armv7-M 코어지만 CoreMark/MHz는 더 높고, 대신 TrustZone이 없습니다. GCC와 여러 문서는 M4와 M7의 아키텍처를 Armv7E-M이라고 부릅니다. DSP 확장이 들어간 Armv7-M이라는 뜻입니다.

같은 표에서 캐시와 인터럽트 수도 봅니다. M7·M52·M55·M85는 명령어 캐시와 데이터 캐시를 각각 0~64 KB, TCM(Tightly Coupled Memory, 코어에 직접 붙은 메모리)을 0~16 MB로 구성할 수 있습니다. M35P에는 명령어 캐시만 있습니다. 나머지 코어에는 내장 캐시가 없습니다. 외부 인터럽트는 M0·M0+·M1이 최대 32개, M3·M4·M7·M23이 240개, M33·M35P·M52·M55·M85가 480개입니다.

### 3) 같은 루프를 코어마다 몇 사이클에 도는가

필터의 안쪽 루프는 샘플과 계수를 하나씩 곱해 더합니다. FIR(Finite Impulse Response) 필터라고 부르며, 64탭이면 출력 하나에 곱셈이 64번입니다. 입력은 Q15 형식입니다. 16-bit 정수를 32,768로 나눈 값, 즉 -1 이상 1 미만의 소수로 읽는 방식입니다. 두 Q15 값을 곱한 결과는 32-bit에 들어가지만 여러 개를 더하면 넘칠 수 있어, 합계는 64-bit로 둡니다.

다음 두 함수는 같은 값을 돌려줍니다. 곱하기 전에 `int64_t`로 바꾸는지, `int32_t`로 바꾸는지만 다릅니다.

```c
#include <stdint.h>

/* Sum of Q15 products. The caller shifts and saturates for a Q15 result. */
int64_t dot_wide(const int16_t *a, const int16_t *b, int n) {
    int64_t acc = 0;
    for (int i = 0; i < n; i++) acc += (int64_t)a[i] * b[i];
    return acc;
}

int64_t dot_q15(const int16_t *a, const int16_t *b, int n) {
    int64_t acc = 0;
    for (int i = 0; i < n; i++) acc += (int32_t)a[i] * b[i];
    return acc;
}
```

이 내용을 `dot.c`로 저장하고 코어만 바꿔 컴파일합니다. Homebrew의 arm-none-eabi-gcc에는 C 라이브러리가 없어, GCC가 가진 `stdint.h`를 쓰도록 `-ffreestanding`을 줬습니다.

```bash
for cpu in cortex-m0plus cortex-m3 cortex-m4 cortex-m7 cortex-m33 cortex-m55; do
  arm-none-eabi-gcc -ffreestanding -O2 -mthumb -mcpu=$cpu -c dot.c -o dot-$cpu.o
  echo "== $cpu"
  arm-none-eabi-objdump -d --no-show-raw-insn dot-$cpu.o
done
```

`dot_q15`의 루프를 M0+와 M4에서 비교하면 다음과 같습니다. 각 코드의 마지막 줄이 루프 처음으로 돌아가는 분기입니다.

```text
== cortex-m0plus
  5e:	mov	r2, ip
  60:	ldrsh	r6, [r2, r3]
  62:	mov	r2, r8
  64:	ldrsh	r2, [r2, r3]
  66:	adds	r3, #2
  68:	muls	r2, r6
  6a:	movs	r4, r2
  6c:	asrs	r5, r2, #31
  6e:	adds	r0, r0, r4
  70:	adcs	r1, r5
  72:	cmp	r9, r3
  74:	bne.n	5e <dot_q15+0x1a>

== cortex-m4
  4a:	ldrh.w	ip, [r3, #2]!
  4e:	ldrh.w	r0, [r1, #2]!
  52:	cmp	r2, r3
  54:	smlalbb	r4, r5, ip, r0
  58:	bne.n	4a <dot_q15+0x12>
```

M4의 `smlalbb`는 16-bit 두 값을 곱해 64-bit 합계에 더하는 DSP 명령입니다. M0+는 같은 일을 `muls`, `asrs`, `adds`, `adcs`로 나눠 합니다. M3는 DSP 명령이 없어 32-bit용 곱셈 누적 명령 `smlal`을 썼고, M7·M33·M55에서는 M4처럼 `smlalbb`가 나왔습니다.

M0+, M3, M4의 TRM에는 명령마다 사이클 수를 적은 표가 있습니다([M0+ TRM](https://developer.arm.com/documentation/ddi0484/latest/) 표 3-1, [M3 TRM](https://developer.arm.com/documentation/ddi0337/latest/) 표 3-1, [M4 TRM](https://developer.arm.com/documentation/ddi0439/latest/) 표 3-1과 3-2). 위 루프의 명령에 이 값을 더하면 한 탭에 드는 사이클이 나옵니다. 메모리가 기다리게 하지 않는다는 조건에서 **계산한 값**이며, 칩에서 잰 값이 아닙니다.

| 코어와 함수 | 한 탭의 사이클 | 범위가 생기는 이유 |
| --- | ---: | --- |
| M0+ `dot_q15`, 1사이클 곱셈기 | 15 | — |
| M0+ `dot_q15`, 32사이클 곱셈기 | 46 | — |
| M0+ `dot_wide`, 1사이클 곱셈기 | 68~70 | 도우미 함수 안의 분기 |
| M3 `dot_q15` | 10~16 | `smlal` 4~7, 연속 읽기, 분기 |
| M4 `dot_q15` | 7~10 | 연속 읽기, 분기 |

표에서 코어보다 먼저 볼 것이 두 가지 있습니다.

첫째, M0+는 `dot_wide`에서 네 배 이상 느립니다. 64-bit로 바꾼 뒤 곱하라고 썼기 때문에 컴파일러가 64-bit 곱셈 함수 `__aeabi_lmul`을 부릅니다. 이 함수 안에서 `muls`를 여섯 번 씁니다. 16-bit 두 값의 곱은 가장 커도 2의 30제곱이라 32-bit 곱셈으로 충분합니다. M3 이상에서는 두 함수의 루프에 같은 곱셈 명령이 나와 이 차이가 없었습니다. 칩을 바꾸기 전에 느린 루프에서 `bl __aeabi_`로 시작하는 호출부터 찾는 이유입니다.

둘째, M0+의 곱셈기는 칩 제조사가 1사이클짜리와 32사이클짜리 가운데 고릅니다. M0+ TRM 1.4.1절이 정한 두 구성이고, 이 루프에서는 15사이클과 46사이클로 갈립니다. M23도 같은 옵션이 있습니다. 데이터시트에 "Cortex-M0+"라고만 적혀 있으면 이 항목을 칩의 참조 매뉴얼에서 더 찾아야 합니다.

### 4) 필요한 클록으로 바꿔 판단합니다

48,000샘플에 64탭이면 초당 3,072,000탭입니다. 여기에 한 탭의 사이클을 곱하면 필터의 안쪽 루프만으로 쓰는 클록이 나옵니다.

| 후보 | 계산 | 필요한 클록 |
| --- | --- | ---: |
| M0+, 1사이클 곱셈기 | 3.072 M × 15 | 46.1 MHz |
| M0+, 32사이클 곱셈기 | 3.072 M × 46 | 141.3 MHz |
| M3 | 3.072 M × 10~16 | 30.7~49.2 MHz |
| M4 | 3.072 M × 7~10 | 21.5~30.7 MHz |

지금 쓰는 48 MHz M0+는 가장 좋은 경우에도 96%를 이 루프에 씁니다. 함수에 들어가고 나오는 시간, 샘플을 옮기는 인터럽트, 통신이 들어갈 자리가 없으므로 후보에서 뺍니다. 80 MHz M4라면 27~38%입니다. 나머지 일을 넣어 볼 만합니다.

M3와 M33은 어떨까요? M3도 72 MHz라면 43~68%이므로 계산으로는 탈락하지 않습니다. 다만 같은 루프에 M4보다 사이클이 더 듭니다. M33은 아래에서 보듯 이 방법으로 계산할 수 없고, 이 제품에는 M33을 골라야 할 TrustZone 요구도 없습니다. 그래서 M4를 먼저 시험할 후보로 정하고, M3는 값이나 재고 때문에 필요해지면 보드에서 잽니다.

조건을 바꾸면 결론도 바뀝니다. 8 kHz 음성에 32탭이면 초당 256,000탭이라 1사이클 곱셈기가 있는 M0+에서 3.8 MHz만 씁니다. 이때는 M0+를 바꿀 이유가 없습니다.

이 계산으로 정할 수 있는 것과 없는 것을 나눠 둡니다.

- **탈락은 이 코드에 대해서만 정할 수 있습니다.** 기다림이 없는 메모리를 가정한 값이 이미 넘쳤다면, 같은 명령으로는 실제 칩에서 더 나아지지 않습니다. 어셈블리로 다듬으면 다시 세야 합니다. M0+에서 읽기 두 번(4), `muls`(1), 합계 갱신(3)만 세면 8사이클, 24.6 MHz입니다. 여기에는 주소를 옮기는 명령과 루프의 비교, 분기가 빠져 있습니다. 루프를 펼쳐도 이보다 내려가지 않는 하한으로만 봅니다. 코어를 바꾸는 비용이 이 작업보다 크다면 M0+를 되살려 볼 수 있습니다.
- **합격은 정할 수 없습니다.** 플래시의 대기 사이클, DMA(Direct Memory Access)와의 버스 경쟁, 인터럽트가 더해집니다. 통과한 후보는 개발 보드에서 [DWT의 사이클 카운터](/blog/embedded/modern-recipes/part4-06-systick-timer)로 잽니다.
- **M7, M33, M55, M85에는 이 방법을 쓸 수 없습니다.** M7과 M33의 TRM에는 명령별 사이클 표가 없습니다. M55와 M85에는 명령마다 지연 시간과 처리량을 적은 Software Optimization Guide(문서 102692, 107950)가 따로 있습니다. 그래도 표의 숫자를 더해서는 답이 나오지 않습니다. M7과 M85는 명령 두 개를 함께 시작할 수 있고, M55도 일부 16-bit 명령을 짝지으며 벡터 명령끼리는 겹쳐 실행합니다. 이 코어들은 처음부터 보드에서 잽니다.

파이프라인 단수도 같은 이유로 판단 기준에서 뺍니다. M23은 2단(M23 TRM, DDI 0550), M4는 3단(Cortex-M4 Devices Generic User Guide, DUI 0553), M55의 정수 파이프라인은 4단(M55 TRM, 101051), M85의 스칼라 파이프라인은 7단(M85 TRM, 101924)입니다. 하지만 단수가 많다고 이 루프가 몇 사이클 걸리는지 알 수 있는 것은 아닙니다. 단수가 실제로 드러나는 곳은 분기 비용이고, 위 계산에는 이미 들어 있습니다.

### 5) FPU — `float`이면 되는지 `double`이 필요한지

필터를 `float`로 바꾸고 싶다면 FPU가 있는 코어가 필요합니다. 이때 M4와 M33의 FPU는 `float`까지만 계산합니다. 문제는 소수점 상수에 `f`를 빠뜨렸을 때 생깁니다.

```c
float scale_f(float x) { return x * 0.1f; }
float scale_d(float x) { return x * 0.1; }   /* 0.1 is a double constant */
```

`-O2 -mfloat-abi=hard`로 컴파일해 함수가 쓰는 명령만 추렸습니다.

| 코어 | `scale_f` | `scale_d` |
| --- | --- | --- |
| M4 | `vmul.f32` | `__aeabi_f2d`, `__aeabi_dmul`, `__aeabi_d2f` 호출 |
| M7 | `vmul.f32` | `vcvt.f64.f32`, `vmul.f64`, `vcvt.f32.f64` |

M4에서는 상수 하나 때문에 라이브러리 함수를 세 번 부릅니다. 결과를 `float`로 받는 코드라면 M7로 올라가기 전에 상수에 `f`를 붙입니다. `-Wdouble-promotion`을 켜면 GCC가 이런 자리를 알려 줍니다. 정말로 `double`의 정밀도가 필요하고 그 계산이 바쁜 루프에 있다면 그때 M7·M52·M55·M85를 봅니다.

M7이라고 모두 `double`을 처리하지는 않습니다. [M7 TRM](https://developer.arm.com/documentation/ddi0489/latest/)은 `float`만 되는 FPU와 둘 다 되는 FPU를 나눠 적습니다. 그런데 `-mcpu=cortex-m7`만 주면 GCC는 `double` 명령까지 있다고 가정합니다. `float`만 되는 M7이라면 `-mcpu=cortex-m7+nofp.dp`로 빌드합니다.

## 코드 / 실제 사용 예

### 코어를 골라도 FPU와 Helium은 꺼져 있을 수 있습니다

코어 이름을 컴파일러에 알려 주면 그 코어의 기능을 모두 쓸 것 같지만, 그렇지 않습니다. 컴파일러가 어떤 기능을 쓰는지는 미리 정의된 매크로로 확인합니다.

```bash
for cpu in cortex-m4 cortex-m7 cortex-m33 cortex-m55; do
  for abi in soft hard; do
    printf '%s %s: ' $cpu $abi
    arm-none-eabi-gcc -mthumb -mcpu=$cpu -mfloat-abi=$abi -dM -E - </dev/null \
      | awk '/define __ARM_(FEATURE_DSP|FEATURE_MVE|FP) /{printf "%s=%s ", $2, $3} END{print ""}'
  done
done
```

```text
cortex-m4 soft: __ARM_FEATURE_DSP=1 
cortex-m4 hard: __ARM_FP=4 __ARM_FEATURE_DSP=1 
cortex-m7 soft: __ARM_FEATURE_DSP=1 
cortex-m7 hard: __ARM_FP=14 __ARM_FEATURE_DSP=1 
cortex-m33 soft: __ARM_FEATURE_DSP=1 
cortex-m33 hard: __ARM_FP=4 __ARM_FEATURE_DSP=1 
cortex-m55 soft: __ARM_FEATURE_DSP=1 
cortex-m55 hard: __ARM_FP=14 __ARM_FEATURE_MVE=3 __ARM_FEATURE_DSP=1 
```

`-mfloat-abi`는 부동소수점 명령을 쓸지, 함수 인자를 어느 레지스터로 넘길지 정합니다. `soft`는 부동소수점 명령 대신 라이브러리 함수를 부릅니다. `hard`는 명령을 쓰고 인자도 FPU 레지스터로 넘깁니다. 그 사이의 `softfp`는 명령은 쓰되 인자를 정수 레지스터로 넘깁니다. 이 GCC는 옵션을 주지 않으면 `soft`로 빌드합니다.

FPU의 종류를 정하는 옵션은 `-mfpu`입니다. 기본값이 `auto`라서 `-mcpu`에 적은 코어의 FPU를 따릅니다. 그래서 위 명령처럼 생략해도 됩니다. 3장의 명령에 나오는 `-mfpu=fpv4-sp-d16`은 M4의 FPU인 FPv4-SP를 직접 적은 것이고, 빼도 같은 FPU가 선택됩니다. M7의 `fpv5-d16`은 `double`까지, M33의 `fpv5-sp-d16`은 `float`만 계산하는 FPv5입니다. 직접 적는다면 칩에 든 것보다 큰 FPU를 고르지 않아야 합니다.

`__ARM_FP`는 비트마다 뜻이 있습니다. 2는 HP, 4는 SP, 8은 DP입니다. M4의 4는 `float`만, M7의 14는 셋을 모두 뜻합니다. 다만 M7의 HP는 `float`나 `double`과 서로 바꾸는 명령만 가리키며, HP끼리 계산하는 명령은 없습니다. `__ARM_FEATURE_MVE`는 Helium의 공식 이름 MVE(M-profile Vector Extension)에서 온 매크로입니다. M55에서 `soft`로 빌드하면 이 매크로가 사라집니다. **M55를 골랐는데 기본 설정으로 빌드하면 Helium을 하나도 쓰지 않습니다.**

이 출력은 컴파일러의 가정입니다. DSP가 빠진 M33이라면 `-mcpu=cortex-m33+nodsp`처럼 칩에 맞춰 옵션을 빼야 합니다.

### Helium은 켜도 저절로 쓰이지 않습니다

`hard`로 빌드하고 `-O3`를 줘도 GCC 16.2.0은 `dot_q15`를 벡터 명령으로 바꾸지 않았습니다. 같은 코드를 Clang 23.1.8로 컴파일하면 16-bit 값 여덟 개를 한 번에 처리하는 `vmlalva.s16`이 나왔습니다.

```bash
arm-none-eabi-gcc -ffreestanding -O3 -mthumb -mcpu=cortex-m55 -mfloat-abi=hard \
  -S dot.c -o dot-gcc.s
clang --target=arm-none-eabi -mcpu=cortex-m55 -mfloat-abi=hard -ffreestanding -O2 \
  -S dot.c -o dot-clang.s
grep -cE 'vmlalva' dot-gcc.s dot-clang.s
```

```text
dot-gcc.s:0
dot-clang.s:2
```

`dot-clang.s`의 2는 두 함수에 하나씩 나온 것입니다. Clang은 Homebrew의 LLVM에 든 것입니다. 컴파일러의 선택에 맡기지 않으려면 명령을 직접 고르는 함수나 이미 최적화된 라이브러리를 씁니다.

### DSP 명령을 직접 고르기

ACLE(Arm C Language Extensions)는 특정 명령에 대응하는 함수를 정해 둔 Arm의 C 확장입니다. `__smlad()`는 16-bit 곱셈 두 번과 덧셈을 명령 하나로 합니다. 합계가 32-bit이므로 앞의 `dot_q15`를 그대로 대신할 수는 없습니다. 값의 범위를 알 때만 씁니다.

```c
#include <arm_acle.h>
#include <stdint.h>
/* two 16x16 MACs in one instruction */
int32_t mac2(int16x2_t a, int16x2_t b, int32_t acc) { return __smlad(a, b, acc); }
```

이 파일을 `acle.c`로 저장해 M4와 M3로 컴파일합니다.

```text
$ arm-none-eabi-gcc -ffreestanding -O2 -mthumb -mcpu=cortex-m4 -c acle.c
$ arm-none-eabi-objdump -d acle.o | grep smlad
   0:	fb20 2001 	smlad	r0, r0, r1, r2
$ arm-none-eabi-gcc -ffreestanding -O2 -mthumb -mcpu=cortex-m3 -c acle.c
acle.c:4:14: error: unknown type name 'int16x2_t'; did you mean 'int16_t'?
```

M3에는 DSP 확장이 없어 타입부터 정의되지 않습니다. 코어를 잘못 고른 사실이 실행 중이 아니라 컴파일할 때 드러납니다.

### CMSIS-DSP에서는 매크로가 구현을 고릅니다

제품 코드에는 직접 쓴 루프보다 Arm의 CMSIS-DSP 라이브러리에 있는 `arm_fir_q15()`가 낫습니다. 이 함수는 실행 중에 코어를 알아보지 않습니다. 앞에서 본 두 매크로를 컴파일할 때 확인해, 아래 가운데 하나를 고릅니다. [CMSIS-DSP v1.16.2](https://github.com/ARM-software/CMSIS-DSP/tree/v1.16.2)의 `arm_fir_q15.c`를 `-O2 -mfloat-abi=hard`로 컴파일해 곱셈 누적 명령을 셌습니다.

| 코어와 추가 옵션 | 나온 명령 |
| --- | --- |
| M4 | `smlalbb` 2개 |
| M4, `-DARM_MATH_LOOPUNROLL` | `smlald` 6개, `smlaldx` 6개, `smlalbb` 2개 |
| M55 | `vmlalva.s16` 24개 |
| M55, `-DARM_MATH_AUTOVECTORIZE` | `smlalbb` 2개(이 GCC의 결과) |

이 파일은 C 라이브러리 헤더를 쓰므로 newlib이 함께 들어 있는 Arm GNU Toolchain 14.2.Rel1로 컴파일했습니다. CMSIS 헤더는 [CMSIS_6](https://github.com/ARM-software/CMSIS_6)에 있습니다. 두 저장소를 같은 디렉터리에 받은 뒤 실행합니다. 아래는 표의 첫 줄이고, 다른 줄은 `-mcpu`를 바꾸거나 옵션을 더합니다.

```bash
arm-none-eabi-gcc -O2 -mthumb -mcpu=cortex-m4 -mfloat-abi=hard \
  -ICMSIS-DSP/Include -ICMSIS-DSP/PrivateInclude -ICMSIS_6/CMSIS/Core/Include \
  -c CMSIS-DSP/Source/FilteringFunctions/arm_fir_q15.c -o fir.o
arm-none-eabi-objdump -d fir.o | grep -oE '(smlal|smlald|smlaldx|smlalbb|vmlalva\.s16)[[:space:]]' | sort | uniq -c
```

M4에서는 `ARM_MATH_LOOPUNROLL`을 줘야 16-bit 두 쌍을 함께 처리하는 `smlald`가 나옵니다. CMSIS-DSP의 CMake로 빌드하면 `LOOPUNROLL`이 기본으로 켜져 있습니다. 위 명령처럼 소스 파일만 프로젝트에 넣었을 때 빠지기 쉽습니다. 라이브러리로 바꿨는데 빨라지지 않았다면 이 옵션부터 봅니다.

M55에는 조심할 곳이 있습니다. v1.16.2의 Helium 구현은 탭이 32개를 넘으면 다른 루프로 넘어갑니다(243~298행). 이 루프는 출력 네 개마다 입력 여덟 개를 상태 버퍼에 쓰고, 쓰는 위치도 여덟 칸 옮깁니다. 64탭과 256샘플이라면 버퍼의 63번 칸부터 512칸을 써서 575칸이 필요한데, 문서가 요구하는 버퍼는 320칸입니다. **버퍼 뒤의 변수를 덮어씁니다.** v1.18.0에도 같은 코드가 있습니다.

그래서 아래 예제는 32탭을 넘는 필터를 Helium으로 빌드하면 컴파일을 멈춥니다. 계수가 모두 1/64이므로 최근 64개 샘플의 평균을 냅니다.

```c
#include "arm_math.h"

#define NUM_TAPS   64
#define BLOCK_SIZE 256
#if defined(ARM_MATH_MVEI) && NUM_TAPS > 32 && !defined(ARM_MATH_AUTOVECTORIZE)
#error "64-tap example requires ARM_MATH_AUTOVECTORIZE in wrapper and library"
#endif

/* 64-tap moving average: each coefficient = 1/64 in Q15, DC gain = 1. */
static const q15_t coef[NUM_TAPS] = {
    512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512,
    512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512,
    512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512,
    512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512, 512
};
static q15_t state[NUM_TAPS + BLOCK_SIZE];   /* numTaps + blockSize */
static arm_fir_instance_q15 S;

arm_status fir_init(void) {
    /* numTaps must be even and >= 4 */
    return arm_fir_init_q15(&S, NUM_TAPS, coef, state, BLOCK_SIZE);
}

void fir_run(const q15_t *x, q15_t *y) {
    arm_fir_q15(&S, x, y, BLOCK_SIZE);   /* blockSize samples per call */
}
```

`ARM_MATH_AUTOVECTORIZE`를 정의하면 손으로 쓴 Helium 구현 대신 일반 C 구현을 컴파일합니다. 문제의 루프를 피하는 대신, Helium 명령을 쓸지는 컴파일러가 정합니다. 같은 파일에서 GCC 14.2.1은 `-O2`와 `-O3` 모두 `smlalbb`만 만들었고, Clang 23.1.8은 `vmlalva.s16`을 두 개 넣었습니다. 라이브러리와 이 파일에 똑같이 정의해야 합니다. Helium이 필요해서 M55를 골랐다면 필터를 32탭 이하로 줄일 수 있는지, 고친 구현을 쓸지부터 정해야 합니다. Helium 구현은 계수 배열도 8의 배수로 채우고 남는 칸을 0으로 두라고 요구합니다.

### 고른 칩에 정말 들어 있는지 읽어 봅니다

개발 보드를 받으면 옵션을 레지스터로 확인합니다. 아래 함수는 칩 제조사의 CMSIS 헤더를 포함해 빌드합니다.

```c
struct core_options { uint32_t cpuid, mpu_regions, fpu; };

struct core_options read_core_options(void) {
    struct core_options o;
    o.cpuid = SCB->CPUID;                      /* 0x410FC241: Cortex-M4 r0p1 */
    o.mpu_regions = (MPU->TYPE & MPU_TYPE_DREGION_Msk) >> MPU_TYPE_DREGION_Pos;
    o.fpu = SCB_GetFPUType();                  /* 0: none, 1: single, 2: double */
    return o;
}
```

`CPUID`의 비트 15~4가 코어 번호입니다. M0+는 `0xC60`, M4는 `0xC24`, M7은 `0xC27`, M33은 `0xD21`, M55는 `0xD22`입니다. `mpu_regions`가 0이면 MPU가 없습니다. `SCB_GetFPUType()`은 FPU의 특징 레지스터 `MVFR0`을 읽는 CMSIS 함수입니다. 칩 헤더가 `__MPU_PRESENT`를 0으로 두면 `MPU` 이름이 없어 컴파일되지 않는데, 그 칩에 MPU가 없다는 뜻이므로 그 줄을 뺍니다. M0+의 곱셈기 종류는 이 방법으로 알 수 없습니다. 참조 매뉴얼에 없으면 `dot_q15`의 실행 시간을 타이머로 잽니다.

## 측정 / 비교

앞의 계산을 할 코드가 아직 없다면 CoreMark/MHz로 대강의 순서를 봅니다. M0+가 2.46, M4가 3.54, M7이 5.29이므로 같은 클록에서 M4는 M0+의 약 1.4배, M7은 약 2.2배입니다. 그런데 앞의 필터 루프에서는 M0+의 사이클이 M4의 1.5~2.1배였고, M0+의 곱셈기가 느린 쪽이면 4.6~6.6배까지 벌어졌습니다. CoreMark는 여러 종류의 정수 작업을 섞은 점수라서, 한 가지 연산에 몰린 코드의 차이는 보여 주지 않습니다.

보드를 받기 전에 다른 코어용 코드가 동작하는지 보려면 QEMU를 씁니다. QEMU 11.2.0의 `qemu-system-arm -M help`에서 Arm의 시험용 보드 모델을 골랐습니다.

| 코어 | QEMU 머신 |
| --- | --- |
| M0 | `microbit` |
| M3 | `mps2-an385` |
| M4 | `mps2-an386`, `netduinoplus2` |
| M7 | `mps2-an500` |
| M33 | `mps2-an505` |
| M55 | `mps3-an547` |
| M85 | `mps3-an555` |

QEMU는 명령의 결과를 흉내 낼 뿐 코어의 사이클을 재현하지 않습니다. 기능 확인에만 쓰고 클록 판단에는 쓰지 않습니다.

## 자주 보는 함정

> ⚠️ `-mfloat-abi`가 다른 객체를 섞습니다

`hard`로 빌드한 라이브러리를 기본 설정인 `soft` 코드와 링크하면 아래처럼 막힙니다. 함수 인자를 넘기는 레지스터가 서로 다르기 때문입니다. 라이브러리까지 같은 설정으로 다시 빌드합니다.

```text
arm-none-eabi-ld: error: lib.o uses VFP register arguments, x.elf does not
arm-none-eabi-ld: failed to merge target specific data of file lib.o
```

> ⚠️ M7의 캐시를 바로 켭니다

M7 TRM 4.1.3절은 캐시를 켜기 전에 무효화(invalidate)하라고 요구하고, 그러지 않으면 결과를 예측할 수 없다고 적습니다. CMSIS의 `SCB_EnableICache()`와 `SCB_EnableDCache()`는 이 순서로 처리합니다. 캐시가 있는 코어로 옮기면 [DMA 버퍼를 다루는 코드](/blog/embedded/modern-recipes/part2-06-arm-cache)도 고쳐야 합니다. 코어를 바꾸는 비용에 이 작업을 넣습니다.

> ⚠️ TrustZone이 있는 칩을 골랐으니 분리도 됐다고 생각합니다

Security Extension이 구현된 M33과 M55는 리셋 뒤 Secure 상태로 시작합니다. Non-secure로 넘기는 코드를 쓰지 않으면 애플리케이션 전체가 Secure에서 실행되고, 키와 일반 코드는 나뉘지 않습니다. 나누는 방법은 [2-09 TrustZone-M](/blog/embedded/modern-recipes/part2-09-trustzone-m)에 있습니다.

> ⚠️ MPU region 수를 코어 이름으로 짐작합니다

비교표의 숫자는 최댓값입니다. M0+ TRM은 MPU를 "Not present or 8-region"으로 적습니다. 태스크마다 스택을 보호할 계획이라면 앞의 `read_core_options()`로 실제 개수를 먼저 확인합니다.

> ⚠️ 오래된 GCC로 M55를 빌드합니다

GCC는 [10 버전](https://gcc.gnu.org/gcc-10/changes.html)에서 Armv8.1-M Mainline과 MVE 내장 함수를 처음 지원했고, [11 버전](https://gcc.gnu.org/gcc-11/changes.html)에서 MVE 자동 벡터화를 처음 넣었습니다. 회사의 고정된 툴체인이 그보다 오래됐다면 코어 선택에 툴체인 교체도 포함됩니다.

## 정리

처음의 음성 센서는 48 MHz M0+로는 필터 하나에 96%를 쓰므로 M4를 시험하기로 했습니다. 새 프로젝트에서도 같은 순서로 정합니다.

- 요구 사항 가운데 TrustZone, `double`, Helium, MPU처럼 클록으로 대신할 수 없는 것으로 후보를 지웁니다.
- 가장 바쁜 루프를 후보 코어로 컴파일하고 `__aeabi_` 호출을 먼저 없앱니다.
- M0+·M3·M4는 TRM의 사이클 표로 필요한 클록을 계산해 넘치는 후보를 지웁니다. 통과한 후보와 나머지 코어는 보드에서 잽니다.
- 데이터시트와 레지스터로 곱셈기, FPU, MPU를 확인하고 `-mcpu`와 `-mfloat-abi`를 그 구성에 맞춥니다.

다음 편은 [Cortex-A 코어 비교](/blog/embedded/modern-recipes/part2-02-cortex-a-comparison)입니다. Linux를 올릴 코어를 고를 때 무엇이 달라지는지 봅니다.

## 관련 항목

- [2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — 고른 코어에서 인터럽트가 들어오고 끝나는 과정
- [3-01: 임베디드 크로스 컴파일러 분석](/blog/embedded/modern-recipes/part3-01-cross-compiler) — `-mcpu`와 `-mfloat-abi`에 맞는 라이브러리를 고르는 방법
- [Embedded Performance Engineering 2-01: CPU 파이프라인 분석](/blog/embedded/performance-engineering/part2-01-pipeline) — M4와 M7이 같은 코드를 다르게 실행하는 이유
- [1-12: LVDS 차동 신호 분석](/blog/embedded/modern-recipes/part1-12-lvds-differential) — 이전 편
