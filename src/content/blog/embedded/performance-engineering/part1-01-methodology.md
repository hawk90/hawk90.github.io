---
title: "임베디드 성능 분석 방법론 — Measure → Analyze → Optimize 사이클"
slug: "embedded/performance-engineering/part1-01-methodology"
date: 2026-04-23T09:01:00
description: "느린 센서 로거 하나를 재고, 원인을 좁히고, 고쳐서 62.8 µs를 16.5 µs로 줄입니다. 고치기 전에 이득을 계산하는 법과 멈출 때를 정하는 법을 함께 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 1
tags: [performance, methodology, use-method, red-method]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **어디가 느린지 구간별로 재고, 그 구간이 공짜가 되면 얼마나 빨라지는지 계산한 다음에 고칩니다.** 아래 예에서 의심했던 필터는 전체의 1.9%였습니다. 공짜로 만들어도 이득이 2%를 넘지 못한다는 것을 고치기 전에 알 수 있었습니다.

## 어떤 문제를 푸는가

3축 가속도 센서의 값을 저장하는 로거가 있습니다. 센서는 1 kHz로 값을 내고, 로거는 잠들어 있다가 256개가 모일 때마다 깨어나 세 가지 일을 하고 다시 잠듭니다.

1. `filter`: `float` 저역 통과 필터로 잡음을 줄입니다.
2. `format`: `sprintf`로 `123,-45,980` 같은 CSV 줄을 만듭니다.
3. `crc`: 저장할 글자 전체의 CRC-32를 구합니다. CRC(Cyclic Redundancy Check)는 데이터가 깨졌는지 나중에 확인하는 검사값입니다.

배터리로 도는 장치라 깨어 있는 시간이 곧 전력입니다. "한 번 깨어나서 일하는 시간을 절반으로 줄여 달라"는 요청이 왔습니다. 어디부터 고칠까요? 코드를 보면 실수 곱셈이 잔뜩 있는 필터가 눈에 띕니다. 필터를 정수 연산으로 바꾸고 싶어집니다.

