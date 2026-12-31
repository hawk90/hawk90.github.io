---
title: "Thermal Throttling 분석 — Junction Temp·Trip Point·냉각"
slug: "embedded/performance-engineering/part3-10-thermal"
date: 2026-04-25T09:09:00
description: "같은 벤치마크가 몇 분 뒤 느려졌을 때 클록 때문인지, 그 클록을 온도가 낮췄는지 기록으로 가려내고, 결과에 무엇을 함께 남길지 정합니다. STM32 펌웨어로 직접 식히는 코드도 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 28
tags: [thermal, throttle, sensor, junction-temp]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **몇 분 뒤에 느려졌다고 모두 열 때문은 아닙니다.** 같은 일을 되풀이하며 걸린 시간, CPU cycle, 온도, 냉각 단계를 한 줄에 적으면 클록이 낮아졌는지, 그 클록을 온도가 낮췄는지 가릴 수 있습니다.

## 어떤 문제를 푸는가

영상 처리 함수를 최적화하고 보드에서 쟀더니 한 번에 2.0초였습니다. 보고서에 적고 밤새 돌려 두었는데, 아침에 보니 한 번에 2.5초씩 걸리고 있습니다. 코드는 그대로입니다. 어느 숫자가 맞을까요?

칩은 뜨거워지면 스스로 속도를 낮춥니다. 이것을 열 스로틀링(thermal throttling)이라고 합니다. 더운 날 달리던 사람이 쓰러지지 않으려고 걷는 것과 같습니다. 그렇다면 2.0초는 뛸 때의 기록, 2.5초는 오래 갈 때의 기록입니다. 둘 다 맞지만 답하는 질문이 다릅니다.

하지만 2.5초의 원인이 열이라는 것은 아직 짐작입니다. 밤에 백업이 돌았을 수도 있고, 메모리가 모자랐을 수도 있습니다. 이 글은 다음 순서로 확인합니다.

1. 정말 클록이 낮아져서 느려졌는가
2. 그 클록을 온도가 낮췄는가
3. 결과를 어떻게 적어야 다른 사람이 믿을 수 있는가

[3-09](/blog/embedded/performance-engineering/part3-09-power-vs-performance)에서 짧게 잰 값이 오래 돌려도 유지되는지 확인하는 단계이기도 합니다.

## 시간·cycle·온도를 한 줄에 적습니다

한 번 실행에 2~10초쯤 걸리는 작업을 되풀이하면서 실행마다 한 줄씩 남깁니다. `perf stat`으로 세 값을 얻고, 실행이 끝난 직후 가장 뜨거운 센서와 켜져 있는 냉각 장치를 읽습니다.

```sh title="heatlog.sh"
#!/bin/sh
# heatlog.sh - run one command again and again, log its speed next to the heat
# usage: heatlog.sh RUNS command [args...]
SYS=${SYS:-/sys/class/thermal}
runs=$1; shift
out=$(mktemp) || exit 1
trap 'rm -f "$out"' EXIT
echo "run  wall_ms   cpu_ms  Mcycles   GHz  max_C  cooling"
i=1
while [ "$i" -le "$runs" ]; do
    perf stat -x ';' -o "$out" -e duration_time,task-clock,cycles -- "$@" >/dev/null || exit 1
    # hottest zone, and every cooling device that is active right now
    temp=$(cat "$SYS"/thermal_zone*/temp 2>/dev/null | sort -n | tail -1)
    cool=$(for d in "$SYS"/cooling_device*; do
        [ -r "$d/cur_state" ] || continue
        n=$(cat "$d/cur_state")
        [ "$n" -gt 0 ] && printf '%s=%s ' "$(cat "$d/type")" "$n"
    done)
    awk -F ';' -v i="$i" -v t="${temp:-}" -v c="${cool:-none}" '
        $3 ~ /duration_time/ { wall = $1 / 1e6 }     # ns to ms
        $3 ~ /task-clock/    { cpu = $1 }            # already in ms
        $3 ~ /cycles/        { cyc += $1 / 1e6 }          # one row per core type
        END {
            ghz = (cpu > 0) ? cyc / cpu : 0  # Mcycles per ms
            deg = (t == "") ? "-" : sprintf("%.1f", t / 1000)
            printf "%3d %8.0f %8.0f %8.0f  %4.2f  %5s  %s\n", i, wall, cpu, cyc, ghz, deg, c
        }' "$out"
    i=$((i + 1))
done
```

