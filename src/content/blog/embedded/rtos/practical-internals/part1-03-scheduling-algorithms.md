---
title: "실시간 스케줄링 알고리즘 비교 — RR·Priority·EDF·RMS"
slug: "embedded/rtos/practical-internals/part1-03-scheduling-algorithms"
date: 2026-05-04T09:03:00
description: "모터·센서·로그 task에 우선순위를 어떻게 줄지, 같은 우선순위·중요한 순서·Rate Monotonic·EDF로 돌려 비교합니다. 로그가 무거워질 때 누가 먼저 마감을 놓치는지, 어디까지 늘려도 되는지 계산합니다."
series: "Practical RTOS Internals"
seriesOrder: 3
tags: [rtos, scheduler, rr, priority, edf, rms]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **마감이 주기와 같은 task라면 주기가 짧은 순서로 우선순위를 줍니다.** 그다음 가장 낮은 task까지 제때 끝나는지 계산합니다. 중요해 보이는 순서로 주면 CPU가 남아도 마감을 놓칠 수 있습니다.

## 어떤 문제를 푸는가

보드에서 task 세 개를 돌립니다. 모두 정해진 주기마다 한 번씩 일하고, 다음 주기가 오기 전에 끝나야 합니다.

| task | 실행 시간 | 주기 = 마감 | CPU 사용률 |
|---|---:|---:|---:|
| motor (모터 제어) | 1 ms | 4 ms | 25% |
| sensor (센서 읽기) | 2 ms | 5 ms | 40% |
| log (기록 저장) | 1 ms | 10 ms | 10% |

처음에는 잘 돌았습니다. 그런데 기록할 항목이 늘어 log가 한 번에 3 ms를 쓰게 되자 모터가 가끔 떱니다. CPU 사용률은 95%이므로 아직 5%가 남습니다. log의 코드에는 모터와 관련된 부분이 없습니다.

이때 볼 것은 `xTaskCreate()`에 넘긴 우선순위입니다. 이 글은 **우선순위를 어떤 순서로 줄 것인가**와 **그 순서로 마감을 다 지키는지 어떻게 아는가**에 답합니다. task를 만들어 본 독자([1-02](/blog/embedded/rtos/practical-internals/part1-02-task-thread))를 대상으로 하고, 단일 코어를 전제로 합니다.

## 순서를 정하는 네 가지 방법

| 방법 | 다음에 돌 task | 커널에서는 |
|---|---|---|
| 같은 우선순위(Round Robin) | 줄을 서서 차례대로 | FreeRTOS는 기본으로 번갈아 돌림. Zephyr는 길이를 정해야 번갈아 돎 |
| 고정 우선순위(Fixed-Priority Preemptive) | ready인 것 중 우선순위가 가장 높은 task | FreeRTOS와 Zephyr의 기본 동작 |
| RM(Rate Monotonic) | 고정 우선순위와 같음 | 커널 기능이 아니라 **주기가 짧을수록 높게** 주는 배정 규칙. 이렇게 돌리는 것을 RMS(Rate Monotonic Scheduling)라고 함 |
| EDF(Earliest Deadline First) | 마감 시각이 가장 가까운 task | FreeRTOS에는 없고 Zephyr에는 제한된 형태로 있음 |

FreeRTOS에서는 위의 세 가지 가운데서 고릅니다. 커널은 늘 고정 우선순위로 돌고, 숫자를 어떻게 주느냐에 따라 첫째 줄이 되기도 하고 셋째 줄이 되기도 합니다.

## 같은 task를 네 방법으로 돌려 봅니다

보드 대신 계산으로 비교합니다. 아래 코드는 0.1 ms마다 누가 CPU를 쓸지 고르고, task마다 가장 길었던 응답 시간과 마감을 넘긴 횟수를 셉니다. 응답 시간은 주기가 시작된 때부터 그 회차의 일을 끝낼 때까지입니다. task를 바꾸는 데 드는 시간은 0으로 둡니다. 정책의 차이는 `order` 세 줄과, 같은 우선순위일 때 tick마다 돌던 task를 줄 뒤로 보내는 `rotate`에 있습니다.

