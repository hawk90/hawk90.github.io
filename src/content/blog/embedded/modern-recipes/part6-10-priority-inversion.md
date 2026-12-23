---
title: "Priority Inversion 진단·예방 — Mars Pathfinder Lesson 추적"
slug: "embedded/modern-recipes/part6-10-priority-inversion"
date: 2026-04-15T09:09:00
description: "며칠에 한 번 나는 워치독 리셋을 FreeRTOS trace hook 기록으로 추적해 우선순위 역전인지 가르고, 우선순위 상속 뒤에 남는 대기 시간을 계산하고 줄입니다."
series: "Modern Embedded Recipes"
seriesOrder: 72
tags: [recipes, priority-inversion, mars-pathfinder, pi, mutex]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"급한 태스크가 늦었다면, 기다리는 동안 누가 돌았는지를 봅니다."** 잠금과 상관없는 낮은 태스크가 돌았다면 우선순위 역전입니다. mutex로 바꾸면 그 시간은 사라지지만, 잠금을 쥔 태스크의 남은 일은 그대로 기다려야 합니다.

## 어떤 상황에서 쓰나

모터를 제어하는 태스크 `ctrl`은 10 ms마다 돌고, 일을 마칠 때마다 워치독에 신호를 줍니다. 시스템에서 우선순위가 가장 높고 한 번에 0.5 ms만 일합니다. 그런데 며칠에 한 번 워치독이 보드를 리셋합니다. 평균 CPU 사용률은 6%도 되지 않고, 코드를 읽어도 `ctrl`이 멈출 곳은 보이지 않습니다. 디버거를 붙여 두면 며칠 동안 아무 일도 없습니다.

