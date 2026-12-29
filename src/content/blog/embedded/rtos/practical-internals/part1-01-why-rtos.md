---
title: "RTOS가 필요한 이유 — 일반 OS와의 결정적 차이"
slug: "embedded/rtos/practical-internals/part1-01-why-rtos"
date: 2026-05-04T09:01:00
description: "5 ms마다 도는 제어가 로그와 화면 때문에 늦습니다. super-loop의 최악 응답 시간을 계산해 순서 바꾸기, DMA, 일 나누기로 어디까지 줄어드는지 보고, RTOS의 선점이 필요해지는 때와 RTOS로도 안 되는 때, Linux와 다른 점을 가립니다."
series: "Practical RTOS Internals"
seriesOrder: 1
tags: [rtos, super-loop, realtime, preemption]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **RTOS는 급한 일이 다른 일의 길이에 매이지 않게 해 줍니다.** 급한 일 자체를 빠르게 하지는 않습니다. 먼저 super-loop의 최악 응답 시간을 계산하고, 순서를 바꾸거나 일을 나눠도 모자랄 때 넣습니다.

## 어떤 문제를 푸는가

보드 하나가 세 가지 일을 합니다. 가장 급한 것은 제어입니다. 센서를 읽고, PID(Proportional-Integral-Derivative) 계산으로 목표값과의 차이를 줄일 출력을 구해 내보냅니다. 시간은 계산을 위해 **가정한 값**입니다.

| 일 | 언제 | 걸리는 시간 | 그동안 CPU가 하는 일 |
|---|---|---:|---|
| 제어 | 5 ms마다 | 1.8 ms | 센서 1.0 + PID 0.5 + 출력 0.3 |
| 로그 | 가끔 | 5 ms | UART로 57바이트가 나가기를 기다림 (115200 baud) |
| 화면 | 가끔 | 4 ms | 그래프를 그림 |

이 일들을 `while (1)` 안에서 차례로 부릅니다. 이런 구조를 **super-loop**라고 합니다. 순서가 코드에 그대로 보이고 커널도 필요 없습니다. 그런데 모터가 가끔 떨립니다. 기록을 보니 5 ms 안에 끝나야 할 제어가 할 때가 되고 10 ms가 넘어서야 끝난 적이 있습니다. CPU는 대부분 놀고 있는데도 그렇습니다.

**RTOS(Real-Time Operating System)를 넣어야 할까요?** 답은 제어가 최악의 경우 얼마나 늦는지를 계산하면 나옵니다.

## 최악의 순간을 계산합니다