```js title="policy-sim.mjs"
// One core, independent periodic tasks, deadline = period, no switching cost.
// Time unit: 0.1 ms. The kernel tick is 1 ms = 10 units.
const TICK = 10;

// policy: 'fixed' (tasks listed from highest priority down), 'equal', or 'edf'
export function simulate(tasks, policy, length = 20000) {
  const all = tasks.map((t, rank) => (
    { ...t, rank, left: t.C, release: t.start ?? 0, done: 0, late: 0, worst: 0 }));
  let sleeping = [...all], ready = [];
  const order = {
    fixed: (a, b) => a.rank - b.rank,
    edf: (a, b) => (a.release + a.T) - (b.release + b.T),
    equal: () => 0,                                // ready[0] keeps the CPU until a tick
  }[policy];

  for (let now = 0; now < length; now++) {
    const rotate = policy === 'equal' && now % TICK === 0 && ready.length > 0;
    ready.push(...sleeping.filter((t) => t.release <= now));
    sleeping = sleeping.filter((t) => t.release > now);
    if (rotate) ready.push(ready.shift());         // time slice: running task goes last
    ready.sort(order);
    const task = ready[0];
    if (!task || --task.left > 0) continue;

    const end = now + 1, response = end - task.release;
    task.done++;
    task.worst = Math.max(task.worst, response);
    if (response > task.T) task.late++;
    task.left = task.C;
    task.release += task.T;                        // xTaskDelayUntil(): next planned release
    ready.shift();                                 // it gives up the CPU even when already late
    (task.release >= end ? sleeping : ready).push(task);
  }
  return all;
}
```

다음 코드는 log의 실행 시간을 인자로 받아 네 방법을 비교합니다. `log first`는 기록을 잃으면 안 된다는 생각에 log를 가장 높게 둔 경우이고, `shortest period first`가 RM입니다.

```js title="compare.mjs"
import { simulate } from './policy-sim.mjs';

const motor = { name: 'motor', C: 10, T: 40 }, sensor = { name: 'sensor', C: 20, T: 50 };
const rows = (log) => [
  ['equal priority', 'equal', [log, motor, sensor]],
  ['log first', 'fixed', [log, sensor, motor]],
  ['shortest period first', 'fixed', [motor, sensor, log]],
  ['earliest deadline first', 'edf', [motor, sensor, log]],
];
for (const C of process.argv.slice(2).map((ms) => Math.round(ms * 10))) {
  const log = { name: 'log', C, T: 100 };
  console.log(`log ${(C / 10).toFixed(1)} ms, load ${65 + C}%`.padEnd(26)
    + '    motor        sensor         log');
  for (const [label, policy, tasks] of rows(log)) {
    const result = simulate(tasks, policy);
    console.log('  ' + label.padEnd(24) + ['motor', 'sensor', 'log'].map((name) => {
      const t = result.find((r) => r.name === name);
      return (t.worst / 10).toFixed(1).padStart(5) + `${Math.round(t.late / t.done * 100)}%`.padStart(6);
    }).join('   '));
  }
}
```

2초 동안의 결과입니다. 칸마다 가장 긴 응답 시간(ms)과 마감을 놓친 비율이 차례로 나옵니다.

```text
$ node compare.mjs 1 3 3.6
log 1.0 ms, load 75%          motor        sensor         log
  equal priority            3.0    0%     4.0    0%     1.0    0%
  log first                 4.0    0%     3.0    0%     1.0    0%
  shortest period first     1.0    0%     3.0    0%     4.0    0%
  earliest deadline first   2.0    0%     3.0    0%     4.0    0%
log 3.0 ms, load 95%          motor        sensor         log
  equal priority            4.0    0%     6.0   50%     5.0    0%
  log first                 8.0   60%     5.0    0%     3.0    0%
  shortest period first     1.0    0%     3.0    0%    10.0    0%
  earliest deadline first   3.0    0%     4.0    0%     7.0    0%
log 3.6 ms, load 101%         motor        sensor         log
  equal priority            4.6    2%     8.8   52%    64.4   98%
  log first                90.0  100%     5.6   50%     3.6    0%
  shortest period first     1.0    0%     3.0    0%    68.4  100%
  earliest deadline first  23.8   88%    24.2   92%    27.2   86%
```