코어를 고정해서 씁니다. 코어가 여러 종류인 SoC(big.LITTLE)에서는 작업이 작은 코어로 옮겨 가도 느려지기 때문입니다. 어느 코어가 큰지는 `/sys/devices/system/cpu/cpuN/cpu_capacity`에서 봅니다.

```bash
sh heatlog.sh 200 taskset -c 4 ./my_benchmark | tee heat.log
```

출력은 이런 모양입니다.

```text
run  wall_ms   cpu_ms  Mcycles   GHz  max_C  cooling
  1     2000     2000     6000  3.00   66.0  none
  2     2000     2000     6000  3.00   71.0  none
  3     2500     2500     6000  2.40   86.0  cpufreq-cpu4=2
  4     2500     2500     6000  2.40   86.0  cpufreq-cpu4=2
```

보드에서 잰 값이 아닙니다. 미리 정한 숫자를 내놓는 가짜 `perf`와 센서 파일로 계산과 출력 형식만 확인했습니다. `perf`의 `cycles`가 한 줄인 경우와 코어 종류마다 나뉘는 경우를 모두 시험했습니다.

### 클록이 낮아졌는지 가려냅니다

`GHz` 열은 cycle을 CPU 시간으로 나눈 값, 곧 **일하는 동안의 평균 클록**입니다. 위의 출력에서 첫 줄은 6,000 M cycle에 2.0초라서 3.0 GHz이고, 셋째 줄은 같은 6,000 M cycle에 2.5초라서 2.4 GHz입니다. 할 일의 양은 그대로인데 1초에 뛰는 횟수가 줄었습니다.

다른 원인은 다른 열을 움직입니다.

| 처음과 비교해 달라진 열 | 뜻 | 다음에 볼 것 |
|---|---|---|
| `GHz`가 낮아지고 `Mcycles`는 비슷하거나 줄어듦 | 클록이 낮아짐 | 누가 낮췄는지(다음 절) |
| `Mcycles`가 늘고 `GHz`는 그대로 | 같은 일에 cycle이 더 듦 | 캐시 미스, 다른 코어와의 메모리 경합, 낮아진 메모리 클록 |
| `wall_ms`만 늘고 `cpu_ms`는 그대로 | CPU를 못 받고 기다림 | 다른 태스크, I/O, 식히려고 커널이 끼워 넣은 쉬는 시간(idle injection) |

첫 줄에서 `Mcycles`가 줄어들 수도 있는 것은 메모리 때문입니다. DRAM을 기다리는 시간은 CPU 클록과 거의 상관이 없으므로, CPU가 느려지면 같은 시간이 더 적은 cycle로 세어집니다. 그래서 클록이 20% 낮아지면 계산만 하는 코드는 앞의 예처럼 시간이 25% 늘지만, 메모리를 많이 읽는 코드는 그보다 적게 늘어납니다.

`GHz`가 0.00이면 `cycles`를 세지 못한 것입니다. 하드웨어 카운터를 넘겨주지 않는 VM에서 흔합니다. 코어 종류가 둘 이상인 CPU에서는 `perf`가 종류마다 `cycles`를 한 줄씩 적고, 쓰지 않은 쪽은 `<not counted>`로 남깁니다. 스크립트는 이 줄들을 더합니다. 직접 읽을 때는 고정한 코어의 줄을 봅니다.

### 온도가 낮췄는지 가려냅니다

클록은 온도 말고도 전력 한도, 주파수 governor, 배터리 정책이 낮춥니다. `cooling` 열로 나눕니다.