제어할 때가 된 순간부터 제어를 끝낼 때까지가 **응답 시간**입니다. 이 값이 가장 길 때도 마감(deadline)인 5 ms 안에 들어야 합니다. 한 번이라도 놓치면 안 되는 마감을 hard real-time, 가끔 놓쳐도 품질만 떨어지는 마감을 soft real-time이라고 합니다. 모터 제어는 앞쪽으로 보고 평균이 아니라 최악의 경우를 계산합니다([1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis#네-가지-말부터-나눕니다)).

super-loop에서 가장 나쁜 순간은 제어할 때가 아직 아니라고 확인하고 지나간 직후에 때가 되는 경우입니다. 로그와 화면에도 할 일이 있었다면 둘을 다 마쳐야 차례가 옵니다. 5 + 4 + 1.8 = **10.8 ms**입니다. 로그와 화면이 드물게 겹칠 때만 이렇게 되므로 책상에서는 멀쩡해 보입니다.

이 값은 로그와 화면이 **한 번씩만** 있을 때입니다. 둘이 쉬지 않고 이어지면 더 나쁩니다. 제어가 막 시작한 순간에 다음 때가 되면 그 제어, 로그, 화면이 모두 끝나야 차례가 오므로 1.8 + 5 + 4 + 1.8 = 12.6 ms입니다. 그사이 때가 두 번 더 지나가도 깃발은 하나라서 제어를 한 번만 하고, 나머지는 없던 일이 됩니다.

RTOS를 넣기 전에 이 합에서 뺄 수 있는 것부터 뺍니다.

### 급한 일부터 다시 확인합니다

일 하나를 끝낼 때마다 loop의 처음으로 돌아가면, 제어는 많아야 일 **하나**만 기다립니다.

```c
for (;;) {
    if (control_due) { control_due = false; control(); continue; }  /* set by a timer interrupt */
    if (log_ready())  { write_log();   continue; }
    if (screen_old()) { draw_screen(); continue; }
}
```

이제 가장 긴 일이 5 ms인 로그이므로 5 + 1.8 = 6.8 ms입니다. `continue` 세 개로 4 ms가 줄었습니다. 다만 이 식은 맨 위에 있는 일에만 맞습니다. 둘째 자리의 일은 첫째 일이 여러 번 끼어드는 시간까지 더해야 합니다.

### 기다림은 하드웨어에 맡깁니다

로그의 5 ms는 계산이 아니라 기다림입니다. 보낼 데이터를 버퍼에 두고 DMA(Direct Memory Access)를 시작시키면 CPU는 바로 돌아옵니다. 전송이 끝날 때까지 그 버퍼를 고치지 않습니다. 데이터 캐시가 있는 칩이라면 시작하기 전에 버퍼를 메모리로 내려보내야 합니다([Recipe 2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)). 이제 가장 긴 일은 화면이고 4 + 1.8 = 5.8 ms입니다.

### 긴 계산은 나눕니다

화면의 4 ms는 정말 계산이라 DMA가 대신하지 못합니다. 한 번에 1 ms 분량의 띠 하나만 그리고 돌아오게 하면 1 + 1.8 = 2.8 ms가 됩니다. 어디까지 그렸는지는 변수에 적어 둡니다.

```c
static int strip;                         /* next strip: 0 to 3 */

void draw_screen(void)
{
    draw_strip(strip);                    /* about 1 ms */
    if (++strip == 4) { strip = 0; screen_done(); }
}
```

`screen_old()`는 `screen_done()`을 부를 때까지 참입니다. 띠 하나를 그릴 때마다 loop의 처음으로 돌아가 제어를 먼저 확인합니다. **RTOS 없이 5 ms 안에 들어왔습니다.**

![제어할 때가 된 순간을 0으로 둔 다섯 구조의 최악의 경우. 차례대로 돌면 로그 5 ms와 화면 4 ms 뒤에 시작해 10.8 ms에 끝난다. 순서를 바꾸면 6.8, DMA를 쓰면 5.8, 화면을 나누면 2.8, 선점하면 1.8 ms에 끝난다](/images/blog/rtos/diagrams/part1-01-worst-response.svg)

## 그래도 RTOS가 필요한 이유

다음 달에 통신 라이브러리가 추가됩니다. 그 안에 6 ms 걸리는 함수가 있고, 남의 코드라 나눌 수 없습니다. 식에 넣으면 6 + 1.8 = 7.8 ms입니다. 제어도 화면도 건드리지 않았는데 다시 마감을 놓칩니다.

여기에 나누는 방법의 한계가 있습니다. 제어의 응답 시간이 **펌웨어 전체에서 가장 긴 조각**으로 정해집니다. 누가 어디에 코드를 더하든 제어를 다시 확인해야 합니다.

RTOS는 돌던 일을 **중간에** 멈추고 더 급한 일을 돌립니다. 이것이 선점(preemption)입니다. 일을 task로 나누고 제어에 가장 높은 우선순위를 주면, 낮은 task가 6 ms를 돌고 있어도 제어는 기다리지 않습니다. FreeRTOS에서는 숫자가 클수록 우선순위가 높습니다.

식이 맞는지, 로그와 화면이 시작하는 때를 0.1 ms씩 바꿔 1만 가지를 흉내 냈습니다.

```text
$ node response.mjs
A loop, in order             formula 10.8 ms   worst seen 10.7 ms
B urgent job first           formula  6.8 ms   worst seen  6.7 ms
C B, and log by DMA          formula  5.8 ms   worst seen  5.7 ms
D C, and screen in strips    formula  2.8 ms   worst seen  2.7 ms
E preemptive priority        formula  1.8 ms   worst seen  1.8 ms
D, plus a 6 ms library call  formula  7.8 ms   worst seen  7.7 ms
E, plus the same call        formula  1.8 ms   worst seen  1.8 ms
```

0.1 ms 차이는 다른 일이 먼저 시작하려면 한 칸 앞서야 하기 때문입니다. 마지막 두 줄이 RTOS를 넣는 이유입니다. 일이 늘어도 E의 1.8 ms는 그대로입니다. 이 계산에서는 인터럽트와 task를 바꾸는 시간을 0으로 두었으므로, 보드에서는 E가 1.8 ms보다 깁니다. 그 시간까지 넣는 계산은 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에 있습니다.

### 타이머 인터럽트에서 제어하면 안 되나

됩니다. 제어를 ISR(Interrupt Service Routine, 인터럽트 함수)에서 하면 E와 같은 1.8 ms입니다. 제어가 짧고 도중에 기다릴 일이 없다면 커널보다 간단합니다. 대신 그 1.8 ms 동안 우선순위가 같거나 낮은 인터럽트가 모두 기다립니다(Armv7-M 기준, 같은 우선순위는 서로 끼어들지 못함). 115200 baud의 UART는 87 µs마다 한 바이트를 받으므로, 한 바이트만 담는 수신 레지스터를 ISR로 비우고 있었다면 20바이트쯤이 지나갑니다. 센서 응답이나 mutex를 기다려야 하는 제어도 ISR에는 넣을 수 없습니다. ISR과 task에 일을 나누는 방법은 [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 다룹니다.

## RTOS로도 되지 않는 것

**공짜가 아닙니다.** task마다 스택이 따로 있어야 합니다. 512바이트 스택을 준 task 하나에 heap 624바이트가 들었습니다([Recipe 6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision#측정)의 측정). 아무 데서나 끼어들 수 있게 되므로 task끼리 함께 쓰는 값도 지켜야 합니다([1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics)).

**자기 실행 시간은 줄지 않습니다.** 제어를 1 ms마다 하라는 요구라면 1.8 ms가 걸리는 일은 어떤 구조로도 못 지킵니다. 센서 읽기를 DMA로 옮기거나 더 빠른 칩을 써야 합니다.

**낮은 task도 급한 task를 막을 수 있습니다.** 로그가 인터럽트를 막고 돌거나, 제어가 쓸 SPI bus를 쥐고 있으면 그동안은 우선순위가 소용없습니다. 이때는 super-loop처럼 그 구간의 길이가 응답 시간에 더해집니다. E의 1.8 ms는 아무것도 함께 쓰지 않을 때의 값입니다.

**늦은 것을 되돌려 주지 않습니다.** 제어 task는 이렇게 씁니다.

```c title="pid-task.c"
#include "FreeRTOS.h"
#include "task.h"
void read_sensors(void);
void compute_pid(void);
void update_actuators(void);
void record_period_overrun(void);        /* must not block */

void pid_task(void *arg)
{
    (void)arg;
    const TickType_t period = pdMS_TO_TICKS(5);
    configASSERT(period > 0);
    TickType_t last = xTaskGetTickCount();
    for (;;) {
        read_sensors();
        compute_pid();
        update_actuators();
        if (xTaskDelayUntil(&last, period) == pdFALSE) record_period_overrun();
    }
}
```

`xTaskDelayUntil()`은 지난 예정 시각에 주기를 더한 때까지 잠듭니다. `vTaskDelay(period)`는 부른 때부터 세므로 실행 시간만큼 주기가 늘어집니다. 예정 시각이 이미 지났다면 잠들지 않고 `pdFALSE`를 돌려줍니다. 커널이 해 주는 것은 여기까지입니다.

늦으면 어떻게 되는지 실행해 봤습니다. 주기가 10 tick이고 2 tick씩 일하던 task가 `iter 3`에서만 25 tick을 씁니다. 우선순위가 낮은 logger는 남는 CPU로 카운터를 올립니다.

```text
iter 0 start=  0 end= 10 ret=pdTRUE  next_wake= 10 logger_loops=62368
iter 1 start= 10 end= 20 ret=pdTRUE  next_wake= 20 logger_loops=124737
iter 2 start= 20 end= 30 ret=pdTRUE  next_wake= 30 logger_loops=187107
iter 3 start= 30 end= 55 ret=pdFALSE next_wake= 40 logger_loops=187107
iter 4 start= 55 end= 57 ret=pdFALSE next_wake= 50 logger_loops=187107
iter 5 start= 57 end= 60 ret=pdTRUE  next_wake= 60 logger_loops=194855
iter 6 start= 60 end= 70 ret=pdTRUE  next_wake= 70 logger_loops=257225
iter 7 start= 70 end= 80 ret=pdTRUE  next_wake= 80 logger_loops=319595
```

`end`는 `xTaskDelayUntil()`이 돌아온 때입니다. 40에 시작했어야 할 `iter 4`가 55에 시작했고, 50의 것은 57에 바로 이어졌습니다. [예정 시각은 늦어도 주기만큼만 나아가므로](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2384-L2420) **밀린 주기를 연달아 실행**합니다. 30부터 57까지 logger는 한 번도 돌지 못했습니다.

연달아 도는 것이 맞는 일도 있습니다. 모든 주기의 값을 세어야 하는 적산이 그렇습니다. 하지만 모터 제어처럼 지난 출력이 의미 없는 일이라면 밀린 주기를 버립니다.

```c
while (xTaskGetTickCount() - last >= period) last += period;   /* after the delay call */
```

25 tick을 45로 늘려 두 방법을 비교하니, 그대로 두면 밀린 네 번이 75부터 83까지 잇달아 돌고도 다 따라잡지 못했습니다. 이 줄을 넣으면 75에 한 번만 돌고 다음은 80으로, 원래의 눈금에 돌아왔습니다. `last`에 현재 tick을 그냥 넣으면 눈금이 75, 85로 옮겨 갑니다. 다른 주기와 맞물려 있다면 피합니다.

## Linux와는 무엇이 다른가

Linux에도 스레드와 우선순위와 선점이 있습니다. 차이는 빠르기보다 **급한 일이 못 도는 가장 긴 시간을 짚어 낼 수 있는가**에 있습니다.

| 물음 | FreeRTOS task | Linux 스레드 |
|---|---|---|
| 다음에 누가 도나 | 준비된 것 중 우선순위가 가장 높은 task | 기본 정책은 같은 우선순위끼리 CPU를 고르게 나눔. `SCHED_FIFO`로 바꾸면 보통 스레드보다 먼저 돎 |
| 준비됐는데 못 도는 때 | ISR, critical section, 스케줄러를 멈춘 구간. 대개 내 펌웨어 안의 코드 | 여기에 커널과 드라이버가 선점을 막는 구간이 더해짐 |
| 메모리를 읽다가 멈추는 때 | 커널에 페이지를 나중에 불러오는 기능이 없음 | 아직 올라오지 않은 페이지를 건드리면 page fault. `mlockall()`로 미리 올려 고정 |

그래서 Linux 보드에서 제어가 늦을 때 우선순위만 올리면 첫 줄만 해결됩니다. 둘째 줄을 줄이는 것이 PREEMPT_RT이고, 줄어드는 구간과 남는 구간은 [5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서 시험합니다. 반대로 파일 시스템, 네트워크, 화면이 많은 제품을 RTOS로 만들면 그 기능을 직접 채워야 합니다. 5 ms 제어 하나 때문에 Linux를 버리기보다 제어만 작은 MCU로 옮기는 구성도 있습니다([4-12](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)).

## 어디까지 하면 되는지 정합니다

일마다 **가장 긴** 실행 시간을 잽니다. 평균이 아닙니다. 급한 일의 응답 시간을 위의 식으로 구한 뒤 위에서부터 봅니다.

| 확인할 것 | 그렇다면 |
|---|---|
| 급한 일 혼자서도 주기보다 오래 걸림 | 구조로는 안 됨. 일을 줄이거나 하드웨어를 바꿈 |
| 지금 구조의 최악값이 마감 안 | 그대로 둠 |
| 가장 긴 일 하나만 기다리면 마감 안 | 급한 일부터 다시 확인 (B) |
| 긴 일이 사실은 기다림 | DMA나 인터럽트에 맡김 (C) |
| 긴 계산이 내 코드이고 나눌 수 있음 | 나눔 (D). 일이 추가될 때마다 다시 계산 |
| 나눌 수 없는 긴 일이 있거나 앞으로 계속 늘어남 | 급한 일이 짧고 기다리지 않으면 ISR, 아니면 RTOS (E). 함께 쓰는 자원을 남이 쥐는 시간과 인터럽트를 막는 시간을 더해 다시 계산 |

급한 일이 둘 이상이면 서로 끼어드는 시간까지 세야 하므로 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)의 계산을 씁니다. 마감이 아니라 **기다리는 절차가 여럿 겹쳐서** RTOS를 고민한다면 기준이 다릅니다. 그쪽은 [Recipe 6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)에서 flash와 RAM 비용까지 넣어 정합니다.

## 정리

- super-loop에서 급한 일은 다른 일의 길이만큼 늦습니다. 평균이 아니라 가장 나쁘게 겹친 때를 더합니다.
- 순서, DMA, 나누기로 줄어드는 만큼 줄여 봅니다. 여기서 끝나는 제품도 많습니다.
- RTOS의 값은 낮은 일이 늘어도 급한 일의 응답 시간이 그대로라는 데 있습니다. 인터럽트를 막거나 자원을 함께 쓰면 깨집니다.
- 커널은 늦었다고 알려 줄 뿐입니다. 밀린 주기를 돌릴지 버릴지는 코드로 정합니다.

다음 편 [1-02](/blog/embedded/rtos/practical-internals/part1-02-task-thread)에서는 task를 중간에 멈췄다가 이어 갈 수 있게 하는 stack과 TCB(Task Control Block)를 봅니다.

## 직접 돌려 보기

`response.mjs`는 Node만 있으면 됩니다. 가정한 시간을 자기 보드의 값으로 바꿔 넣습니다. `delayuntil.c`는 PC에서도 돕니다. [1-06의 `build.sh`](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기)와 커널 소스, [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 같은 폴더에 둡니다.

```bash
sh build.sh -DINCLUDE_xTaskDelayUntil=1 delayuntil.c pc.c -o delayuntil && ./delayuntil
sh build.sh -DINCLUDE_xTaskDelayUntil=1 -DSKIP_MISSED=1 delayuntil.c pc.c -o skip && ./skip
```

<details>
<summary>response.mjs, delayuntil.c, pc.c 전체</summary>

```js title="response.mjs"
// One core. Times in 0.1 ms. The first job in the list is the urgent one.
// Interrupts, flag checks and switching cost nothing here.
const control = { C: 18, T: 50 };                     // 1.8 ms of work every 5 ms
const log = { C: 50 }, screen = { C: 40 };            // once per run, at any moment
const dmaLog = { C: 1 };                              // the CPU only starts the transfer
const strips = { C: 40, piece: 10 };                  // gives the loop back every 1 ms
const library = { C: 60 };                            // one call that cannot be divided

function longest(how, jobs, starts) {
  const all = jobs.map((job, i) => ({ ...job, next: starts[i], due: false, left: 0 }));
  let now = 0, at = 0, worst = 0;
  const tick = () => {
    now++;
    for (const j of all) if (j.next === now) {
      if (!j.due) { j.due = true; j.since = now; }
      j.next += j.T ?? Infinity;
    }
  };
  const pending = (j) => j.due || j.left > 0;
  while (now < 400) {
    const j = how === 'in order' ? all[at++ % all.length] : all.find(pending);
    if (!all.some(pending)) tick();
    if (!j || !pending(j)) continue;
    if (j.left === 0) { j.due = false; j.left = j.C; j.began = j.since; }
    const run = how === 'preemptive' ? 1 : j.piece ?? j.left;
    for (let n = 0; n < run; n++) { tick(); j.left--; }
    if (j === all[0] && j.left === 0) worst = Math.max(worst, now - j.began);
  }
  return worst;
}
const ms = (x) => (x / 10).toFixed(1).padStart(5);
for (const [name, how, jobs, bound] of [
  ['A loop, in order',           'in order',   [control, log, screen],    50 + 40 + 18],
  ['B urgent job first',         'first',      [control, log, screen],    50 + 18],
  ['C B, and log by DMA',        'first',      [control, dmaLog, screen], 40 + 18],
  ['D C, and screen in strips',  'first',      [control, dmaLog, strips], 10 + 18],
  ['E preemptive priority',      'preemptive', [control, log, screen],    18],
  ['D, plus a 6 ms library call', 'first',     [control, dmaLog, strips, library], 60 + 18],
  ['E, plus the same call',      'preemptive', [control, log, screen, library], 18],
]) {
  let worst = 0;
  for (let a = 100; a < 200; a++) for (let b = 100; b < 200; b++)
    worst = Math.max(worst, longest(how, jobs, [1, a, b, b]));
  console.log(name.padEnd(29) + 'formula' + ms(bound) + ' ms   worst seen' + ms(worst) + ' ms');
}
```

```c title="delayuntil.c"
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...);
extern void hosted_exit(int);

#ifndef SKIP_MISSED
#define SKIP_MISSED 0                     /* 1: do not run missed periods later */
#endif
static volatile unsigned logger_loops;

static void burn_ticks(TickType_t n)      /* busy, not sleeping */
{
    TickType_t s = xTaskGetTickCount();
    while (xTaskGetTickCount() - s < n) {}
}
static void pid_task(void *a)             /* priority 3 */
{
    (void)a;
    const TickType_t period = pdMS_TO_TICKS(10);
    TickType_t last = xTaskGetTickCount();
    for (int i = 0; i < 8; i++) {
        TickType_t start = xTaskGetTickCount();
        burn_ticks(i == 3 ? 25 : 2);      /* round 3 takes 25 ticks */
        BaseType_t r = xTaskDelayUntil(&last, period);
        pr("iter %u start=%3u end=%3u ret=%s next_wake=%3u logger_loops=%u\n",
           i, (unsigned)start, (unsigned)xTaskGetTickCount(),
           r ? "pdTRUE " : "pdFALSE", (unsigned)last, logger_loops);
        while (SKIP_MISSED && xTaskGetTickCount() - last >= period) last += period;
    }
    hosted_exit(0);
}
static void logger(void *a)               /* priority 1: takes what is left */
{
    (void)a;
    for (;;) logger_loops++;
}
int main(void)
{
    xTaskCreate(pid_task, "pid", 256, 0, 3, 0);
    xTaskCreate(logger, "log", 256, 0, 1, 0);
    vTaskStartScheduler();
    return 0;
}
```

```c title="pc.c"
/* pc.c: the two helpers, for running on a PC */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
void pr(const char *format, ...)
{
    va_list args;
    va_start(args, format);
    vprintf(format, args);
    va_end(args);
}
void hosted_exit(int code) { exit(code); }
```

</details>

본문의 출력은 FreeRTOS V11.2.0 `ARM_CM3`와 `heap_4`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 얻었습니다. tick은 1 kHz입니다. QEMU의 시간은 보드의 시간이 아니므로 `logger_loops`는 늘었는지 멈췄는지만 봅니다. 45 tick을 쓴 비교는 `delayuntil.c`의 25를 바꿔 PC(macOS, Apple clang 21.0.0)에서 했습니다. PC에서는 `logger_loops`가 다르고, 다른 프로그램이 바쁘면 tick이 하나쯤 밀리기도 합니다.

## 근거 자료

- FreeRTOS V11.2.0 [`task.h` L826-L900](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L826-L900): `vTaskDelay()`를 주기에 쓰지 않는 이유와 `xTaskDelayUntil()`의 기준 시각
- 같은 버전 [`tasks.c` L2362-L2456](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2362-L2456): 늦었을 때 잠들지 않고 돌아오는 코드
- Arm DDI 0403E.b(Armv7-M Architecture Reference Manual) B1.5.4: 더 높은 우선순위의 예외만 끼어든다는 규칙
- Linux v6.12 [`sched-eevdf.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-eevdf.rst): 기본 정책의 CPU 배분. man-pages 6.9.1의 `sched(7)`: `SCHED_FIFO`, `mlock(2)`: page fault로 생기는 지연

## 관련 항목

- [1-02: Task와 Thread 개념](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — 멈춘 task를 이어 갈 수 있는 이유
- [1-10: 실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis) — 커널 시간과 공유 자원까지 넣은 응답 시간
- [Recipe 6-01: RTOS 도입 결정 분석](/blog/embedded/modern-recipes/part6-01-rtos-decision) — 같은 결정을 기다림과 메모리 비용으로 내리기
- [5-05: RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) — 넣기로 했다면 어떤 RTOS를 쓸지
