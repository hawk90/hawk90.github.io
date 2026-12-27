---
title: "Pipeline Stall 분석 — Data·Structural·Control Hazard·Forwarding"
slug: "embedded/performance-engineering/part2-02-pipeline-stall"
date: 2026-04-24T09:01:00
description: "센서가 조용할수록 히스토그램이 네 배 느려지는 이유를 찾습니다. 입력과 코드를 하나씩 바꿔 data·structural·control hazard를 가려내고, Cortex-A53에서는 어떤 카운터를 볼지 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 10
tags: [cpu, pipeline, hazard, stall, forwarding]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **멈춘 이유는 입력과 코드를 하나씩 바꿔 보면 드러납니다.** 앞 결과를 기다리는지, 연산기를 기다리는지, 분기를 잘못 짚었는지에 따라 느려지는 입력이 다릅니다.

## 센서가 조용하면 왜 더 느릴까

ADC(Analog-to-Digital Converter)로 읽은 12-bit 값의 분포를 보려고 히스토그램을 만듭니다. 값 16개를 한 칸으로 묶어 256칸이고, 표본마다 해당하는 칸에 1을 더합니다.

```c
for (int i = 0; i < N; i++) hist[x[i] >> 4]++;
```

M2 Pro에서 표본 32,768개를 두 가지로 넣었습니다. 하나는 값이 움직이지 않는 조용한 센서이고, 다른 하나는 값이 무작위로 흩어지는 시끄러운 센서입니다.

| 입력 | 표본당 명령 수 | 표본당 cycle |
|---|---:|---:|
| 조용함 (모두 2048) | 9.0 | **6.77** |
| 시끄러움 (0~4095 무작위) | 9.0 | **1.51** |

코드도 명령 수도 같습니다. 배열은 64 KB, 히스토그램은 1 KB라 둘 다 L1 캐시(128 KB)에 들어갑니다. 루프 안에 값에 따라 갈라지는 분기도 없습니다. 그런데 하는 일이 더 단순해 보이는 조용한 쪽이 네 배 넘게 느립니다.

명령이 앞으로 가지 못하고 기다리는 것이 **stall**입니다. [2-01](/blog/embedded/performance-engineering/part2-01-pipeline)에서 본 것처럼 그 이유를 hazard라고 부르고, 세 가지로 나눕니다.

| hazard | 기다리는 것 |
|---|---|
| data | 앞 명령의 결과 |
| structural | 다른 명령이 쓰고 있는 연산기나 버스 |
| control | 분기가 어디로 갈지 |

이 글은 히스토그램 하나로 세 가지를 모두 만들어 보고, 내 루프가 어느 쪽인지 가려내는 순서를 정합니다.

## data hazard: 메모리를 거쳐 이어진 사슬

루프 한 바퀴를 역어셈블하면 히스토그램을 고치는 부분은 세 명령입니다.

```asm
ldr  w12, [x10, x11]    // read the bin
add  w12, w12, #1
str  w12, [x10, x11]    // write it back
```

앞 명령이 쓴 값을 뒤 명령이 읽으면 뒤 명령은 기다려야 합니다. 이것을 **RAW**(Read After Write)라고 합니다. 위에서는 `add`가 `ldr`을, `str`이 `add`를 기다립니다. 이 의존은 어느 입력에나 있습니다.

조용한 입력에는 하나가 더 있습니다. 다음 바퀴의 `ldr`이 방금 `str`이 쓴 **같은 칸**을 읽습니다. 값이 레지스터가 아니라 메모리를 거쳐 전해질 뿐, 이것도 RAW입니다. 그래서 모든 표본이 한 줄로 이어집니다.

![같은 칸에 더하면 앞 표본의 str이 끝나야 다음 ldr이 값을 받아 세 표본이 한 줄로 이어진다. 칸이 다르면 기다릴 값이 없어 세 표본이 겹쳐 실행된다](/images/blog/perf-eng/diagrams/part2-02-bin-chain.svg)

그림의 가로 길이는 순서만 나타내며 실제 cycle과 비례하지 않습니다.

### 설명이 맞는지 예측으로 확인하기

사슬 때문이라면 예측할 수 있는 것이 있습니다. 같은 칸이 d번째마다 돌아오게 하면 서로 독립인 사슬이 d개가 되므로, 시간은 d에 반비례해서 줄어야 합니다.