- **`cpufreq-cpu4=2`처럼 이름과 단계가 보임**: 커널이 온도를 보고 클록 상한을 낮췄습니다. 0은 냉각 없음이고 클수록 더 낮춘 것입니다. 이 열에는 모든 냉각 장치가 나오므로 두 가지를 확인합니다. 이름의 CPU가 **내가 고정한 코어와 같은 묶음**인지는 `/sys/devices/system/cpu/cpu4/cpufreq/affected_cpus`에서 봅니다. 팬도 냉각 장치라서 여기에 나오지만 클록을 낮추지는 않습니다. 다른 묶음이나 팬만 보이면 `none`과 같이 다룹니다.
- **`none`인데 `GHz`가 낮음**: 실행이 끝난 순간에는 커널이 낮추고 있지 않았습니다. 실행 중에 잠깐 낮췄을 수는 있으니 아래의 tracepoint로 확인합니다. 거기에도 없으면 `scaling_governor`와 `scaling_max_freq`를 봅니다. 펌웨어나 하드웨어가 커널 모르게 낮추는 칩도 있습니다. Intel CPU라면 고정한 코어의 `/sys/devices/system/cpu/cpuN/thermal_throttle/`에서 `core_throttle_count`와 `package_throttle_count`가 늘었는지 확인합니다.

단계가 바뀔 때마다 기록하려면 root로 tracepoint를 켭니다.

```bash
cd /sys/kernel/tracing
echo 1 > events/thermal/thermal_zone_trip/enable   # printed on every check while at or above a trip
echo 1 > events/thermal/cdev_update/enable         # a cooling device got a new state
cat trace_pipe                                     # stop with Ctrl-C
echo 0 > events/thermal/thermal_zone_trip/enable
echo 0 > events/thermal/cdev_update/enable
```

`CONFIG_THERMAL_STATISTICS`를 켠 커널이라면 `cooling_deviceN/stats/time_in_state_ms`에 단계별로 머문 시간도 쌓입니다.

### 식혀 보면 확실해집니다

온도와 클록이 함께 움직였다는 것만으로는 원인이라고 하기에 조금 모자랍니다. **온도만 바꿔 봅니다.** 같은 명령을 선풍기 바람을 쐬며 다시 돌립니다. 느려지는 시점이 늦어지거나 사라지면 열이 원인입니다. 그대로라면 전력 한도처럼 온도와 무관한 제한을 의심합니다.

### 확인할 수 없는 환경도 있습니다

VM에서는 이 실험을 할 수 없습니다. Apple M2 Pro 위의 Debian 13 arm64 게스트(커널 6.12.116)에는 온도 센서가 하나도 없고 클록 조절도 없었습니다.

```text
# ls /sys/class/thermal/
cooling_device0  cooling_device1  ...  cooling_device7
# cat /sys/class/thermal/cooling_device0/{type,cur_state,max_state}
Processor
0
0
# ls /sys/devices/system/cpu/cpu0/cpufreq
ls: cannot access '/sys/devices/system/cpu/cpu0/cpufreq': No such file or directory
```

`max_state`가 0이면 낮출 단계가 없는 장치입니다. 호스트가 뜨거워져 느려져도 게스트에서는 까닭을 알 수 없습니다. macOS에서는 `pmset -g therm`이 CPU 속도에 영향을 준 열 상태를 보여 줍니다. 커널의 판단 과정만 보고 싶다면 [Modern Recipes 12-08](/blog/embedded/modern-recipes/part12-08-thermal)의 가상 상자를 씁니다.

## 커널은 온도마다 다른 일을 합니다

Linux는 온도 센서 하나를 thermal zone으로, 행동을 시작할 온도를 trip point로 나타냅니다. `/sys/class/thermal/thermal_zoneN/`의 `trip_point_M_temp`와 `trip_point_M_type`에서 읽습니다. 단위는 1/1000 °C라서 `85000`이 85 °C입니다. 내 보드의 값은 한 번에 볼 수 있습니다.

```bash
grep . /sys/class/thermal/thermal_zone*/trip_point_*_{type,temp}
```

종류마다 커널이 하는 일이 다릅니다(v6.12 `drivers/thermal/thermal_core.c`).

| 종류 | 커널이 하는 일 | 측정에 미치는 영향 |
|---|---|---|
| `passive` | governor가 클록 상한 같은 냉각 단계를 올림(473~474행에서 시작) | 느려짐 |
| `active` | governor가 팬 같은 냉각 장치의 단계를 올림 | 속도는 그대로, 소음과 전력이 늘어남 |
| `hot` | 드라이버가 등록한 `ops.hot`이 있을 때만 부름(`handle_critical_trips()`) | 드라이버에 달림 |
| `critical` | `ops.critical`을 부름. 기본은 `thermal_zone_device_critical()`이고, 이 함수가 `hw_protection_shutdown()`으로 시스템을 끔 | 측정이 끊김 |

