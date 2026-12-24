---
title: "전력과 성능 선택 — 완료 기한과 race-to-idle 에너지 비교"
slug: "embedded/performance-engineering/part3-09-power-vs-performance"
date: 2026-04-25T09:08:00
description: "같은 작업을 같은 주기 안에 처리할 때 완료 기한과 총 에너지를 따로 비교하고, 복귀·진입 비용이 race-to-idle의 결론을 바꾸는 조건을 계산합니다."
series: "Embedded Performance Engineering"
seriesOrder: 27
tags: [power, dvfs, cpufreq, big-little, race-to-idle]
draft: false
topics: ["embedded"]
---

[주변장치 클록 편](/blog/embedded/performance-engineering/part3-08-peripheral-clock)에서는 클록 소스와 주파수가 통신 속도와 전류를 어떻게 바꾸는지 봤습니다. 이제 같은 작업을 느리게 처리할지, 빨리 끝내고 쉴지 결정해야 합니다. 낮은 전력으로 오래 실행하는 쪽과 높은 전력으로 짧게 실행하는 쪽 중 어느 쪽이 유리한지는 전력 숫자 하나로 정할 수 없습니다.

이 글은 C와 기본 단위를 아는 독자를 대상으로, **같은 작업의 완료 기한을 지키는 후보 중 한 주기의 총 에너지가 작은 것을 고르는 과정**을 다룹니다. 표의 전력·시간은 모두 계산을 위한 가정이며 특정 보드의 측정값이 아닙니다. 실제 보드에서 얻어야 할 입력과 Linux 설정을 읽는 위치를 뒤에서 연결합니다.

## 비교할 작업과 시간을 먼저 고정합니다

전력은 단위 시간에 쓰는 에너지이고, 일정한 전력 구간의 에너지는 전력에 시간을 곱한 값입니다. 1 W로 100 ms 실행하면 100 mJ입니다. 작업을 끝내고 쉬는 구간까지 포함해야, 빨리 끝내는 race-to-idle 전략과 계속 실행하는 전략을 같은 조건에서 비교할 수 있습니다.

예제의 작업은 같은 입력을 가진 센서 데이터 1블록 처리입니다. 매 100 ms에 한 작업이 도착하고, 주기의 시작을 0으로 놓습니다. 첫 비교의 완료 기한은 100 ms이며, 빠른 후보가 절약한 시간에는 다른 유용한 작업을 넣지 않고 대기한다고 가정합니다. 처리량이 달라져 한 후보가 더 많은 블록을 처리하는 비교는 여기서 제외합니다.

| 후보 | 실행 구간 | 대기 구간 | 한 주기 에너지 |
| --- | --- | --- | ---: |
| Slow | 1 W × 100 ms | 없음 | 100 mJ |
| Fast A | 5 W × 20 ms | 0.1 W × 80 ms | 108 mJ |
| Fast B | 3 W × 20 ms | 0.1 W × 80 ms | 68 mJ |

세 후보 모두 같은 1블록을 완료합니다. Fast A는 먼저 끝나도 더 많은 에너지를 쓰고, Fast B는 이 가정에서 32 mJ를 아낍니다. 실행 전력만 낮은 Slow나 실행 시간만 짧은 Fast를 무조건 고를 수 없는 이유입니다.

![같은 100 ms 구간에서 Slow는 1 W로 계속 실행하고 Fast A는 5 W로 20 ms 뒤 0.1 W로 대기하며 Fast B는 3 W로 20 ms 뒤 대기하는 전력·시간 넓이 비교](/images/blog/perf-eng/diagrams/part3-09-job-energy.svg)

각 행의 색칠한 넓이가 에너지입니다. 가로축과 세로축의 척도는 모든 행에서 같으며, 이 그림에는 복귀·진입 비용을 아직 넣지 않았습니다. 다음 계산에서는 이 두 구간도 100 ms 안에 배치합니다.

## 기한과 전환 비용이 선택을 바꿉니다

주기 길이는 다음 작업이 오는 간격이고, 데드라인은 현재 작업이 끝나야 하는 시점입니다. 둘이 같을 필요는 없습니다. 예를 들어 다음 작업이 100 ms 뒤에 오더라도 현재 결과가 30 ms 안에 필요하다면, Slow의 100 mJ는 후보로 삼을 수 없습니다.