고정 우선순위와 같은 우선순위의 결과는 FreeRTOS V11.2.0의 `tasks.c`를 PC에서 불러 돌린 결과와도 맞춰 봤습니다. log를 1~3.6 ms로 바꾼 여덟 경우 모두 응답 시간과 놓친 횟수가 같았습니다. 커널 소스를 PC에서 돌리는 방법은 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)에 있습니다.

### 가벼울 때는 아무 순서나 됩니다

log가 1 ms일 때는 네 방법 모두 0%입니다. 우선순위를 잘못 줘도 시험을 통과한다는 뜻입니다. 문제는 나중에 실행 시간이 늘었을 때 드러나고, 그때는 방금 고친 코드가 의심을 받습니다.

### 중요한 순서로 주면 모터가 놓칩니다

log가 3 ms가 되자 `log first`의 motor는 60%를 놓칩니다. 같은 부하에서 RM은 하나도 놓치지 않습니다.

![log를 맨 위에 두면 log 3 ms와 sensor 두 번이 먼저 돌아 motor가 7 ms에야 시작하고 마감 4 ms를 놓친다. motor를 맨 위에 두면 motor는 0, 4, 8 ms에 바로 돌고 log는 빈틈에 나뉘어 10 ms에 끝난다](/images/blog/practical-internals/diagrams/part1-03-priority-order.svg)

빨간 세로선이 마감입니다. motor는 4 ms 안에 끝나야 하는데 위쪽 그림에서는 log와 sensor가 7 ms를 먼저 씁니다. 아래쪽에서는 log가 세 조각으로 나뉘었지만 마감이 10 ms라 늦지 않습니다. **주기가 긴 task는 기다릴 여유가 있고 짧은 task는 없습니다.** RM은 이 여유의 순서대로 줄을 세웁니다.

우선순위 숫자에는 중요도보다 기다릴 수 있는 시간을 적는다고 보면 됩니다. 기록을 잃지 않는 것이 중요하다면 우선순위를 올리기보다 버퍼를 늘리는 쪽을 먼저 봅니다.

### 같은 우선순위는 시작 시각에 따라 달라집니다

세 task를 같은 우선순위에 두면 sensor가 50%를 놓칩니다. 급한 task도 줄을 서야 하고, 줄의 순서는 누가 언제 깨어났는지에 달렸습니다. `start`에 1 ms 단위로 다른 값을 넣어 시작 시각 200가지를 모두 돌리면 39가지에서만 마감을 놓칩니다. motor, sensor, log 순서로 만들었을 때의 값이고, 만드는 순서를 바꾸면 31~39가지로 달라집니다. 시험에서는 멀쩡하다가 부팅 순서가 바뀐 날에만 늦을 수 있습니다. **마감이 서로 다른 task를 같은 우선순위에 두지 않습니다.**

### 넘쳤을 때는 고정 우선순위가 덜 놀랍습니다

log가 3.6 ms면 사용률이 101%라 어떤 방법으로도 다 끝낼 수 없습니다. 이때 누가 놓치는지가 다릅니다.

RM에서는 log만 늦고 motor와 sensor는 그대로입니다. 고정 우선순위에서 높은 task는 낮은 task가 얼마나 밀렸는지 모르기 때문입니다. EDF에서는 셋 다 대부분을 놓칩니다. 밀린 일일수록 마감 시각이 앞서 있어 먼저 돌고, 그 바람에 다음 일이 또 밀립니다. EDF를 쓴다면 넘칠 때 어떤 일을 버릴지 따로 정해야 합니다.

