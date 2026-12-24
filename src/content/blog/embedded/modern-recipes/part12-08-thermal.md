---
title: "Edge Thermal Management — Throttling·DVFS·Fan Curve·Sustained"
slug: "embedded/modern-recipes/part12-08-thermal"
date: 2026-04-21T09:06:00
description: "30초 벤치마크의 30 fps가 10분 뒤에도 나오는지는 온도가 정합니다. 커널의 step_wise governor에 가상 상자를 붙여 느려지고 꺼지는 과정을 재현하고, 출하 전에 전력 한도를 고르는 계산과 Jetson에서 읽을 값을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 144
tags: [recipes, thermal, throttling, edge-ai, jetson, dvfs]
topics: ["embedded"]
---

## 한 줄 요약

> **"30초 벤치마크는 아직 뜨거워지지 않은 장치의 속도입니다."** 오래 돌렸을 때의 속도는 온도가 멈춘 뒤에 재고, 가장 더운 설치 환경에서도 throttling 온도에 닿지 않도록 전력 한도를 정합니다. 커널의 throttling은 안전장치일 뿐, 온도를 그 아래로 지켜 준다는 보장이 아닙니다.

## 어떤 상황에서 쓰나

팬이 없는 상자에 카메라 분석 모델을 넣었습니다. 사무실에서 30초 돌리니 30 fps가 나와 출하했는데, 여름에 창고에 설치한 장치에서 "몇 분 지나면 느려진다", "가끔 꺼진다"는 연락이 옵니다. 코드도 모델도 같습니다.

이 글은 한 질문을 따라갑니다. **30초에 30 fps가 나온 장치는 10분 뒤에 얼마로 돌고, 출하하기 전에 그것을 어떻게 알아낼까요?**

이 글을 쓴 환경에는 Jetson 같은 보드가 없습니다. 그래서 두 가지를 나눠 적습니다.