절전 상태에서 시작한다면 복귀가 끝나야 작업을 실행할 수 있습니다. 아래 모델에서 완료 시점은 **복귀 시간 + 실행 시간**입니다. 작업을 마친 뒤 절전에 들어가는 시간은 이 작업의 완료 기한에는 넣지 않지만, 다음 주기 전에 끝나야 하므로 주기 예산에는 넣습니다. 다른 작업·인터럽트에 의한 지연은 모델 밖이며, 실제 적용 때 별도로 포함해야 합니다.

$$
T_{idle}=T_{window}-T_{wake}-T_{active}-T_{enter}
$$

$$
E_{window}=P_{wake}T_{wake}+P_{active}T_{active}+P_{enter}T_{enter}+P_{idle}T_{idle}
$$

전환 시간을 넣고도 대기 시간을 그대로 80 ms로 두면 한 주기가 100 ms를 넘습니다. Fast B에 복귀 2 ms와 진입 3 ms가 필요하다면 대기는 75 ms입니다. 두 전환 구간의 전력을 같게 놓고 바꾸면 다음처럼 손익 경계를 찾을 수 있습니다. 여기서도 모든 입력은 가정입니다.

| Fast B의 전환 구간 전력 | 실행 에너지 | 전환 에너지 | 대기 에너지 | 합계 |
| --- | ---: | ---: | ---: | ---: |
| 6.4 W | 60 mJ | 32 mJ | 7.5 mJ | 99.5 mJ |
| 6.5 W | 60 mJ | 32.5 mJ | 7.5 mJ | 100 mJ |
| 6.6 W | 60 mJ | 33 mJ | 7.5 mJ | 100.5 mJ |

Slow와 같아지는 전환 에너지의 상한은 `100 − 60 − 7.5 = 32.5 mJ`입니다. 전환이 없을 때의 절약분 32 mJ와 다른 이유는, 전환 5 ms가 원래 대기에서 쓰던 0.5 mJ도 대체하기 때문입니다. 전환의 시간이 이미 실행 시간 측정에 포함됐다면 다시 더하지 않도록 측정 경계도 맞춰야 합니다.

이 Fast B의 완료 시점은 22 ms입니다. 30 ms 기한에는 맞지만, 복귀만 11 ms가 걸리면 완료가 31 ms가 되어 에너지가 더 적더라도 제외해야 합니다. 기한을 놓친 결과는 더 긴 주기로 나눠 평균 전력을 낮춰도 이 작업의 성공 결과가 되지 않습니다.

## 후보를 같은 조건으로 계산하는 모듈

다음 `job-energy.mjs`는 보드 제어 코드가 아니라 **호스트에서 가정 입력을 비교하는 계산 도구**입니다. 별도 보드 없이 표를 재계산할 수 있도록 Node.js를 씁니다. `job`에는 작업·완료량·주기·기한을, `mode`에는 같은 작업의 실행과 두 전환·대기 전력을 전달합니다. 이 모델은 0 < 완료 기한 ≤ 주기인 경우를 다룹니다. 단위는 시간 ms와 전력 W이므로 곱의 단위는 mJ입니다.

작업 식별자 `work`와 완료량 `units`가 다르면 비교를 거절합니다. 이는 입력 기록의 실수를 잡는 검사이며, 실제 두 프로그램이 같은 일을 했는지는 입력·출력 검사를 통해 따로 확인해야 합니다. 모델의 기한 판정은 다른 작업의 간섭이 없다는 가정 안에서만 성립합니다.

```js title="job-energy.mjs"
export function evaluate(job, mode) {
  for (const key of ['windowMs', 'deadlineMs', 'units']) {
    if (!Number.isFinite(job[key]) || job[key] <= 0)
      throw new RangeError(`invalid job ${key}`);
  }
  if (typeof job.work !== 'string' || job.work.length === 0 ||
      job.deadlineMs > job.windowMs) throw new RangeError('invalid job');
  if (mode.work !== job.work || mode.units !== job.units)
    throw new RangeError('different completed work');
  for (const key of ['activeMs', 'activeW', 'idleW',
                     'wakeMs', 'wakeW', 'enterMs', 'enterW']) {
    if (!Number.isFinite(mode[key]) || mode[key] < 0)
      throw new RangeError(`invalid mode ${key}`);
  }
  const completionMs = mode.wakeMs + mode.activeMs;
  const occupiedMs = completionMs + mode.enterMs;
  if (!Number.isFinite(occupiedMs) || occupiedMs > job.windowMs)
    throw new RangeError('phases exceed window');
  const idleMs = job.windowMs - occupiedMs;
  const activeMJ = mode.activeW * mode.activeMs;
  const transitionMJ = mode.wakeW * mode.wakeMs + mode.enterW * mode.enterMs;
  const idleMJ = mode.idleW * idleMs;
  const totalMJ = activeMJ + transitionMJ + idleMJ;
  if (!Number.isFinite(totalMJ)) throw new RangeError('energy overflow');
  return {completionMs, idleMs, activeMJ, transitionMJ, idleMJ, totalMJ,
          meetsDeadline: completionMs <= job.deadlineMs};
}
```