EDF가 RM과 갈리는 순간은 log가 3 ms일 때의 8 ms에 있습니다. sensor가 7 ms부터 돌고 있고 마감은 10 ms입니다. 이때 깨어난 motor의 마감은 12 ms입니다. RM이면 motor가 끼어들지만, EDF는 마감이 더 가까운 sensor를 9 ms까지 마저 돌립니다. motor는 10 ms에 끝나 마감을 지킵니다.

이렇게 여유가 있는 쪽을 미루므로 사용률 100%까지는 EDF가 더 많이 담습니다. log가 3.2 ms일 때 `node compare.mjs 3.2`를 돌리면 RM의 log는 절반을 놓치지만 EDF는 모두 지킵니다.

## 어디까지 늘려도 되는지 계산합니다

시뮬레이션은 넣어 본 시작 시각만 알려 줍니다. 고정 우선순위에서는 최악을 바로 계산할 수 있습니다. Liu와 Layland의 1973년 논문은 어떤 task의 응답이 가장 늦는 때가 **자기보다 높은 task가 모두 함께 시작할 때**임을 보였습니다(Theorem 1).

log로 손계산을 해 봅니다. 10 ms 동안 motor는 0, 4, 8 ms에 세 번, sensor는 0, 5 ms에 두 번 시작합니다. 둘이 가져가는 시간은 3 × 1 + 2 × 2 = 7 ms입니다. 남는 3 ms가 log의 한계입니다.

이 계산을 task마다 되풀이하는 것이 응답 시간 분석(RTA, Response Time Analysis)입니다. 자기 실행 시간에서 시작해, 그동안 높은 task가 몇 번 끼어드는지 세어 더합니다. 시간이 늘면 끼어드는 횟수도 늘 수 있으므로 값이 멈출 때까지 다시 셉니다. log가 3 ms이면 3 → 6 → 9 → 10 → 10 ms입니다. 처음 3 ms 동안 motor와 sensor가 한 번씩 끼어들어 6 ms가 되고, 6 ms 안에는 두 번씩 끼어들어 9 ms가 되는 식입니다.

```js title="rm-response.mjs"
// tasks: highest priority first, C and T in 0.1 ms
export function responseTimes(tasks) {
  return tasks.map(({ C, T }, i) => {
    for (let r = C; ;) {
      const next = C + tasks.slice(0, i).reduce((sum, hp) => sum + Math.ceil(r / hp.T) * hp.C, 0);
      if (next === r || next > T) return { r: next, meets: next <= T };
      r = next;
    }
  });
}

const [motor, sensor] = [{ C: 10, T: 40 }, { C: 20, T: 50 }];
const show = (label, tasks) => console.log(label.padEnd(26) + responseTimes(tasks)
  .map(({ r, meets }) => (r / 10).toFixed(1) + (meets ? '' : ' MISS')).join('  '));

show('log 1.0 every 10 ms', [motor, sensor, { C: 10, T: 100 }]);
show('log 3.0 every 10 ms', [motor, sensor, { C: 30, T: 100 }]);
show('log 3.1 every 10 ms', [motor, sensor, { C: 31, T: 100 }]);
show('log 3.6 every 20 ms', [motor, sensor, { C: 36, T: 200 }]);
```

```text
$ node rm-response.mjs
log 1.0 every 10 ms       1.0  3.0  4.0
log 3.0 every 10 ms       1.0  3.0  10.0
log 3.1 every 10 ms       1.0  3.0  10.1 MISS
log 3.6 every 20 ms       1.0  3.0  13.6
```

세 숫자는 motor, sensor, log의 최악 응답 시간입니다. log는 3.0 ms까지 되고 3.1 ms부터 안 됩니다. 마지막 줄은 log를 덜 자주 돌리는 경우입니다. 3.6 ms짜리라도 20 ms마다 한 번이면 13.6 ms에 끝나므로 마감을 지킵니다.