- **실행한 것:** Debian 13 arm64 VM(커널 6.12.122)에 가상 상자를 커널 모듈로 만들어 넣었습니다. 온도는 센서가 아니라 열 모델이 계산하지만, 클록을 낮추는 판단은 실제 커널의 thermal 코드가 합니다. 상자의 전력과 열 저항은 예로 정한 값이라, **아래 숫자는 어떤 제품의 성능도 아닙니다.**
- **문서로 확인한 것:** Jetson의 동작과 명령은 NVIDIA의 [Jetson Linux Developer Guide r36.4](https://docs.nvidia.com/jetson/archives/r36.4/DeveloperGuide/SD/PlatformPowerAndPerformance/JetsonOrinNanoSeriesJetsonOrinNxSeriesAndJetsonAgxOrinSeries.html)를 따릅니다.

## 핵심 개념

### 칩은 금방, 방열판은 천천히 뜨거워집니다

칩에서 나온 열은 방열판을 거쳐 공기로 나갑니다. 물이 작은 컵을 지나 큰 통에 고이는 것과 비슷합니다. 칩은 작아서 몇 초면 차지만, 방열판은 커서 몇 분이 걸립니다. 30초 벤치마크는 큰 통이 비어 있는 동안만 잰 것입니다.

온도가 더 오르지 않는 때는 들어오는 열과 나가는 열이 같아진 때입니다. 그때의 온도는 다음 식으로 구합니다.

$$
T_{\text{칩}} = T_{\text{공기}} + R \times P
$$

`P`는 전력(W)이고, `R`은 열 저항입니다. `R`이 6.5 K/W라면 1 W를 쓸 때마다 칩이 공기보다 6.5 °C 더 뜨거워집니다. 여기서 `R`은 데이터시트의 RθJA가 아니라 완성된 상자에서 직접 잰 값입니다(까닭은 [PE 3-10](/blog/embedded/performance-engineering/part3-10-thermal)). 이 식에는 시간이 없습니다. **얼마나 오래 재야 하는지는 방열판의 크기가, 어디서 멈추는지는 전력과 공기 온도가 정합니다.**

### 커널은 trip point에서 움직입니다

Linux에서 온도를 다루는 단위는 thermal zone입니다. zone 하나에 온도 센서, trip point, cooling device, governor가 묶입니다.

- **trip point**는 행동을 시작할 온도입니다. `passive`는 클록을 낮춰 열을 덜 내게 하고, `active`는 fan을 돌리고, `critical`은 시스템을 끕니다.
- **cooling device**는 열을 줄이는 수단입니다. 단계를 숫자로 나타내며, 0은 냉각하지 않음이고 클수록 많이 식힙니다. CPU라면 단계마다 최대 주파수가 정해져 있습니다.
- **governor**는 온도를 보고 cooling device의 단계를 고르는 규칙입니다. 기본값은 `step_wise`입니다.

온도는 모두 millidegree Celsius라 `85000`이 85 °C입니다. 종류별로 커널의 어느 함수가 도는지는 [PE 3-10](/blog/embedded/performance-engineering/part3-10-thermal)에, device tree에 적는 방법은 [BSP Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에 있습니다.

`critical`에 닿으면 커널은 정상 종료를 시도합니다. 그것이 실패했을 때 강제로 끄는 시간은 `CONFIG_THERMAL_EMERGENCY_POWEROFF_DELAY_MS`로 정하는데, 기본값 0은 강제로 끄지 않는다는 뜻입니다([`Kconfig` 52~66행](https://github.com/gregkh/linux/blob/v6.12.122/drivers/thermal/Kconfig#L52-L66)).

## 가상 상자로 10분을 돌려 봅니다

상자의 값은 다음과 같습니다. passive 85 °C와 critical 95 °C, 확인 주기 250 ms는 NXP i.MX 8M Plus의 device tree([`imx8mp.dtsi` 298~314행](https://github.com/torvalds/linux/blob/v6.18/arch/arm64/boot/dts/freescale/imx8mp.dtsi#L298-L314))에서 가져왔습니다. 센서의 특성까지 옮긴 것은 아니며, 이 차이는 [뒤에서](#passive-trip을-넘어-올라간-까닭) 다룹니다. 나머지는 예로 정했습니다.

| 클록 단계 | 0 | 1 | 2 | 3 | 4 | 5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 처리량(fps) | 30 | 27 | 24 | 21 | 18 | 15 |
| 전력(W) | 12.00 | 9.29 | 7.12 | 5.43 | 4.16 | 3.25 |

열 저항은 칩에서 방열판까지 1.5, 방열판에서 공기까지 5.0 K/W이고, 쉴 때의 전력은 2 W입니다. 클록을 낮출 때 전압도 함께 낮추는 DVFS(Dynamic Voltage and Frequency Scaling)를 쓴다고 보고, 전력이 처리량보다 많이 줄어들게 두었습니다. 10분을 30초에 볼 수 있도록 모델의 시간은 20배 빠르게 흐릅니다. 전체 소스는 [글 끝](#전체-코드로-재현하기)에 있습니다.

> ⚠️ 버려도 되는 VM에서만 따라 합니다. 모듈은 커널 안에서 돌고, 45 °C 실행은 커널이 실제로 시스템 종료를 요청하게 만듭니다. 아래 출력처럼 12분까지 보려면 `systemd-inhibit --what=shutdown ./thermal_log …`처럼 종료를 막고 돌립니다. 막지 않으면 8분쯤에 VM이 꺼집니다.

### 25 °C 사무실

`thermal_log`는 처리량 옆에 온도, trip까지 남은 거리, cooling 단계를 한 줄로 적는 작은 도구입니다. 거리가 음수면 아직 닿지 않았다는 뜻입니다. 이 글의 출력은 몇 줄만 골라 옮겼습니다.

```bash
insmod boxsim.ko
./thermal_log 1.5 30 /sys/module/boxsim/parameters/frames
```

```text
    30 s  30.0 fps  box-soc  48.7 passive-36.3 critical-46.3  box-clock 0/5
    60 s  30.0 fps  box-soc  55.8 passive-29.2 critical-39.2  box-clock 0/5
   120 s  30.0 fps  box-soc  67.3 passive-17.7 critical-27.7  box-clock 0/5
   180 s  30.0 fps  box-soc  76.0 passive-9.0 critical-19.0  box-clock 0/5
   240 s  30.0 fps  box-soc  82.5 passive-2.5 critical-12.4  box-clock 0/5
   271 s  29.8 fps  box-soc  83.5 passive-1.5 critical-11.5  box-clock 1/5
   301 s  28.5 fps  box-soc  85.0 passive+0.0 critical-10.0  box-clock 1/5
   421 s  27.1 fps  box-soc  84.5 passive-0.5 critical-10.5  box-clock 1/5
   601 s  26.8 fps  box-soc  84.6 passive-0.4 critical-10.4  box-clock 1/5
   902 s  26.6 fps  box-soc  83.3 passive-1.7 critical-11.7  box-clock 1/5
```

30초의 답은 30 fps이고, 10분의 답은 27 fps입니다. 4분까지는 아무 일도 없다가 85 °C에 닿은 뒤부터 느려집니다. 짧은 벤치마크를 열 번 되풀이해도 사이에 식힐 시간을 주면 이 구간은 보이지 않습니다.

### 45 °C 창고

공기 온도만 바꿨습니다.

```bash
rmmod boxsim
insmod boxsim.ko ambient=45000
./thermal_log 1.5 24 /sys/module/boxsim/parameters/frames
```

```text
    30 s  30.0 fps  box-soc  68.6 passive-16.4 critical-26.4  box-clock 0/5
    60 s  30.0 fps  box-soc  75.7 passive-9.3 critical-19.3  box-clock 0/5
    90 s  30.0 fps  box-soc  81.9 passive-3.1 critical-13.1  box-clock 0/5
   120 s  29.1 fps  box-soc  84.5 passive-0.5 critical-10.5  box-clock 0/5
   150 s  26.2 fps  box-soc  84.3 passive-0.7 critical-10.7  box-clock 2/5
   240 s  25.5 fps  box-soc  89.1 passive+4.1 critical-5.9  box-clock 2/5
   360 s  25.5 fps  box-soc  93.0 passive+8.0 critical-2.0  box-clock 2/5
   451 s  25.5 fps  box-soc  94.8 passive+9.8 critical-0.2  box-clock 2/5
   481 s  25.5 fps  box-soc  95.3 passive+10.3 critical+0.3  box-clock 2/5
   601 s  25.6 fps  box-soc  96.7 passive+11.7 critical+1.7  box-clock 1/5
   721 s  25.5 fps  box-soc  97.4 passive+12.4 critical+2.4  box-clock 2/5
```

2분 만에 느려지는 것은 예상대로입니다. 뜻밖인 것은 그다음입니다. 클록을 낮췄는데도 온도가 85 °C를 지나 계속 오르고, 8분쯤에 critical 95 °C를 넘습니다. 커널 로그에는 종료 요청이 찍혔습니다.

```text
thermal thermal_zone0: box-soc: critical temperature reached
reboot: HARDWARE PROTECTION shutdown (Temperature too high)
```

빨간 곡선이 방금 본 45 °C 실행입니다. passive 85 °C에서 잠깐 멈칫할 뿐 계속 올라갑니다. 초록 곡선은 같은 45 °C에서 처음부터 3단계로 제한한 것으로, 뒤의 [출하 전에 전력 한도 고르기](#출하-전에-전력-한도-고르기)에서 다룹니다.

![세 번 실행한 온도 곡선. 공기 25도에서는 4분 반쯤 85도에 닿아 그 근처에 머문다. 공기 45도에서는 2분쯤 85도에 닿은 뒤 그 위로 올라가 8분쯤 95도를 넘고 계속 오른다. 45도에서 클록을 3단계로 미리 낮추면 12분 동안 80도를 넘지 않는다](/images/blog/modern-recipes/diagrams/part12-08-three-runs.svg)

### passive trip을 넘어 올라간 까닭

이 상자는 3단계(5.43 W)로 낮추면 80 °C에서 멈출 수 있습니다. 그런데 `cooling_deviceN/stats/`의 `total_trans`(단계를 바꾼 횟수)와 `time_in_state_ms`(단계별로 머문 시간)를 보면 3단계에는 한 번도 가지 않았습니다.

```text
transitions: 1830
state0	5662
state1	15600
state2	14785
state3	0
state4	0
state5	0
```

`stats`는 VM의 시간으로 셉니다. 36초 동안 1,800번 넘게 단계를 바꾸며 1단계와 2단계 사이를 오갔습니다. 까닭은 `step_wise`가 온도가 trip을 넘었을 때 하는 일에 있습니다([v6.18 `gov_step_wise.c` 53~66행](https://github.com/torvalds/linux/blob/v6.18/drivers/thermal/gov_step_wise.c#L53-L66)).

```c
if (throttle) {
	if (trend == THERMAL_TREND_RAISING)
		return clamp(cur_state + 1, instance->lower, instance->upper);
	/* ... */
	if (trend == THERMAL_TREND_DROPPING)
		return clamp(cur_state - 1,
			     min(instance->lower + 1, instance->upper),
			     instance->upper);
}
```

`lower`와 `upper`는 이 trip에서 쓸 수 있는 가장 낮은 단계와 가장 높은 단계로, 여기서는 0과 5입니다. 그래서 trip 위에서는 1단계 아래로 내려가지 않습니다.

governor는 바로 앞에 읽은 온도보다 올랐는지 내렸는지만 봅니다. 2단계로 낮추면 작은 칩은 곧바로 식기 시작해, 250 ms 뒤의 다음 확인에서 조금 낮게 읽힙니다. 차이는 0.2 °C도 되지 않습니다. governor는 이것을 "내려간다"로 읽고, 아직 85 °C 위인데도 1단계로 돌려 놓습니다. 그러면 칩이 다시 뜨거워져 2단계로 갑니다. 이렇게 오가는 동안 평균 전력은 8 W 남짓이고, 방열판은 뒤에서 천천히 계속 뜨거워집니다.

`DROPPING`에서 단계를 낮추는 부분은 [커밋 2e82368359f6](https://github.com/torvalds/linux/commit/2e82368359f6)이 넣었습니다. 온도가 내려가기 시작하면 성능을 더 일찍 돌려주려는 변경입니다. v6.18부터 있고, 안정판에는 6.12.58과 6.17.8부터 들어갔습니다. 그 전에는 trip 위에서 온도가 내려가면 단계를 그대로 두었습니다.

모듈에서 "내려간다"를 "그대로"로 바꿔 알려 옛 동작을 흉내 내면(`hold=1`) 같은 45 °C에서 결과가 달라집니다. 이 변경이 없는 6.12.57 커널에서 `hold` 없이 돌려도 단계 변경 60번에 21~23 fps로 같았습니다.

| 45 °C, 12분 | 30초마다 읽은 값 중 최고 | 5분 뒤 처리량 | 단계 변경 |
| --- | ---: | ---: | ---: |
| 6.12.122의 `step_wise` | 97.4 °C, 계속 상승 | 25.5 fps | 약 1,800번 |
| `hold=1`(바뀌기 전의 동작) | 약 86 °C | 21~23 fps | 60번 |
| 6.12.122, 센서 단위 1 °C(`sensor=1000`) | 85 °C | 22.3~22.9 fps | 약 1,400번 |

**이 결과에는 센서의 눈금이 크게 작용합니다.** 모델의 센서는 0.001 °C까지 잡음 없이 읽으므로, 칩이 조금만 식어도 governor가 "내려간다"로 봅니다. `sensor=1000`으로 1 °C 단위로만 읽게 하면 조금 식은 것은 같은 값으로 읽힙니다. 그러면 governor가 단계를 그대로 두고, 다시 오를 때 3단계까지 낮춥니다. 같은 커널, 같은 45 °C에서 84~85 °C에 머물고 critical에는 닿지 않습니다.

trip 값을 가져온 i.MX 8M Plus의 드라이버도 [1 °C 단위로 읽습니다](https://github.com/torvalds/linux/blob/v6.18/drivers/thermal/imx8mm_thermal.c#L134). 그러니 이 글의 97 °C를 그 칩의 동작으로 읽으면 안 됩니다.

그래도 가져갈 것은 분명합니다. **`passive` trip은 클록을 낮추기 시작하는 온도이지 넘지 않는 온도가 아닙니다.** 같은 하드웨어라도 커널을 올리면 결과가 달라질 수 있으므로, 커널을 바꾼 뒤에는 온도 시험을 다시 합니다.

### critical에서도 꺼지지 않은 까닭

앞의 45 °C 실행에서 VM은 종료 요청을 받고도 꺼지지 않고 97 °C까지 계속 돌았습니다. 뒤에서 멈춰 있던 패키지 설치(`apt-get`)가 systemd에 "종료하지 말라"는 잠금(inhibitor lock)을 걸어 두었기 때문입니다. 커널의 종료 요청은 `poweroff` 명령을 부르는 것이라 이 잠금을 만나면 멈춥니다. systemd는 257부터 root의 요청에도 잠금을 지킵니다([v257 NEWS](https://github.com/systemd/systemd/blob/v257/NEWS#L26-L37)).

잠금이 원인인지 따로 확인했습니다. 새로 부팅해 잠금 없이 돌리면 critical에 닿은 직후 VM이 꺼집니다. `systemd-inhibit --what=shutdown`으로 잠금을 걸고 돌리면 로그에는 같은 두 줄이 찍히지만 30초가 지나도 켜져 있습니다. **더운 창고에서 업데이트를 설치하던 장치는 critical 온도에서도 꺼지지 않을 수 있습니다.**

커널은 종료를 부팅마다 한 번만 요청합니다. 한 번 막히면 잠금이 풀린 뒤 다시 critical에 닿아도 로그만 남고 꺼지지 않습니다.

## 출하 전에 전력 한도 고르기

throttling에 맡기지 않는 방법은 처음부터 trip에 닿지 않을 만큼만 전력을 쓰는 것입니다. 더운 창고까지 갈 필요 없이, 사무실에서 두 번 재면 후보를 고를 수 있습니다.

**1. throttling이 걸리지 않을 만큼 낮은 단계로, 온도가 멈출 때까지 돌립니다.** 여기서는 2단계로 25분을 돌렸습니다. 이어서 부하를 끄고 다시 멈출 때까지 기다립니다.

```bash
rmmod boxsim
insmod boxsim.ko cap=2
./thermal_log 3 25 /sys/module/boxsim/parameters/frames
echo 0 > /sys/module/boxsim/parameters/busy
./thermal_log 3 25 /sys/module/boxsim/parameters/frames
```

```text
    60 s  24.0 fps  box-soc  43.2 passive-41.8 critical-51.8  box-clock 0/5
   300 s  24.0 fps  box-soc  62.1 passive-22.9 critical-32.9  box-clock 0/5
   601 s  24.0 fps  box-soc  69.0 passive-16.0 critical-26.0  box-clock 0/5
   721 s  24.0 fps  box-soc  70.0 passive-15.0 critical-25.0  box-clock 0/5
  1021 s  24.0 fps  box-soc  71.0 passive-14.0 critical-24.0  box-clock 0/5
  1321 s  24.0 fps  box-soc  71.2 passive-13.8 critical-23.8  box-clock 0/5
  1501 s  24.0 fps  box-soc  71.2 passive-13.8 critical-23.8  box-clock 0/5
  2102 s   0.0 fps  box-soc  39.6 passive-45.4 critical-55.4  box-clock 0/5
  2703 s   0.0 fps  box-soc  38.1 passive-46.9 critical-56.9  box-clock 0/5
  3003 s   0.0 fps  box-soc  38.0 passive-47.0 critical-57.0  box-clock 0/5
```

온도가 멈췄는지는 5분 전과 비교해 정합니다. 이 실행에서 1 °C 안으로 들어온 때는 17분쯤입니다. 10분에 멈췄다면 2 °C 낮게 읽었을 것입니다.

이 기준은 방열판이 몇 분 만에 데워지는 이 상자에 맞춘 것입니다. 30분에 걸쳐 데워지는 큰 방열판이라면 5분에 1 °C씩 오를 때도 아직 5 °C 넘게 남아 있습니다. 그런 상자는 비교 간격을 30분으로 늘립니다.

**2. 두 점으로 열 저항을 구합니다.** 부하 때 7.12 W에 71.2 °C, 쉴 때 2.00 W에 38.0 °C입니다.

$$
R = \frac{71.2 - 38.0}{7.12 - 2.00} \approx 6.5\ \text{K/W}
$$

**3. 가장 더운 설치 환경에서 쓸 수 있는 전력을 구합니다.** trip 85 °C, 공기 45 °C라면 `(85 - 45) ÷ 6.5 = 6.2 W`입니다. 사무실의 25 °C에서는 9.2 W입니다. 공기가 20 °C 더우면 쓸 수 있는 전력이 3분의 1 줄어듭니다.

**4. 그 아래의 단계를 고르고 여유를 봅니다.** 2단계는 7.12 W라 넘고, 3단계는 5.43 W라 들어갑니다. 예상 온도는 `45 + 6.5 × 5.43 = 80 °C`로 trip까지 5 °C 남습니다.

**5. 그 조건으로 다시 돌려 확인합니다.**

```bash
rmmod boxsim
insmod boxsim.ko ambient=45000 cap=3
./thermal_log 3 20 /sys/module/boxsim/parameters/frames
```

```text
    60 s  21.0 fps  box-soc  58.9 passive-26.1 critical-36.1  box-clock 0/5
   300 s  21.0 fps  box-soc  73.3 passive-11.7 critical-21.7  box-clock 0/5
   600 s  21.0 fps  box-soc  78.6 passive-6.4 critical-16.4  box-clock 0/5
   901 s  21.0 fps  box-soc  79.9 passive-5.1 critical-15.1  box-clock 0/5
  1201 s  21.0 fps  box-soc  80.2 passive-4.8 critical-14.8  box-clock 0/5
transitions: 0
state0	60052
```

`cap`은 사용자가 정한 한도라 governor의 단계(`box-clock`)는 0으로 남습니다. 80 °C에서 멈추고, 처리량은 처음부터 끝까지 21 fps이며, 단계 변경은 0번입니다. 한도를 두지 않은 실행의 25.5 fps보다 느리지만 그쪽은 critical을 넘은 숫자입니다.

21 fps로 모자라면 열 저항을 줄여야 합니다. 방열판에서 공기까지를 절반인 2.5 K/W로 바꾼 상자는 45 °C에서 1단계(27 fps)를 82.2 °C로 버텼습니다. trip 온도를 올리는 쪽은 얻는 것이 적습니다. 5 °C를 올려도 `5 ÷ 6.5 = 0.8 W`이고, critical까지의 거리는 절반이 됩니다.

선택지를 정리하면 다음과 같습니다.

| 방법 | 얻는 것 | 치르는 것 |
| --- | --- | --- |
| 전력 한도(낮은 클록 단계, 전력 모드) | 처리량이 일정하고 trip에 닿지 않음 | 시원할 때도 느림 |
| 방열판을 키우거나 fan을 닮 | 더 높은 단계를 계속 씀 | 크기, 소음, 먼지와 고장 |
| 모델을 가볍게 함([12-04](/blog/embedded/modern-recipes/part12-04-quantization)) | 같은 fps를 더 적은 전력으로 | 정확도 확인 |
| 애플리케이션이 trip까지의 거리를 보고 추론 횟수를 줄임 | 시원할 때는 빠르게 돎 | 처리량이 일정하지 않음, 제어 코드 필요 |

계산은 후보를 고르는 데까지만 씁니다. 실제 보드의 `R`은 바람, 놓인 방향, 먼지에 따라 달라집니다. 칩이 뜨거우면 누설 전류가 늘어 같은 단계라도 전력을 더 씁니다. CPU와 GPU처럼 zone이 여럿이면 어느 쪽이 일하느냐에 따라 `R`도 다르므로, 실제 모델을 돌리면서 zone마다 구합니다.

마지막 확인은 양산품과 같은 케이스에 넣어 최고 공기 온도에서 합니다.

## 실제 보드에서 재기

### 읽을 곳 찾기

온도, trip, cooling 단계를 어느 파일에서 읽는지 먼저 확인합니다. zone 번호는 보드마다 다르므로 `type`부터 봅니다.

```bash
cd /sys/class/thermal
grep . thermal_zone*/type                       # which zone is which
cat thermal_zone0/temp                          # millidegree Celsius
cat thermal_zone0/policy                        # governor
grep . thermal_zone0/trip_point_*_{type,temp,hyst}
grep . cooling_device*/{type,cur_state,max_state}
grep . cooling_device*/stats/total_trans        # needs CONFIG_THERMAL_STATISTICS
```

`hyst`(hysteresis)는 trip이 풀리는 온도를 정하는 폭입니다. 85 °C trip에 2 °C라면 83 °C 아래로 내려가야 풀립니다.

측정하기 전에 `echo 1 > cooling_deviceN/stats/reset`으로 통계를 지우고, 끝난 뒤 `time_in_state_ms`를 읽으면 단계별로 머문 시간을 압니다. 클록을 낮추는 cooling device(`type`으로 확인)에서 0단계 말고 다른 단계에 시간이 있으면 그 측정에는 throttling이 섞였습니다. fan도 cooling device이므로 fan의 단계는 throttling이 아닙니다.

VM이나 개발 PC에는 zone이 하나도 없을 수 있습니다. 모듈을 넣지 않은 이 VM이 그렇습니다. 도구는 이때 빈 표 대신 오류로 끝나야 합니다.

```text
# ./thermal_log 1 1 /sys/module/boxsim/parameters/frames
no thermal zone under /sys/class/thermal
```

애플리케이션은 지금까지 처리한 프레임 수와 자기 시각(ms)을 파일 하나에 적어 두면 됩니다. `thermal_log`가 그 파일을 읽어 fps를 구하므로, 처리량과 온도가 같은 줄에 남습니다.

### Jetson Orin에서 누가 클록을 낮추나

Jetson에서는 Linux 말고도 클록을 낮추는 곳이 있습니다.

| 하는 일 | 맡는 곳 |
| --- | --- |
| 온도 측정 | 칩 안은 BPMP(Boot and Power Management Processor) 펌웨어, 보드 위 센서는 Linux |
| 온도에 따른 클록 제한 | 99 °C부터 Linux의 `cpufreq_cooling`, `devfreq_cooling`. 103 °C부터는 BPMP 펌웨어도 |
| fan | Linux의 `pwm-fan`과 `nvfancontrol` 데몬 |
| 전력 초과·전압 강하·순간적인 온도 상승에 따른 클록 제한 | 하드웨어와 BPMP 펌웨어. **OS에 알리지 않음** |
| 종료 | Linux가 먼저, 실패하면 BPMP 펌웨어와 센서 |

네 번째 줄은 `cooling_device`에 나타나지 않습니다. cooling 단계가 0인데 처리량이 떨어졌다면 전력을 봅니다. 전류 초과와 전압 강하가 몇 번 있었는지는 `grep "" /sys/class/hwmon/hwmon*/oc*_event_cnt`로 셉니다. 예를 들어 Orin NX 16GB는 모듈 전력이 평균 25 W나 순간 30 W를 넘으면 하드웨어가 CPU와 GPU의 클록을 제한한다고 적혀 있습니다.

문서에 실린 `gpu-thermal` zone의 trip은 active 70 °C, passive 99 °C, critical 104.5 °C입니다. device tree의 값은 16진수라 `0x182b8`이 99,000입니다. 같은 문서의 본문은 passive를 99.5 °C라고 적으므로, 실제 값은 장치의 `trip_point_*_temp`에서 읽습니다. governor도 확인합니다. 이 예의 device tree는 `step_wise`를 지정하지만, 같은 문서의 다른 절은 passive throttling에 PID(Proportional-Integral-Derivative) 제어기를 쓴다고 적습니다. governor를 지정하는 속성은 [BSP Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에서 본 메인라인 커널의 binding에는 없습니다.

GPU가 꺼져 있을 때 GPU zone을 읽으면 `EAGAIN` 오류가 날 수 있습니다. 0 °C로 바꿔 기록하지 말고 읽지 못했다고 남깁니다.

### 온도와 전력 기록: tegrastats

`tegrastats`는 온도, 전력 레일, CPU·GPU 주파수를 한 줄에 적습니다. 1초마다 파일에 남깁니다.

```bash
tegrastats --interval 1000 --logfile thermal.log &
# run the workload until the temperature settles
tegrastats --stop
```

`MCPU@45C`처럼 `이름@온도C`는 zone의 온도이고, `VDDRQ 312/234`처럼 적힌 것은 전력 레일의 현재 값과 평균(mW)입니다. 앞 절의 `P`에는 온도가 멈춘 구간의 현재 값들을 평균해 씁니다. Orin NX와 Orin Nano에서 모듈 전체의 전력은 `VDD_IN` 레일입니다([Tegrastats 문서](https://docs.nvidia.com/jetson/archives/r36.4/DeveloperGuide/AT/JetsonLinuxDevelopmentTools/TegrastatsUtility.html)).

### 전력 한도: nvpmodel

앞의 `cap`에 해당하는 것이 전력 모드(power mode)입니다. 켜는 코어 수와 CPU·GPU·메모리의 최대 주파수를 묶어 정합니다.

```bash
sudo /usr/sbin/nvpmodel -q          # current mode
sudo /usr/sbin/nvpmodel -m <x>      # switch mode; <x> is the mode ID
```

한 번 정한 모드는 전원을 껐다 켜도 남습니다. GPU의 구성(`tpc_pg_mask`)이 달라지는 모드로 바꿀 때는 재부팅해야 합니다. 맞는 모드가 없으면 `/etc/nvpmodel.conf`에 `< POWER_MODEL ID=2 NAME=MODE_15W >` 형식으로 추가합니다. `ID`는 이미 있는 모드와 겹치지 않아야 하고, 고치기 전에 파일을 복사해 둡니다. CPU 주파수는 kHz, GPU와 EMC(메모리 컨트롤러)는 Hz로 적고, 모드 0의 최대값을 넘을 수 없습니다.

**MAXN이 가장 빠른 모드는 아닙니다.** NVIDIA는 MAXN을 "제한을 두지 않은 모드"라고 설명합니다. 그러나 모듈 전력이 TDP(Thermal Design Power) 예산을 넘으면 하드웨어 throttling이 걸리므로 최대 성능 모드는 아니라고 적습니다. 모드마다 온도가 멈춘 뒤의 처리량을 재서 고릅니다.

### 측정할 때 클록 고정: jetson_clocks

`jetson_clocks`는 클록을 현재 전력 모드의 최대값에 고정해, 부하에 따라 클록이 오르내리는 영향을 없앱니다. **실행한 뒤에는 재부팅하기 전까지 `nvpmodel`로 전력 모드를 바꿀 수 없습니다.** 여러 모드를 비교하는 스크립트라면 모드를 먼저 정합니다.

```bash
sudo /usr/bin/jetson_clocks --show
sudo /usr/bin/jetson_clocks --store        # default file: ${HOME}/.jetsonclocks_conf.txt
sudo /usr/bin/jetson_clocks                # CPU, GPU, EMC to the static maximum of the current mode
sudo /usr/bin/jetson_clocks --restore
```

출하할 장치에서 쓰지 않을 설정이라면, 온도가 멈춘 뒤의 처리량은 이 명령 없이 잽니다.

### fan: nvfancontrol

Orin의 fan 속도는 `nvfancontrol` 데몬이 `/etc/nvfancontrol.conf`의 표로 정합니다. 표의 온도는 칩 온도가 아니라 **최대 온도까지 남은 거리**(TMARGIN)입니다. 그래서 숫자가 작을수록 뜨겁고 fan이 빠릅니다. AGX Orin의 예에서 최대 온도는 105 °C이고, 남은 거리가 60 °C면 PWM 66, 10 °C면 255입니다.

profile은 `quiet`와 `cool` 둘입니다. 기본값은 AGX Orin이 `cool`, Orin NX와 Orin Nano가 `quiet`입니다. 바꾸는 순서는 다음과 같습니다.

```bash
sudo nvfancontrol -q                       # current profile
sudo systemctl stop nvfancontrol
# set FAN_DEFAULT_PROFILE quiet|cool in /etc/nvfancontrol.conf
sudo rm /var/lib/nvfancontrol/status
sudo systemctl start nvfancontrol
```

열 저항은 fan 속도에 따라 달라집니다. 앞 절의 두 번 재기를 할 때는 profile을 정해 두고, fan이 같은 속도로 도는 구간에서 잽니다. hwmon의 `pwm` 파일에 값을 직접 쓸 수도 있지만, 데몬이 도는 중에 쓴 값이 유지되는지는 확인하지 못했습니다. 직접 쓰려면 데몬부터 멈춥니다.

> ⚠️ 데몬을 멈추면 온도에 맞춰 fan을 올려 주던 것이 사라집니다. 온도를 보면서 하고, 끝나면 `sudo systemctl start nvfancontrol`로 되돌립니다.

Jetson이 아닌 보드에서 fan을 cooling device로 쓰려면 device tree에 `pwm-fan` 노드를 적고 thermal zone과 잇습니다. 전체 예는 [BSP Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에, 단계마다의 PWM 값을 적는 `cooling-levels` 같은 속성의 뜻은 [커널 binding 문서](https://github.com/gregkh/linux/blob/v6.12.122/Documentation/devicetree/bindings/hwmon/pwm-fan.yaml#L54-L62)에 있습니다.

### 무엇을 남길까

전력 모드나 방열판을 비교할 때는 하나만 바꾸고 다음을 함께 적습니다.

| 남길 것 | 어디서 | 왜 |
| --- | --- | --- |
| 공기 온도, 케이스, fan 설정 | 직접 측정 | 이것이 다르면 다른 시험 |
| 커널과 BSP 버전, governor | `uname -r`, `policy` | throttling 규칙이 바뀜 |
| 처음 30초와 온도가 멈춘 뒤의 처리량 | `thermal_log` | 거의 같으면 냉각이 그 조건을 감당함. 차이가 크면 전력 한도를 낮추거나 냉각을 키움 |
| 멈춘 온도와 trip까지의 거리 | `thermal_log`, `tegrastats` | 남은 여유 |
| 단계별로 머문 시간 | `stats/time_in_state_ms` | throttling이 섞였는지 |
| 평균 전력 | `tegrastats`, 전력계 | 열 저항 계산 |
| CPU·GPU 주파수 | `tegrastats` | 어느 클록으로 돈 시험인지 |

## 자주 보는 함정

> ⚠️ 시원한 책상에서 통과시킴

25 °C에서 trip까지 14 °C가 남아도 45 °C에서는 넘습니다. 남은 거리에서 공기 온도의 차이를 빼 봅니다.

> ⚠️ 케이스를 연 채로 잼

열 저항이 다른 상자를 잰 것입니다. 출하할 모양 그대로 닫고 잽니다.

> ⚠️ 종료를 critical trip에만 맡김

앞의 VM에서 커널은 종료를 요청했습니다. 정상 종료가 끝나지 않을 때 강제로 끄는 시간은 따로 정해야 하고, 기본값은 0입니다. 종료까지 걸리는 시간을 재서 정합니다.

## 전체 코드로 재현하기

버려도 되는 VM에서만 실행합니다. Debian 13이라면 다음으로 준비합니다.

```bash
apt install gcc make libc6-dev linux-headers-$(uname -r)
make
insmod boxsim.ko ambient=45000
./thermal_log 1.5 24 /sys/module/boxsim/parameters/frames
cat /sys/class/thermal/cooling_device*/stats/time_in_state_ms
rmmod boxsim
```

모듈의 인자는 `ambient`(공기 온도), `r_air`(방열판에서 공기까지의 열 저항), `cap`(클록 단계의 하한), `busy`(부하), `hold`(옛 governor 흉내), `sensor`(센서 눈금, 1000이면 1 °C), `speed`(시간 배속)입니다. 커널 6.12의 thermal API에 맞춘 코드입니다.

20배로 빠르게 돌린 것이 결과를 바꾸지 않았는지도 확인했습니다. `speed=1`로 45 °C 조건을 10분 동안 실제 속도로 돌리면, 같은 시각의 온도가 위 출력과 0.3 °C 안에서 맞고 8분에 95.3 °C로 critical을 넘었습니다.

<details>
<summary>boxsim.c, thermal_log.c, Makefile</summary>

```c title="boxsim.c"
// SPDX-License-Identifier: GPL-2.0-only
/*
 * A pretend fanless box for the thermal framework: a heat model instead of a
 * sensor, a clock limit instead of cpufreq. The kernel's own governor does the
 * throttling. Every number below is made up for this example.
 *
 *   power --> [chip 3 J/K] --1.5 K/W--> [heatsink 40 J/K] --r_air--> air
 */
#include <linux/delay.h>
#include <linux/ktime.h>
#include <linux/math64.h>
#include <linux/module.h>
#include <linux/thermal.h>

static int ambient = 25000;	/* millidegree Celsius */
module_param(ambient, int, 0644);
static int r_air = 5000;	/* heatsink to air, milli-K/W */
module_param(r_air, int, 0644);
static int cap;			/* clock state picked by the user, like a power mode */
module_param(cap, int, 0644);
static int busy = 1;		/* 0: idle, 1: inference loop running */
module_param(busy, int, 0644);
static int hold;		/* 1: hide a falling temperature while above the trip */
module_param(hold, int, 0444);
static int sensor = 1;		/* sensor step, millidegree Celsius */
module_param(sensor, int, 0444);
static int speed = 20;		/* model seconds per real second */
module_param(speed, int, 0444);

/* clock state:              0      1      2      3      4      5 */
static const int fps[]   = {    30,    27,    24,    21,    18,    15 };
static const int power[] = { 12000,  9290,  7120,  5430,  4160,  3250 };	/* mW */
#define IDLE_MW 2000

static DEFINE_MUTEX(lock);
static s64 chip_uc, sink_uc;	/* micro-degree Celsius */
static s64 model_ms, frames_m;	/* model time, frames * 1000 */
static unsigned long governor_state;
static s64 last_ns;

static int clock_state(void)
{
	return clamp_t(int, max_t(int, cap, governor_state), 0, 5);
}

/* Advance the model to now in 50 ms steps. Caller holds the lock. */
static void run_model(void)
{
	s64 step_ns = 50 * NSEC_PER_MSEC / speed;
	s64 now = ktime_get_ns();

	for (; now - last_ns >= step_ns; last_ns += step_ns) {
		int s = clock_state();
		s64 p = busy ? power[s] : IDLE_MW;			/* mW */
		s64 to_sink = div_s64(chip_uc - sink_uc, 1500);		/* mW */
		s64 to_air = div_s64(sink_uc - ambient * 1000LL, r_air);	/* mW */

		chip_uc += div_s64((p - to_sink) * 50, 3);		/* mW * ms / (J/K) = uK */
		sink_uc += div_s64((to_sink - to_air) * 50, 40);
		model_ms += 50;
		if (busy)
			frames_m += fps[s] * 50;
	}
}

static int get_temp(struct thermal_zone_device *tz, int *temp)
{
	mutex_lock(&lock);
	run_model();
	*temp = div_s64(chip_uc, 1000);
	if (sensor > 1)
		*temp -= *temp % sensor;
	mutex_unlock(&lock);
	return 0;
}

static int get_max_state(struct thermal_cooling_device *c, unsigned long *s)
{
	*s = ARRAY_SIZE(fps) - 1;
	return 0;
}

static int get_cur_state(struct thermal_cooling_device *c, unsigned long *s)
{
	*s = governor_state;
	return 0;
}

static int set_cur_state(struct thermal_cooling_device *c, unsigned long s)
{
	mutex_lock(&lock);
	run_model();
	governor_state = s;
	mutex_unlock(&lock);
	return 0;
}

static const struct thermal_cooling_device_ops clock_ops = {
	.get_max_state = get_max_state,
	.get_cur_state = get_cur_state,
	.set_cur_state = set_cur_state,
};

static const struct thermal_trip trips[] = {
	{ .type = THERMAL_TRIP_PASSIVE,  .temperature = 85000, .hysteresis = 2000 },
	{ .type = THERMAL_TRIP_CRITICAL, .temperature = 95000, .hysteresis = 2000 },
};

static struct thermal_cooling_device *clock_dev;

static bool should_bind(struct thermal_zone_device *tz, const struct thermal_trip *trip,
			struct thermal_cooling_device *c, struct cooling_spec *spec)
{
	return c == clock_dev && trip->type == THERMAL_TRIP_PASSIVE;
}

/*
 * With hold=1 the governor sees "stable" instead of "dropping" above the trip,
 * and so keeps its state there, as step_wise did before commit 2e82368359f6.
 */
static int get_trend(struct thermal_zone_device *tz, const struct thermal_trip *trip,
		     enum thermal_trend *trend)
{
	static int before;
	int now = div_s64(chip_uc, 1000);

	if (!hold)
		return -EOPNOTSUPP;	/* let the core compare two readings */
	*trend = now > before ? THERMAL_TREND_RAISING :
		 now < before && now < trip->temperature - trip->hysteresis ?
		 THERMAL_TREND_DROPPING : THERMAL_TREND_STABLE;
	before = now;
	return 0;
}

static const struct thermal_zone_device_ops zone_ops = {
	.get_trend = get_trend,
	.should_bind = should_bind,
	.get_temp = get_temp,
};
static const struct thermal_zone_params zone_params = { .governor_name = "step_wise" };
static struct thermal_zone_device *zone;

/* "<frames> <model ms> <power mW>", what a real application would write itself */
static int frames_get(char *buf, const struct kernel_param *kp)
{
	int n;

	mutex_lock(&lock);
	run_model();
	n = sysfs_emit(buf, "%lld %lld %d\n", div_s64(frames_m, 1000), model_ms,
		       busy ? power[clock_state()] : IDLE_MW);
	mutex_unlock(&lock);
	return n;
}
static const struct kernel_param_ops frames_ops = { .get = frames_get };
module_param_cb(frames, &frames_ops, NULL, 0444);

static int __init boxsim_init(void)
{
	chip_uc = sink_uc = ambient * 1000LL;
	last_ns = ktime_get_ns();
	clock_dev = thermal_cooling_device_register("box-clock", NULL, &clock_ops);
	if (IS_ERR(clock_dev))
		return PTR_ERR(clock_dev);
	/* 250 ms while throttling, 2000 ms otherwise, both in model time */
	zone = thermal_zone_device_register_with_trips("box-soc", trips, ARRAY_SIZE(trips), NULL,
			&zone_ops, &zone_params, 250 / speed, 2000 / speed);
	if (IS_ERR(zone)) {
		thermal_cooling_device_unregister(clock_dev);
		return PTR_ERR(zone);
	}
	return thermal_zone_device_enable(zone);
}

static void __exit boxsim_exit(void)
{
	thermal_zone_device_unregister(zone);
	thermal_cooling_device_unregister(clock_dev);
}

module_init(boxsim_init);
module_exit(boxsim_exit);
MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("Heat model of a pretend box behind a thermal zone");
```

```c title="thermal_log.c"
/* Log throughput next to temperature, trip margin and cooling states.
 * usage: thermal_log <seconds per line> <lines> <frames file> [sysfs root]
 * The application under test writes "<frames so far> <its time in ms>". */
#include <glob.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static const char *root = "/sys/class/thermal";

static int read_text(const char *path, char *buf, size_t n) {
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    char *ok = fgets(buf, (int)n, f);
    fclose(f);
    if (!ok) return -1;
    buf[strcspn(buf, "\n")] = '\0';
    return 0;
}

static int read_long(const char *path, long *v) {
    char b[32];
    return read_text(path, b, sizeof b) == 0 && sscanf(b, "%ld", v) == 1 ? 0 : -1;
}

/* temperature, and the distance to each trip, in degrees Celsius */
static int print_zone(const char *zone) {
    char p[512], type[64] = "?", trip[32];
    long t, limit;
    snprintf(p, sizeof p, "%s/type", zone);
    read_text(p, type, sizeof type);
    snprintf(p, sizeof p, "%s/temp", zone);
    if (read_long(p, &t) != 0) { printf("  %s unreadable", type); return -1; }
    printf("  %s %5.1f", type, t / 1000.0);
    for (int i = 0; ; i++) {
        snprintf(p, sizeof p, "%s/trip_point_%d_temp", zone, i);
        if (read_long(p, &limit) != 0) break;
        snprintf(p, sizeof p, "%s/trip_point_%d_type", zone, i);
        if (read_text(p, trip, sizeof trip) != 0) strcpy(trip, "?");
        printf(" %s%+.1f", trip, (t - limit) / 1000.0);
    }
    return 0;
}

static void print_cooler(const char *dev) {
    char p[512], type[64] = "?";
    long cur, max;
    snprintf(p, sizeof p, "%s/type", dev);
    read_text(p, type, sizeof type);
    snprintf(p, sizeof p, "%s/cur_state", dev);
    if (read_long(p, &cur) != 0) return;
    snprintf(p, sizeof p, "%s/max_state", dev);
    if (read_long(p, &max) == 0 && max > 0) printf("  %s %ld/%ld", type, cur, max);
}

int main(int argc, char **argv) {
    if (argc < 4) { fprintf(stderr, "usage: thermal_log <s> <lines> <frames file> [root]\n"); return 2; }
    double period = atof(argv[1]);
    if (argc > 4) root = argv[4];
    char pz[256], pc[256], b[128];
    snprintf(pz, sizeof pz, "%s/thermal_zone*", root);
    snprintf(pc, sizeof pc, "%s/cooling_device*", root);
    glob_t z = {0}, c = {0};
    if (glob(pz, 0, NULL, &z) != 0) { fprintf(stderr, "no thermal zone under %s\n", root); return 1; }
    glob(pc, 0, NULL, &c);

    double f0, ms0, f1, ms1;
    if (read_text(argv[3], b, sizeof b) != 0 || sscanf(b, "%lf %lf", &f0, &ms0) != 2) { perror(argv[3]); return 1; }
    for (int i = 0; i < atoi(argv[2]); i++) {
        struct timespec ts = { (time_t)period, (long)((period - (time_t)period) * 1e9) };
        nanosleep(&ts, NULL);
        if (read_text(argv[3], b, sizeof b) != 0 || sscanf(b, "%lf %lf", &f1, &ms1) != 2 || ms1 <= ms0) continue;
        printf("%6.0f s %5.1f fps", ms1 / 1000, (f1 - f0) * 1000 / (ms1 - ms0));
        for (size_t k = 0; k < z.gl_pathc; k++) print_zone(z.gl_pathv[k]);
        for (size_t k = 0; k < c.gl_pathc; k++) print_cooler(c.gl_pathv[k]);
        printf("\n");
        fflush(stdout);
        f0 = f1; ms0 = ms1;
    }
    globfree(&z); globfree(&c);
    return 0;
}
```

```makefile title="Makefile"
obj-m := boxsim.o
all: thermal_log
	$(MAKE) -C /lib/modules/$(shell uname -r)/build M=$(CURDIR) modules
thermal_log: thermal_log.c
	gcc -std=gnu11 -Wall -Wextra -O2 $< -o $@
```

</details>

## 정리

- 30초 벤치마크는 방열판이 아직 차가울 때의 속도입니다. 온도가 멈출 때까지 돌리고, 비교 간격은 방열판이 데워지는 시간에 맞춥니다.
- 멈추는 온도는 `공기 온도 + 열 저항 × 전력`입니다. 두 전력에서 재면 열 저항이 나오고, 그것으로 가장 더운 곳에서 쓸 수 있는 전력을 구합니다.
- `passive` trip은 클록을 낮추기 시작하는 온도입니다. 이 글의 상자는 센서가 아주 잘게 읽는 조건에서 그 온도를 지나 critical까지 올라갔습니다.
- 전력 한도를 미리 정하면 처리량이 일정합니다. Jetson에서는 `nvpmodel`이 그 일을 합니다.
- 측정에는 cooling 단계별 시간과 커널 버전을 함께 남깁니다.

다음 편은 [12-09: Jetson](/blog/embedded/modern-recipes/part12-09-jetson)입니다. 여기서 정한 전력 안에서 어느 작업을 어느 가속기에 맡길지 고릅니다.

## 관련 항목

- [PE 3-10: Thermal Throttling](/blog/embedded/performance-engineering/part3-10-thermal) — 온도 등급, trip 종류별 커널 동작, tracepoint
- [BSP Ch 14: Thermal과 Watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog) — device tree에 zone과 fan을 적는 법
- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — 같은 일을 더 적은 계산으로 하는 법