이 글은 이 사건 하나를 네 단계로 풉니다. 역전인지 CPU가 모자란 것인지 가르고, 누가 잠금을 쥐고 있었는지 기록하고, 고친 뒤에도 남는 대기 시간을 계산하고, 그 시간을 줄입니다. 이론과 Mars Pathfinder 사건의 경과는 [PRTOS 3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에, 커널이 우선순위를 올리고 내리는 코드는 [PRTOS 3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)에 있습니다.

실행 환경은 [6-08](/blog/embedded/modern-recipes/part6-08-software-timer)과 같습니다. FreeRTOS-Kernel V11.2.0(`ARM_CM3` 포트)을 Arm GNU Toolchain 14.2.Rel1 `-O2`로 빌드해 QEMU 11.2.0의 `mps2-an385` 보드 모델에서 `-icount shift=5`로 돌렸습니다. 이 옵션은 명령 하나를 32 ns로 치므로 출력이 매번 같지만, 실물 보드의 시간은 아닙니다. tick(커널이 시간을 세고 태스크를 깨우는 주기)은 1 ms이고, 우선순위는 숫자가 클수록 높습니다. 전체 파일과 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 역전인가, CPU가 모자란가

며칠을 기다릴 수 없으니, 잠금을 쥐는 시간과 메시지의 빈도를 키운 재현용 펌웨어로 봅니다. 태스크는 셋입니다. 설정값은 여러 태스크가 함께 쓰므로 잠금(lock) `cfg`로 보호합니다. 잠금을 쥔 태스크를 **소유자**(owner), 잠금을 쥐고 일하는 부분을 **보호 구간**이라고 합니다. [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)의 critical section과 달리 인터럽트나 다른 태스크를 막지 않습니다. 잠금을 만드는 두 방법인 binary semaphore와 mutex는 [6-05](/blog/embedded/modern-recipes/part6-05-mutex-usage)에서 비교했습니다.

| 태스크 | 우선순위 | 하는 일 | `cfg` |
|---|---:|---|---|
| `ctrl` | 5 | 10 ms마다 설정값을 읽고 모터를 제어. 마감 10 ms | 잠깐 씀 |
| `comm` | 3 | 평균 0.5초에 한 번 통신 인터럽트가 깨우면 메시지를 30 ms 동안 해석 | 쓰지 않음 |
| `log` | 1 | 100 ms마다 설정값을 로그로 복사 | 1 ms 동안 쥠 |

`log`가 `cfg`를 쥔 순간 메시지가 오면 `comm`이 `log`를 밀어내고 돕니다. 그사이 `ctrl`이 깨어나 `cfg`를 요청합니다. `log`가 놓아 줘야 하는데, `log`는 `comm`이 끝날 때까지 돌지 못합니다. 결국 우선순위 5인 `ctrl`이 우선순위 3인 `comm`을 기다립니다. 이것이 **우선순위 역전**(priority inversion)입니다. `comm`은 `cfg`를 쓰지도 않으므로, 잠금을 쓰는 코드만 읽어서는 원인이 보이지 않습니다.

마감을 놓치는 이유는 이것 말고도 있습니다. `ctrl`보다 높은 태스크가 CPU를 오래 써도 똑같이 늦습니다. 둘은 겉으로 같아 보이지만 고칠 곳이 다릅니다. CPU가 모자란 것이라면 mutex로 바꿔도 나아지지 않습니다.

평균 CPU 사용률은 둘을 가르지 못합니다. 재현용 펌웨어의 사용률 12 ~ 13%는 `ctrl` 약 5%(10 ms마다 0.5 ms), `comm` 약 6%(평균 500 ms마다 30 ms), `log` 약 1%(100 ms마다 1.3 ms)를 더한 것인데, 30 ms짜리 일이 어느 순간에 몰렸는지는 보여 주지 않습니다. 필요한 것은 **늦은 그 한 번 동안의 기록**입니다. `ctrl`이 깨어난 때부터 일을 마칠 때까지를 잠금을 기다린 시간과 나머지로 나누고, 각각 누가 CPU를 썼는지 더하면 답이 나옵니다.

## 누가 잠금을 쥐고 있었나

### 커널의 trace hook에 기록을 붙인다

FreeRTOS 커널은 태스크를 바꾸거나 잠금을 주고받는 곳마다 `trace`로 시작하는 매크로를 부릅니다. 기본값은 빈 매크로이고, `FreeRTOSConfig.h`에서 먼저 정의하면 그 자리에 정의한 코드가 들어갑니다. 잠금을 쓰는 코드는 고치지 않아도 됩니다. 쓰는 hook은 아홉 개입니다.

| hook | 불리는 때 | 기록 |
|---|---|---|
| `traceTASK_SWITCHED_IN` | 다음에 돌 태스크를 고른 직후 | 누가 도는가 |
| `traceMOVED_TASK_TO_READY_STATE` | 태스크가 돌 준비가 됨 | `ctrl`이 깨어난 시각 |
| `traceQUEUE_RECEIVE`, `traceQUEUE_SEND` | 잠금을 얻음, 놓음 | 소유자 |
| `traceBLOCKING_ON_QUEUE_RECEIVE` | 잠금을 기다리기 직전 | 기다리는 태스크와 소유자 |
| `traceQUEUE_RECEIVE_FAILED` | 얻지 못하고 돌아감 | 포기한 시각 |
| `traceTASK_PRIORITY_INHERIT`, `traceTASK_PRIORITY_DISINHERIT` | 소유자의 우선순위가 바뀜 | 올라간 값, 돌아온 값 |
| `traceTASK_INCREMENT_TICK` | tick마다 | 마지막으로 살아 있던 시각 |

semaphore와 mutex의 hook 이름에 `QUEUE`가 들어 있는 것은 FreeRTOS가 둘 다 큐로 만들기 때문입니다. 이 표를 옮긴 헤더가 `lt-hooks.h`이고, `FreeRTOSConfig.h`가 포함합니다. 아래는 핵심만 옮긴 발췌입니다. 전체 파일은 모두 [글 끝](#전체-코드로-재현하기)에 있습니다.

```c
/* lt-hooks.h (excerpt) */
#define traceTASK_SWITCHED_IN() do {                                          \
    if (lt_running != pxCurrentTCB->uxTaskNumber) {                           \
        lt_running = pxCurrentTCB->uxTaskNumber;                              \
        lt_record(LT_RUN, 0, lt_running, pxCurrentTCB->uxPriority);           \
    } } while (0)

/* only queues that were given a number are recorded */
#define LT_LOCK(kind, q, arg) do { if ((q)->uxQueueNumber != 0)               \
    lt_record((kind), (q)->uxQueueNumber, lt_running, (arg)); } while (0)
#define LT_OWNER(q) ((q)->uxQueueType != queueQUEUE_IS_MUTEX ? 0 :            \
    uxTaskGetTaskNumber((q)->u.xSemaphore.xMutexHolder))
#define traceBLOCKING_ON_QUEUE_RECEIVE(q)  LT_LOCK(LT_WAIT, q, LT_OWNER(q))
```

매크로는 커널 소스 안에서 펼쳐지므로 밖에 공개되지 않은 구조체 필드인 `xMutexHolder`(소유자)를 바로 읽을 수 있습니다. binary semaphore에는 소유자라는 것이 없어서 커널도 모릅니다. 그래서 `traceQUEUE_RECEIVE`로 마지막에 얻은 태스크를 따로 적어 둡니다. 번호가 0인 큐는 기록하지 않으므로 데이터 큐가 기록을 채우지 않습니다. 다만 커널은 이 번호를 초기화하지 않습니다. 힙을 해제했다가 다시 쓰는 제품에서는 데이터 큐에 `vQueueSetQueueNumber(q, 0)`을 불러 둡니다.

`lt_record()`는 이벤트 하나를 8 B로 만들어 링 버퍼(ring buffer)에 넣습니다. 칸이 다 차면 가장 오래된 것부터 덮어쓰는 배열이라, 언제 멈춰도 마지막 이벤트들이 남습니다. 다음에 덮어쓸 칸은 리셋 때 반쯤 쓰였을 수 있으므로 읽지 않습니다. hook은 태스크와 ISR(Interrupt Service Routine) 양쪽에서 불리므로, 적는 동안에는 인터럽트를 막습니다. 버퍼는 `.noinit` 섹션에 둡니다. 시작 코드가 0으로 지우지 않는 RAM이라 워치독 리셋을 거쳐도 남습니다.

```c
/* locktrace.c (excerpt) */
typedef struct { uint32_t t; uint8_t kind, lock, task, arg; } event_t;
static struct {
    uint32_t magic, stopped;
    volatile uint32_t head, alive;
    event_t ev[EVENTS];
} lt __attribute__((section(".noinit")));

void lt_record(uint32_t kind, uint32_t lock, uint32_t task, uint32_t arg)
{
    UBaseType_t mask = portSET_INTERRUPT_MASK_FROM_ISR();
    if (!lt.stopped) {
        lt.ev[lt.head % EVENTS] = (event_t){ clock_now(), (uint8_t)kind,
            (uint8_t)lock, (uint8_t)task, (uint8_t)arg };
        portMEMORY_BARRIER();                    /* the entry first, then the count */
        lt.head = lt.head + 1;
    }
    portCLEAR_INTERRUPT_MASK_FROM_ISR(mask);
}
```

애플리케이션이 할 일은 두 가지입니다. 태스크와 잠금에 번호를 붙이고, `ctrl`이 일을 마친 곳에서 `lt_done()`을 부릅니다. 번호는 `vTaskSetTaskNumber(ctrl_h, CTRL)`와 `vQueueSetQueueNumber(cfg, 1)`로 붙이고, `configUSE_TRACE_FACILITY`가 1이어야 합니다. 마감을 볼 태스크의 번호는 `LT_WATCH`(여기서는 1)와 같아야 합니다. 번호는 1 ~ 15를 씁니다. 번호를 붙이지 않은 태스크가 돈 시간은 `idle`의 몫으로 나오므로 모든 태스크에 붙입니다. 부팅할 때 `lt_found()`가 참이면 지난번 기록이 남은 것이므로 `lt_report()`로 풀어 봅니다.

### 리셋 뒤에 읽은 기록

워치독 시간을 20 ms로 두고 `cfg`를 binary semaphore로 만든 처음 상태의 펌웨어를 돌렸습니다. 얼마 뒤 워치독이 보드를 리셋했고, 다음 부팅이 이 기록을 찍었습니다. 시각은 `ctrl`이 깨어난 때를 0으로 한 ms입니다.

```text
booting
-- record from before the reset --
255 events cover 409 ms
  -9.15  log takes cfg
  -9.04  comm runs
   0.00  ctrl ready
   0.00  ctrl runs
   0.01  ctrl waits for cfg
   0.02  comm runs
ctrl job so far:   9.99 ms
who ran           lock wait  other time
ctrl     itself     0.00 ms     0.00 ms
comm     lower      9.97 ms     0.00 ms
```

`log`가 `cfg`를 얻고 0.11 ms 만에 `comm`이 끼어들었고, 9 ms 뒤에 깨어난 `ctrl`이 `cfg`를 기다리기 시작했습니다. 아래 표가 답입니다. `ctrl`이 잠금을 기다린 9.97 ms 내내 우선순위가 낮고(`lower`) **잠금과도 상관없는 `comm`이 돌았습니다**. 역전입니다. 기록이 20 ms가 아니라 10 ms쯤에서 끝난 것은 워치독이 `ctrl`의 앞 주기에 받은 신호부터 시간을 세기 때문입니다.

비교하려고 CPU가 모자란 경우도 만들었습니다. 잠금은 다투지 않게 하고 `comm`의 우선순위만 6으로 올려 `ctrl`과 함께 깨웠습니다.

```text
ctrl job so far:  30.56 ms
who ran           lock wait  other time
ctrl     itself     0.00 ms     0.50 ms
comm     higher     0.00 ms    30.05 ms
```

`ctrl`이 늦은 것은 같지만 30.05 ms가 오른쪽 칸에 있습니다. 잠금을 기다린 적이 없고, 더 높은 태스크가 CPU를 썼습니다. 이 표를 읽는 법은 다음과 같습니다.

| 가장 큰 값 | 뜻 | 고칠 곳 |
|---|---|---|
| `lock wait` 칸의 `lower`, 잠금이 binary semaphore | 우선순위 역전 | mutex로 바꿈 |
| `lock wait` 칸의 `lower`나 `idle`, 잠금이 mutex | 소유자가 잠금을 쥔 채 다른 것을 기다림 | 기다림을 잠금 밖으로, 겹친 잠금 풀기 |
| `lock wait` 칸의 `owner` | 보호 구간이 김 | 보호 구간 줄이기 |
| 어느 칸이든 `higher` | 역전이 아니라 CPU가 모자람 | 우선순위와 일의 양 |
| `other time` 칸의 `lower`, 기록에 `gives up on` | 기다리지 않고 되풀이해 시도함. 잠금 때문에 늦었지만 잠금 대기로 세지 않음 | 대기 시간을 줌 |
| `other time` 칸의 `itself` | `ctrl` 자신의 일이 김 | `ctrl`의 코드 |

인터럽트가 쓴 시간은 따로 나오지 않고, 그때 끊긴 태스크의 몫에 들어갑니다. 짧아야 할 태스크의 시간이 까닭 없이 길면 ISR을 의심합니다.

## 며칠에 한 번만 나는 이유

역전이 나려면 `log`가 잠금을 쥔 짧은 틈에 메시지가 와야 합니다. 메시지가 아무 때나 온다면, 한 번 올 때 그 틈에 걸릴 확률은 **잠금을 쥔 시간 ÷ `log`의 주기**입니다. `ctrl`은 10 ms마다 깨어나고 `comm`은 30 ms 동안 도니, 일단 걸리면 `ctrl`은 거의 틀림없이 늦습니다.

워치독을 끄고 메시지 2,000번 동안 `ctrl`이 10 ms 넘게 기다린 횟수를 셌습니다. 메시지 간격은 200 ~ 800 ms에서 무작위로 골랐습니다.

| `cfg`의 종류 | 쥐는 시간 | 계산한 횟수 | 센 횟수 |
|---|---:|---:|---:|
| binary semaphore | 0.2 ms | 4 | 4 |
| binary semaphore | 1 ms | 20 | 23 |
| binary semaphore | 10 ms | 200 | 200 |
| mutex | 1 ms | 0 | 0 |

센 횟수가 계산과 조금 다른 것은 메시지가 오는 때를 무작위로 골랐기 때문입니다.

같은 식에 제품의 값을 넣어 봅니다. 제품의 `log`는 1초마다 20 µs 동안 잠금을 쥐고 메시지는 10초에 한 번 온다고 하면 확률은 5만 분의 1입니다. 평균 50만 초, 약 5.8일에 한 번 납니다. 보호 구간을 줄이기만 하고 binary semaphore를 그대로 두면 이렇게 **더 드물어질 뿐 없어지지 않습니다.** 오히려 찾기 어려워집니다.

### 드문 버그를 자주 나게 만든다

식을 거꾸로 쓰면 재현하는 방법이 나옵니다.

- **틈을 넓힙니다.** 시험 빌드에서만 잠금 안에 CPU를 쓰는 지연을 넣습니다. 20 µs를 10 ms로 늘리면 5.8일이 약 17분이 됩니다.
- **끼어드는 쪽을 늘립니다.** 메시지를 더 자주, 간격을 무작위로 보냅니다. 간격이 일정하면 두 주기가 계속 어긋난 채로 맞물려 영영 안 만날 수도 있습니다.
- **시작 시점을 훑습니다.** 두 태스크가 깨는 시각을 한 tick씩 옮겨 모든 조합을 시험합니다. 다음 절의 `lab.c`가 이 방법을 씁니다.

> ⚠️ 이 시험은 제어를 일부러 늦춥니다. 모터 전원을 떼거나 모터가 움직여도 안전한 상태에서 합니다.

지연을 넣고 재현한 버그가 현장의 그 버그라는 보장은 없습니다. 현장에서 가져온 기록과 순서가 같은지 맞춰 봐야 합니다.

1997년 Mars Pathfinder 팀도 이 길을 갔습니다. JPL(Jet Propulsion Laboratory) 엔지니어 Glenn Reeves의 [글](https://jacobfilipp.com/DrDobbs/articles/DDJ/1999/9911/9911a/9911as1.htm)에 따르면 이 문제를 착륙 전에도 봤지만 다시 나게 하지 못했습니다. 비행 소프트웨어에는 이벤트를 링 버퍼에 남기는 기능이 있었고, 이 오류를 만난 태스크가 기록을 멈추고 내보내게 되어 있었습니다. 화성에서는 그 기록을 받을 수 없었으므로, 팀은 같은 작업을 실험실에서 되풀이해 18시간 안에 재현했습니다. 문제의 잠금은 팀의 코드가 아니라 VxWorks의 `select()` 안에 있었고, 그 잠금을 만드는 옵션에서 우선순위 상속(다음 절에서 설명)을 켜서 고쳤습니다. 버스 데이터를 나눠 주는 태스크(`bc_dist`)가 이 글의 `ctrl`, 여러 중간 태스크가 `comm`, 기상 데이터 태스크가 `log` 자리였습니다.

## 고친 뒤에도 남는 시간

FreeRTOS에서 고치는 코드는 한 줄입니다. `xSemaphoreCreateBinary()` 대신 `xSemaphoreCreateMutex()`로 만듭니다. `FreeRTOSConfig.h`의 `configUSE_MUTEXES`가 1이어야 쓸 수 있고, 기본값은 0입니다. mutex에는 **우선순위 상속**(priority inheritance)이 있습니다. 급한 태스크가 기다리기 시작하면 커널이 소유자의 우선순위를 그만큼 올려, 중간 태스크가 끼어들지 못하게 합니다.

이 순간도 기록에 남습니다. 여기부터는 `log`가 `cfg`를 4 ms 쥐게 하고 겹치는 순서를 고정한 실험(`lab.c`)입니다. `ctrl`이 0 ms에, `comm`이 1 ms에 깨어납니다.

```text
16 events cover 5 ms
  -1.08  log takes cfg
   0.00  ctrl ready
   0.00  ctrl runs
   0.01  ctrl waits for cfg, owner log
   0.01  log raised to priority 5
   0.02  log runs
   2.95  log gives cfg
   2.95  log back to priority 1
   2.96  ctrl ready
   2.96  ctrl runs
   2.96  ctrl takes cfg
   2.97  ctrl gives cfg
   3.47  ctrl job done
ctrl job so far:   3.47 ms
who ran           lock wait  other time
ctrl     itself     0.01 ms     0.51 ms
log      owner      2.94 ms     0.00 ms
```

`log`의 우선순위가 1에서 5로 올랐다가 `cfg`를 놓으면서 1로 돌아왔습니다. `comm`은 1 ms에 깨어났지만 표에 없습니다. 남은 것은 소유자 `log`의 2.94 ms입니다. **상속은 상관없는 태스크의 시간만 없애고, 소유자가 잠금 안에서 할 일은 줄이지 않습니다.**

아래 그림은 같은 시점을 세 가지 잠금으로 돌린 것입니다. 점선 상자는 `ctrl`이 기다린 시간이고, 괄호 안은 우선순위입니다. 첫째와 셋째에서 `comm`의 30 ms가 점선 상자 안에 들어와 있는지 보면 됩니다. 셋째의 `net`과 `bus`는 아래 '잠금이 겹치면'에서 설명합니다. 지금은 mutex를 써도 다시 길어지는 경우가 있다는 것만 보면 됩니다.

![ctrl의 대기 시간을 비교한 시간표. binary semaphore에서는 comm이 30 ms 돌아 33.0 ms를 기다리고, mutex에서는 log가 우선순위 5로 올라 2.95 ms만 기다린다. mutex 둘이 겹치면 log가 우선순위 2에 머물러 다시 33.6 ms를 기다린다](/images/blog/modern-recipes/diagrams/part6-10-lock-wait-timeline.svg)

### 상한을 계산하고 맞춰 본다

마감을 지키는지 알려면 평균이 아니라 가장 긴 대기를 알아야 합니다. 기다리는 동안 돌 수 있는 일을 모두 더하면 상한이 나옵니다. 더할 것은 세 가지입니다.

1. 소유자의 보호 구간
2. 소유자가 잠금 안에서 다른 것을 기다리는 시간
3. 그동안 소유자를 밀어낼 수 있는 태스크의 일. 상속으로 올라간 소유자보다 우선순위가 높은 태스크만 셉니다. 대기 중에 여러 번 깨는 태스크는 깨는 횟수만큼 더합니다.

여기서는 `comm`이 한 번만 깨고 `log`도 잠금을 한 번만 쥐므로 각각 한 번씩 더합니다. `comm`이 기다리는 동안 두 번 깬다면 `SEM`의 상한은 30 ms가 더 늘어납니다. `log`의 보호 구간은 4 ms, `comm`은 30 ms입니다. `ctrl`과 `comm`이 깨는 tick을 각각 12가지, `log`가 잠금을 잡는 시점을 6가지로 옮겨 864가지 조합을 돌리고, 가장 긴 대기를 상한과 비교했습니다. 표의 첫 두 줄은 방금 본 두 실험입니다. `SLEEP`부터 `LIMIT`까지는 mutex로 바꾼 뒤에 만나는 경우로 아래에서 하나씩 설명하고, `SHORT`는 '무엇을 고치나'에서 씁니다. 지금은 마감 10 ms를 넘는 줄이 어느 것인지만 봅니다.

| 상황 | 이름 | 상한 계산 | 상한 | 가장 긴 대기 |
|---|---|---|---:|---:|
| binary semaphore | `SEM` | 4 + 30 | 34 ms | 34.10 ms |
| mutex | `MUTEX` | 4 | 4 ms | 4.05 ms |
| mutex를 쥔 채 10 ms 잠 | `SLEEP` | 4 + 10 | 14 ms | 14.02 ms |
| mutex 둘이 겹침 | `CHAIN` | 4 + 30 | 34 ms | 33.65 ms |
| 소유자가 다른 mutex도 쥠 | `NEST` | 4 + 1 tick | 5 ms | 5.00 ms |
| 대기 시간 0으로 되풀이 | `POLL` | 4 + 30 + 1 tick | 35 ms | 35.00 ms |
| 2 tick만 기다리고 포기 | `LIMIT` | 2 tick | 2 ms | 2.02 ms |
| 복사만 잠금 안에서 | `SHORT` | 0.1 | 0.1 ms | 0.14 ms |

측정값이 계산보다 조금 큰 줄이 여럿인 것은 커널이 쓴 시간 때문입니다. tick 인터럽트가 일의 0.2%쯤을 더하고, 태스크를 바꾸는 데도 시간이 듭니다. `lab.c`는 이 몫으로 0.2%와 50 µs를 더한 값을 `bound`로 찍습니다. `POLL`은 시도할 때마다 태스크가 두 번 바뀌므로 한 번에 12 µs쯤을 더 넣습니다. 측정이 `bound`를 넘으면 종료 코드 1로 끝나므로, 숫자를 바꿔 가며 계산이 맞는지 시험할 수 있습니다. 보호 구간을 0.7 ~ 9.1 ms, `comm`을 5.3 ~ 45 ms로 바꾼 세 벌에서도 상한을 넘은 값은 없었습니다. 다만 0.7 ms에서는 `CHAIN`의 잠금이 `ctrl`이 깨기 전에 풀려 겹치지 않았습니다. 이 실험은 계산이 틀렸는지 찾는 시험이지, 가장 긴 대기를 증명하는 시험은 아닙니다.

여기서 마감 10 ms를 지키는 것은 `MUTEX`, `NEST`, `LIMIT`, `SHORT`뿐입니다. mutex를 썼는데도 실패한 세 줄은 이유가 서로 다릅니다.

### 소유자가 잠금 안에서 기다리면

`SLEEP`은 `log`가 `cfg`를 쥔 채 플래시 쓰기가 끝나기를 10 ms 기다리는 경우입니다.

```text
who ran           lock wait  other time
idle                0.04 ms     0.00 ms
ctrl     itself     0.01 ms     0.51 ms
comm     lower      8.99 ms     0.00 ms
log      owner      2.94 ms     0.00 ms
```

우선순위를 올려도 자고 있는 태스크는 돌지 못합니다. 그래서 mutex인데도 `lower`인 `comm`이 돌았습니다. `comm`을 줄여도 소용없습니다. 그 자리를 `idle`이 채울 뿐이고, `ctrl`은 플래시를 기다립니다.

### 잠금이 겹치면

`CHAIN`에는 우선순위 2인 `net`이 더 있습니다. `net`은 `cfg`를 쥔 채 `log`가 쥔 두 번째 잠금 `bus`를 기다립니다. 그 뒤에 `ctrl`이 `cfg`를 기다립니다.

```text
  -1.07  log takes bus
  -0.99  net runs
  -0.99  net takes cfg
  -0.48  net waits for bus, owner log
  -0.48  log raised to priority 2
  -0.47  log runs
   0.00  ctrl ready
   0.00  ctrl runs
   0.01  ctrl waits for cfg, owner net
   0.01  net raised to priority 5
   0.02  log runs
   1.00  comm runs
```

`net`은 5로 올랐지만 `log`는 2에 머물렀고, 1 ms에 깬 우선순위 3의 `comm`이 `log`를 밀어냈습니다. FreeRTOS V11.2.0의 [`xTaskPriorityInherit()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6639-L6734)는 기다리려는 잠금의 소유자 하나만 올리고, 그 소유자가 또 무엇을 기다리는지는 보지 않기 때문입니다.

순서가 바뀌면 결과도 바뀝니다. `ctrl`이 먼저 기다려 `net`이 5가 된 뒤에 `net`이 `bus`를 기다리면, `log`도 5를 물려받습니다. 그래서 `net`이 `cfg`를 쥐고 일하는 0.5 ms와 `comm`의 30 ms는 함께 더해지지 않습니다. 상한은 둘 중 나쁜 순서로 잡아야 합니다. 두 순서의 커널 동작은 [PRTOS 3-05의 Chained Inheritance](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#chained-inheritance)에서 비교합니다.

### 여러 mutex를 쥔 소유자

`NEST`의 `log`는 `bus`를 쥔 채 `cfg`를 얻었다가 `cfg`를 먼저 놓고, `bus`를 쥔 채 8 ms를 더 일합니다. FreeRTOS는 소유자가 **마지막 mutex를 놓을 때** 우선순위를 되돌립니다([`tasks.c` L6764](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6764)). 그래서 `cfg`를 놓은 뒤에도 `log`는 5입니다.

`ctrl`은 `cfg`가 풀려 깨어나지만 우선순위가 같으므로 `log`를 밀어내지 못합니다. 다음 tick에 차례가 돌아올 때까지 최대 1 tick을 더 기다립니다. `log`가 `bus`를 쥔 채 `cfg`를 다시 잡으면 그 시간도 더해집니다. `ctrl`이 `cfg`를 얻은 뒤에도 `log`가 `bus`를 놓을 때까지 tick마다 번갈아 돌므로, `ctrl`의 일이 1 tick보다 길면 그만큼 늦어집니다. 이 교대가 시간 분할(time slicing)입니다. `configUSE_TIME_SLICING`을 0으로 끄면 `log`가 `bus`를 놓을 때까지 기다려, 가장 긴 대기가 5.00 ms에서 12.05 ms로 늘었습니다. 그동안 `comm`처럼 중간에 있는 태스크도 `log`에 밀립니다.

### 대기 시간 0과 timeout

"오래 기다리면 안 되니 대기 시간을 0으로 두고 될 때까지 시도하자"는 코드가 있습니다. 실험의 `POLL`입니다.

```c
while (xSemaphoreTake(cfg, 0) != pdPASS) vTaskDelay(1);   /* mutex, but no inheritance */
```

결과는 35.00 ms로 가장 나빴습니다. 커널은 어떤 태스크가 실제로 기다리기 시작할 때만 소유자의 우선순위를 올립니다. 대기 시간이 0이면 상속하는 코드까지 가지 않고 돌아가므로([`queue.c` L1741](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1741-L1751)), mutex를 쓰고도 binary semaphore와 같아집니다. `ctrl`이 자는 사이 `log`가 잠금을 놓았다가 다시 잡으면 그만큼 더 늘어납니다. 기록에는 `ctrl gives up on cfg`가 tick마다 반복되고, 보고서에서는 `comm`의 30 ms가 `lock wait`가 아니라 `other time` 칸에 `lower`로 나옵니다.

`LIMIT`처럼 짧은 대기 시간을 주고, 실패하면 지난번 설정값으로 제어하는 방법은 쓸 만합니다. 대기가 2 tick에서 끝나고, 기다리는 동안에는 상속도 됩니다. 대신 864번 중 317번은 설정값을 새로 읽지 못했으므로, 옛 값으로 몇 번까지 돌아도 되는지 정해야 합니다.

포기하는 순간 커널은 `log`의 우선순위를 다시 내립니다. 단, 소유자가 mutex를 하나만 쥐고 있을 때만 그렇습니다([`tasks.c` L6871](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6871)). 둘 이상 쥐고 있으면 기다리는 태스크가 없는데도 높은 우선순위가 남습니다([PRTOS 3-05의 실행](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#disinherit-after-timeout)). 여기서도 mutex를 겹쳐 쥐지 않는 편이 계산하기 쉽습니다.

## 무엇을 고치나

앞의 결과를 고치는 순서로 옮기면 이렇습니다.

1. **공유 자원은 mutex로 보호합니다.** `comm`의 30 ms가 상한에서 빠집니다. binary semaphore는 신호를 보낼 때 씁니다([6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage)).
2. **잠금을 쥔 채 기다리지 않습니다.** 플래시와 통신의 완료, 다른 큐, `vTaskDelay()`가 모두 해당합니다.
3. **보호 구간을 줄입니다.** 남는 대기가 곧 이 길이입니다. 잠금 안에서는 복사만 하고 가공은 밖에서 합니다.
4. **잠금은 한 번에 하나만 쥡니다.** 둘이 꼭 필요하면 모든 태스크가 같은 순서로 잡습니다. 상속은 교착 상태(deadlock)를 막지 못합니다. 순서를 정하는 코드는 [6-05](/blog/embedded/modern-recipes/part6-05-mutex-usage#lock-ordering-규칙)에 있습니다.

2번과 3번은 대개 한 번에 고칩니다. 사건의 `log`는 이렇게 고칩니다.

```c
/* 회피: log formats and writes while it holds cfg */
xSemaphoreTake(cfg, portMAX_DELAY);
write_log(&settings);
xSemaphoreGive(cfg);

/* Good: only the copy is inside the lock */
settings_t copy;
xSemaphoreTake(cfg, portMAX_DELAY);
copy = settings;
xSemaphoreGive(cfg);
write_log(&copy);
```

파일을 읽어 설정을 바꾸는 태스크도 같습니다. 파일은 잠금 밖에서 읽고 바뀐 값만 잠금 안에서 옮깁니다.

이렇게 고친 것이 `SHORT`입니다. 설정값 복사 0.1 ms만 잠금 안에 두자 가장 긴 대기가 4.05 ms에서 0.14 ms가 됐습니다. 1번을 빼고 3번만 하면 앞에서 본 것처럼 며칠에 한 번 나는 버그가 됩니다.

고친 뒤에는 상한을 다시 더합니다. `ctrl`이 서로 다른 소유자의 잠금을 두 개 쓴다면 두 보호 구간을 모두 더합니다([PRTOS 3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling)). `ctrl` 자신의 일과 더 높은 태스크, 인터럽트의 시간까지 더해 마감보다 작아야 합니다.

이 사건을 `SHORT`처럼 고치면 남는 대기 0.1 ms에 `ctrl`의 일 0.5 ms를 더해 0.6 ms이고, 커널이 쓰는 시간이 조금 더 붙습니다. `ctrl`보다 높은 태스크는 없습니다. 실험에서 가장 긴 일은 0.653 ms였고 마감 10 ms까지 여유가 큽니다. 실물에서는 보드에서 잰 시간과 인터럽트의 몫을 넣어 다시 더합니다.

> ⚠️ ISR에서는 mutex를 쓰지 않습니다.

ISR은 태스크가 아니라서 소유자가 될 수 없고 우선순위를 물려줄 상대도 없습니다. `semphr.h`도 mutex를 [ISR에서 쓸 수 없다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L703)고 적습니다. ISR은 semaphore나 태스크 통지(notification)로 신호만 보내고, 잠금은 깨어난 태스크가 잡습니다.

> ⚠️ 마감이 다른 태스크에 같은 우선순위를 주지 않습니다.

`comm`을 `ctrl`과 같은 5로 두면 둘이 tick마다 번갈아 돌아 `ctrl`의 일이 늘어납니다. [6-02](/blog/embedded/modern-recipes/part6-02-task-design)의 측정에서는 3 tick이던 일이 6 tick이 됐습니다. 보고서에는 `other time` 칸의 `higher`로 나옵니다. 이것은 역전이 아니므로 mutex가 아니라 우선순위를 고칩니다.

## 제품에 옮길 때

**비용.** 이벤트 하나는 RAM 8 B이고, 명령으로는 37 ~ 47개입니다. `cost.c`로 재면 mutex를 얻고 놓는 데 드는 명령이 156개에서 229개로, 태스크를 바꿨다 돌아오는 데 드는 명령이 425개에서 519개로 늘었습니다. 앞의 펌웨어는 초당 약 630개를 기록하므로 256칸이 0.4초를 담습니다. 버퍼는 **마감의 몇 배를 담는지**로 정합니다. 소유자가 잠금을 얻은 시점까지 거슬러 올라가야 하기 때문입니다. binary semaphore에서 소유자의 `takes` 줄이 기록에 없으면 소유자도 `lower`로 나오므로, 그때는 역전으로 읽지 않습니다. 사이클 비용은 보드에서 다시 잽니다.

**hook 안에서 할 수 있는 일.** hook은 인터럽트를 막은 구간이나 스케줄러가 멈춘 동안에도 불립니다. 문자열을 찍거나 커널의 대기 함수를 부르면 안 되고, 숫자 몇 개만 적고 나와야 합니다. SystemView 같은 도구도 같은 매크로를 정의하므로([6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging)) 그대로는 둘을 함께 쓸 수 없습니다. 이 기록기는 코어가 하나라고 가정합니다.

**시계.** `clock_now()`는 멈추지 않는 32비트 카운터면 됩니다. 이 글은 25 MHz 타이머를 썼습니다. 절전 모드에서 멈추는 카운터라면 자는 동안의 시간이 기록에서 빠집니다.

**리셋 뒤에 읽기.** 링커 스크립트에 `.noinit`를 만들고, 부팅할 때 `magic`으로 이 기록기가 쓴 영역인지 확인합니다. 내용이 깨졌는지는 알 수 없으므로 제품에서는 CRC(Cyclic Redundancy Check)와 펌웨어 버전을 함께 넣습니다. 전원이 꺼졌다 켜지면 RAM 내용은 믿을 수 없습니다. 데이터 캐시가 있는 칩에서는 캐시에만 있던 기록이 리셋으로 사라질 수 있으므로 버퍼를 캐시하지 않는 영역에 두거나 리셋 전에 캐시를 비웁니다([10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)). `.noinit`에 남긴 기록을 다루는 방법은 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#mcu-mini-dump--qemu에서-끝까지)에, 리셋이 워치독 때문인지 확인하는 방법은 [4-12](/blog/embedded/modern-recipes/part4-12-watchdog#reset-원인-확인)에 있습니다. 리셋하지 않는 제품이라면 마감을 놓친 태스크가 `lt_stop()`으로 기록을 멈추고 `lt_report()`를 부릅니다.

## Linux와 POSIX에서는

진단하는 질문은 같지만 기본값이 다릅니다. FreeRTOS의 mutex는 늘 상속을 하는데, **POSIX(Portable Operating System Interface)의 mutex는 기본값이 `PTHREAD_PRIO_NONE`이라 상속하지 않습니다.** 실시간 우선순위를 쓰는 프로그램이라면 mutex를 만들 때 소유자의 우선순위를 다루는 규칙(protocol)을 골라야 합니다.

| protocol | 소유자의 우선순위 | 고를 때 |
|---|---|---|
| `PTHREAD_PRIO_NONE` | 바뀌지 않음 | 실시간 스레드가 쓰지 않는 잠금 |
| `PTHREAD_PRIO_INHERIT` | 높은 스레드가 기다리면 그 값으로 오름 | 실시간 스레드가 쓰는 잠금의 기본 선택 |
| `PTHREAD_PRIO_PROTECT` | 쥐는 즉시 미리 정한 우선순위 상한(priority ceiling)으로 오름 | 쓰는 스레드가 모두 정해진 닫힌 시스템 |

다음 함수는 둘 중 하나로 mutex를 만듭니다. 지원하지 않는 protocol이면 `ENOTSUP`이 돌아오므로 결과를 꼭 확인합니다.

```c
#include <pthread.h>

/* protocol: PTHREAD_PRIO_INHERIT or PTHREAD_PRIO_PROTECT. Returns 0 or an errno. */
int rt_mutex_init(pthread_mutex_t *m, int protocol, int ceiling)
{
    pthread_mutexattr_t a;
    int err = pthread_mutexattr_init(&a);
    if (err) return err;
    err = pthread_mutexattr_setprotocol(&a, protocol);
    if (!err && protocol == PTHREAD_PRIO_PROTECT)
        err = pthread_mutexattr_setprioceiling(&a, ceiling);
    if (!err) err = pthread_mutex_init(m, &a);
    (void)pthread_mutexattr_destroy(&a);
    return err;
}
```

먼저 `PTHREAD_PRIO_INHERIT`를 고릅니다. 미리 정할 값이 없고, 다툼이 없으면 우선순위도 바뀌지 않습니다. 소유자가 다른 상속 mutex를 기다리면 그 소유자까지 이어서 올리도록 표준이 정하므로, `CHAIN`에서 본 문제도 없습니다. [Performance Engineering 4-05](/blog/embedded/performance-engineering/part4-05-mutex#priority-inheritance)가 Linux에서 잰 대기는 `NONE`에서 320 ms, `INHERIT`에서 20 ms였습니다.

`PTHREAD_PRIO_PROTECT`는 기다리는 스레드가 없어도 우선순위를 올립니다. 그래서 급한 스레드가 도착하기 전에 보호 구간이 끝나기 쉽습니다. 대신 그 잠금을 쓰는 가장 높은 우선순위를 우선순위 상한으로 정해 두어야 하고, 그보다 높은 스레드가 잠그려 하면 `EINVAL`로 실패합니다. Linux의 glibc에서는 실시간 정책이 아닌 스레드가 잠가도 실패하고, 우선순위를 올릴 권한도 있어야 합니다. 그래서 `pthread_mutex_lock()`의 결과도 확인합니다. 스레드를 추가할 때마다 이 값을 다시 봐야 한다는 뜻입니다. 기다리는 스레드가 없어도 우선순위를 바꾸므로 비용은 `PTHREAD_PRIO_INHERIT`와 따로 잽니다.

FreeRTOS mutex에는 우선순위 상한을 받는 인자가 없습니다. 같은 효과를 `vTaskPrioritySet()`으로 흉내 내는 방법과 우선순위 상한의 이론은 [PRTOS 3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling)에 있습니다. 1990년 논문의 원래 규약은 우선순위 상속과 달리 교착 상태까지 막지만, `PTHREAD_PRIO_PROTECT`와는 다른 규칙입니다.

## 전체 코드로 재현하기

`rdimon.specs`가 들어 있는 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)의 `bin`을 `PATH` 앞에 둡니다. 아래 파일을 한 폴더에 두고 커널을 받습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
```

본문의 결과는 다음 순서로 나옵니다. 마지막 반복문의 `$o`는 여러 옵션으로 나뉘어야 하므로 zsh가 아니라 bash에서 실행합니다. `COUNT=2000`인 네 줄은 가상 시간으로 17분쯤을 돌리므로 하나에 몇 분이 걸릴 수 있습니다. `lab.c`도 `-DSHOW=1`이 없으면 864가지 조합을 모두 돌리므로 하나에 수십 초가 걸립니다.

```bash
bash run.sh field.c locktrace.c
bash run.sh lab.c locktrace.c -DSCENE=CPU -DSHOW=1
bash run.sh field.c locktrace.c -DCOUNT=2000 -DHOLD_US=200
bash run.sh field.c locktrace.c -DCOUNT=2000
bash run.sh field.c locktrace.c -DCOUNT=2000 -DHOLD_US=10000
bash run.sh field.c locktrace.c -DCOUNT=2000 -DMUTEX=1
for s in SEM MUTEX SLEEP CHAIN; do
  bash run.sh lab.c locktrace.c -DSCENE=$s -DSHOW=1
done
for s in SEM MUTEX SLEEP CHAIN NEST POLL LIMIT SHORT; do
  bash run.sh lab.c locktrace.c -DSCENE=$s
done
bash run.sh lab.c locktrace.c -DSCENE=NEST -DconfigUSE_TIME_SLICING=0
bash run.sh cost.c locktrace.c
bash run.sh cost.c -DNO_TRACE
for o in "-DHOLD_US=3200 -DCOMM_US=17000 -DNAP=6 -DNET_US=1500" \
         "-DHOLD_US=700 -DCOMM_US=45000 -DNAP=3 -DNET_US=250" \
         "-DHOLD_US=9100 -DCOMM_US=5300 -DNAP=21 -DNET_US=2700"; do
  for s in SEM MUTEX SLEEP CHAIN NEST POLL LIMIT SHORT; do
    bash run.sh lab.c locktrace.c -DSCENE=$s $o
  done
done
```

상한을 비교하는 여덟 줄은 이렇게 나와야 합니다. 단위는 µs입니다.

```text
longest wait 34096 us (bound 34118), longest job 34609 us
longest wait 4046 us (bound 4058), longest job 4560 us
longest wait 14018 us (bound 14078), longest job 14532 us
longest wait 33653 us (bound 34118), longest job 34168 us
longest wait 5001 us (bound 5060), longest job 5515 us
longest wait 35003 us (bound 35545), longest job 35516 us
longest wait 2016 us (bound 2054), longest job 2526 us, 317 of 864 jobs skipped the read
longest wait 138 us (bound 150), longest job 653 us
```

<details>
<summary>기록기: lt-hooks.h, locktrace.h, locktrace.c</summary>

```c title="lt-hooks.h"
/* lt-hooks.h: included by FreeRTOSConfig.h. The macros expand inside tasks.c
   and queue.c, so they may read the kernel's private structures. */
#include <stdint.h>

enum lt_kind { LT_RUN = 1, LT_TAKE, LT_WAIT, LT_GIVE, LT_FAIL,
               LT_RAISE, LT_LOWER, LT_READY, LT_DONE };
#define LT_WATCH 1u                              /* number of the deadline task */
extern volatile uint32_t lt_running;             /* number of the running task */
void lt_record(uint32_t kind, uint32_t lock, uint32_t task, uint32_t arg);
void lt_alive(void);

#define traceTASK_SWITCHED_IN() do {                                          \
    if (lt_running != pxCurrentTCB->uxTaskNumber) {                           \
        lt_running = pxCurrentTCB->uxTaskNumber;                              \
        lt_record(LT_RUN, 0, lt_running, pxCurrentTCB->uxPriority);           \
    } } while (0)
#define traceMOVED_TASK_TO_READY_STATE(tcb) do {                              \
    if ((tcb)->uxTaskNumber == LT_WATCH)                                      \
        lt_record(LT_READY, 0, LT_WATCH, 0); } while (0)
#define traceTASK_INCREMENT_TICK(tick)   lt_alive()
#define traceTASK_PRIORITY_INHERIT(tcb, prio)                                 \
    lt_record(LT_RAISE, 0, (tcb)->uxTaskNumber, (prio))
#define traceTASK_PRIORITY_DISINHERIT(tcb, prio)                              \
    lt_record(LT_LOWER, 0, (tcb)->uxTaskNumber, (prio))

/* only queues that were given a number are recorded */
#define LT_LOCK(kind, q, arg) do { if ((q)->uxQueueNumber != 0)               \
    lt_record((kind), (q)->uxQueueNumber, lt_running, (arg)); } while (0)
#define LT_OWNER(q) ((q)->uxQueueType != queueQUEUE_IS_MUTEX ? 0 :            \
    uxTaskGetTaskNumber((q)->u.xSemaphore.xMutexHolder))
#define traceQUEUE_RECEIVE(q)              LT_LOCK(LT_TAKE, q, 0)
#define traceQUEUE_SEND(q)                 LT_LOCK(LT_GIVE, q, 0)
#define traceQUEUE_RECEIVE_FAILED(q)       LT_LOCK(LT_FAIL, q, 0)
#define traceBLOCKING_ON_QUEUE_RECEIVE(q)  LT_LOCK(LT_WAIT, q, LT_OWNER(q))
```

```c title="locktrace.h"
/* locktrace.h: record who held a lock and who ran, read it after a reset */
#ifndef LOCKTRACE_H
#define LOCKTRACE_H
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

typedef struct { const char *name; unsigned prio; } lt_task_t;
extern const lt_task_t lt_tasks[];               /* index = task number, 0 = idle */
extern const char *const lt_locks[];             /* index = lock number, 0 unused */
extern const unsigned lt_task_count, lt_lock_count;

#define lt_done() lt_record(LT_DONE, 0, lt_running, 0)     /* the job is finished */
void lt_stop(void);                              /* keep what is recorded */
int  lt_found(void);                             /* a record survived the reset */
void lt_clear(void);                             /* call once before the scheduler */
void lt_report(void);                            /* explain LT_WATCH's last job */
#endif
```

```c title="locktrace.c"
/* locktrace.c: ring buffer in RAM that the startup code does not clear */
#include "locktrace.h"
#include "board.h"

#define EVENTS 256u                              /* power of two, 8 bytes each */
#define MAGIC  0x4C4F434Bu
#define IDS    16u                               /* task and lock numbers stay below this */
typedef struct { uint32_t t; uint8_t kind, lock, task, arg; } event_t;
static struct {
    uint32_t magic, stopped;
    volatile uint32_t head, alive;
    event_t ev[EVENTS];
} lt __attribute__((section(".noinit")));
volatile uint32_t lt_running;

void lt_record(uint32_t kind, uint32_t lock, uint32_t task, uint32_t arg)
{
    UBaseType_t mask = portSET_INTERRUPT_MASK_FROM_ISR();
    if (!lt.stopped) {
        lt.ev[lt.head % EVENTS] = (event_t){ clock_now(), (uint8_t)kind,
            (uint8_t)lock, (uint8_t)task, (uint8_t)arg };
        portMEMORY_BARRIER();                    /* the entry first, then the count */
        lt.head = lt.head + 1;
    }
    portCLEAR_INTERRUPT_MASK_FROM_ISR(mask);
}
void lt_alive(void) { if (!lt.stopped) lt.alive = clock_now(); }
void lt_stop(void)  { lt.alive = clock_now(); lt.stopped = 1; }
int  lt_found(void) { return lt.magic == MAGIC && lt.head != 0; }
void lt_clear(void) { lt.stopped = 0; lt.head = 0; lt.magic = MAGIC; }

static const char *task_name(unsigned n)
{
    return n < lt_task_count ? lt_tasks[n].name : "?";
}
static const char *lock_name(unsigned n)
{
    return n < lt_lock_count ? lt_locks[n] : "?";
}
static void ms(int32_t clocks)                   /* prints with 0.01 ms resolution */
{
    unsigned c = (unsigned)(clocks < 0 ? -clocks : clocks) / (CLOCKS_PER_US * 10u);
    pr("%*s%u.%02u", c < 1000u ? 3 : c < 10000u ? 2 : 1, clocks < 0 ? "-" : "",
       c / 100u, c % 100u);
}

static void print_event(const event_t *e, uint32_t t0)
{
    ms((int32_t)(e->t - t0));
    pr("  %s ", task_name(e->task));
    switch (e->kind) {
    case LT_RUN:   pr("runs\n"); break;
    case LT_TAKE:  pr("takes %s\n", lock_name(e->lock)); break;
    case LT_GIVE:  pr("gives %s\n", lock_name(e->lock)); break;
    case LT_FAIL:  pr("gives up on %s\n", lock_name(e->lock)); break;
    case LT_RAISE: pr("raised to priority %u\n", e->arg); break;
    case LT_LOWER: pr("back to priority %u\n", e->arg); break;
    case LT_READY: pr("ready\n"); break;
    case LT_DONE:  pr("job done\n"); break;
    case LT_WAIT:  pr("waits for %s", lock_name(e->lock));
                   if (e->arg) pr(", owner %s", task_name(e->arg));
                   pr("\n"); break;
    default:       pr("?\n");
    }
}

void lt_report(void)
{
    const unsigned me = LT_WATCH;
    /* a full ring loses one more: a reset may have cut off the write over the oldest */
    uint32_t n = lt.head < EVENTS ? lt.head : EVENTS - 1u, first = lt.head - n;
    uint32_t start = lt.head, from, end = lt.alive;
    uint32_t taken_at[IDS] = { 0 }, waiting[IDS] = { 0 }, rest[IDS] = { 0 };
    unsigned owner[IDS] = { 0 }, wants[IDS] = { 0 }, running = 0, owners = 0, open = 0;

    for (uint32_t i = first; i != lt.head; i++) {          /* find the newest job */
        const event_t *e = &lt.ev[i % EVENTS];
        if (e->task >= IDS || e->lock >= IDS) { pr("number above %u\n", IDS - 1u); return; }
        if (e->task != me) continue;
        if (e->kind == LT_DONE) open = 0;
        else if (!open && e->kind != LT_RUN) { open = 1; start = i; }
    }
    if (start == lt.head) { pr("no job of %s in the record\n", task_name(me)); return; }
    from = start;
    uint32_t t0 = lt.ev[start % EVENTS].t, last = t0;

    for (uint32_t i = first; i != lt.head; i++) {
        const event_t *e = &lt.ev[i % EVENTS];
        unsigned k = e->lock, who = e->task;
        int in_job = (int32_t)(i - start) >= 0;
        if (in_job) {                                      /* charge the time slice */
            (wants[me] ? waiting : rest)[running] += e->t - last;
            last = e->t;
        }
        if (e->kind == LT_RUN)  running = who;
        if (e->kind == LT_WAIT) {
            wants[who] = k;                      /* a mutex names its owner itself */
            if (e->arg && e->arg < IDS && !owner[k]) { owner[k] = e->arg; taken_at[k] = i; }
        }
        if (e->kind == LT_FAIL) wants[who] = 0;
        if (e->kind == LT_GIVE) owner[k] = 0;
        if (e->kind == LT_TAKE) { wants[who] = 0; owner[k] = who; taken_at[k] = i; }
        if (!in_job) continue;
        unsigned t = me;                         /* follow the chain of owners */
        for (int hop = 0; hop < (int)IDS && wants[t] && owner[wants[t]]; hop++) {
            if ((int32_t)(taken_at[wants[t]] - from) < 0) from = taken_at[wants[t]];
            t = owner[wants[t]];
            owners |= 1u << t;
        }
        if (who == me && e->kind == LT_DONE) { end = last; break; }
    }
    if ((int32_t)(last - end) > 0) end = last;
    if ((int32_t)(end - last) > 0) (wants[me] ? waiting : rest)[running] += end - last;

    pr("%u events cover %u ms\n", (unsigned)n,
       (unsigned)((lt.alive - lt.ev[first % EVENTS].t) / (CLOCKS_PER_US * 1000u)));
    for (uint32_t i = from; i != lt.head; i++) {
        const event_t *e = &lt.ev[i % EVENTS];
        if ((int32_t)(e->t - end) > 0) break;
        print_event(e, t0);
    }
    pr("%s job so far:", task_name(me));
    ms((int32_t)(end - t0));
    pr(" ms\nwho ran           lock wait  other time\n");
    for (unsigned i = 0; i < lt_task_count && i < IDS; i++) {
        if (waiting[i] + rest[i] < 5u * CLOCKS_PER_US) continue;
        const char *role = i == me ? "itself" : owners & (1u << i) ? "owner" :
            i == 0 ? "" : lt_tasks[i].prio >= lt_tasks[me].prio ? "higher" : "lower";
        pr("%-8s %-7s ", task_name(i), role);
        ms((int32_t)waiting[i]); pr(" ms  "); ms((int32_t)rest[i]); pr(" ms\n");
    }
}
```

</details>

<details>
<summary>실험: field.c, lab.c, cost.c</summary>

```c title="field.c"
/* field.c: the product. ctrl runs every 10 ms and feeds the watchdog.
   -DCOUNT=n counts long waits over n bursts instead of using the watchdog. */
#include "locktrace.h"
#include "board.h"

#ifndef COUNT
#define COUNT 0
#endif
#ifndef MUTEX
#define MUTEX 0                                  /* 0: binary semaphore */
#endif
#ifndef HOLD_US
#define HOLD_US 1000                             /* log keeps the lock this long */
#endif
#define BURST_US 30000                           /* comm parses one message burst */

enum { IDLE, CTRL, COMM, LOG };
const lt_task_t lt_tasks[] = {
    { "idle", 0 }, { "ctrl", 5 }, { "comm", 3 }, { "log", 1 } };
const char *const lt_locks[] = { "", "cfg" };
const unsigned lt_task_count = 4, lt_lock_count = 2;

static SemaphoreHandle_t cfg;
static TaskHandle_t ctrl_h, comm_h, log_h;
static volatile unsigned bursts, long_waits;
static const unsigned count = COUNT;

void TIMER0_Handler(void)                        /* a message at a random time */
{
    static uint32_t x = 2463534242u;
    BaseType_t woken = pdFALSE;
    TIMER0(T_INTCLR) = 1;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    TIMER0(T_VALUE) = (200000u + x % 600000u) * CLOCKS_PER_US;   /* 200 - 800 ms */
    vTaskNotifyGiveFromISR(comm_h, &woken);
    portYIELD_FROM_ISR(woken);
}

static void ctrl_task(void *arg)                 /* priority 5: motor control */
{
    TickType_t next = xTaskGetTickCount();
    (void)arg;
    for (;;) {
        uint32_t t0 = clock_now();
        xSemaphoreTake(cfg, portMAX_DELAY);
        if (clock_now() - t0 > 10000u * CLOCKS_PER_US) long_waits++;
        burn_us(20);                             /* read the settings */
        xSemaphoreGive(cfg);
        burn_us(500);                            /* control law */
        lt_done();
        WDOG(0x00C) = 1;                         /* INTCLR reloads the watchdog */
        if (count && bursts >= count) {
            pr("%u bursts, cfg held %u us every 100 ms: %u waits over 10 ms\n",
               bursts, HOLD_US, long_waits);
            hosted_exit(0);
        }
        (void)xTaskDelayUntil(&next, pdMS_TO_TICKS(10));
    }
}
static void comm_task(void *arg)                 /* priority 3: never uses cfg */
{
    (void)arg;
    for (;;) {
        (void)ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
        bursts++;
        burn_us(BURST_US);
    }
}
static void log_task(void *arg)                  /* priority 1: every 100 ms */
{
    TickType_t next = xTaskGetTickCount();
    (void)arg;
    for (;;) {
        burn_us(300);
        xSemaphoreTake(cfg, portMAX_DELAY);
        burn_us(HOLD_US);                        /* copy the settings to the log */
        xSemaphoreGive(cfg);
        (void)xTaskDelayUntil(&next, pdMS_TO_TICKS(100));
    }
}

int main(void)
{
    if (!count && lt_found()) {                  /* we came back from a reset */
        pr("-- record from before the reset --\n");
        lt_report();
        return 0;
    }
    lt_clear();
    if (MUTEX) cfg = xSemaphoreCreateMutex();
    else { cfg = xSemaphoreCreateBinary(); xSemaphoreGive(cfg); }
    configASSERT(cfg != NULL);
    configASSERT(xTaskCreate(ctrl_task, "ctrl", 256, NULL, 5, &ctrl_h) == pdPASS);
    configASSERT(xTaskCreate(comm_task, "comm", 256, NULL, 3, &comm_h) == pdPASS);
    configASSERT(xTaskCreate(log_task, "log", 256, NULL, 1, &log_h) == pdPASS);
    vQueueSetQueueNumber(cfg, 1);                /* numbers used by the recorder */
    vTaskSetTaskNumber(ctrl_h, CTRL);
    vTaskSetTaskNumber(comm_h, COMM);
    vTaskSetTaskNumber(log_h, LOG);

    TIMER0(T_VALUE) = TIMER0(T_RELOAD) = 200000u * CLOCKS_PER_US;
    NVIC_ISER = TIMER0_BIT;
    TIMER0(T_CTRL) = (1u << 3) | 1u;             /* interrupt on, run */
    if (!count) {
        pr("booting\n");
        WDOG(0x000) = 10000u * CLOCKS_PER_US;    /* reset at the 2nd timeout, 20 ms */
        WDOG(0x008) = 3;                         /* interrupt and reset enabled */
    }
    vTaskStartScheduler();
    return 3;
}
```

```c title="lab.c"
/* lab.c: one inversion scene per build. Each round starts log, then ctrl and
   comm at every combination of start ticks, for several times at which log
   takes the lock; the worst round is compared with the bound worked out by hand. -DSHOW=1 stops at the first late job. */
#include "locktrace.h"
#include "board.h"

enum { CPU, SEM, MUTEX, SLEEP, CHAIN, NEST, POLL, SHORT, LIMIT };
#ifndef SCENE
#define SCENE SEM
#endif
#ifndef SHOW
#define SHOW 0
#endif
#ifndef HOLD_US
#define HOLD_US  4000                            /* log works this long with cfg */
#endif
#ifndef COMM_US
#define COMM_US  30000                           /* one burst of comm */
#endif
#ifndef NET_US
#define NET_US   500                             /* CHAIN: net's own work with cfg */
#endif
#ifndef NAP
#define NAP      10                              /* SLEEP: ticks asleep with cfg */
#endif
#define AFTER_US 8000                            /* NEST: log keeps bus after cfg */
#define COPY_US  100                             /* SHORT: only the copy is locked */
#define TRY      2                               /* LIMIT: ticks ctrl will wait */
#define JOB_US   500                             /* ctrl's control law */
#define LATE_US  10000                           /* ctrl's deadline */
#define ROUND    150                             /* ticks */
#define STEPS    12                              /* start ticks tried for each task */

enum { IDLE, CTRL, COMM, NET, LOG };
const lt_task_t lt_tasks[] = { { "idle", 0 }, { "ctrl", 5 },
    { "comm", SCENE == CPU ? 6 : 3 }, { "net", 2 }, { "log", 1 } };
const char *const lt_locks[] = { "", "cfg", "bus" };
const unsigned lt_task_count = 5, lt_lock_count = 3;

/* log takes the lock this long after its tick; the next tick may wake ctrl */
static const uint16_t lead_us[] = { 900, 950, 970, 980, 990, 995 };
#define LEADS (sizeof lead_us / sizeof lead_us[0])

static SemaphoreHandle_t cfg, bus;
static void take(SemaphoreHandle_t s)
{
    while (xSemaphoreTake(s, portMAX_DELAY) != pdPASS) {}
}
static void until(TickType_t t)
{
    TickType_t now = xTaskGetTickCount();
    if ((int32_t)(t - now) > 0) vTaskDelay(t - now);
}
#define ROUNDS     (STEPS * STEPS * LEADS)
#define CTRL_AT(r) ((r) * ROUND + 1 + (SHOW ? 1 : (r) % STEPS))
#define COMM_AT(r) ((r) * ROUND + 1 + (SHOW ? (SCENE == CPU ? 1 : 2) : (r) / STEPS % STEPS))

static uint32_t us_since(TickType_t release)     /* tick count plus SysTick */
{
    TickType_t t;
    uint32_t part;
    do {
        t = xTaskGetTickCount();
        part = (REG(0xE000E014) - REG(0xE000E018)) / CLOCKS_PER_US;
    } while (t != xTaskGetTickCount());
    return (uint32_t)(t - release) * 1000u + part;
}

/* the longest lock wait, worked out by hand from the lengths above.
   POLL adds about 12 us for every try, one try per tick. */
#define WORK_US ( SCENE == CPU   ? 0 :                                        \
                  SCENE == MUTEX ? HOLD_US :                                  \
                  SCENE == SLEEP ? HOLD_US + NAP * 1000 :                     \
                  SCENE == CHAIN ? HOLD_US +                                  \
                      (NET_US > COMM_US ? NET_US : COMM_US) :                 \
                  SCENE == NEST  ? HOLD_US +                                  \
                      (configUSE_TIME_SLICING ? 1000 : AFTER_US) :            \
                  SCENE == POLL  ? HOLD_US + COMM_US + 1000 +                 \
                      (HOLD_US + COMM_US) / 80 :                              \
                  SCENE == SHORT ? COPY_US :                                  \
                  SCENE == LIMIT ? TRY * 1000 : HOLD_US + COMM_US )
#define BOUND_US (WORK_US + WORK_US / 500 + 50)  /* + tick interrupts, task switches */

static int get_cfg(void)                         /* how ctrl asks for the lock */
{
    if (SCENE == LIMIT) return xSemaphoreTake(cfg, TRY) == pdPASS;
    if (SCENE == POLL) {
        while (xSemaphoreTake(cfg, 0) != pdPASS) vTaskDelay(1);
        return 1;
    }
    take(cfg);
    return 1;
}

static void ctrl_task(void *arg)
{
    uint32_t wait = 0, job = 0;
    unsigned skipped = 0;
    (void)arg;
    for (unsigned r = 0; r < ROUNDS; r++) {
        until(CTRL_AT(r));
        uint32_t t0 = clock_now();
        int ok = get_cfg();
        uint32_t w = clock_now() - t0;
        if (ok) xSemaphoreGive(cfg);             /* a short read of the settings */
        else skipped++;                          /* go on with the previous ones */
        burn_us(JOB_US);
        lt_done();
        uint32_t j = us_since(CTRL_AT(r));
        if (w > wait) wait = w;
        if (j > job) job = j;
        if (SHOW) { lt_stop(); lt_report(); hosted_exit(0); }
    }
    wait /= CLOCKS_PER_US;
    pr("longest wait %u us (bound %u), longest job %u us", (unsigned)wait,
       (unsigned)BOUND_US, (unsigned)job);
    if (skipped) pr(", %u of %u jobs skipped the read", skipped, (unsigned)ROUNDS);
    pr("\n");
    hosted_exit(wait <= BOUND_US ? 0 : 1);
}
static void comm_task(void *arg)
{
    (void)arg;
    for (unsigned r = 0; ; r++) { until(COMM_AT(r)); burn_us(COMM_US); }
}
static void net_task(void *arg)                  /* CHAIN only: cfg, then bus */
{
    (void)arg;
    for (unsigned r = 0; ; r++) {
        until(r * ROUND + 1);
        take(cfg); burn_us(NET_US); take(bus);
        xSemaphoreGive(bus); xSemaphoreGive(cfg);
    }
}
static void log_task(void *arg)
{
    (void)arg;
    for (unsigned r = 0; ; r++) {
        until(r * ROUND);
        burn_us(lead_us[r / (STEPS * STEPS) % LEADS]);
        switch (SCENE) {
        case CPU:   break;
        case CHAIN: take(bus); burn_us(HOLD_US); xSemaphoreGive(bus); break;
        case NEST:  take(bus);
                    take(cfg); burn_us(HOLD_US); xSemaphoreGive(cfg);
                    burn_us(AFTER_US); xSemaphoreGive(bus); break;
        case SLEEP: take(cfg); burn_us(HOLD_US / 2); vTaskDelay(NAP);
                    burn_us(HOLD_US / 2); xSemaphoreGive(cfg); break;
        case SHORT: take(cfg); burn_us(COPY_US); xSemaphoreGive(cfg);
                    burn_us(HOLD_US); break;
        default:    take(cfg); burn_us(HOLD_US); xSemaphoreGive(cfg);
        }
    }
}

static void add(TaskFunction_t f, unsigned number)
{
    TaskHandle_t h;
    configASSERT(xTaskCreate(f, lt_tasks[number].name, 384, NULL,
                             lt_tasks[number].prio, &h) == pdPASS);
    vTaskSetTaskNumber(h, number);
}
int main(void)
{
    lt_clear();
    if (SCENE == SEM) { cfg = xSemaphoreCreateBinary(); xSemaphoreGive(cfg); }
    else cfg = xSemaphoreCreateMutex();
    bus = xSemaphoreCreateMutex();
    vQueueSetQueueNumber(cfg, 1);
    vQueueSetQueueNumber(bus, 2);
    add(ctrl_task, CTRL);
    add(comm_task, COMM);
    if (SCENE == CHAIN) add(net_task, NET);
    add(log_task, LOG);
    vTaskStartScheduler();
    return 3;
}
```

```c title="cost.c"
/* cost.c: instructions per kernel call, with the recorder or -DNO_TRACE */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
#include "board.h"
#ifndef NO_TRACE
#include "locktrace.h"
const lt_task_t lt_tasks[] = { { "idle", 0 }, { "a", 2 }, { "b", 3 } };
const char *const lt_locks[] = { "", "m" };
const unsigned lt_task_count = 3, lt_lock_count = 2;
#endif
#define N 200u
static SemaphoreHandle_t m;
static TaskHandle_t a, b;

static void waiter(void *arg)                    /* priority 3: wakes and sleeps */
{
    (void)arg;
    for (;;) (void)ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
}
static unsigned insns(uint32_t clocks) { return (unsigned)(clocks * 40u / 32u / N); }
static void measure(void *arg)                   /* priority 2 */
{
    (void)arg;
    vTaskDelay(1);
    uint32_t t0 = clock_now();
    for (unsigned i = 0; i < N; i++) { xSemaphoreTake(m, 0); xSemaphoreGive(m); }
    uint32_t pair = clock_now() - t0;
    vTaskDelay(1);
    t0 = clock_now();
    for (unsigned i = 0; i < N; i++) xTaskNotifyGive(b);
    uint32_t round = clock_now() - t0;
    pr("take+give %u, switch there and back %u instructions\n",
       insns(pair), insns(round));
    hosted_exit(0);
}
int main(void)
{
#ifndef NO_TRACE
    lt_clear();
#endif
    m = xSemaphoreCreateMutex();
    configASSERT(xTaskCreate(measure, "a", 256, NULL, 2, &a) == pdPASS);
    configASSERT(xTaskCreate(waiter, "b", 256, NULL, 3, &b) == pdPASS);
    vQueueSetQueueNumber(m, 1);
    vTaskSetTaskNumber(a, 2);
    vTaskSetTaskNumber(b, 3);
    vTaskStartScheduler();
    return 3;
}
```

</details>

<details>
<summary>빌드 스크립트, 설정, 보드 코드</summary>

```bash title="run.sh"
# usage: bash run.sh files.c [-Dflags]    build one demo and run it in QEMU
set -e
K=FreeRTOS-Kernel
P=$K/portable/GCC/ARM_CM3
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -Wall -Wextra \
  -nostartfiles -T link.ld --specs=nano.specs --specs=rdimon.specs \
  -DvPortSVCHandler=SVC_Handler -DxPortPendSVHandler=PendSV_Handler \
  -DxPortSysTickHandler=SysTick_Handler -I. -I$K/include -I$P "$@" board.c \
  $K/tasks.c $K/queue.c $K/list.c \
  $K/portable/MemMang/heap_4.c $P/port.c -o recipe.elf
qemu-system-arm -M mps2-an385 -icount shift=5 -display none -monitor none \
  -serial stdio -semihosting-config enable=on,target=native \
  -kernel recipe.elf || echo "exit code $?"
```

```c title="FreeRTOSConfig.h"
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#define configCPU_CLOCK_HZ                   25000000UL
#define configTICK_RATE_HZ                   1000
#define configTICK_TYPE_WIDTH_IN_BITS        TICK_TYPE_WIDTH_32_BITS
#define configUSE_PREEMPTION                 1
#ifndef configUSE_TIME_SLICING
#define configUSE_TIME_SLICING               1
#endif
#define configMAX_PRIORITIES                 8
#define configMINIMAL_STACK_SIZE             256
#define configTOTAL_HEAP_SIZE                (32 * 1024)
#define configUSE_IDLE_HOOK                  0
#define configUSE_TICK_HOOK                  0
#define configUSE_TIMERS                     0
#define configUSE_MUTEXES                    1
#define configKERNEL_INTERRUPT_PRIORITY      (7u << 5)
#define configMAX_SYSCALL_INTERRUPT_PRIORITY (5u << 5)
#define INCLUDE_vTaskDelay                   1
#define INCLUDE_xTaskDelayUntil              1
#define INCLUDE_vTaskSuspend                 1

/* lock recorder: task and queue numbers come with the trace facility */
#define configUSE_TRACE_FACILITY             1
#ifndef NO_TRACE
#include "lt-hooks.h"
#endif

extern void assertion_failed(const char *file, int line);
#define configASSERT(x) do { if (!(x)) assertion_failed(__FILE__, __LINE__); } while (0)
#endif
```

```c title="board.h"
/* board.h: MPS2 AN385 registers and helpers shared by the experiments */
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#define REG(a)        (*(volatile uint32_t *)(a))
#define TIMER0(off)   REG(0x40000000u + (off))   /* CMSDK timer, IRQ 8 */
#define TIMER1(off)   REG(0x40001000u + (off))   /* free-running clock */
#define WDOG(off)     REG(0x40008000u + (off))   /* CMSDK watchdog */
#define T_CTRL        0x0u
#define T_VALUE       0x4u
#define T_RELOAD      0x8u
#define T_INTCLR      0xCu
#define NVIC_ISER     REG(0xE000E100)
#define TIMER0_BIT    (1u << 8)
#define CLOCKS_PER_US 25u

static inline uint32_t clock_now(void) { return 0xFFFFFFFFu - TIMER1(T_VALUE); }
void pr(const char *fmt, ...);                   /* polled UART0 */
void hosted_exit(int code) __attribute__((noreturn));
void burn_us(uint32_t us);                       /* CPU time, not elapsed time */
#endif
```

```c title="board.c"
/* board.c: startup, UART output and clock for QEMU mps2-an385 */
#include <stdarg.h>
#include <stdio.h>
#include "board.h"

extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss, _estack;
extern int main(void);
void SVC_Handler(void), PendSV_Handler(void), SysTick_Handler(void);

/* 2 instructions per turn, 32 ns each under -icount shift=5. Calibrate on a board. */
void burn_us(uint32_t us)
{
    uint32_t turns = us * 125u / 8u;
    if (turns) __asm volatile("1: subs %0, #1\n bne 1b" : "+r"(turns) : : "cc");
}

void pr(const char *fmt, ...)
{
    char line[128];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    REG(0x40004008) = 1;                         /* UART0 TX enable */
    for (const char *p = line; *p; p++) {
        while (REG(0x40004004) & 1u) {}          /* TX buffer full */
        REG(0x40004000) = (unsigned char)*p;
    }
}

void hosted_exit(int code)                       /* semihosting SYS_EXIT_EXTENDED */
{
    uint32_t block[2] = { 0x20026u, (uint32_t)code };
    register uint32_t r0 __asm("r0") = 0x20;
    register void *r1 __asm("r1") = block;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    for (;;) {}
}
void assertion_failed(const char *file, int line)
{
    pr("ASSERT %s:%d\n", file, line);
    hosted_exit(70);
}

static void fault(void) { pr("unexpected exception\n"); hosted_exit(91); }
static void nmi(void) {}                         /* first watchdog timeout: ignore */
void TIMER0_Handler(void) __attribute__((weak, alias("fault")));

void Reset_Handler(void)
{
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;    /* .noinit is not touched */
    REG(0xE000E408) = 0xC0u;                     /* IRQ 8 priority 6 */
    TIMER1(T_RELOAD) = 0xFFFFFFFFu;              /* counts down at 25 MHz */
    TIMER1(T_VALUE)  = 0xFFFFFFFFu;
    TIMER1(T_CTRL)   = 1;
    hosted_exit(main());
}
__attribute__((section(".vectors"), used))
const void *const vectors[48] = {
    &_estack, Reset_Handler, nmi, fault, fault, fault, fault,
    [11] = SVC_Handler, [14] = PendSV_Handler, [15] = SysTick_Handler,
    [16 + 8] = TIMER0_Handler,
};
```

```text title="link.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 1M
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text* .rodata*) } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss* COMMON) . = ALIGN(8); _ebss = .; } > RAM
  .noinit (NOLOAD) : { . = ALIGN(8); *(.noinit*) . = ALIGN(8); } > RAM
  end = .;
  ASSERT(end + 4096 <= _estack, "RAM does not leave 4K for the main stack")
}
```

</details>

## 정리

- 급한 태스크가 늦은 이유는 평균 사용률이 아니라 늦은 그 한 번의 기록에서 찾습니다. 잠금을 기다리는 동안 소유자도 아니고 우선순위도 낮은 태스크가 돌았으면 역전이고, 더 높은 태스크가 돌았으면 CPU 부족입니다.
- 역전이 날 확률은 잠금을 쥔 시간에 비례합니다. 그래서 보호 구간만 줄이면 버그가 숨고, 지연을 넣어 늘리면 버그가 나타납니다.
- mutex로 바꾼 뒤 남는 대기는 소유자의 보호 구간입니다. 그 안에서 자거나 다른 잠금을 기다리면 그 시간까지 더해집니다.
- 대기 시간이 0인 `xSemaphoreTake()`는 mutex에서도 상속을 일으키지 않습니다. 짧은 대기 시간을 주고 실패했을 때 할 일을 정합니다.
- FreeRTOS의 mutex는 늘 상속하고 POSIX의 mutex는 기본값이 상속 없음입니다. Linux로 옮긴 코드에서는 mutex를 만들 때 `PTHREAD_PRIO_INHERIT`를 직접 고릅니다.

다음 편은 **Timer Wheel 분석**입니다. 타이머가 많아졌을 때 하나를 추가하는 비용과 tick마다 드는 비용이 자료구조에 따라 어떻게 달라지는지 비교합니다.

## 근거 자료

- FreeRTOS-Kernel V11.2.0: [`FreeRTOS.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L615-L690)(trace hook의 기본 정의와 뜻), [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1655-L1880)(잠금을 얻고 기다리는 순서), [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6636-L6950)(우선순위를 올리고 내리는 세 함수)
- [POSIX.1-2024 `pthread_mutexattr_setprotocol()`](https://pubs.opengroup.org/onlinepubs/9799919799/functions/pthread_mutexattr_setprotocol.html)(protocol 세 가지와 기본값), [`pthread_mutex_lock()`](https://pubs.opengroup.org/onlinepubs/9799919799/functions/pthread_mutex_lock.html)(우선순위 상한보다 높은 스레드의 `EINVAL`)
- [Sha·Rajkumar·Lehoczky, "Priority Inheritance Protocols", IEEE Trans. Computers 39(9), 1990](https://www.math.unipd.it/~tullio/RTS/2009/SRL-1990.pdf)(Theorem 3과 6: 여러 잠금을 쓸 때 보호 구간을 더하는 근거. FreeRTOS는 이 규약을 단순화했으므로 잠금을 겹쳐 쥐지 않을 때만 그대로 씁니다), glibc 2.40 [`tpp.c`](https://github.com/bminor/glibc/blob/glibc-2.40/nptl/tpp.c#L142-L152)(`PTHREAD_PRIO_PROTECT`가 `sched_setscheduler()`로 우선순위를 올리는 곳)
- [G. E. Reeves, "Priority Inversion: How We Found It, How We Fixed It", Dr. Dobb's Journal, 1999년 11월](https://jacobfilipp.com/DrDobbs/articles/DDJ/1999/9911/9911a/9911as1.htm)
- QEMU v11.2.0 [`cmsdk-apb-watchdog.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/watchdog/cmsdk-apb-watchdog.c)(두 번째 만료에서 리셋하는 워치독)

## 관련 항목

- [6-05: Mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage) — timeout 처리, 재귀 mutex, 잠금 순서를 정하는 코드
- [6-12: RTOS 디버깅](/blog/embedded/modern-recipes/part6-12-rtos-debugging) — 스택과 힙, CPU 사용률을 함께 기록하는 방법
- [PRTOS 3-04: Priority Inversion](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) — 역전의 상한이 있는 경우와 없는 경우, Mars Pathfinder의 경과
- [PRTOS 3-05: Priority Inheritance](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) — FreeRTOS, Zephyr, Linux가 우선순위를 되돌리는 방식의 차이
- [9-01: Lock-Free Ring](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 데이터를 넘기는 데 잠금을 쓰지 않는 방법