**클록을 낮추는 것은 `hot`이 아니라 `passive`입니다.** 이름만 보고 `hot`에 가까운지 살피면 이미 느려진 뒤입니다.

한 단계에 몇 MHz가 낮아지는지는 칩마다 다릅니다. CPU의 냉각 장치는 그 칩의 주파수 표에서 한 칸씩 내려가고(`cpufreq_cooling.c` 491~493행), 단계 수도 표의 길이로 정해집니다. 기본 governor인 `step_wise`는 온도가 trip 위에서 오르면 단계를 한 칸 올립니다. 언제 다시 내리는지는 커널 버전에 따라 다르고, 온도가 passive trip 근처에 머물 때 속도가 오르내리는 까닭이 됩니다. 이 움직임은 [12-08](/blog/embedded/modern-recipes/part12-08-thermal)에서 그래프로 봅니다.

> ⚠️ `critical`에서 커널의 정상 종료가 실패하면 강제로 꺼지지 않을 수 있습니다.

강제로 끄기까지의 시간인 `CONFIG_THERMAL_EMERGENCY_POWEROFF_DELAY_MS`의 기본값은 0이고, 0은 강제로 끄지 않는다는 뜻입니다. 정상 종료에 걸리는 시간을 재서 그보다 긴 값을 넣습니다. trip point를 device tree에 적는 방법은 [BSP Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에 있습니다.

## 그 온도는 어디의 온도인가

로그에 85 °C가 찍혔습니다. 데이터시트에는 최대 125 °C라고 적혀 있습니다. 40 °C나 남았을까요? **같은 곳의 온도인지** 먼저 봅니다.

![보드 위 패키지 안에 다이가 있는 단면. 칩 안 센서는 다이의 접합부 온도를, 열전대는 패키지 윗면 온도를 재고, 주변 공기 온도는 칩에서 떨어진 곳의 온도다](/images/blog/perf-eng/diagrams/part3-10-where-temp.svg)

- **접합부 온도**(junction temperature, T_J)는 트랜지스터가 있는 다이의 온도입니다. 칩 안의 센서와 커널의 trip point는 대개 이쪽을 봅니다. Intel Core i7-12700의 `TJUNCTION` 100 °C도 이 값입니다([제품 사양](https://www.intel.com/content/www/us/en/products/sku/134591/intel-core-i712700-processor-25m-cache-up-to-4-90-ghz/specifications.html)).
- **주변 온도**(ambient temperature, T_A)는 칩 둘레 공기의 온도입니다. 자동차용 반도체 인증 AEC-Q100 Rev-J의 등급은 이쪽입니다(1.3.4절 표 1). Grade 0은 −40~150 °C, 1은 −40~125 °C, 2는 −40~105 °C, 3은 −40~85 °C입니다.

앞의 125 °C가 Grade 1의 주변 온도라면 로그의 85 °C와 바로 뺄 수 없습니다. 칩이 일하는 동안 다이는 늘 공기보다 뜨겁습니다.

### 공기 온도에서 다이 온도를 계산하지 않습니다

데이터시트에는 다이에서 공기까지의 열 저항 RθJA가 있고, 이것으로 $T_J = T_A + R_{\theta JA} \times P$를 계산하는 경우가 많습니다. Texas Instruments의 [SPRA953D](https://www.ti.com/lit/an/spra953d/spra953d.pdf) 1.1절은 이것을 잘못된 사용으로 꼽습니다. RθJA는 표준 시험 보드에서 잰 값인데, 그 시험에서는 칩이 낸 열의 70~95%가 패키지 표면이 아니라 **시험 보드로** 빠져나갑니다. 내 보드는 구리 면적도 층수도 다르므로 결과가 크게 틀립니다. RθJA는 같은 조건에서 잰 패키지끼리 비교할 때 씁니다.

칩 안에 센서가 없다면 패키지 윗면 가운데에 열전대를 붙이고 다음 식을 씁니다(같은 문서 3절). $\Psi_{JT}$는 윗면과 다이의 온도 차를 칩 전체 전력으로 나눈 값으로, 데이터시트에 있습니다.

$$
T_J = T_{\text{윗면}} + \Psi_{JT} \times P
$$

플라스틱 패키지의 $\Psi_{JT}$는 보통 0.5~2 °C/W입니다. 3 W를 쓰는 칩의 윗면이 80 °C라면 다이는 81.5~86 °C입니다. 이 값도 보드와 바람에 따라 달라지므로 여유를 둡니다.

## MCU에서는 펌웨어가 governor입니다

Linux가 없는 STM32F407에서는 온도를 읽고 클록을 낮추는 일을 펌웨어가 합니다.

### 센서는 공장 보정값으로 읽습니다

칩 안 센서의 전압은 온도에 따라 곧게 변하지만, RM0090 13.10절에 따르면 같은 전압이 나타내는 온도가 칩끼리 45 °C까지 어긋날 수 있습니다. 그래서 ST는 칩마다 30 °C와 110 °C에서 잰 값을 `0x1FFF7A2C`와 `0x1FFF7A2E`에 적어 둡니다. LL 드라이버의 매크로가 이 두 점을 직선으로 이어 °C로 바꿉니다.

```c
/* hadc1: ADC1, 12-bit, one conversion of ADC_CHANNEL_TEMPSENSOR.
   3300: VDDA of the board in mV. */
bool read_temp_c(int32_t *temp_c)
{
    if (HAL_ADC_Start(&hadc1) != HAL_OK) return false;
    if (HAL_ADC_PollForConversion(&hadc1, 10) != HAL_OK) return false;
    *temp_c = __LL_ADC_CALC_TEMPERATURE(3300, HAL_ADC_GetValue(&hadc1),
                                        LL_ADC_RESOLUTION_12B);
    return true;
}
```

채널의 샘플링 시간은 데이터시트에 적힌 온도 센서의 최솟값보다 길게 잡습니다(RM0090 13.10절). 짧으면 값이 틀리는데 오류는 나지 않습니다. 첫 인자 3300은 실제 기준 전압(mV)으로 바꿉니다.

보정값 자체에도 ±5 °C의 오차가 있습니다. RM0090도 이 센서가 절대 온도보다 온도의 **변화**를 보는 데 알맞다고 적습니다. 105 °C에서 반드시 꺼야 한다면 외부 센서를 붙입니다. HAL 드라이버 v1.8.3에서 이 매크로는 F429, F439, F479에는 정의되지 않습니다. 110 °C 보정값이 없는 칩이라 데이터시트의 대푯값으로 계산하는 다른 매크로(`__LL_ADC_CALC_TEMPERATURE_TYP_PARAMS`)를 씁니다.

### 클록을 낮추면 통신 속도도 바뀝니다

뜨거워지면 AHB 분주기로 CPU 클록(HCLK)을 절반으로 낮춥니다. 두 가지를 조심합니다.

첫째, 낮추는 온도와 되돌리는 온도를 다르게 둡니다. 85 °C 하나로 정하면 85 °C 근처에서 클록이 계속 오르내립니다. 둘째, UART와 타이머의 클록은 HCLK를 다시 나눈 것입니다. HCLK만 절반으로 낮추면 115200 baud로 맞춘 UART가 57600으로 나갑니다. 그래서 APB 분주기를 함께 바꿔 주변장치 클록을 지킵니다.

```c title="clock_guard.c"
#include <stdbool.h>
#include "stm32f4xx_hal.h"

/* Example limits for a 168 MHz STM32F407. Set them from your product's rating. */
#define HOT_C   85
#define COOL_C  75

/* Call about once a second. Halve HCLK when hot, restore it only after cooling. */
void clock_guard(int32_t temp_c)
{
    static bool slow;
    bool want = slow ? (temp_c > COOL_C) : (temp_c > HOT_C);
    if (want == slow) return;

    RCC_ClkInitTypeDef clk;
    uint32_t latency;
    HAL_RCC_GetClockConfig(&clk, &latency);
    clk.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
    clk.AHBCLKDivider  = want ? RCC_SYSCLK_DIV2 : RCC_SYSCLK_DIV1;
    clk.APB1CLKDivider = want ? RCC_HCLK_DIV2 : RCC_HCLK_DIV4;   /* stays 42 MHz */
    clk.APB2CLKDivider = want ? RCC_HCLK_DIV1 : RCC_HCLK_DIV2;   /* stays 84 MHz */
    if (HAL_RCC_ClockConfig(&clk, latency) == HAL_OK) slow = want;
}
```

APB1의 타이머는 전과 같은 84 MHz로 셉니다. **APB2의 타이머(TIM1, TIM8~11)는 168에서 84 MHz로 절반이 됩니다.** 타이머 클록은 분주비가 1이면 APB 클록과 같고, 아니면 두 배이기 때문입니다(RM0090 7.2절). 모터 제어 신호(PWM)를 TIM1로 만든다면 분주값을 함께 고칩니다.

`HAL_RCC_ClockConfig()`는 바꾸는 도중에 APB 클록을 HCLK의 1/16까지 잠시 낮춥니다. 전송이 없을 때 부릅니다.

### SysTick도 함께 느려집니다

`RCC->CFGR`의 분주 비트를 직접 고치지 않고 HAL을 부르는 까닭이 하나 더 있습니다. 이 함수는 `SystemCoreClock`을 다시 계산하고 `HAL_InitTick()`으로 HAL의 1 ms 타이머를 새 클록에 맞춥니다. 직접 고쳐 HCLK만 절반이 되면 `HAL_Delay(100)`이 200 ms를 기다립니다.

> ⚠️ RTOS의 틱은 HAL이 맞춰 주지 않을 수 있습니다.

FreeRTOS는 스케줄러를 시작할 때 SysTick의 재시작 값을 [한 번만 적습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.1.0/portable/GCC/ARM_CM4F/port.c#L814-L832). HAL의 시간을 다른 타이머로 옮긴 프로젝트라면 `HAL_InitTick()`은 그 타이머만 고칩니다. SysTick은 옛 값을 그대로 세므로 1 ms 틱이 2 ms가 되고 모든 `vTaskDelay()`가 두 배로 길어집니다. 이때는 클록을 바꾼 뒤 `SysTick->LOAD`도 새 `SystemCoreClock`에 맞춰 다시 적습니다.

### 절반으로도 모자랄 때를 정해 둡니다

클록을 낮춰도 온도가 계속 오르면 `clock_guard()`는 더 할 일이 없습니다. 더 높은 온도를 하나 더 정하고, 넘으면 모터나 히터 같은 출력을 끄고 제품의 안전 상태로 갑니다. `read_temp_c()`가 `false`를 돌려주면 시원한 것이 아니라 **뜨거운 것으로 다룹니다.** 센서를 못 읽는 동안에는 낮은 클록을 유지하고, 계속 실패하면 역시 안전 상태로 갑니다.

두 코드는 STM32F407용으로 컴파일했고 보드에서 실행하지는 않았습니다. 85와 75는 예로 든 값입니다.

## 마감이 있는 태스크는 낮은 클록으로 계산합니다

1 ms마다 끝나야 하는 태스크가 최고 클록에서 0.6 ms 걸린다고 합시다. 메모리를 거의 기다리지 않는 코드라면 클록이 절반일 때 1.2 ms가 걸려 마감을 넘깁니다. 서늘한 책상에서는 며칠을 돌려도 드러나지 않습니다.

그래서 최악 실행 시간은 **온도 제한이 낮출 수 있는 가장 낮은 클록**에서 잽니다. Linux라면 `/sys/devices/system/cpu/cpuN/cpufreq/scaling_available_frequencies`에서 가장 낮은 값을 찾습니다. CPU의 냉각 장치는 주파수 표를 한 칸씩 내려가므로 마지막 단계가 그 값입니다. 이 파일이 없는 드라이버라면 `cpuinfo_min_freq`를 봅니다. `scaling_max_freq`를 그 값으로 낮춰 재고, 끝나면 되돌립니다.

```bash
# as root
P=/sys/devices/system/cpu/cpu4/cpufreq
old=$(cat $P/scaling_max_freq)
cat $P/cpuinfo_min_freq > $P/scaling_max_freq    # or the lowest value from the list
taskset -c 4 ./my_benchmark
echo "$old" > $P/scaling_max_freq                # restore
```

이 명령은 보드에서 실행해 보지 않았습니다. 재는 동안 `scaling_cur_freq`를 읽어 정말 낮아졌는지 확인합니다. 그 클록에서 마감을 못 지키면 일을 줄이거나 방열을 키웁니다.

> ⚠️ 중요한 코어를 냉각 장치에서 빼면 클록은 지켜도 보호 장치가 하나 사라집니다.

그 코어가 계속 열을 내면 다음에 닿는 것은 시스템을 끄는 `critical`입니다. 뺀다면 가장 더운 환경에서 오래 돌려 `critical`에 닿지 않는지 확인합니다.

## 결과에 함께 남길 것

처음의 질문으로 돌아갑니다. 2.0초와 2.5초를 이렇게 적으면 둘 다 쓸 수 있습니다.

| 남길 것 | 까닭 |
|---|---|
| 처음 몇 번의 중앙값과, 온도가 더 오르지 않을 때의 중앙값 | 짧게 쓰는 제품과 계속 쓰는 제품의 답이 다름 |
| 주변 온도, 케이스와 팬의 상태 | 같은 보드도 25 °C 책상과 45 °C 상자에서 다름 |
| 두 구간의 평균 `GHz`와 냉각 단계 | 느려진 까닭을 다시 확인할 수 있음 |
| 시작할 때의 온도 | 앞 실험의 열이 남아 있으면 첫 값부터 느림 |

코드 두 판을 비교할 때도 같습니다. A를 먼저 재고 이어서 B를 재면 B는 뜨거운 칩에서 돕니다. A와 B를 번갈아 재거나, 매번 같은 온도까지 식힌 뒤 시작합니다.

데이터시트의 전력값은 이 표를 대신하지 못합니다. i7-12700의 사양에는 Processor Base Power 65 W와 Maximum Turbo Power 180 W가 따로 있습니다. 내 케이스가 몇 W까지 식히는지에 따라 오래 유지하는 속도가 달라집니다.

## 정리

- 느려졌으면 `GHz`와 `Mcycles`를 먼저 나눕니다. `GHz`가 그대로라면 CPU 클록은 원인이 아닙니다. 그래도 열이 쉬는 시간을 끼워 넣거나 메모리와 GPU의 클록을 낮췄을 수 있으니 `wall_ms`와 냉각 장치의 이름까지 봅니다.
- `GHz`가 낮고 내 코어의 `cpufreq-` 단계가 올라가 있으면 커널이 온도 때문에 낮춘 것입니다. 식혀서 다시 재면 확실해집니다.
- 온도 값은 다이, 패키지 윗면, 공기 가운데 어디의 값인지 맞춘 뒤에 비교합니다.
- MCU에서 클록을 낮출 때는 APB 분주기와 타이머까지 함께 계산합니다.
- 결과에는 처음 값과 뜨거워진 뒤의 값을 조건과 함께 적습니다.

다음 [3-11: CXL Interconnect 분석](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)에서는 CPU 밖의 카드로 눈을 돌려, 서버 메모리를 통째로 복사할지 필요한 곳만 읽을지 계산합니다.

## 관련 항목

- [Modern Recipes 12-08: Edge Thermal Management](/blog/embedded/modern-recipes/part12-08-thermal) — 가상 상자로 온도 곡선을 그리고 전력 한도를 고르는 방법
- [BSP Ch 14: BSP Thermal과 Watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog) — device tree의 trip point와 외부 센서
- [3-09: 전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance) — 빨리 끝내고 쉴지, 느리게 갈지

## 참고 자료

- Linux v6.12 [`thermal_core.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/thermal_core.c), [`cpufreq_cooling.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/cpufreq_cooling.c), [`gov_step_wise.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/gov_step_wise.c), [`therm_throt.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/thermal/intel/therm_throt.c)
- Linux v6.12 [`sysfs-class-thermal`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-class-thermal) — 속성 이름과 단위
- TI [SPRA953D](https://www.ti.com/lit/an/spra953d/spra953d.pdf), *Semiconductor and IC Package Thermal Metrics* — 1.1절, 3절
- AEC-Q100 Rev-J(2023-08-11) — 1.3.4절 표 1
- STM32F407 RM0090 Rev 23 — 7.2절(클록), 7.3.3절(분주기), 13.10절(온도 센서)
- [stm32f4xx-hal-driver v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/tree/v1.8.3) — `stm32f4xx_ll_adc.h`, `stm32f4xx_hal_rcc.c`