| 같은 칸이 돌아오는 간격 d | 측정 (cycle) | 10 ÷ d |
|---:|---:|---:|
| 1 | 6.81 | 10.0 |
| 2 | 5.08 | 5.0 |
| 3 | 3.39 | 3.3 |
| 4 | 2.44 | 2.5 |
| 5 | 1.95 | 2.0 |
| 6 | 1.58 | 1.7 |
| 8 | 1.42 | 1.3 |

d가 2에서 6일 때는 사슬 한 단계를 10 cycle로 놓은 계산과 잘 맞습니다. 그 뒤로는 약 1.4 cycle에서 멈춥니다. 사슬이 짧아져 이제는 명령 9개를 처리하는 시간이 한계로 보입니다.

d가 1일 때만 한 단계가 10이 아니라 6.8 cycle입니다. 이 짧은 값은 같은 칸이 **루프의 바로 다음 바퀴에** 돌아올 때 나옵니다. 표는 하나로 두고 한 바퀴에 표본 네 개를 처리하도록 펼친 `unroll4`로 확인했습니다.

```c
for (int i = 0; i < N; i += 4) {
    hist[x[i] >> 4]++;     hist[x[i + 1] >> 4]++;
    hist[x[i + 2] >> 4]++; hist[x[i + 3] >> 4]++;
}
```

d가 4인 입력을 넣으면 `shift`에서는 같은 칸이 네 바퀴 뒤에, `unroll4`에서는 바로 다음 바퀴에 돌아옵니다. `shift`는 2.47 cycle, `unroll4`는 1.70 cycle이었습니다. 한 바퀴 6.8 cycle을 표본 넷으로 나눈 값과 같습니다. 코어가 왜 이 경우를 빨리 넘기는지는 공개된 문서를 찾지 못했습니다. 한 단계의 길이는 코드 모양에 따라 달라지므로, 표의 10을 다른 루프에 그대로 쓰지 않고 잽니다.

### 이름만 겹친 것은 기다리지 않는다

역어셈블리를 다시 보면 모든 바퀴가 같은 `w12`를 씁니다. 그런데도 시끄러운 입력에서는 바퀴들이 겹쳐 실행됐습니다. 레지스터 이름이 겹치는 경우는 세 가지이고, 정말로 값을 기다리는 것은 RAW뿐입니다.

```asm
add w1, w2, w3      // reads w2
sub w2, w4, w5      // writes w2: WAR
```

`sub`는 `w2`의 옛 값이 필요 없습니다. 결과를 다른 자리에 쓸 수 있다면 `add`를 기다릴 이유가 없습니다.

| 관계 | 앞 명령 | 뒤 명령 | 값을 기다리나 |
|---|---|---|---|
| RAW (Read After Write) | 씀 | 읽음 | 기다림 |
| WAR (Write After Read) | 읽음 | 씀 | 이름만 같음 |
| WAW (Write After Write) | 씀 | 씀 | 이름만 같음 |

out-of-order 코어는 레지스터에 쓸 때마다 새 저장 공간을 줍니다. 이것이 **register renaming**입니다. 첫 바퀴의 `w12`와 둘째 바퀴의 `w12`를 다음과 같이 떼어 놓습니다. `p`로 시작하는 이름은 코어 안의 저장 공간이고, 이해를 돕는 의사코드입니다.

```text
pass 1:  ldr p20 <- bin 37     add p21 <- p20 + 1    str p21
pass 2:  ldr p22 <- bin 201    add p23 <- p22 + 1    str p23
```

Cortex-A72도 범용 레지스터를 rename합니다(Software Optimization Guide 4.9). 순서대로 실행하는 코어에는 이런 장치가 없어도 됩니다. Cortex-A55의 정수 명령은 순서대로 시작하고 순서대로 끝나므로(3.1), 뒤 명령의 쓰기가 앞 명령의 읽기나 쓰기를 앞지르지 않습니다. rename의 자세한 구조는 [2-04](/blog/embedded/performance-engineering/part2-04-speculative-execution)에서 봅니다. 그러므로 레지스터 이름을 아끼거나 늘리려고 C 변수를 바꿀 필요는 없습니다. **찾아야 할 것은 값이 정말로 이어지는 곳입니다.**