그 전에 재 봅니다. 이 글은 이 로거를 **측정(measure) → 분석(analyze) → 최적화(optimize)** 순서로 한 바퀴 돌립니다. 시간은 Mac(Apple M2 Pro, `clang -O2`)에서 쟀으므로 보드에서 걸릴 시간은 아닙니다. 옮길 수 있는 것은 순서이고, 보드에서 달라지는 점은 [뒤에서](#보드에서-할-때-달라지는-것) 따로 봅니다.

## 측정: 구간마다 시계를 읽습니다

일의 경계마다 시각을 읽고 차이를 저장합니다. 볼 곳은 출력하는 코드가 측정 구간 안에 없다는 점입니다. 값은 배열에 모으고 다 끝난 뒤에 출력합니다. 전체 코드는 [글 끝](#전체-코드)에 있습니다.

```c
uint32_t t0 = now_ns();
filter(s);
uint32_t t1 = now_ns();
size_t n = format(line, s);
uint32_t t2 = now_ns();
uint32_t c = crc32(line, n);
uint32_t t3 = now_ns();
took[0][b] = t1 - t0; took[1][b] = t2 - t1; took[2][b] = t3 - t2; took[3][b] = t3 - t0;
```

묶음 4,000개를 처리한 결과입니다. 중앙값(median)은 작은 값부터 세웠을 때 가운데 값이고, p99는 그렇게 세웠을 때 99% 자리에 있는 값입니다. 100번 가운데 한 번은 이보다 큽니다.

```text
$ clang -O2 logger.c -o logger && ./logger
filter  median   1.21 us    1.9%   p99     2.04 us
format  median  28.58 us   45.5%   p99  7080.83 us
crc     median  32.96 us   52.5%   p99  7192.71 us
total   median  62.79 us  100.0%   p99 11227.29 us
4204 bytes per block, check b17e8a7f
```

필터는 1.9%입니다. 시간은 글자를 만들고 CRC를 구하는 데 거의 다 들어갔습니다.

### 일하는 시간인지 기다리는 시간인지 가릅니다

p99가 이상합니다. 중앙값이 63 µs인데 100번에 한 번은 11 ms가 넘습니다. 코드가 가끔 180배 느려지는 걸까요? 같은 프로그램을 시계만 바꿔서 다시 잽니다. `CLOCK_THREAD_CPUTIME_ID`는 이 스레드가 CPU를 쓴 시간만 셉니다.

| 시계 | 중앙값 | p99 |
|---|---:|---:|
| 경과 시간(`CLOCK_MONOTONIC_RAW`) | 62.79 µs | 11,227 µs |
| CPU 시간(`CLOCK_THREAD_CPUTIME_ID`) | 62.88 µs | 111 µs |

중앙값은 같고 꼬리는 11 ms에서 0.1 ms로 줄었습니다. 11 ms의 대부분은 계산한 시간이 아니라 **CPU를 얻으려고 기다린 시간**입니다. 이때 Mac에서는 다른 프로그램이 많이 돌고 있어서, 논리 코어는 12개인데 1분 load average(실행 중이거나 차례를 기다리는 작업 수의 평균)가 176이었습니다.

둘은 고치는 곳이 다릅니다. 계산이 오래 걸리면 코드를 고치고, 기다림이 길면 우선순위나 함께 도는 일을 고칩니다. 요청은 묶음마다 하는 일을 줄이는 것이므로 여기서는 중앙값을 봅니다. "가끔 늦는다"는 신고였다면 반대로 꼬리를 쫓아야 합니다. 그 방법은 [1-05](/blog/embedded/performance-engineering/part1-05-realtime)에 있습니다.

## 분석: 고치기 전에 이득을 계산합니다

목표는 절반, 곧 62.8 ÷ 2 = 31.4 µs입니다. 구간 하나가 공짜가 된다고 가정하고 남는 시간을 계산합니다.

| 공짜로 만들 구간 | 남는 시간(계산) | 빨라지는 배수 | 목표 31.4 µs |
|---|---:|---:|---|
| `filter` | 61.6 µs | 1.02배 | 못 미침 |
| `format` | 34.2 µs | 1.84배 | 못 미침 |
| `crc` | 29.8 µs | 2.1배 | 0에 가깝게 줄여야 겨우 닿음 |

표에서 두 가지가 나옵니다. 필터는 아무리 잘 고쳐도 소용이 없습니다. 그리고 **어느 하나만 고쳐서는 목표에 닿기 어려우니** `crc`와 `format`을 둘 다 고칠 생각을 해야 합니다. 이 계산을 식으로 쓴 것이 [1-07](/blog/embedded/performance-engineering/part1-07-modeling)의 Amdahl 법칙입니다.

필터가 범인이 아니라는 것은 빼 보면 확인됩니다. `filter`의 내용을 지우고 다시 재니 전체가 67.4 µs로 오히려 늘었습니다. 필터가 신호를 작게 만들어 숫자의 자릿수를 줄이고 있었기 때문입니다. 필터를 빼자 묶음 하나의 글자가 4,204바이트에서 4,731바이트로 늘었고, 글자를 다루는 두 구간이 함께 느려졌습니다. 구간은 서로 이어져 있으므로 **한 곳을 바꾼 뒤에는 그 구간만이 아니라 전체를 다시 잽니다.**

### 가장 큰 구간이 왜 느린지 가설을 세웁니다

`crc`의 안쪽 루프는 이렇습니다.

```c
while (n--) {
    c ^= (uint8_t)*p++;
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & -(c & 1));
}
```

글자 하나마다 같은 계산을 여덟 번 합니다. 한 번의 결과가 다음 계산의 입력이라, CPU가 여러 번을 겹쳐서 실행하지도 못합니다. 그래서 가설은 "바이트마다 도는 여덟 번이 시간을 다 쓴다"입니다. 맞다면 여덟 번을 한 번으로 줄였을 때 `crc`가 크게 줄고, 나머지 두 구간은 그대로여야 합니다. 이렇게 **틀렸을 때 틀렸다고 알 수 있는 예측**까지 적어 두고 코드를 고칩니다.

## 최적화: 하나를 고치고 다시 잽니다

CRC는 한 바이트를 여덟 번 계산한 결과를 미리 표로 만들어 둘 수 있습니다. 바이트마다 표를 한 번 찾으면 됩니다.

```c
while (n--) c = (c >> 8) ^ table[(c ^ (uint8_t)*p++) & 0xFF];
```

```text
$ clang -O2 -DTABLE_CRC logger.c -o logger && ./logger
filter  median   1.21 us    3.0%   p99     2.08 us
format  median  28.67 us   70.9%   p99  7441.00 us
crc     median  10.54 us   26.1%   p99  1533.04 us
total   median  40.42 us  100.0%   p99  9135.88 us
4204 bytes per block, check b17e8a7f
```

결과를 예측과 하나씩 맞춰 봅니다.

- **출력이 같습니다.** `check`는 모든 묶음의 CRC를 섞은 값이고 고치기 전과 같은 `b17e8a7f`입니다. 빨라졌는데 답이 틀리면 최적화가 아닙니다.
- **`crc`만 줄었습니다.** `crc`에서 22.4 µs가 빠졌고 전체도 22.4 µs 줄었습니다. 다른 구간은 그대로이므로 가설이 맞았습니다.
- **8배가 아니라 3.1배입니다.** 횟수는 8분의 1이 됐지만 한 번의 값이 약 1.0 ns에서 2.5 ns로 올랐습니다. 표에서 읽은 값이 나와야 다음 바이트가 표의 어느 자리를 볼지 정해집니다. 그래서 읽기가 끝날 때까지 다음 바이트가 기다립니다. 횟수만 세어 이득을 약속하면 이렇게 빗나갑니다.

40.4 µs는 아직 목표에 못 미칩니다. 그리고 이제 1등은 71%를 쓰는 `format`입니다. **고칠 때마다 순위가 바뀌므로 다음 대상은 다시 잰 표에서 고릅니다.** `sprintf`는 실행할 때마다 `"%d,%d,%d\n"`을 한 글자씩 해석합니다. 이 로거는 정수만 쓰므로 그 해석이 필요 없습니다. 숫자를 10으로 나누며 글자로 바꾸는 짧은 함수로 교체했습니다. `digits`에는 끝자리부터 쌓이므로 마지막에 거꾸로 꺼냅니다.

```c
static char *put_int(char *p, int v) {
    char digits[6];
    int n = 0;
    if (v < 0) { *p++ = '-'; v = -v; }
    do digits[n++] = (char)('0' + v % 10); while (v /= 10);
    while (n) *p++ = digits[--n];
    return p;
}
```

CRC 표와 함께 켜서 다시 쟀습니다.

```bash
clang -O2 -DTABLE_CRC -DFAST_FORMAT logger.c -o logger && ./logger
```

![로거의 구간별 시간 막대. 처음에는 format 28.6, crc 33.0으로 합계 62.8 µs. CRC를 표로 바꾸면 crc가 10.5로 줄어 40.4 µs. sprintf도 바꾸면 format이 4.8로 줄어 16.5 µs가 되어 목표 31.4 µs 아래로 내려감. filter는 1.2 µs로 줄곧 그대로](/images/blog/perf-eng/diagrams/part1-01-logger-stages.svg)

16.5 µs로 목표 안에 들었고 `check`도 같습니다. 처음의 3.8배입니다. 같은 비교를 다섯 번 되풀이해도 처음 코드의 중앙값은 62.5~63.3 µs, 마지막 코드는 16.5~16.7 µs였습니다.

### 여기서 멈춥니다

`crc`가 다시 63%로 1등이 됐습니다. 더 빠른 방법도 있습니다. 표를 여러 개 두고 4바이트씩 처리하거나 마이크로컨트롤러(MCU)의 CRC 장치를 쓰면 됩니다. 그래도 목표를 넘겼으니 멈춥니다. 최적화에는 값이 붙습니다. CRC 표는 메모리 1 KB를 쓰고, 직접 만든 변환 함수는 앞으로 시험하고 고쳐야 할 코드입니다. **목표를 숫자로 정해 두지 않으면 언제 멈출지도 정할 수 없습니다.**

Donald Knuth의 유명한 문장도 같은 이야기입니다. "premature optimization is the root of all evil" 앞에는 "작은 효율은 97%쯤의 경우에 잊어야 한다"가 있고, 바로 뒤에는 "그러나 결정적인 3%의 기회를 놓쳐서는 안 된다"가 있습니다. 그 3%는 측정으로 찾으라고 이어집니다. 측정 도구를 써 본 프로그래머는 직관으로 한 짐작이 틀린다는 것을 한결같이 경험했다는 것이 그 이유입니다(1974년 논문, 268쪽).

## 어디부터 잴지 모를 때

로거는 할 일이 세 가지뿐이라 바로 구간을 나눴습니다. 태스크가 여럿이고 버스와 DMA까지 얽힌 시스템이라면 무엇부터 잴지가 문제입니다. 이때 점검표로 쓰기 좋은 방법이 두 가지 있습니다.

### USE: 자원을 하나씩 훑습니다

Brendan Gregg의 [USE 방법](https://www.brendangregg.com/usemethod.html)은 자원마다 세 가지를 봅니다. 사용률(**U**tilization)은 자원이 일하느라 바빴던 시간의 비율이고, 포화(**S**aturation)는 처리하지 못해 밀린 일의 양입니다. 오류(**E**rrors)는 오류가 난 횟수입니다. MCU에 맞게 옮기면 다음과 같습니다. ISR(Interrupt Service Routine)은 인터럽트 처리 함수입니다.

| 자원 | 사용률 | 포화 | 오류 |
|---|---|---|---|
| CPU | idle 태스크가 아닌 시간의 비율 | 실행을 기다리는 태스크 수 | 태스크를 못 돌려서 난 watchdog 리셋 |
| 메모리(힙, 풀) | 쓰고 있는 비율 | 할당을 기다리는 태스크 수 | 할당 실패 횟수 |
| 버스 | 데이터가 오간 주기의 비율 | 응답을 기다리는 전송 수 | bus fault |
| DMA 채널 | 전송 중인 시간의 비율 | 차례를 기다리는 전송 요청 수 | 전송 오류 플래그 |
| ISR | ISR이 쓴 CPU 시간의 비율 | 처리를 기다리는(pending) 인터럽트 수 | 처리하지 못하고 놓친 횟수 |
| UART 수신 | 선로가 바쁜 시간의 비율 | 수신 버퍼에 쌓인 바이트 | 읽기 전에 덮어쓴(overrun) 횟수 |
| mutex | 누군가 쥐고 있던 시간의 비율 | 기다리는 태스크 수 | 획득 시간 초과 횟수 |

CPU·메모리·버스의 사용률과 mutex의 사용률·포화는 Gregg의 목록에 있는 정의를 따랐습니다. DMA, ISR, UART 줄과 watchdog 리셋, 획득 시간 초과는 같은 틀을 MCU에 맞춰 이 글에서 채운 예입니다. 칩에 따라서는 버스 사용률처럼 직접 셀 방법이 없는 칸도 있습니다. 그런 칸은 비워 두고, 재지 못한다는 사실을 적어 둡니다.

사용률만 보면 안 됩니다. Gregg는 5분 평균 CPU 사용률이 80%를 넘지 않는데도 몇 초씩 100%가 되어 일이 밀리던 사례를 듭니다. 앞에서 본 로거의 11 ms도 사용률이 아니라 포화에서 나온 숫자입니다.

캐시는 표에 넣지 않았습니다. 많이 쓸수록 성능이 좋아지는 자원이라 이 방법에 맞지 않고, Gregg도 USE로 시스템 전체의 병목이 없다는 것을 확인한 다음에 따로 보라고 권합니다.

같은 페이지는 임베디드 예도 듭니다. 아폴로 달 착륙선의 컴퓨터입니다. 작업 상태를 담는 자리가 일곱 개인데, 이 자리가 차 가는 것이 포화이고 다 떨어지면 1202 경보라는 오류가 됩니다. 밀린 양을 먼저 보고 있으면 오류가 나기 전에 알 수 있습니다.

### RED: 요청을 하나씩 따라갑니다

[RED 방법](https://grafana.com/blog/the-red-method-how-to-instrument-your-services/)은 Tom Wilkie가 서버의 서비스를 감시하려고 만들었습니다. 자원 대신 요청을 보고, 초당 요청 수(**R**ate), 실패한 수(**E**rrors), 걸린 시간(**D**uration)을 기록합니다. 임베디드에서는 태스크나 ISR의 실행 한 번을 요청으로 보면 됩니다. 로거라면 초당 묶음 수, 버린 묶음 수, 묶음 하나의 처리 시간입니다.

느린 일이 무엇인지 알면 RED로 그 일을 따라가고, 시스템 전체가 느린데 이유를 모르면 USE로 자원을 훑습니다. 둘 다 원인을 알려 주지는 않습니다. 다음에 구간을 나눠 잴 곳을 골라 줍니다.

## 보드에서 할 때 달라지는 것

### 시계를 바꿉니다

Cortex-M3·M4·M7에서는 `now_ns()` 자리에 디버그 블록 DWT(Data Watchpoint and Trace)의 cycle 카운터를 씁니다. 카운터가 없는 칩도 있으므로 먼저 확인합니다.

```c
#include "core_cm4.h"                 /* normally included by the MCU header */

int cycles_init(void) {
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    if (DWT->CTRL & DWT_CTRL_NOCYCCNT_Msk) return -1;   /* no cycle counter */
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    return 0;
}
static inline uint32_t now_cycles(void) { return DWT->CYCCNT; }
```

Cortex-M7 가운데 일부는 DWT 레지스터가 잠겨 있어 이대로 하면 카운터가 0에 머뭅니다. 잠금이 있는지는 `DWT->LSR`에서 읽고, 잠겨 있으면 `CTRL`을 읽기 전에 `DWT->LAR = 0xC5ACCE55;`로 풉니다. Zephyr v4.0의 `dwt_access()`가 M7에서 이 순서로 합니다.

부호 없는 뺄셈이라 카운터가 한 번 넘쳐도 차이는 맞습니다. 다만 구간 도중에 인터럽트가 들어오면 ISR의 시간까지 셉니다. 다른 시계와 측정 비용을 빼는 방법은 [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에 있습니다.

### 순위도 다시 재야 합니다

Mac에서 필터가 1.9%였다고 보드에서도 그렇지는 않습니다. 같은 `filter`를 `arm-none-eabi-gcc` 16.2로 컴파일하면, 실수 연산 장치 FPU(Floating-Point Unit)를 켠 Cortex-M4에서는 실수 연산이 `vmul.f32` 같은 명령이 됩니다. FPU가 없는 Cortex-M3에서는 곱셈마다 `__aeabi_fmul`, 덧셈마다 `__aeabi_fadd`라는 함수를 부릅니다. 그런 칩에서는 처음의 의심이 맞을 수도 있습니다.

반대로 CRC의 가설은 보드 없이도 어느 정도 확인됩니다. Cortex-M4용 `-O2` 코드에서 바이트 하나에 실행하는 명령을 세면 원래 루프는 45개, 표를 쓴 루프는 8개입니다. 묶음 하나가 4,204바이트이므로 약 19만 개가 3만 4천 개로 줄어드는 셈입니다. 일의 양이 줄어드는 것은 확실하고, 시간이 얼마나 줄어드는지는 표를 둔 메모리의 속도까지 넣어 보드에서 재야 압니다.

### 입력도 실제 것을 씁니다

여기서 쓴 입력은 16비트 전체에 퍼진 난수입니다. `main()`에서 만드는 값을 `(int16_t)((int16_t)(seed >> 16) / 64)`로 바꿔 크기를 64분의 1로 줄이자 글자 수가 줄어 `format`이 52.9%, `crc`가 44.6%로 순위가 뒤집혔습니다. 둘 다 고칠 대상이라는 결론은 같지만, 하나만 고를 상황이었다면 틀린 쪽을 골랐을 것입니다. 그래서 실제 센서에서 받은 기록을 입력으로 씁니다.

### Linux라면 카운터가 있는지부터 봅니다

Linux가 도는 보드에서는 코드를 고치지 않고 `perf`로 시작할 수 있습니다. "캐시 미스 때문에 느리다"는 가설이라면 미스를 세는 이벤트를 켭니다.

```bash
perf stat -e cycles,instructions,l1d_cache,l1d_cache_refill -- ./app
```

`l1d_cache_refill`은 L1 데이터 캐시에 없어서 채워 온 횟수입니다. 횟수가 많다는 것만으로는 원인이라고 할 수 없습니다. 입력을 키우며 재서 이 횟수와 cycle이 함께 늘면 가설을 남기고, 횟수는 그대로인데 cycle만 늘면 버립니다.

이벤트 이름은 코어가 지원한다고 알린 것만 보입니다(Linux 6.12 `drivers/perf/arm_pmuv3.c`의 `armv8pmu_event_attr_is_visible`). 가상 머신에서는 비어 있을 수 있습니다. [이 시리즈의 Debian 가상 머신](/blog/embedded/performance-engineering/00-preface)이 그렇습니다. 부팅 로그에 `1 (0,80000000) counters available`가 찍히고, 위 명령은 `Bad event name`으로 거부되며, `cycles`와 `instructions`만 주면 `<not supported>`가 나옵니다. 카운터를 제대로 쓰는 방법은 [2-10](/blog/embedded/performance-engineering/part2-10-pmu)에서 다룹니다.

## 결과를 믿기 전에

**한 번 잰 최댓값은 믿지 않습니다.** 같은 M2 Pro에서 16 KB 배열을 더하는 함수를 10만 번씩 다섯 차례 잰 적이 있습니다. 평균은 매번 157~160 ns로 거의 같았는데 최댓값은 2.3 µs에서 15.6 µs까지 흔들렸습니다. 한 차례만 봤다면 둘 중 아무 값이나 보고했을 것입니다. 표본을 얼마나 모을지는 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)에서 정합니다.

**잰 최댓값은 상한이 아닙니다.** 시험한 입력과 환경에서 나온 가장 큰 값일 뿐이고, WCET(Worst-Case Execution Time, 최악 실행 시간)를 보장하지 않습니다.

**시계의 눈금보다 짧은 구간은 재지 않습니다.** 이 Mac의 시계는 24 MHz라서 값이 약 41.7 ns 단위로 끊깁니다. 1.21 µs인 필터는 눈금 29개라 괜찮지만, 필터의 곱셈 하나를 이렇게 잴 수는 없습니다. 짧은 일은 여러 번 묶어서 잽니다.

**측정 코드도 시간을 씁니다.** 측정 구간 안에 UART로 나가는 `printf`를 넣으면 그 비용이 재려던 일보다 클 수 있습니다. 로거처럼 메모리에 모았다가 나중에 출력합니다.

**출시한 뒤에도 잽니다.** 개발자가 고른 입력이 현장의 입력과 같다는 보장은 없습니다. 태스크별 최댓값과 히스토그램 정도는 제품에 남겨 두면 현장의 입력으로 다시 판단할 수 있습니다.

## 다음에 할 일 고르기

구간별로 재고 나면 결과는 대개 다음 가운데 하나입니다.

| 재 보니 | 뜻 | 다음에 할 일 |
|---|---|---|
| 한두 구간이 시간을 거의 다 쓴다 | 고칠 곳이 정해짐 | 공짜가 됐을 때의 이득을 계산하고, 목표에 닿으면 고침 |
| 모든 구간이 고르게 쓴다 | 한 곳만 고쳐서는 부족함 | 처리할 양이나 횟수를 줄일 방법을 찾음 |
| CPU 시간은 짧은데 경과 시간이 길다 | 기다리고 있음 | USE로 무엇을 기다리는지 찾음 |
| 평소에는 괜찮고 가끔만 길다 | 꼬리 문제 | 늦은 순간에 함께 돈 태스크와 인터럽트를 기록 |
| 고쳤는데 그 구간이 안 줄었다 | 가설이 틀림 | 되돌리고 다른 가설을 세움 |
| 그 구간은 줄었는데 전체가 그대로다 | 다른 구간이 늘었거나, 동시에 도는 더 느린 일이 있음 | 전체를 다시 나눠 잼 |

구간을 직접 나누기 어려운 큰 프로그램은 프로파일러에 맡깁니다. Linux에서는 `perf`, RTOS에서는 SystemView나 Tracealyzer, 아무것도 없으면 GPIO와 로직 분석기를 씁니다. 고르는 기준은 [1-08](/blog/embedded/performance-engineering/part1-08-profiling-overview)에 있습니다.

## 전체 코드

<details>
<summary>logger.c</summary>

`-DTABLE_CRC`, `-DFAST_FORMAT`, `-DNO_FILTER`로 구간을 하나씩 바꾸고, `-DCLOCK=CLOCK_THREAD_CPUTIME_ID`로 시계를 바꿉니다. 마지막 결과는 `-DTABLE_CRC -DFAST_FORMAT`입니다.

```c title="logger.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#ifndef CLOCK
#define CLOCK CLOCK_MONOTONIC_RAW              /* wall-clock time */
#endif
enum { SAMPLES = 256, AXES = 3, BLOCKS = 4000, STAGES = 3 };
static const char *const stage_name[STAGES] = { "filter", "format", "crc" };

static uint32_t now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK, &t);
    return (uint32_t)(t.tv_sec * 1000000000ull + t.tv_nsec);   /* differences only */
}

/* Low-pass biquad, one per axis (fs = 1 kHz, fc = 50 Hz). */
static float z1[AXES], z2[AXES];
static void filter(int16_t s[SAMPLES][AXES]) {
#ifndef NO_FILTER
    for (int i = 0; i < SAMPLES; i++)
        for (int a = 0; a < AXES; a++) {
            float x = s[i][a], y = 0.0200834f * x + z1[a];
            z1[a] = 0.0401667f * x + 1.5610181f * y + z2[a];
            z2[a] = 0.0200834f * x - 0.6413515f * y;
            s[i][a] = (int16_t)y;
        }
#endif
}

#ifdef FAST_FORMAT
static char *put_int(char *p, int v) {
    char digits[6];
    int n = 0;
    if (v < 0) { *p++ = '-'; v = -v; }
    do digits[n++] = (char)('0' + v % 10); while (v /= 10);
    while (n) *p++ = digits[--n];
    return p;
}
static size_t format(char *out, int16_t s[SAMPLES][AXES]) {
    char *p = out;
    for (int i = 0; i < SAMPLES; i++)
        for (int a = 0; a < AXES; a++) {
            p = put_int(p, s[i][a]);
            *p++ = a < AXES - 1 ? ',' : '\n';
        }
    return (size_t)(p - out);
}
#else
static size_t format(char *out, int16_t s[SAMPLES][AXES]) {
    char *p = out;
    for (int i = 0; i < SAMPLES; i++)
        p += sprintf(p, "%d,%d,%d\n", s[i][0], s[i][1], s[i][2]);
    return (size_t)(p - out);
}
#endif

static uint32_t crc32(const char *p, size_t n) {
    uint32_t c = ~0u;
#ifdef TABLE_CRC
    static uint32_t table[256];
    if (!table[1])
        for (uint32_t i = 0; i < 256; i++) {
            uint32_t r = i;
            for (int k = 0; k < 8; k++) r = (r >> 1) ^ (0xEDB88320u & -(r & 1));
            table[i] = r;
        }
    while (n--) c = (c >> 8) ^ table[(c ^ (uint8_t)*p++) & 0xFF];
#else
    while (n--) {
        c ^= (uint8_t)*p++;
        for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & -(c & 1));
    }
#endif
    return ~c;
}

static int by_value(const void *a, const void *b) {
    uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
    return (x > y) - (x < y);
}

int main(void) {
    static int16_t s[SAMPLES][AXES];
    static char line[SAMPLES * AXES * 7 + 1];
    static uint32_t took[STAGES + 1][BLOCKS];
    uint32_t seed = 1, check = 0;
    size_t bytes = 0;

    for (int b = 0; b < BLOCKS; b++) {
        for (int i = 0; i < SAMPLES; i++)
            for (int a = 0; a < AXES; a++) {
                seed = seed * 1664525u + 1013904223u;
                s[i][a] = (int16_t)(seed >> 16);
            }
        uint32_t t0 = now_ns();
        filter(s);
        uint32_t t1 = now_ns();
        size_t n = format(line, s);
        uint32_t t2 = now_ns();
        uint32_t c = crc32(line, n);
        uint32_t t3 = now_ns();
        took[0][b] = t1 - t0; took[1][b] = t2 - t1; took[2][b] = t3 - t2; took[3][b] = t3 - t0;
        check ^= c * (uint32_t)(b + 1);
        bytes += n;
    }
    for (int k = 0; k <= STAGES; k++) qsort(took[k], BLOCKS, sizeof(uint32_t), by_value);
    double total = took[STAGES][BLOCKS / 2];
    for (int k = 0; k <= STAGES; k++)
        printf("%-6s  median %6.2f us  %5.1f%%   p99 %8.2f us\n", k < STAGES ? stage_name[k] : "total",
               took[k][BLOCKS / 2] / 1e3, 100.0 * took[k][BLOCKS / 2] / total, took[k][BLOCKS * 99 / 100] / 1e3);
    printf("%zu bytes per block, check %08x\n", bytes / BLOCKS, check);
}
```

</details>

## 정리

- 눈에 띄는 코드와 시간을 쓰는 코드는 달랐습니다. 실수 연산이 많던 필터는 1.9%였습니다.
- 고치기 전에 그 구간이 공짜가 되면 얼마나 빨라지는지 계산합니다. 이것만으로 필터를 고치는 일을 덜었습니다.
- 가설에는 예측을 붙이고, 하나만 고친 뒤 출력이 같은지와 전체 시간을 함께 확인합니다.
- 고치면 순위가 바뀝니다. 다시 재서 다음 대상을 고르고, 정해 둔 목표에 닿으면 멈춥니다.
- 순위는 칩과 입력에 따라 달라집니다. 가져갈 것은 이 글의 숫자가 아니라 순서입니다.

다음 글에서는 여기서 쓴 "시간"을 더 정확히 나눕니다. 지연 시간, 처리량, 사용률이 서로 어떻게 묶여 있는지 다룹니다.

## 관련 항목

- [시리즈 소개](/blog/embedded/performance-engineering/00-preface): 증상으로 글을 고르는 표와 측정 환경
- [1-02: 성능 지표 정의](/blog/embedded/performance-engineering/part1-02-metrics): 사용률이 오르면 대기가 왜 급히 늘어나는지
- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling): 고치기 전에 이득을 계산하는 식
- [6-02: 행렬 곱 사례](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing): 가설 여러 개를 차례로 버리는 더 긴 예

## 참고 자료

- [Brendan Gregg, The USE Method](https://www.brendangregg.com/usemethod.html), [*Systems Performance*](https://www.brendangregg.com/sysperfbook.html)
- [Grafana, The RED Method: How to instrument your services](https://grafana.com/blog/the-red-method-how-to-instrument-your-services/)
- Donald E. Knuth, "Structured Programming with go to Statements," *Computing Surveys* 6(4), 1974, pp.261-301
- ARMv7-M Architecture Reference Manual(DDI 0403E) C1.6.5 DEMCR, C1.8.3 CYCCNT
- Cortex-M7 TRM(DDI 0489) 표 11-1 `DWT_LAR`·`DWT_LSR`, Zephyr v4.0.0 [`arch/arm/include/cortex_m/dwt.h`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.0.0/arch/arm/include/cortex_m/dwt.h)
- Linux v6.12 [`drivers/perf/arm_pmuv3.c`](https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/drivers/perf/arm_pmuv3.c?h=v6.12.116)