실제로는 3.0 ms를 다 쓰면 안 됩니다. 10 ms 안에 도는 여섯 회차(motor 3, sensor 2, log 1)마다 task를 바꾸는 데 0.05 ms가 든다고 가정하면 log의 몫은 3 − 6 × 0.05 = 2.7 ms로 줄어듭니다. tick 처리 시간은 이 값에 들어 있지 않습니다. 회차가 아니라 1 ms마다 한 번씩 들므로 10 ms 동안의 열 번을 따로 뺍니다. 전환 시간을 각 task의 실행 시간에 더해 넣으면 같은 코드로 계산할 수 있습니다. 실행 시간도 평균이 아니라 최댓값인 WCET(Worst-Case Execution Time)를 넣습니다. 재는 방법은 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에서 다룹니다.

### 사용률만으로 판단할 때

RTA 대신 사용률의 합만 보는 방법도 있습니다. 같은 논문의 Theorem 5에 따르면 RM으로 배정한 task n개는 사용률의 합이 다음 값을 넘지 않으면 항상 마감을 지킵니다.

$$U = \sum_{i=1}^{n} \frac{C_i}{T_i} \le n\,(2^{1/n} - 1)$$

C는 실행 시간, T는 주기입니다. task가 셋이면 78%이고, 수가 늘면 69.3%까지 내려갑니다. 처음의 75%는 이 기준으로 통과입니다. log가 3 ms인 95%는 기준을 넘지만 위의 계산으로는 지킵니다. 기준을 넘었다는 것은 실패가 아니라 **RTA로 다시 계산하라**는 뜻입니다.

### 이 계산이 맞는 조건

논문이 둔 가정은 다섯 가지입니다.

- (A1) 마감이 있는 task는 일정한 주기로 시작합니다.
- (A2) 각 회차는 다음 주기 전에 끝나면 됩니다. 마감이 주기와 같다는 뜻입니다.
- (A3) task끼리 서로 기다리지 않습니다.
- (A4) 실행 시간은 일정합니다. 최댓값으로 봐도 됩니다.
- (A5) 주기 없이 도는 task에는 꼭 지켜야 할 마감이 없습니다.

이 조건에서 RM은 가장 나은 고정 우선순위입니다. 다른 순서로 모든 마감을 지킬 수 있다면 RM으로도 지킬 수 있습니다(Theorem 2). EDF는 사용률이 100% 이하이면 언제나 가능합니다(Theorem 7).

실제 펌웨어에서 가장 먼저 깨지는 것은 (A3)입니다. motor와 log가 mutex 하나를 함께 쓰면 motor가 log를 기다리게 됩니다. [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)이 이 글과 같은 task에 기다리는 시간을 더해 다시 계산합니다. 기다리는 시간이 끝없이 늘어나는 우선순위 역전은 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에서 봅니다. 1997년 Mars Pathfinder가 화성에서 재부팅을 되풀이한 원인이고, mutex의 priority inheritance 옵션을 켜서 고쳤습니다. 마감이 주기보다 짧은 task가 있으면 주기 대신 마감이 짧은 순서로 줍니다([Recipe 6-02](/blog/embedded/modern-recipes/part6-02-task-design)).

## FreeRTOS에 옮기기

정한 순서를 숫자로 적습니다. FreeRTOS는 숫자가 클수록 우선순위가 높습니다.

```c
/* shortest period gets the largest number */
xTaskCreate(motor_task,  "motor",  256, NULL, 4, NULL);   /* every  4 ms */
xTaskCreate(sensor_task, "sensor", 256, NULL, 3, NULL);   /* every  5 ms */
xTaskCreate(log_task,    "log",    512, NULL, 2, NULL);   /* every 10 ms */
```

주기는 `xTaskCreate()`가 정하지 않습니다. 각 task가 `xTaskDelayUntil()`로 지킵니다. 스택 크기 256과 512는 예시이고 재는 방법은 [1-02](/blog/embedded/rtos/practical-internals/part1-02-task-thread)에 있습니다.

우선순위의 수는 서로 다른 주기의 수면 충분합니다. 주기가 같은 task끼리는 같은 숫자를 써도 되지만, RTA에서는 서로를 높은 task로 넣어 계산합니다. 숫자를 많이 쓸 때 드는 비용은 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)에서 봅니다.

### 숫자가 같으면 tick마다 번갈아 돕니다