RAW는 이름을 바꿔도 없어지지 않습니다. 결과가 레지스터에 적히기 전에 다음 명령으로 바로 넘기는 [forwarding](/blog/embedded/performance-engineering/part2-01-pipeline#앞-결과를-기다리면)도 대기를 줄일 뿐입니다. load는 값이 늦게 나와서 바로 뒤 명령이 쓰면 forwarding이 있어도 멈춥니다. 이 load-use 대기를 피하는 배치는 [2-01의 Cortex-M4 예](/blog/embedded/performance-engineering/part2-01-pipeline#cortex-m4에서는-load부터-모은다)에 있습니다. 없애려면 사슬 자체를 나눕니다.

### 고치기: 히스토그램을 넷으로

이웃한 표본이 서로 다른 표에 쓰게 하고, 마지막에 네 표를 더합니다.

```c
for (int i = 0; i < N; i += 4) {
    part[0][x[i] >> 4]++;     part[1][x[i + 1] >> 4]++;
    part[2][x[i + 2] >> 4]++; part[3][x[i + 3] >> 4]++;
}
for (int b = 0; b < BINS; b++)
    hist[b] += part[0][b] + part[1][b] + part[2][b] + part[3][b];
```

| 버전 | 조용함 | 시끄러움 |
|---|---:|---:|
| 표 하나 (`shift`) | 6.77 | 1.51 |
| 표 넷 (`split4`) | **1.89** | **0.99** |

조용한 입력이 3.6배 빨라졌습니다. 표마다 같은 칸이 바로 다음 바퀴에 돌아오므로 앞의 `unroll4`처럼 1.70 cycle이 바닥이고, 나머지는 표를 지우고 합치는 시간으로 보입니다. 정수를 더하므로 순서가 바뀌어도 결과는 같습니다.

공짜는 아닙니다. 표가 4 KB 더 필요하고, 부를 때마다 네 표를 지우고 합칩니다. 표본이 적으면 이 비용이 이득을 삼킵니다. 표본 수를 바꿔 잰 표본당 cycle입니다.

| 표본 수 | 조용함: 하나 → 넷 | 시끄러움: 하나 → 넷 |
|---:|---:|---:|
| 64 | 6.78 → 5.64 | 1.46 → 4.91 |
| 512 | 6.78 → 2.37 | 1.58 → 1.58 |
| 4,096 | 6.77 → 1.97 | 1.72 → 1.14 |

한 번에 512개보다 적게 처리하고 신호가 늘 흔들린다면 나누지 않는 편이 낫습니다.

## structural hazard: 나눗셈기는 하나씩 받는다

이번에는 칸의 너비를 설정값으로 받습니다. 컴파일할 때 값을 모르므로 `>> 4`가 나눗셈 명령 `udiv`로 바뀝니다.

```c
hist[x[i] / width]++;
```

| 버전 | 표본당 명령 수 | 조용함 | 시끄러움 |
|---|---:|---:|---:|
| `shift` | 9 | 6.77 | 1.51 |
| `divide` | 8 | 6.82 | **2.02** |

시끄러운 입력에서 명령은 하나 줄었는데 더 느립니다. 표본마다 나눗셈은 서로 독립이므로 data hazard는 아닙니다. 서로 상관없는 `udiv` 여덟 개만 반복하는 루프를 재면 16.05 cycle, 하나에 2 cycle입니다. 이 코어의 나눗셈기가 2 cycle에 하나씩만 받는다는 뜻이고, `divide`의 2.02가 바로 그 값입니다. 이렇게 값이 아니라 **자리**를 기다리는 것이 structural hazard입니다.

나눗셈은 코어마다 비용이 크게 다릅니다. Cortex-A72 문서는 32-bit 나눗셈이 4~12 cycle 걸리고, 끝날 때까지 다음 나눗셈을 막는다고 적습니다(3.5). Cortex-A55도 32-bit 나눗셈에 최대 12 cycle이 듭니다(3.4). 이런 코어에서는 M2 Pro의 2 cycle보다 훨씬 크게 드러납니다.

조용한 입력에서는 6.77과 6.82로 차이가 거의 없습니다. 사슬을 기다리는 시간이 더 길어 나눗셈의 대기가 그 안에 숨었기 때문입니다. **한 hazard를 없애면 다음 hazard가 드러납니다.** 그래서 고칠 때마다 다시 잽니다.

고치는 방법은 그 자원을 덜 쓰는 것입니다. 너비를 2의 거듭제곱으로 정하면 shift로 충분합니다. 너비가 컴파일할 때 정해진 상수면 컴파일러가 나눗셈을 곱셈과 shift로 바꿔 줍니다.

메모리로 가는 버스도 같은 문제를 만듭니다. Cortex-M4는 주소에 따라 버스를 나눠 씁니다. TRM(Technical Reference Manual) 2.2.1의 내용입니다.

| 버스 | 맡는 접근 | 예 |
|---|---|---|
| ICode | `0x00000000`~`0x1FFFFFFC`의 명령 | 플래시에 둔 함수 |
| DCode | `0x00000000`~`0x1FFFFFFF`의 데이터 | 플래시에 둔 `const` 표 |
| System | `0x20000000`~`0xDFFFFFFF`의 명령과 데이터 | SRAM의 변수, SRAM으로 옮긴 함수 |

플래시의 함수가 SRAM의 변수를 읽으면 ICode와 System으로 나뉩니다. 그 함수를 SRAM으로 옮기면 명령과 데이터가 System 버스 하나를 함께 쓰고, 동시에 요청하면 데이터가 먼저입니다. 플래시 wait state를 피하려고 함수를 SRAM으로 옮겼는데 기대만큼 빨라지지 않으면 이 경쟁도 의심합니다. 칩 제조사가 코어 밖의 버스를 따로 구성하므로 칩의 Reference Manual도 함께 봅니다.

## control hazard: 이번에는 시끄러운 쪽이 느리다

2048보다 작은 표본은 세지 않기로 합니다.

```c
if (x[i] >= 2048) hist[x[i] >> 4]++;
```

| 버전 | 조용함 | 시끄러움 |
|---|---:|---:|
| `shift` | 6.77 | 1.51 |
| `clip` | 6.84 | **9.88** |

시끄러운 입력에서는 절반을 건너뛰어 하는 일이 줄었는데도 6.5배 느려졌습니다. 코어는 `if`의 결과가 나오기 전에 어느 쪽일지 예측하고 그쪽 명령을 미리 실행합니다. 값이 무작위면 자주 틀리고, 틀릴 때마다 미리 한 일을 버립니다. 조용한 입력은 늘 같은 쪽이라 예측이 맞습니다.

분기 대신 0이나 1을 더하게 바꾸면 예측할 것이 없습니다.

```c
hist[x[i] >> 4] += x[i] >= 2048;
```

이 `clip_add`는 시끄러운 입력에서 1.78 cycle입니다. 조용한 입력은 6.76으로 그대로인데, 0을 더하더라도 칸을 읽고 쓰므로 사슬이 남아서입니다. 예측기가 무엇을 맞히고 무엇을 놓치는지는 [다음 편](/blog/embedded/performance-engineering/part2-03-branch-prediction)에서 다룹니다.

Cortex-M4에서도 방향은 같습니다. 분기하면 1 + P cycle이고 P는 파이프라인을 다시 채우는 1~3 cycle입니다(TRM 표 3-1). `clip_add`를 `arm-none-eabi-gcc` 16.2의 `-O2 -mcpu=cortex-m4`로 컴파일하면 조건부 실행 명령이 나옵니다.

```asm
cmp    ip, r4           @ r4 = 2047
it     hi               @ the next instruction runs only if ip > r4
addhi  r3, r3, #1
```

`it`은 뒤따르는 명령에 조건을 붙입니다. 루프 끝의 분기 말고는 뛰는 곳이 없습니다.

## 내 루프는 무엇을 기다리나

세 실험을 모으면 hazard마다 반응하는 것이 다릅니다.

| 바꿔 본 것 | 빨라졌다면 | 고치는 방법 |
|---|---|---|
| 이웃한 원소가 서로 다른 주소를 쓰게 함 | data: 메모리를 거친 사슬 | 표나 누산기를 나눔 |
| 나눗셈처럼 느린 명령을 뺌 | structural: 연산기의 자리 | shift·곱셈으로 바꾸거나 횟수를 줄임 |
| 조건이 늘 한쪽인 입력을 넣음 | control: 분기 예측 | 분기를 없애거나 입력을 정렬 |
| 데이터를 L1에 들어갈 만큼 줄임 | hazard가 아니라 캐시 miss | [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss) |

가려내는 순서는 이렇습니다.

1. **입력을 두 벌 준비합니다.** 값이 모두 같은 것과 무작위인 것입니다. 배열의 크기는 같게 둡니다.
2. **명령 수를 함께 봅니다.** 느린 쪽이 명령도 그만큼 많으면 일의 양이 늘어난 것입니다. 명령 수가 비슷하거나 오히려 적은데 느리면 stall입니다. 앞의 `clip`은 시끄러운 입력에서 명령이 12.1개에서 9.0개로 줄었는데 cycle은 6.84에서 9.88로 늘었습니다.
3. **느린 쪽을 보고 후보를 고릅니다.** 같은 값에서 느리면 사슬, 무작위에서 느리면 분기, 둘 다 느리면 연산기나 레지스터 사슬부터 봅니다. 레지스터에서 이어지는 사슬은 입력을 바꿔도 그대로이므로 [2-01의 방법](/blog/embedded/performance-engineering/part2-01-pipeline#내-코드에서-사슬이-병목인지-확인하기)으로 역어셈블리에서 찾습니다.
4. **하나만 바꾸고 다시 잽니다.** 예측한 만큼 줄었는지까지 확인합니다.

명령 수를 세는 카운터가 없는 보드에서는 역어셈블리에서 입력마다 지나는 명령을 세어 2번을 대신합니다. `shift`처럼 루프 안에 분기가 없으면 두 입력의 명령 수는 같습니다. 나머지 단계는 타이머만 있으면 됩니다.

시험에는 **평소와 다른 입력도 꼭 넣습니다.** 무작위 값으로만 성능을 재면 센서가 멈춰 있을 때 네 배 느려지는 히스토그램을 놓칩니다.

## Cortex-A53에서 카운터로 확인하기

Linux가 도는 보드라면 PMU(Performance Monitoring Unit)로 stall을 직접 셀 수 있습니다. Armv8 공통 이벤트에는 앞단과 뒷단의 stall을 세는 `STALL_FRONTEND`(0x23)와 `STALL_BACKEND`(0x24)가 있습니다. Cortex-A53의 이벤트 목록(TRM 표 12-28)에는 이 둘이 없고, 대신 더 잘게 나눈 A53만의 이벤트가 있습니다. 이름은 Linux v6.12의 perf가 붙인 것입니다.

| 번호 | perf의 이름 | 세는 cycle |
|---|---|---|
| 0xE0 | `other_iq_dep_stall` | 명령 큐가 비었음. 아래 세 원인은 제외 |
| 0xE1 | `ic_dep_stall` | 명령 큐가 비었고 명령 캐시 miss를 처리 중 |
| 0xE2 | `iutlb_dep_stall` | 명령 큐가 비었고 명령 쪽 TLB(Translation Lookaside Buffer, 주소 변환 캐시) miss를 처리 중 |
| 0xE3 | `decode_dep_stall` | 명령 큐가 비었고 pre-decode 오류를 처리 중 |
| 0xE4 | `other_interlock_stall` | 아래 두 경우가 아닌 interlock |
| 0xE5 | `agu_dep_stall` | load·store가 주소를 계산할 값을 기다림 |
| 0xE6 | `simd_dep_stall` | SIMD·실수 명령의 interlock |
| 0xE7 | `ld_dep_stall` | load miss 때문에 Wr 단계가 멈춤 |
| 0xE8 | `st_dep_stall` | store 때문에 Wr 단계가 멈춤 |

명령 큐는 가져온 명령이 실행을 기다리는 곳입니다. 비었다면 앞단이 명령을 대지 못한 것입니다. interlock은 필요한 것이 준비될 때까지 하드웨어가 명령을 붙잡아 두는 일이고, Wr은 결과를 쓰는 마지막 단계입니다. 따라서 0xE0~0xE3은 **명령이 오지 않아서**, 0xE4~0xE8은 **명령은 있는데 나아가지 못해서** 멈춘 cycle입니다.

```bash
perf stat -e cycles,instructions,r0e0,r0e4 -- ./app
perf stat -e cycles,instructions,r0e5,r0e7,r0e8 -- ./app
```

`r0e4`는 번호로 이벤트를 고르는 표기라 perf가 이름을 몰라도 됩니다. 한 번에 다 적지 않고 나눈 것은 카운터 수가 적어 돌려 가며 세면 값이 추정이 되기 때문입니다([2-10](/blog/embedded/performance-engineering/part2-10-pmu)). 가장 큰 것을 찾으면 앞 절의 실험으로 돌아갑니다.

| 가장 큰 이벤트 | 먼저 해 볼 것 |
|---|---|
| 0xE1, 0xE2 | 자주 도는 코드를 작게 하고 가까이 모음 |
| 0xE0 | 분기 예측 실패(0x10)를 함께 셈 |
| 0xE4, 0xE6 | 사슬을 나누고 나눗셈을 줄임 |
| 0xE5 | 포인터 따라가기를 배열로 바꿈 |
| 0xE7 | 캐시 miss부터 줄임 |

이 표는 TRM의 이벤트 설명에서 끌어낸 출발점이고 A53 보드에서 재지는 않았습니다. 특히 TRM은 히스토그램처럼 store의 값을 기다리는 load가 어느 이벤트에 잡히는지 적지 않습니다. 보드에서는 `hazard.c`의 두 입력으로 어느 카운터가 움직이는지 먼저 보고 씁니다.

## 자주 하는 실수

> ⚠️ `-O0`에서 stall을 재기

최적화를 끄면 변수가 레지스터가 아니라 스택에 있습니다. `double` 배열을 더하는 `sum1`은 `-O2`에서 원소당 3.07 cycle인데 `-O0`에서는 12.01 cycle입니다. 바퀴마다 합을 스택에서 읽고 다시 쓰므로, 레지스터 사슬이 히스토그램 같은 메모리 사슬로 바뀝니다. 출시할 빌드와 같은 옵션으로 잽니다.

> ⚠️ 메모리 사슬은 언제나 같은 비용이라고 외우기

`volatile` 카운터를 올리는 `events++`도 `ldr`, `add`, `str`이 같은 주소에서 되풀이됩니다. 히스토그램처럼 6.8 cycle쯤을 예상할 만합니다. 그런데 `-O2`로 잰 값은 1.25 cycle이었고, 레지스터에서 세는 `count_local`의 1.05와 거의 같았습니다. `-O0`에서는 같은 카운터가 6.79 cycle입니다.

M2 Pro가 어떤 모양의 접근에서는 메모리를 거치는 대기를 거의 없앤다는 뜻입니다. 어떤 조건인지는 공개돼 있지 않습니다. 역어셈블리에서 사슬을 찾았더라도 정말 느린지는 재야 압니다. 다른 코어에서는 결과가 다를 수 있습니다.

그렇다고 `volatile`을 아무 데나 붙여도 되는 것은 아닙니다. Cortex-M4용 GCC 16.2는 `-O2`에서 `for (i = 0; i < n; i++) x++;`를 덧셈 한 번으로 접지만, `x`가 `volatile`이면 `ldr`, `adds`, `str`을 n번 실행합니다.

> ⚠️ 실수 합도 컴파일러가 나눠 준다고 믿기

정수 합은 순서를 바꿔도 결과가 같아 컴파일러가 스스로 나눕니다. `long` 배열의 합을 `clang -O2`로 컴파일하면 벡터 누산기 네 개로 펼쳐집니다. 실수는 반올림이 달라질 수 있어 그대로 둡니다. `sum1`의 3.07 cycle은 손으로 넷으로 나눈 `sum4`에서 0.78 cycle이 됩니다. 순서를 바꿔도 되는지는 [2-01](/blog/embedded/performance-engineering/part2-01-pipeline#고쳐-쓸-때의-함정)의 기준으로 정합니다.

히스토그램은 정수인데도 컴파일러가 나누지 않았습니다. 어느 칸이 겹칠지 컴파일할 때 알 수 없고, 표를 네 벌 만들려면 메모리가 더 필요합니다. 이런 변경은 사람이 정합니다.

## 전체 코드

측정은 M2 Pro, Apple clang 21.0.0에서 했습니다. 표의 값은 한 번 실행한 결과에서 15회의 중앙값입니다. 다른 작업이 함께 도는 상태였지만 세 번 실행한 중앙값은 대부분 5% 안에서 맞았습니다. `divide`의 시끄러운 입력만 2.02~2.19로 8% 벌어졌습니다. `unroll4`와 그 옆의 `shift` 2.47은 나중에 `unroll4`를 더한 프로그램을 따로 세 번 실행해 얻었고, `unroll4`는 1.68~1.71이었습니다.

```bash
clang -O2 -Wall -o hazard hazard.c && ./hazard
clang -O2 -Wall -DN=512 -o hazard512 hazard.c && ./hazard512
```

macOS에서는 cycle과 명령 수가 나옵니다. Linux에서는 `clock_gettime`으로 잰 ns만 나오고 명령 수는 0으로 표시됩니다. 두 입력의 시간을 비교하는 데는 ns로도 충분합니다.

<details>
<summary>hazard.c: 히스토그램 여섯 버전</summary>

```c title="hazard.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef N
#define N 32768                                      /* a multiple of 4 */
#endif
enum { BINS = 256, REPS = 6553600 / N, RUNS = 15 };
static uint16_t x[N];
static uint32_t hist[BINS];
static volatile uint32_t width_setting = 16;

typedef struct { double time, instructions; } count_t;
#if defined(__APPLE__) && !defined(USE_CLOCK)        /* cycles, no sudo needed */
#include <libproc.h>
#include <pthread/qos.h>
#include <sys/resource.h>
#include <unistd.h>
static void prepare(void) { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0); }
static count_t now(void) {
    struct rusage_info_v6 r;
    proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&r);
    return (count_t){ (double)r.ri_cycles, (double)r.ri_instructions };
}
#else                                                /* elsewhere: nanoseconds only */
#include <time.h>
static void prepare(void) {}
static count_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (count_t){ t.tv_sec * 1e9 + t.tv_nsec, 0 };
}
#endif

/* Compile each loop as written: no vectors, no extra unrolling. */
#define AS_WRITTEN _Pragma("clang loop vectorize(disable) interleave(disable) unroll(disable)")
#define VERSION __attribute__((noinline)) static void

VERSION shift(void) {
    AS_WRITTEN for (int i = 0; i < N; i++) hist[x[i] >> 4]++;
}
VERSION unroll4(void) {                              /* one table, 4 samples per pass */
    AS_WRITTEN for (int i = 0; i < N; i += 4) {
        hist[x[i] >> 4]++;     hist[x[i + 1] >> 4]++;
        hist[x[i + 2] >> 4]++; hist[x[i + 3] >> 4]++;
    }
}
VERSION split4(void) {
    static uint32_t part[4][BINS];
    memset(part, 0, sizeof part);
    AS_WRITTEN for (int i = 0; i < N; i += 4) {
        part[0][x[i] >> 4]++;     part[1][x[i + 1] >> 4]++;
        part[2][x[i + 2] >> 4]++; part[3][x[i + 3] >> 4]++;
    }
    for (int b = 0; b < BINS; b++)
        hist[b] += part[0][b] + part[1][b] + part[2][b] + part[3][b];
}
VERSION divide(void) {
    uint32_t width = width_setting;                  /* known only at run time */
    AS_WRITTEN for (int i = 0; i < N; i++) hist[x[i] / width]++;
}
VERSION clip(void) {
    AS_WRITTEN for (int i = 0; i < N; i++)
        if (x[i] >= 2048) hist[x[i] >> 4]++;         /* skip small samples */
}
VERSION clip_add(void) {
    AS_WRITTEN for (int i = 0; i < N; i++)
        hist[x[i] >> 4] += x[i] >= 2048;             /* always add 0 or 1 */
}

static int by_value(const void *a, const void *b) {
    double p = *(const double *)a, q = *(const double *)b;
    return (p > q) - (p < q);
}
static void measure(const char *input, const char *name, void (*f)(void)) {
    double t[RUNS], inst = 0;
    for (int r = 0; r < RUNS; r++) {
        count_t a = now();
        for (int k = 0; k < REPS; k++) f();
        count_t b = now();
        t[r] = (b.time - a.time) / REPS / N;
        inst = (b.instructions - a.instructions) / REPS / N;
    }
    qsort(t, RUNS, sizeof t[0], by_value);
    printf("%-8s %-8s %5.2f %6.2f (%.2f-%.2f)\n",
           input, name, inst, t[RUNS / 2], t[0], t[RUNS - 1]);
}
static void measure_all(const char *input) {
    measure(input, "shift", shift);
    measure(input, "split4", split4);
    measure(input, "divide", divide);
    measure(input, "clip", clip);
    measure(input, "clip_add", clip_add);
}

int main(void) {
    prepare();
    printf("%-8s %-8s %5s   time (min-max), per sample\n", "input", "version", "inst");
    for (int i = 0; i < N; i++) x[i] = 2048;         /* a sensor at rest */
    measure_all("flat");
    for (int i = 0; i < N; i++) x[i] = rand() & 4095;
    measure_all("noise");
    for (int d = 1; d <= 8; d++) {                   /* same bin every d samples */
        char label[16];
        for (int i = 0; i < N; i++) x[i] = 2048 + 16 * (i % d);
        snprintf(label, sizeof label, "every %d", d);
        measure(label, "shift", shift);
        if (d == 4) measure(label, "unroll4", unroll4);
    }
}
```

</details>

`chain.c`는 앞 절의 `sum1`, `sum4`, `volatile` 카운터입니다. [2-01의 `cycles.h`](/blog/embedded/performance-engineering/part2-01-pipeline#전체-코드로-재현하기)를 같은 폴더에 둡니다.

```bash
clang -O2 -Wall -fno-vectorize -fno-slp-vectorize -o chain chain.c && ./chain
clang -O0 -Wall -o chain0 chain.c && ./chain0
```

<details>
<summary>chain.c: 레지스터 사슬과 메모리 사슬</summary>

```c title="chain.c"
#include <stdio.h>
#include "cycles.h"                    /* the file from part 2-01 */

enum { M = 4096, CALLS = 5000 };
static double x[M];
static volatile double result;
static volatile unsigned events;
#define VERSION __attribute__((noinline)) static void

VERSION sum1(void) {
    double s = 0;
    for (int i = 0; i < M; i++) s += x[i];
    result = s;
}
VERSION sum4(void) {
    double s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (int i = 0; i < M; i += 4) {
        s0 += x[i]; s1 += x[i + 1]; s2 += x[i + 2]; s3 += x[i + 3];
    }
    result = (s0 + s1) + (s2 + s3);
}
VERSION count_volatile(void) {
    for (int i = 0; i < M; i++) events++;
}
VERSION count_local(void) {
    unsigned n = events;
    for (int i = 0; i < M; i++) {
        n++;
        __asm__("" : "+r"(n));         /* keep the loop, leave n in a register */
    }
    events = n;
}

static void measure(const char *name, void (*f)(void)) {
    double t[RUNS];
    for (int r = 0; r < RUNS; r++) {
        count_t a = now();
        for (int k = 0; k < CALLS; k++) f();
        count_t b = now();
        t[r] = (b.cycles - a.cycles) / CALLS / M;
    }
    sort_runs(t);
    printf("%-15s %6.2f (%.2f-%.2f)\n", name, t[RUNS / 2], t[0], t[RUNS - 1]);
}

int main(void) {
    prefer_fast_core();
    for (int i = 0; i < M; i++) x[i] = i;
    measure("sum1", sum1);
    measure("sum4", sum4);
    measure("count_volatile", count_volatile);
    measure("count_local", count_local);
}
```

</details>

`udiv`의 16.05 cycle은 2-01의 `run.c`에 다음 명령열을 넣어 쟀습니다.

```bash
{ echo 'mov x8, #77'
  for k in 9 10 11 12 13 14 15 16; do echo "udiv w$k, w2, w8"; done
  echo 'subs x2, x2, #1'; echo 'b.ne 1b'; } > div-free.s
clang -O2 -DBODY='"div-free.s"' -o run run.c && ./run
```

## 정리

- 같은 코드와 같은 명령 수라도 입력에 따라 몇 배 느려질 수 있습니다. 히스토그램은 조용한 신호에서 6.77, 시끄러운 신호에서 1.51 cycle이었습니다.
- 같은 값에서 느리면 메모리를 거친 사슬을, 무작위에서 느리면 분기 예측을, 둘 다 느리면 연산기나 레지스터 사슬을 먼저 의심합니다.
- 정말로 값을 기다리는 것은 RAW뿐입니다. WAR과 WAW는 이름만 겹친 것이라 register renaming이 떼어 놓습니다.
- hazard 하나를 없애면 뒤에 숨은 것이 드러납니다. 하나씩 바꾸고 다시 잽니다.
- Cortex-A53에서는 0x23·0x24 대신 0xE0~0xE8로 명령이 오지 않은 것인지, 명령이 나아가지 못한 것인지 나눕니다.

다음 편은 **Branch Prediction**입니다. 예측이 틀릴 때의 비용과 예측기가 외울 수 있는 길이를 잽니다.

## 관련 항목

- [2-01: CPU 파이프라인 분석](/blog/embedded/performance-engineering/part2-01-pipeline) — stall을 cycle 단위로 그려 보는 모델과 레지스터 사슬을 나누는 기준
- [2-03: Branch Prediction](/blog/embedded/performance-engineering/part2-03-branch-prediction) — `clip`이 느려진 이유인 예측 실패의 비용
- [2-04: Speculative Execution](/blog/embedded/performance-engineering/part2-04-speculative-execution) — register renaming이 놓인 out-of-order 코어의 구조
- [2-10: PMU](/blog/embedded/performance-engineering/part2-10-pmu) — 카운터를 고르고 읽는 법

## 참고 자료

- Cortex-M4 Technical Reference Manual DDI 0439C(r0p1) 2.2.1, 표 3-1
- Cortex-A53 TRM [DDI 0500E](https://developer.arm.com/documentation/ddi0500/e/) 12.9 표 12-28
- [Cortex-A72 Software Optimization Guide (UAN 0016A)](https://documentation-service.arm.com/static/5ed75eeeca06a95ce53f93c7) 3.5, 4.9; [Cortex-A55 Software Optimization Guide (EPM-128372 Issue 4.0)](https://documentation-service.arm.com/static/6385cb83ff39817c1136abd8) 3.1, 3.4
- Linux v6.12 `tools/perf/pmu-events/arch/arm64/arm/cortex-a53/pipeline.json`(이벤트 이름), `include/linux/perf/arm_pmuv3.h`(0x23, 0x24)