기한을 놓친 후보는 계산 결과에 `meetsDeadline: false`가 남습니다. 반면 입력이 음수이거나 구간 합이 주기를 넘으면 `RangeError`로 거절합니다. ‘실행 가능한 후보지만 이번 기한을 못 맞춤’과 ‘비교 입력 자체가 잘못됨’을 구분하기 위한 선택입니다.

아래 호출은 원래 Fast B의 68 mJ를 계산합니다. 두 전환 구간은 0으로 명시하여 포함 여부를 숨기지 않았습니다.

```js title="compare-job.mjs"
import {evaluate} from './job-energy.mjs';

const job = {work: 'sensor-block-v1', units: 1,
             windowMs: 100, deadlineMs: 100};
const fastB = {work: job.work, units: 1, activeMs: 20, activeW: 3,
               idleW: 0.1, wakeMs: 0, wakeW: 0, enterMs: 0, enterW: 0};
console.log(evaluate(job, fastB));
```

출력은 완료 시점 20 ms, 대기 80 ms, 실행 60 mJ·전환 0 mJ·대기 8 mJ·합계 68 mJ입니다. 6.5 W의 손익 경계를 시험하려면 `wakeMs: 2, wakeW: 6.5, enterMs: 3, enterW: 6.5`로 바꿉니다. 반환된 완료 시점·대기 시간·구간별 에너지를 함께 보아야 최종 합계가 왜 달라졌는지 설명할 수 있습니다.

저장소 루트에서 다음 명령으로 본문의 두 파일을 추출하고 실행합니다. Node.js가 필요하며, 작업 폴더의 소스·결과·해시는 `report.json`에 기록합니다.

```bash
node scripts/verify-performance-power-choice.mjs
```

검사는 표의 세 후보와 전환 경계 양쪽, 기한의 직전·정확히 일치·직후를 비교합니다. 입력에서는 완료량 불일치, 다른 작업, 구간 초과, 음수·유한하지 않은 값도 거절하는지 확인합니다. 이는 모델의 계산과 판정 검증이며 전력을 측정하거나 Linux 설정을 바꾸는 실행이 아닙니다.

## 실제 보드에서는 어떤 입력을 얻어야 하나