같은 우선순위의 동작은 `configUSE_TIME_SLICING`이 정합니다. 정의하지 않으면 1입니다([`FreeRTOS.h` L2749-L2750](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L2749-L2750)). 이때 한 번에 도는 길이는 1 tick이고 따로 바꿀 수 없습니다. tick 인터럽트가 같은 우선순위에 ready task가 둘 이상인지 보고 전환을 요청합니다([`tasks.c` L4861-L4872](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4861-L4872)). Zephyr는 `CONFIG_TIMESLICE_SIZE`로 길이를 ms 단위로 정합니다. 기본값 0은 길이에 제한이 없다는 뜻이라, 그대로 두면 같은 우선순위의 thread가 번갈아 돌지 않습니다([v3.7.0 `kernel/Kconfig` L638-L648](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig#L638-L648)).

QEMU에서 tick마다 누가 CPU를 잡는지 기록했습니다. A와 B는 우선순위 3으로 쉬지 않고 돌며 현재 tick에 자기 이름을 적습니다. C는 우선순위 5로, 4 tick에 깨어나 2 tick 동안 일하고 잠듭니다. 우선순위 6의 감독 task가 14 tick 뒤에 표를 출력합니다.

```c title="rr.c (발췌)"
static volatile char who[N];
static void mark(char me){ TickType_t t=xTaskGetTickCount(); if(t<N && who[t]==0) who[t]=me; }
static void busy(void*a){ char me=*(char*)a; for(;;) mark(me); }
static void hi(void*a){ (void)a; vTaskDelay(4); TickType_t s=xTaskGetTickCount(); while(xTaskGetTickCount()-s<2) mark('C'); vTaskDelay(100); }
```

FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 돌렸고, 두 번째 실행은 `-DconfigUSE_TIME_SLICING=0`으로 다시 빌드했습니다.

```text
configUSE_TIME_SLICING=1
tick:  1  2  3  4  5  6  7  8  9 10 11 12 13 
run :  B  A  B  C  C  A  B  A  B  A  B  A  B 
configUSE_TIME_SLICING=0
tick:  1  2  3  4  5  6  7  8  9 10 11 12 13 
run :  A  A  A  C  C  B  B  B  B  B  B  B  B 
```

time slicing을 켜면 A와 B가 tick마다 번갈아 돕니다. 끄면 A가 C에게 선점될 때까지 계속 돌고, C가 잠든 뒤에는 B가 끝까지 CPU를 가집니다. 꺼도 A에서 B로 한 번 넘어간 까닭은 커널이 task를 고를 때마다 같은 우선순위의 다음 순번을 집기 때문입니다([`list.h` L286-L297](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/list.h#L286-L297)). time slicing은 이 선택을 tick마다 한 번씩 더 시킬 뿐입니다.

### 선점을 끄면 가장 긴 구간만큼 늦어집니다

`configUSE_PREEMPTION`을 0으로 두면, 인터럽트가 `portYIELD_FROM_ISR()`로 전환을 요청하지 않는 한 task가 스스로 양보하거나 잠들 때만 다른 task로 넘어갑니다. 이 방식을 협력형(cooperative)이라고 합니다. 높은 task의 응답 시간에는 *낮은 task가 양보 없이 도는 가장 긴 구간*이 더해집니다. 위의 예에서 log가 3 ms를 한 번에 쓰면 motor는 그만큼 기다렸다가 1 ms를 돌아 마감 4 ms를 꽉 채웁니다. sensor는 log가 막 시작한 직후에 깨어나면 log 3 ms와 motor 1 ms를 기다리고 2 ms를 돌아 6 ms 가까이 걸리므로 마감 5 ms를 놓칩니다. 전환이 실제로 일어나는 지점은 [1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption)에서 봅니다.

### EDF가 필요하면

FreeRTOS의 task에는 마감을 적는 칸이 없습니다. Zephyr에는 `CONFIG_SCHED_DEADLINE`이 있지만 **우선순위가 같은 thread 사이에서만** 마감이 가까운 쪽을 고릅니다([v3.7.0 `kernel/Kconfig` L112-L119](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig#L112-L119)). 전체를 EDF로 돌리려면 모두 같은 우선순위에 두어야 합니다.

## 코어가 둘이면

코어가 여럿이면 task를 나누는 방법부터 정합니다. 모든 코어가 줄 하나를 함께 보는 방식(global)은 빈 코어가 다음 task를 바로 가져갑니다. 코어마다 task를 미리 정해 두는 방식(partitioned)은 코어별로 이 글의 계산을 그대로 쓸 수 있습니다.

FreeRTOS V11.2.0의 SMP(Symmetric Multiprocessing)는 앞쪽입니다. 모든 코어가 같은 `pxReadyTasksLists[]`에서 고르고, `uxCoreAffinityMask`로 어떤 코어에서 돌 수 있는지만 제한합니다([`tasks.c` L1005의 `prvSelectHighestPriorityTask()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L1005)). Zephyr는 `CONFIG_SCHED_CPU_MASK`로 제한하는데, list 하나를 쓰는 `CONFIG_SCHED_DUMB`에서만 켤 수 있습니다([v3.7.0 `kernel/Kconfig` L121-L131](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig#L121-L131)). 단일 코어의 계산은 task가 코어를 옮겨 다니면 성립하지 않습니다. 자세한 내용은 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에 있습니다.

## 정리

모터가 떨던 처음의 보드로 돌아가면 순서는 이렇습니다.

1. task마다 최대 실행 시간, 주기, 마감을 표로 적습니다.
2. 주기가 짧은 순서로 우선순위를 줍니다. log가 motor보다 높았다면 motor가 늦던 것은 여기서 고쳐집니다. 다만 앞의 가정처럼 전환 시간만 넣어도 log의 한계는 2.7 ms이므로, 3 ms를 쓰는 log는 4번에서 줄여야 합니다.
3. RTA로 가장 낮은 task까지 계산합니다. 전환 시간과 잠금을 기다리는 시간도 넣습니다.
4. 낮은 task가 넘치면 우선순위를 올리지 말고 그 task의 주기를 늘리거나 일을 줄입니다. 올리면 놓치는 task가 바뀔 뿐입니다.
5. 사용률이 100%를 넘으면 어떤 순서로도 풀리지 않습니다.

어느 task가 늦는지 보면 원인도 좁혀집니다. **가장 낮은 task만 늦으면 전체 일의 양을, 주기가 짧은 task가 늦으면 우선순위 순서와 잠금을 먼저 봅니다.**

다음 편에서는 선점형과 협력형에서 전환이 어디서 일어나는지 봅니다.

## 1차 자료

- C. L. Liu, J. W. Layland, "Scheduling Algorithms for Multiprogramming in a Hard-Real-Time Environment", *J. ACM* 20(1), 1973 ([PDF](https://www.cs.ru.nl/~hooman/DES/liu-layland.pdf)): 가정 (A1)-(A5), Theorem 1(최악의 시작 시각), 2(RM), 5(사용률 기준), 7(EDF)
- [FreeRTOS V11.2.0 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): time slicing(L4861), SMP 선택(L1005)
- [Zephyr v3.7.0 `kernel/Kconfig`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig), [scheduling 문서](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/doc/kernel/services/scheduling/index.rst)

시뮬레이션과 RTA는 Node.js v24.23.0에서 돌린 계산이며 보드에서 잰 시간이 아닙니다.

## 관련 항목

- [1-02: Task와 Thread](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — 우선순위와 스택을 가진 task를 만드는 방법
- [1-04: Preemption과 Cooperation](/blog/embedded/rtos/practical-internals/part1-04-preemption) — 높은 task가 실제로 끼어드는 지점
- [1-10: 실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis) — 같은 예제에 잠금을 기다리는 시간을 더한 계산
- [Performance Engineering 1-05: 실시간 성능](/blog/embedded/performance-engineering/part1-05-realtime) — 가끔 늦는 task를 기록으로 찾는 방법