DVFS(Dynamic Voltage and Frequency Scaling)는 전압과 주파수를 조절하는 방식입니다. 앞의 클록 편에서 본 동적 전력 식은 왜 전압을 바꾸는지 설명하지만, 한 작업이 끝나는 시간과 보드 전체 전력을 직접 주지는 않습니다. [Linux 6.12 Energy Model 문서](https://www.kernel.org/doc/html/v6.12/power/energy-model.html)도 전력 비용이 실제 단위 대신 추상 척도일 수 있음을 구분합니다. 추상 비용을 W처럼 넣어 실제 mJ로 해석하면 안 됩니다.

먼저 같은 입력과 출력·완료량을 고정하고, 각 설정에서 복귀부터 실행 완료까지의 시간을 기록합니다. 전력은 같은 전원 입력이나 같은 전원 영역에서 구간별로 측정합니다. 보드 입력 전력과 프로세스별 전력 추정치를 한 비교에 섞지 않으며, 이미 전환까지 포함한 구간을 다시 합산하지 않습니다.

Linux에서는 CPUFreq가 실행 중 성능 조절을, CPUIdle이 할 일이 없는 동안의 상태를 다룹니다. [CPUFreq 문서](https://www.kernel.org/doc/html/v6.12/admin-guide/pm/cpufreq.html)에 따르면 조절기(governor)는 필요한 처리 능력을 추정하는 알고리즘이고, 조절 드라이버(scaling driver)는 하드웨어 인터페이스를 다룹니다. 같은 성능 조절 인터페이스를 공유하는 CPU는 같은 정책(policy)에 묶일 수 있습니다. 따라서 이름이 같은 조절기를 골랐다는 사실만으로 두 시스템의 실행 전력·시간이 같아지지는 않습니다.

설정을 바꾸기 전에 다음 읽기 명령으로 사용 중인 드라이버와 조절기·공유 CPU를 확인합니다. `policy0`은 해당 정책 디렉터리가 있는 Linux 시스템을 전제로 합니다. 경로가 없다면 그 환경에서 이 인터페이스를 읽지 못한 것이며, 모든 가상 머신이나 모든 CPU가 성능 조절을 지원하지 않는다는 뜻으로 확대하지 않습니다.

```bash
cat /sys/devices/system/cpu/cpufreq/policy0/scaling_driver
cat /sys/devices/system/cpu/cpufreq/policy0/scaling_available_governors
cat /sys/devices/system/cpu/cpufreq/policy0/scaling_governor
cat /sys/devices/system/cpu/cpufreq/policy0/affected_cpus
```

주파수를 고정해 후보를 비교하려면 `userspace` 조절기를 씁니다. 이 조절기는 스스로 주파수를 바꾸지 않고, `scaling_setspeed`에 쓴 값(kHz)을 적용합니다. 비교가 끝나면 원래 조절기로 되돌립니다. 600000은 예시이며, 그 시스템이 지원하는 주파수로 바꿉니다.

```bash
P=/sys/devices/system/cpu/cpufreq/policy0
OLD=$(cat $P/scaling_governor)
echo userspace | sudo tee $P/scaling_governor
echo 600000 | sudo tee $P/scaling_setspeed   # kHz
cat $P/scaling_cur_freq                      # check before measuring
echo "$OLD" | sudo tee $P/scaling_governor   # restore
```

OPP(Operating Performance Point)는 주파수와 전압의 동작점입니다. 이 값과 전환 시간을 확보했다면 후보별 실행 시간을 측정하고, 그 설정에서 실제로 들어갈 수 있는 대기 상태를 확인합니다. 이 글에서는 Linux 조절기 변경·주파수 설정이나 실물 OPP 전환을 실행하지 않았습니다.

[CPUIdle 문서](https://www.kernel.org/doc/html/v6.12/admin-guide/pm/cpuidle.html)는 상태 선택에 쓰는 목표 체류 시간(target residency)과 복귀 지연 시간(exit latency)을 구분합니다. 목표 체류 시간은 더 얕은 상태 대신 그 상태를 썼을 때 에너지를 아낄 수 있는 최소 시간이며 진입 시간도 포함합니다. 복귀 지연 시간은 깨어나 다시 명령을 실행하기까지 걸리는 최대 시간입니다. 평균 대기 전력만 보고 깊은 상태를 고르면, 짧은 대기나 빠른 응답이 필요한 작업에는 맞지 않을 수 있습니다.

| 얻을 입력 | 비교에 쓰는 자리 |
| --- | --- |
| 같은 입력의 작업 시간과 완료량 | `activeMs`·`units` 및 출력 검사 |
| 같은 측정 경계의 구간별 전력 | `activeW`·`idleW`·`wakeW`·`enterW` |
| 복귀·진입 시간과 실제 적용 가능한 대기 상태 | 주기 구간 합·완료 시점·대기 시간 |
| 시작 온도·반복 결과와 온도 제한으로 인한 성능 변화 | 한 번의 낮은 에너지 관측을 지속 가능한 결과로 볼 수 있는지 판단 |

## 다음 비교로 이어가기

선택 순서는 같은 작업인지 확인하고, 주기 안에 모든 구간을 넣고, 완료 기한을 지킨 후보끼리 에너지를 비교하는 것입니다. 더 빠르게 끝나는 후보라도 전환 비용이나 대기 전력이 크면 손해가 되며, 에너지가 작아도 기한을 놓치면 선택할 수 없습니다. 특정 설정의 평균 전력만으로 두 판단을 대신하지 않습니다.

다음 [열 관리 편](/blog/embedded/performance-engineering/part3-10-thermal)에서는 발열과 온도 제한 때문에 성능이 달라지는 조건을 살펴봅니다. 이번에 얻은 짧은 실행의 전력·시간이 지속 부하에서도 유지되는지 확인하는 다음 단계입니다.

## 관련 항목

- [BSP 전원 관리](/blog/embedded/bsp/chapter13-power-management) — 보드의 동작점·대기 상태와 Linux 전원 관리 인터페이스가 연결되는 구성을 살펴봅니다.
- [WFI 경합과 절전 전환 비용](/blog/embedded/modern-recipes/part8-11-power-optimization) — 대기 직전 이벤트를 놓치는 경합과 주기 내 전하·에너지 예산을 확인합니다. 이 글은 그 대기 구현보다 작업 완료 기한을 지킨 후보 사이의 선택에 초점을 둡니다.
