---
title: "RTOS Software Timer 활용 — One-shot·Auto-reload·Daemon Task"
slug: "embedded/modern-recipes/part6-08-software-timer"
date: 2026-04-15T09:07:00
description: "FreeRTOS 소프트웨어 타이머로 버튼 디바운스, 통신 타임아웃, 주기 점검을 만들고, 타이머를 멈춘 뒤 메모리를 안전하게 해제하는 방법과 명령 큐·우선순위·스택 설정을 실행 결과로 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 70
tags: [recipes, rtos, timer]
topics: ["embedded"]
---

## 한 줄 요약

> **"소프트웨어 타이머는 알람을 대신 울려 주는 태스크 하나에 일을 맡기는 것입니다."** 시작도 정지도 그 태스크에 보내는 부탁이라, 함수가 돌아왔다고 일이 끝난 것은 아닙니다.

## 어떤 상황에서 쓰나

버튼을 누르면 접점이 몇 ms 동안 떨리므로 10 ms 뒤에 다시 읽어야 합니다. 센서에 보낸 요청은 20 ms 안에 답이 없으면 실패로 처리해야 합니다. 입력이 30초 동안 없으면 화면을 끄고, 100 ms마다 태스크들이 살아 있는지도 확인해야 합니다. 이런 알람마다 하드웨어 타이머를 하나씩 쓰면 금세 모자라고, 태스크를 하나씩 만들면 대부분 잠만 자는 태스크에 스택을 나눠 주게 됩니다.

소프트웨어 타이머는 이 알람들을 RTOS의 tick 하나로 처리합니다. 이 글은 FreeRTOS로 버튼 디바운스, 통신 타임아웃, 주기 점검을 만들고, 타이머를 없앨 때 생기는 메모리 오류를 재현해서 고칩니다. 타이머 목록의 구조와, 콜백이 막혔을 때 다른 타이머가 얼마나 밀리는지는 [PRTOS 4-09](/blog/embedded/rtos/practical-internals/part4-09-software-timer)에서 다룹니다.

실행 환경은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)과 같은 FreeRTOS-Kernel V11.2.0(`ARM_CM3` 포트, `heap_4`)과 `mps2-an385` 보드 모델입니다. tick은 1 ms이고, Arm GNU Toolchain 14.2.Rel1 `-O2`로 빌드해 QEMU 11.2.0 `-icount shift=5`에서 돌렸습니다. 이 옵션은 명령 하나를 32 ns로 쳐서 가상 시간을 흘립니다. 그래서 여러 번 돌린 출력이 모두 같았지만, 여기 나온 시간은 실물 보드의 시간이 아닙니다. 전체 파일과 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 핵심 개념

타이머에 등록한 함수를 **콜백**(callback)이라고 합니다. 콜백은 인터럽트가 아니라 커널이 만든 태스크에서 실행됩니다. FreeRTOS 문서는 이 태스크를 timer service task 또는 daemon task라고 부르고, 이 글에서는 **데몬 태스크**로 씁니다.

`xTimerStart()` 같은 함수는 타이머를 직접 건드리지 않습니다. **명령 큐**에 "이 타이머를 시작해 달라"는 명령을 넣고 돌아옵니다. 식당 주문서를 꽂이에 꽂는 것과 같습니다. 꽂았다고 요리가 나온 것은 아니고, 꽂이가 가득 차면 꽂을 수도 없습니다. 데몬 태스크는 명령을 하나씩 꺼내 처리하고, 만료 시각이 된 타이머의 콜백을 차례로 부릅니다. 그래서 콜백 하나가 오래 걸리면 다음 콜백이 모두 늦어집니다.

타이머에는 두 종류가 있고, `xTimerCreate()`의 세 번째 인자로 고릅니다.

- **원샷**(one-shot, `pdFALSE`)은 한 번 콜백을 부르고 멈춥니다. 다시 시작하면 또 쓸 수 있습니다.
- **자동 재시작**(auto-reload, `pdTRUE`)은 멈출 때까지 주기마다 부릅니다. 다음 만료 시각을 "이전 만료 시각 + 주기"로 잡으므로 콜백이 한 번 늦어도 오차가 쌓이지 않습니다.

이 글에서 쓰는 API는 다음과 같습니다.

| API | 하는 일 |
|-----|------|
| `xTimerCreate()`, `xTimerCreateStatic()` | 타이머를 만듭니다. 아직 시작하지 않은 상태입니다 |
| `xTimerStart()`, `xTimerReset()` | 부른 시각부터 주기를 새로 셉니다. 멈춰 있던 타이머도 시작합니다 |
| `xTimerChangePeriod()` | 주기를 바꿉니다. **멈춰 있던 타이머도 시작됩니다** |
| `xTimerStop()`, `xTimerDelete()` | 멈춥니다. 삭제는 동적으로 만든 타이머의 메모리도 돌려줍니다 |
| `xTimerPendFunctionCall()` | 데몬 태스크가 실행할 함수를 명령 큐에 넣습니다 |

만들기를 뺀 나머지는 모두 명령 큐를 거칩니다. 마지막 인자는 큐가 가득 찼을 때 기다릴 tick 수이고, **`pdPASS`는 처리했다는 뜻이 아니라 큐에 넣었다는 뜻**입니다. ISR에서는 기다림이 없는 `xTimerResetFromISR()` 같은 `FromISR` 함수를 씁니다.

## 어떤 타이머를 쓸까

먼저 그 일이 소프트웨어 타이머에 맞는지 봅니다. 기준은 허용하는 시간 오차와 일의 길이입니다.

| 하려는 일 | 쓸 것 | 이유 |
|---|---|---|
| tick보다 짧은 주기, 수십 µs 안에 끝내야 하는 반응 | 하드웨어 타이머와 ISR | tick 단위로는 셀 수 없음 |
| 정해진 시각에 핀을 바꾸는 파형 | 하드웨어 타이머의 출력 기능 | ISR이 늦어져도 파형이 흔들리지 않음 |
| ms 단위의 짧은 일 여러 개 | 소프트웨어 타이머 | 타이머 하나에 40 B면 충분함 |
| 주기적이지만 오래 걸리거나 기다리는 일 | 태스크와 `xTaskDelayUntil()` | 콜백에서 기다리면 다른 타이머가 밀림 |
| 태스크가 응답 하나만 기다림 | `xQueueReceive()` 등의 대기 시간 | 타이머도 콜백도 필요 없음 |

40 B는 이 설정에서 잰 `StaticTimer_t`의 크기입니다. 같은 일을 태스크로 만들면 태스크 정보 80 B에 스택이 따로 듭니다. 스택을 128 word로 작게 잡아도 512 B입니다.

### 얼마나 정확한가

10 ms 주기를 100번 재서 가장 짧은 간격과 가장 긴 간격을 봤습니다. 방해 조건은 7 ms마다 3 ms씩 CPU를 쓰는 우선순위 3 태스크입니다. FreeRTOS는 숫자가 클수록 먼저 실행하고, 이 설정에서는 7이 가장 높습니다. 아래 세 줄은 이 태스크를 똑같이 두고 타이머 쪽만 바꿨습니다.

| 타이머 | 방해 태스크 | 10 ms 주기의 실제 간격 | 100주기 합 |
|---|---|---|---|
| 소프트웨어, 데몬 태스크 우선순위 2 | 없음 | 10.0 ms | 1,000.0 ms |
| 소프트웨어, 데몬 태스크 우선순위 2 | 있음 | **7.0 ~ 13.0 ms** | 1,000.0 ms |
| 소프트웨어, 데몬 태스크 우선순위 7 | 있음 | 9.999 ~ 10.001 ms | 1,000.0 ms |
| 하드웨어 `TIMER0`의 ISR | 있음 | 10.0 ms | 1,000.0 ms |

흔들림을 만든 것은 tick이 아니라 우선순위입니다. 방해 태스크가 3 ms 동안 데몬 태스크를 막으면 콜백도 3 ms 늦습니다. 늦은 콜백 다음에 제때 온 콜백은 간격이 7 ms로 보입니다. 그래도 100주기 합이 그대로인 것은 자동 재시작이 다음 시각을 이전 만료 시각에서 계산하기 때문입니다.

`TIMER0`은 주기를 50 µs로 줄여도 간격이 50 µs로 나왔습니다. 1 ms tick에서 소프트웨어 타이머로는 만들 수 없는 주기입니다. 하드웨어 타이머 쪽 코드는 ISR 하나입니다.

```c
void TIMER0_Handler(void) { TIMER0(T_INTCLR) = 1; mark(); }
```

원샷에는 다른 오차가 있습니다. 한 tick 안의 열 지점에서 5 tick 타이머를 시작했더니 4.1 ~ 5.0 ms 뒤에 콜백이 불렸습니다. 만료 시각이 "시작한 tick 번호 + 5"라서 이미 지나간 tick 조각만큼 짧아집니다. **최소 5 ms를 기다려야 한다면 1 tick을 더합니다.** 6 tick으로 바꾸자 5.1 ~ 6.0 ms가 나왔습니다.

## 레시피 1 — 버튼 디바운스

버튼의 금속 접점은 붙거나 떨어질 때 여러 번 튑니다. 이것을 바운스(bounce)라고 하고, 한 번 눌린 것으로 걸러 내는 일이 디바운스(debounce)입니다. 방법은 간단합니다. 첫 에지(edge, 핀 값이 바뀌는 순간)에서 원샷 타이머를 시작하고 핀 인터럽트를 끕니다. 10 ms 뒤 콜백이 가라앉은 핀을 읽고 인터럽트를 다시 켭니다.

![버튼 핀이 바운스하는 동안 핀 인터럽트는 꺼져 있고, 첫 에지에서 시작한 10 ms 원샷 타이머의 콜백이 가라앉은 핀을 읽어 눌림을 확정한 뒤 인터럽트를 다시 켜는 시간표](/images/blog/modern-recipes/diagrams/part6-08-debounce.svg)

`button_read()`, `button_irq_ack()`, `button_irq_off()`, `button_irq_on()`은 보드마다 다른 부분이라 밖에서 받습니다. 나머지는 그대로 쓸 수 있습니다. `configASSERT()`는 조건이 거짓이면 그 자리에서 멈추는 FreeRTOS의 검사 매크로입니다.

```c title="button.c"
/* button.c: debounce a button with one one-shot timer */
#include "recipes.h"

static TimerHandle_t debounce;
static QueueHandle_t out;                        /* int: 1 = pressed, 0 = released */
volatile unsigned start_ok, start_failed;

void BUTTON_Handler(void)
{
    BaseType_t woken = pdFALSE;
    button_irq_ack();                            /* clear the pending edge */
    if (xTimerResetFromISR(debounce, &woken) == pdPASS) {
        start_ok++;
        if (!EVERY_EDGE) button_irq_off();       /* do not listen to the bounces */
    } else {
        start_failed++;                          /* IRQ stays on: next edge retries */
    }
    portYIELD_FROM_ISR(woken);
}

static void debounce_cb(TimerHandle_t t)
{
    static int stable;
    int level = button_read();
    if (level != stable && xQueueSend(out, &level, 0) == pdPASS) stable = level;
    button_irq_on();
    if (button_read() != stable) {               /* changed before the IRQ was on */
        BaseType_t ok = xTimerReset(t, 0);       /* the call stays outside the assert */
        configASSERT(ok == pdPASS);
        (void)ok;
    }
}

void button_init(QueueHandle_t events)
{
    out = events;
    debounce = xTimerCreate("debounce", pdMS_TO_TICKS(10), pdFALSE, NULL, debounce_cb);
    configASSERT(debounce != NULL);
    button_irq_on();
}
```

`woken`은 이 ISR이 더 높은 우선순위 태스크를 깨웠는지 알려 줍니다. `portYIELD_FROM_ISR()`에 넘기면 ISR이 끝나자마자 데몬 태스크로 넘어갑니다. `FromISR` 함수를 부르는 인터럽트는 우선순위 숫자가 `configMAX_SYSCALL_INTERRUPT_PRIORITY`의 값(이 설정은 5) 이상이어야 하고, 여기서는 6입니다. ISR에서 지킬 규칙은 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에서 다룹니다.

놓치기 쉬운 곳이 네 군데 있습니다.

- **인터럽트는 `pdPASS`일 때만 끕니다.** 명령이 거절됐는데 끄면 다시 켜 줄 콜백이 오지 않아 버튼이 영영 죽습니다. 켜 두면 다음 에지가 다시 시도합니다. 다음 에지가 없으면 그 눌림은 잃으므로, `start_failed`가 0이 아니면 명령 큐를 늘립니다.
- **인터럽트 신호를 ISR 첫머리에서 지웁니다.** STM32의 EXTI처럼 신호(pending 비트)를 소프트웨어가 지워야 하는 칩이 많습니다. 지우지 않은 채 명령까지 거절되면 ISR이 끝나자마자 다시 불리고, 데몬 태스크는 큐를 비울 기회를 얻지 못합니다.
- **인터럽트를 켠 뒤 핀을 한 번 더 읽습니다.** 핀을 읽고 인터럽트를 켜는 사이에 버튼이 떨어지면 그 에지는 아무도 못 봅니다. 값이 다르면 타이머를 다시 시작합니다.
- **타이머 명령은 `configASSERT()` 밖에서 부르고 결과만 검사합니다.** `configASSERT`를 정의하지 않은 빌드에서는 괄호 안의 코드가 통째로 사라집니다([`FreeRTOS.h` L97](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L97-L99)). 명령을 괄호 안에 넣으면 개발 중에는 잘 돌다가 출시 빌드에서 타이머가 시작되지 않습니다. 이 글의 실험 코드(`*-demo.c` 등)는 검사를 늘 켜고 돌리므로 짧게 괄호 안에 썼습니다.

QEMU의 이 보드 모델에는 GPIO가 없어서, `TIMER0`이 바운스하는 파형을 재생하고 핀 인터럽트를 걸게 했습니다. 눌림에 에지 15개, 누르고 있는 동안 1 ms짜리 잡음 하나, 뗌에 에지 5개가 들어갑니다. `screen off`는 버튼 입력이 있을 때마다 `xTimerReset()`으로 다시 세는 화면 끄기 타이머입니다. 제품에서는 30초로 둘 것을 300 ms로 줄였습니다. `motor off`는 `motor_task`가 시작한 50 ms 원샷 타이머이고, 다음 절의 비교에 씁니다.

```text
  29 ms  pressed
  75 ms  motor off
 153 ms  released
 453 ms  screen off
22 edges, commands from the ISR: 3 accepted, 0 rejected
```

에지 22개에서 눌림과 뗌이 한 번씩만 나왔고 잡음은 사라졌습니다. ISR이 보낸 명령은 눌림, 잡음, 뗌에 하나씩 모두 3개입니다.

### 에지마다 다시 시작하면

인터럽트를 끄지 않고 에지마다 `xTimerResetFromISR()`을 부르는 방법도 흔합니다. 같은 파형을 `-DEVERY_EDGE=1`로 돌렸습니다. 두 빌드 모두 우선순위 5인 `motor_task`가 20 ms부터 5 ms 동안 CPU를 쓰고, 끝나면 모터를 끌 타이머를 시작합니다.

```text
  25 ms  motor_off not started: timer queue full
  32 ms  pressed
 154 ms  released
 454 ms  screen off
22 edges, commands from the ISR: 19 accepted, 3 rejected
```

버튼은 잘 동작하는데 **모터가 꺼지지 않습니다.** `motor_task`가 데몬 태스크를 막은 동안 바운스가 길이 10짜리 명령 큐를 채웠고, 뒤늦게 온 `motor_off`의 시작 명령이 거절됐습니다. 명령 큐는 시스템의 모든 타이머가 함께 쓰므로, 버튼의 문제가 모터에서 나타납니다.

에지마다 다시 시작하는 쪽은 마지막 에지부터 10 ms를 세므로 바운스가 길어져도 스스로 늘어난다는 장점이 있습니다. 인터럽트를 끄는 쪽은 첫 에지부터 셉니다. 그래서 쓰는 스위치의 바운스를 오실로스코프로 재고, 가장 긴 값보다 시간을 길게 잡아야 합니다. 앞에서 본 것처럼 원샷은 최대 1 tick이 짧아지므로 1 tick을 더합니다. 명령 수가 입력에 휘둘리지 않는 쪽이 안전하므로 이 글은 인터럽트를 끄는 방법을 권합니다.

## 레시피 2 — 통신 타임아웃

요청을 하나 보내고 그 답만 기다리면 `xQueueReceive()`의 대기 시간으로 충분합니다. 태스크 하나가 요청 여러 개의 답을 동시에 기다릴 때는 요청마다 타이머를 두면 간단합니다. 요청 자리(slot)마다 원샷 타이머를 두고, 답과 타임아웃을 **같은 큐**로 받아 통신 태스크 혼자 판정하게 합니다. 콜백이 요청 상태를 직접 바꾸면 통신 태스크와 데몬 태스크가 같은 데이터를 두고 다툽니다.

타이머 네 개가 콜백 하나를 함께 씁니다. 타이머를 만들 때 네 번째 인자(타이머 ID)에 slot 번호를 넣어 두고, 콜백에서 `pvTimerGetTimerID()`로 꺼내 구분합니다.

```c title="timeout.c"
/* timeout.c: several outstanding requests, one timeout timer per slot */
#include "recipes.h"

#define TIMEOUT_TICKS pdMS_TO_TICKS(20)
static struct {
    TimerHandle_t timer;
    int busy;
    unsigned seq;
    TickType_t sent_at;
} slots[SLOTS];                                  /* touched only by the comm task */
static QueueHandle_t inbox;                      /* responses and timeouts */

static void timeout_cb(TimerHandle_t t)          /* one callback for every slot */
{
    event_t e = { TIMEOUT, (unsigned)(uintptr_t)pvTimerGetTimerID(t), 0 };
    if (xQueueSend(inbox, &e, 0) != pdPASS) {    /* full: retry one period later */
        BaseType_t ok = xTimerReset(t, 0);
        configASSERT(ok == pdPASS);
        (void)ok;
    }
}

BaseType_t send_request(unsigned slot, unsigned seq)
{
    slots[slot].sent_at = xTaskGetTickCount();
    if (xTimerReset(slots[slot].timer, pdMS_TO_TICKS(5)) != pdPASS)
        return pdFAIL;                           /* never send without a timeout */
    slots[slot].seq = seq;
    slots[slot].busy = 1;
    pr("%3u ms  #%u sent\n", (unsigned)slots[slot].sent_at, seq);
    return pdPASS;                               /* the driver transmits here */
}

void on_event(const event_t *e)                  /* called by the comm task */
{
    TickType_t tick = xTaskGetTickCount();
    TickType_t elapsed = tick - slots[e->slot].sent_at;   /* safe across a tick wrap */
    unsigned now = (unsigned)tick, seq = slots[e->slot].seq;

    if (e->kind == RESPONSE && (!slots[e->slot].busy || seq != e->seq)) {
        pr("%3u ms  #%u response too late, dropped\n", now, e->seq);
        return;
    }
    if (e->kind == TIMEOUT && !TRUST_TIMER &&
        (!slots[e->slot].busy || elapsed < TIMEOUT_TICKS)) {
        pr("%3u ms  old timeout of slot %u ignored\n", now, e->slot);
        return;
    }
    slots[e->slot].busy = 0;
    if (e->kind == RESPONSE) (void)xTimerStop(slots[e->slot].timer, 0);
    pr("%3u ms  #%u %s after %u ms\n", now, seq,
       e->kind == RESPONSE ? "done" : "TIMEOUT", (unsigned)elapsed);
}

void timeout_init(QueueHandle_t events)
{
    inbox = events;
    for (uintptr_t i = 0; i < SLOTS; i++) {
        slots[i].timer = xTimerCreate("timeout", TIMEOUT_TICKS, pdFALSE,
                                      (void *)i, timeout_cb);
        configASSERT(slots[i].timer != NULL);
    }
}
```

핵심은 `on_event()`의 `elapsed < TIMEOUT_TICKS`입니다. 타임아웃 이벤트를 받아도 곧바로 믿지 않고, 지금 요청이 정말 20 ms를 넘겼는지 시계로 확인합니다. 이 검사가 있을 때와 없을 때(`-DTRUST_TIMER=1`)를 같은 시나리오로 비교했습니다. 앞부분은 같으므로 17 ms부터 보입니다.

| 검사함 | 검사하지 않음 |
|---|---|
| `17 ms  #2 done after 17 ms` | `17 ms  #2 done after 17 ms` |
| `21 ms  #1 done after 21 ms` | `21 ms  #1 done after 21 ms` |
| `21 ms  #5 sent` | `21 ms  #5 sent` |
| `21 ms  old timeout of slot 0 ignored` | **`21 ms  #5 TIMEOUT after 0 ms`** |
| `21 ms  #3 TIMEOUT after 21 ms` | `21 ms  #3 TIMEOUT after 21 ms` |
| `21 ms  #4 TIMEOUT after 21 ms` | `21 ms  #4 TIMEOUT after 21 ms` |
| `27 ms  #5 done after 6 ms` | `27 ms  #5 response too late, dropped` |
| `30 ms  #4 response too late, dropped` | `30 ms  #4 response too late, dropped` |
| | `41 ms  #5 TIMEOUT after 20 ms` |

통신 태스크는 17 ms에 받은 #2의 데이터를 4 ms 동안 처리했습니다. 그 사이 19 ms에 #1의 답이, 20 ms에 #1의 타임아웃이 차례로 큐에 쌓였습니다. 태스크는 21 ms에 답을 꺼내 #1을 끝내고 같은 slot으로 #5를 보냅니다. 그다음 꺼낸 것이 #1이 남긴 타임아웃입니다. 이것을 믿으면 방금 보낸 #5가 0 ms 만에 실패합니다. 답을 받은 뒤 `xTimerStop()`을 불러도 소용없습니다. 콜백은 이미 실행됐고, 남은 것은 큐에 든 이벤트이기 때문입니다.

늦게 온 답은 번호(`seq`)로 거릅니다. #4의 답은 타임아웃 뒤 30 ms에 도착해 버려졌습니다. 번호가 없으면 같은 slot을 다시 쓴 새 요청의 답으로 잘못 받을 수 있습니다.

## 레시피 3 — 주기 점검과 watchdog

watchdog은 정해진 시간 안에 신호를 주지 않으면 칩을 리셋하는 하드웨어입니다([4-12](/blog/embedded/modern-recipes/part4-12-watchdog)). 자동 재시작 타이머의 콜백에서 watchdog에 신호를 주면 편해 보이지만, 그러면 데몬 태스크가 살아 있다는 것만 증명합니다. 다른 태스크가 모두 멈춰도 watchdog은 만족합니다.

그래서 태스크마다 자기 비트를 켜게 하고, 100 ms마다 **비트가 모두 켜졌을 때만** 신호를 줍니다.

```c title="health.c"
/* health.c: feed the watchdog only when every worker has reported */
#include "recipes.h"
#include "atomic.h"

#define ALL ((1u << WORKERS) - 1u)
static volatile uint32_t alive;                  /* one bit per worker */
volatile uint32_t missing;
static StaticTimer_t check_buf;                  /* no heap for this timer */

void health_report(unsigned worker) { (void)Atomic_OR_u32(&alive, 1u << worker); }

static void check_cb(TimerHandle_t t)
{
    (void)t;
    missing = ALL & ~Atomic_AND_u32(&alive, 0);  /* read the bits and clear them */
    if (missing == 0 || FEED_ALWAYS) watchdog_feed();
}

void health_init(void)
{
    TimerHandle_t check = xTimerCreateStatic("check", pdMS_TO_TICKS(100), pdTRUE,
                                             NULL, check_cb, &check_buf);
    BaseType_t ok = xTimerStart(check, 0);
    configASSERT(check != NULL && ok == pdPASS);
    (void)ok;
}
```

`Atomic_AND_u32(&alive, 0)`은 이전 값을 돌려주면서 0으로 지우는 일을 끊기지 않게 합니다. 읽기와 지우기를 따로 하면 그 사이에 켜진 비트를 잃습니다. 이 타이머는 끝까지 지우지 않으므로 `xTimerCreateStatic()`으로 만들었습니다. 힙 대신 전역 변수 `check_buf`를 써서 메모리 부족으로 생성에 실패할 일이 없습니다. 점검 주기는 가장 느린 태스크의 보고 간격(여기서는 40 ms)보다 길게, watchdog 시간은 점검 주기의 두 배보다 길게 잡습니다. 그래야 보고가 한 번 늦어 신호를 거르더라도 다음 점검에서 신호를 줄 수 있습니다.

작업 태스크 셋 중 1번을 500 ms 이후에 멈추게 하고, watchdog 시간은 250 ms로 두었습니다. 첫 출력이 위 코드이고, 둘째는 비트를 보지 않고 늘 신호를 주는 `-DFEED_ALWAYS=1`입니다.

```text
 510 ms  worker 1 hangs
 750 ms  watchdog fired, missing workers: 0x2
```

```text
 510 ms  worker 1 hangs
3000 ms  watchdog never fired
```

위 코드는 500 ms에 마지막으로 신호를 줬고, 정확히 250 ms 뒤 watchdog이 울렸습니다. `0x2`는 비트 1, 곧 1번 태스크가 보고하지 않았다는 뜻입니다. 제품에서는 이 값을 리셋해도 지워지지 않는 곳에 남겨 두면 어느 태스크가 멈췄는지 알 수 있습니다. 늘 신호를 주는 쪽은 3초가 지나도 고장을 몰랐습니다.

## 타이머를 멈추고 메모리 해제하기

연결이 끊기면 그 연결의 타이머를 멈추고 데이터를 해제합니다. 문제는 콜백이 그 데이터를 쓴다는 점입니다. `xTimerStop()`이 `pdPASS`로 돌아온 뒤 정말 콜백이 안 불리는지부터 확인했습니다. 정지를 부르는 태스크는 우선순위 5, 데몬 태스크는 2입니다.

```text
expired, daemon was asleep   callbacks before stop 0, after stop 0
start and stop both queued   callbacks before stop 0, after stop 1
auto-reload catching up      callbacks before stop 2, after stop 2
```

첫 줄은 뜻밖입니다. 만료 시각이 지난 뒤에 정지를 보냈는데도 콜백이 불리지 않았습니다. 잠에서 깬 데몬 태스크는 만료된 타이머보다 큐의 명령을 먼저 처리하기 때문입니다([`prvTimerTask()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L762-L774)). 그래서 이 버그는 시험에서 잘 드러나지 않습니다. 정지 뒤에 콜백이 도는 것은 다음 경우입니다.

- **콜백이 이미 실행 중일 때**: 높은 우선순위 태스크가 끼어들었거나 콜백이 기다리는 중이면, 정지 뒤에 콜백의 나머지가 실행됩니다.
- **시작 명령이 앞에 밀려 있을 때**(둘째 줄): 시작과 정지가 함께 쌓였는데 주기가 이미 지났으면, 데몬 태스크는 시작을 처리하면서 바로 콜백을 부릅니다([`timers.c` L1004-L1019](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L1004-L1019)).
- **밀린 주기를 따라잡는 중일 때**(셋째 줄): 자동 재시작 타이머가 놓친 주기만큼 콜백을 잇달아 부르는 동안에는 큐를 보지 않습니다([`prvReloadTimer()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L695-L711)).
- **tick 카운터가 넘친 직후일 때**: 데몬 태스크는 다음 명령을 처리하기 전에 옛 목록에 남은 타이머의 콜백을 모두 부릅니다([`prvSwitchTimerLists()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L1089-L1106)). 32비트 tick을 1 kHz로 쓰면 약 49.7일에 한 번입니다.

아주 좁은 틈도 하나 있습니다. 데몬 태스크가 큐를 비운 직후, 만료를 확인하기 직전에 정지 명령이 들어오면 콜백이 먼저 불립니다. 결론은 같습니다. `pdPASS`만 보고 메모리를 해제하면 안 됩니다.

### 데몬 태스크의 통지를 기다린다

해법은 명령 큐가 순서를 지킨다는 점에 있습니다. 정지 명령 바로 뒤에 "여기까지 처리했으면 나를 깨워 달라"는 함수를 넣습니다. 그 함수는 데몬 태스크에서 실행되므로, 깨어났다면 앞의 정지는 처리됐고 실행 중인 콜백도 없습니다. 깨우는 데는 [6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage#task-notification--받는-태스크가-하나일-때)에서 본 태스크 통지(notification)를 씁니다. 0번 칸은 애플리케이션이 이미 쓸 수 있으므로 1번 칸을 따로 씁니다.

![위는 정지 명령 직후 메모리를 해제해 남은 콜백이 해제된 메모리에 쓰는 순서, 아래는 정지 명령과 통지 요청을 넣고 기다려 콜백의 뒷부분과 정지 처리가 끝난 뒤 메모리를 해제하는 순서](/images/blog/modern-recipes/diagrams/part6-08-stop-race.svg)

```c title="timer-stop.c"
/* timer-stop.c: stop a timer and wait until its callback cannot be running */
#include "recipes.h"

#define SYNC_INDEX 1                             /* notification slot for the wait */
#ifndef ROUNDS
#define ROUNDS 2                                 /* 1: only for the experiment below */
#endif

static void daemon_reached(void *task, uint32_t unused)   /* runs in the daemon task */
{
    (void)unused;
    xTaskNotifyGiveIndexed((TaskHandle_t)task, SYNC_INDEX);
}

static BaseType_t stop_and_wait(TimerHandle_t t, TickType_t wait)
{
    TaskHandle_t self = xTaskGetCurrentTaskHandle();
    if (xTimerStop(t, wait) != pdPASS) return pdFAIL;
    if (xTimerPendFunctionCall(daemon_reached, self, 0, wait) != pdPASS) return pdFAIL;
    while (ulTaskNotifyTakeIndexed(SYNC_INDEX, pdTRUE, portMAX_DELAY) == 0) {}
    return pdPASS;
}

/* Block every new start first. pdPASS: stopped, and no callback is running.
   pdFAIL: the command queue stayed full. Free nothing and call again. */
BaseType_t timer_stop_sync(TimerHandle_t t, TickType_t wait)
{
    configASSERT(xTaskGetCurrentTaskHandle() != xTimerGetTimerDaemonTaskHandle());
    for (int i = 0; i < ROUNDS; i++)             /* why twice: see the text */
        if (stop_and_wait(t, wait) != pdPASS) return pdFAIL;
    return pdPASS;
}
```

`stop_and_wait()`가 정지와 통지를 한 번 하고, `timer_stop_sync()`는 그것을 두 번 합니다. 두 번 하는 이유는 다음 절에서 봅니다.

`pdFAIL`이면 아무것도 해제하지 않고 다시 부릅니다. 정지는 여러 번 해도 괜찮으므로 재시도가 안전합니다. 정지 대신 삭제를 먼저 보내면 그렇지 않습니다. 삭제가 처리된 뒤 통지 요청이 실패하면, 재시도할 때 이미 해제된 타이머를 가리키게 됩니다.

`wait`는 큐에 자리가 날 때까지 기다리는 시간이고, 통지는 시간 제한 없이 기다립니다. 도중에 포기하면 늦게 온 통지가 다음 호출을 일찍 깨우기 때문입니다. 그래서 콜백이 끝나지 않으면 이 함수도 돌아오지 않습니다. 기다리는 태스크를 다른 태스크가 지워서도 안 됩니다. 콜백에서 이 함수를 부르면 데몬 태스크가 자기 자신을 기다리므로 `configASSERT`로 막습니다.

### 다시 시작하는 쪽도 막는다

통지만으로는 모자랍니다. 센서를 2 ms 동안 읽고 스스로 다시 시작하는 콜백으로 확인했습니다. 제어 태스크는 센서를 읽는 도중에 끼어들어 `closing`을 켜고, 타이머를 멈추고, 데이터를 해제합니다. 그 메모리는 곧바로 다른 코드가 받아 0과 1000을 적어 둡니다.

```c
static void poll_cb(TimerHandle_t t)             /* one-shot that restarts itself */
{
    session_t *s = pvTimerGetTimerID(t);
    if (STEP == 2 && s->closing) return;
    busy_us(2000);                               /* read a slow sensor */
    if (freed) late_writes++;                    /* for this demo only */
    s->polls++;
    (void)xTimerStart(t, 0);
}
```

| 해제하기 전에 한 일 | 옵션 | 결과 |
|---|---|---|
| `xTimerStop()`만 | `-DSTEP=0` | `5 writes after free, 1000 became 1005` |
| 통지를 한 번 기다림 | `-DSTEP=1 -DROUNDS=1` | `4 writes after free, 1000 became 1004` |
| 콜백이 `closing`을 검사, 통지 한 번 | `-DSTEP=2 -DROUNDS=1` | `4 writes after free, 1000 became 1004` |
| 콜백이 `closing`을 검사, 통지 두 번 | `-DSTEP=2` | `0 writes after free, 1000 became 1000` |

둘째 줄이 실패한 이유는 큐의 순서입니다. 정지와 통지 요청이 먼저 들어갔고, 실행 중이던 콜백이 마지막 줄에서 시작 명령을 그 뒤에 넣었습니다. 데몬 태스크는 멈추고, 통지하고, 다시 시작했습니다.

셋째 줄은 `closing`을 검사하는데도 실패했습니다. 콜백은 이미 검사를 지나 센서를 읽던 중이라, 나중에 켜진 `closing`을 보지 못하고 시작 명령을 넣었습니다. 그 뒤 메모리가 해제되고 새 주인이 0을 적자, 다시 불린 콜백에게는 `closing`마저 꺼진 것으로 보였습니다. 플래그도 해제된 메모리 안에 있었기 때문입니다.

두 번 기다리면 이 틈이 막힙니다. 첫 번째 통지가 오면 검사를 지나쳤던 콜백은 끝났고, 그 콜백이 넣은 시작 명령은 이미 큐에 있습니다. 두 번째 정지는 그 뒤에 서서 시작을 취소합니다. 그 사이에 콜백이 또 불려도 이번에는 `closing`을 보고 돌아갑니다.

이 실험에서는 `closing` 없이 두 번 기다려도(`-DSTEP=1`) 0이 나옵니다. 그래도 플래그는 필요합니다. 두 번째 정지가 처리되기 전에 타이머가 만료되면, 그 콜백이 시작 명령을 또 남깁니다. 플래그가 없으면 몇 번을 기다려도 마지막이라는 보장이 없습니다.

그래서 타이머를 없애는 순서는 이렇습니다.

1. **시작 명령을 보내는 곳을 모두 막습니다.** 콜백은 `closing` 플래그로, ISR은 인터럽트를 꺼서 막습니다. 다른 태스크도 이 타이머를 시작한다면, 플래그 검사와 시작을 같은 mutex로 묶습니다.
2. `timer_stop_sync()`가 `pdPASS`를 돌려줄 때까지 기다립니다.
3. 콜백이 쓰던 메모리를 해제합니다.
4. 동적으로 만든 타이머는 `xTimerDelete()`로 지우고 `pdPASS`인지 확인합니다. 정적으로 만든 타이머는 이제 `StaticTimer_t`를 다시 쓸 수 있습니다.

Linux도 같은 조건을 답니다. 콜백이 끝나기를 기다리는 `timer_delete_sync()`의 주석은 부르는 쪽이 타이머의 재시작을 막지 않으면 "this function is meaningless"라고 적습니다. 그래서 타이머를 없앨 때는 재시작까지 막는 `timer_shutdown_sync()`를 쓰라고 권합니다.

## 명령 큐가 가득 찼을 때

길이 10짜리 큐에 시작 명령 12개를 보내고, 부르는 위치와 대기 시간만 바꿔 받아들여진 수를 셌습니다.

| 부르는 곳 | `xTicksToWait` | 받아들여진 수 |
|---|---:|---:|
| `main()`, 스케줄러 시작 전 | 100 | **10** |
| 데몬 태스크보다 높은 우선순위 태스크 | 0 | **10** |
| 데몬 태스크보다 높은 우선순위 태스크 | 10 | 12 |
| 데몬 태스크보다 낮은 우선순위 태스크 | 0 | 12 |

첫 줄이 가장 흔한 함정입니다. 스케줄러가 돌기 전에는 큐를 비울 데몬 태스크가 없어서, 커널이 대기 시간을 무시하고 0으로 처리합니다([`timers.c` L474-L481](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L474-L481)). 타이머를 하나씩 늘리다 11번째부터 조용히 시작되지 않습니다. 타이머가 많으면 데몬 태스크보다 우선순위가 낮은 초기화 태스크에서 시작합니다. 데몬 태스크가 콜백에 붙잡혀 있지 않은 한, 명령을 넣을 때마다 곧바로 꺼내 가므로 큐가 차지 않습니다.

실패했을 때 할 일은 부른 곳에 따라 다릅니다.

- **태스크**에서는 몇 tick의 대기 시간을 주고, 그래도 `pdFAIL`이면 그 동작을 시작하지 않습니다. 레시피 2의 `send_request()`는 타이머를 못 걸면 요청도 보내지 않습니다.
- **ISR**에서는 기다릴 수 없습니다. 레시피 1처럼 인터럽트를 켜 둬서 다음 기회에 다시 시도하거나, 실패를 세어 태스크가 처리하게 합니다.
- **콜백**에서는 대기 시간을 항상 0으로 둡니다. 큐를 비우는 태스크가 자기 큐의 빈자리를 기다리면 아무도 비워 주지 못합니다. 이 글의 콜백은 거절되면 `configASSERT`로 멈춥니다. 개발 중에 큐 길이가 모자란 것을 바로 알기 위해서입니다.

## 설정값 정하기

`FreeRTOSConfig.h`의 세 값은 앞의 측정에서 나옵니다.

### 우선순위 — configTIMER_TASK_PRIORITY

데몬 태스크보다 높은 태스크가 CPU를 오래 쓰면 그만큼 콜백이 늦습니다. 앞에서 우선순위 2일 때 3 ms까지 흔들렸고, 가장 높은 7에서는 1 µs였습니다. 타이머가 허용하는 오차보다 오래 도는 태스크가 있으면 데몬 태스크를 그 위에 둡니다. FreeRTOS의 예제 설정도 가장 높은 `configMAX_PRIORITIES - 1`입니다.

대신 콜백이 도는 동안 그 아래 태스크는 모두 멈춥니다. 같은 tick에 만료될 수 있는 콜백들의 실행 시간을 더해, 아래 태스크 가운데 마감까지 여유가 가장 적은 것보다 짧은지 확인합니다. 주기가 짧은 타이머는 그 사이 여러 번 끼어들므로 횟수만큼 더합니다. 넘치면 콜백은 신호만 보내고 일은 태스크로 옮깁니다.

### 명령 큐 길이 — configTIMER_QUEUE_LENGTH

데몬 태스크가 가장 오래 못 도는 구간에 몇 개가 쌓이는지 셉니다. 그 구간에 명령을 보낼 수 있는 것은 ISR, 데몬 태스크와 우선순위가 같거나 높은 태스크, 실행 중인 콜백입니다. 레시피 1에서 눌림의 에지 15개가 모두 `motor_task`의 5 ms 안에 들어오는 최악의 경우를 세면 이렇습니다.

| 보내는 쪽 | 첫 에지만 | 에지마다 |
|---|---:|---:|
| 버튼 ISR | 1 | 15 |
| `motor_task` | 1 | 1 |
| 필요한 길이 | **2** | **16** |

에지마다 보내는 쪽은 길이 10을 넘으므로 거절이 생깁니다. 앞의 실행에서는 에지 15개 중 2개가 `motor_task`보다 먼저 와서 처리됐습니다. 남은 13개와 `motor off`까지 14개 가운데 4개가 거절됐습니다.

셀 때 빠뜨리기 쉬운 것이 있습니다. `xEventGroupSetBitsFromISR()`과 `xEventGroupClearBitsFromISR()`도 `xTimerPendFunctionCallFromISR()`을 거쳐 같은 큐를 씁니다. 스케줄러 시작 전에 타이머를 시작한다면 그 개수도 큐 길이를 넘지 않아야 합니다. 이 빌드에서 명령 하나는 16 B라 길이 10은 160 B입니다. 몇 개 더 늘려도 부담이 작으므로 센 값에 여유를 더합니다.

### 스택 — configTIMER_TASK_STACK_DEPTH

모든 콜백이 데몬 태스크의 스택 하나를 씁니다. `uxTaskGetStackHighWaterMark()`로 지금까지 가장 적게 남은 양을 재서 거꾸로 계산했습니다.

```text
daemon stack used: 41 words with empty callbacks
  log callback prints a line
daemon stack used: 155 words after one pr() callback
```

문자열 한 줄을 찍는 콜백 하나로 사용량이 41 word에서 155 word로 늘었습니다. `pr()`이 128 B 버퍼를 잡고 `vsnprintf()`를 부르기 때문입니다. 빈 콜백으로 재고 스택을 줄였다면 로그 한 줄을 넣은 날 넘칩니다. 모든 콜백이 가장 깊은 경로를 한 번씩 지나게 한 뒤 재고 여유를 더합니다. 단위는 바이트가 아니라 word(4 B)입니다. 자세한 절차는 [8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis)에 있습니다.

## 자주 보는 함정

> ⚠️ tick을 낮췄더니 주기가 0이 됨

```c
xTimerCreate("poll", pdMS_TO_TICKS(5), pdTRUE, NULL, light_cb);
```

tick이 1 kHz일 때 잘 돌던 코드를 `configTICK_RATE_HZ=100`으로 빌드하자 다음처럼 멈췄습니다.

```text
ASSERT FreeRTOS-Kernel/timers.c:425
exit code 70
```

`pdMS_TO_TICKS()`는 나머지를 버리므로 10 ms tick에서 5 ms는 0이 됩니다. 15 ms는 1 tick, 곧 10 ms가 됩니다. `configASSERT`를 끈 빌드는 더 나쁩니다. 주기 0인 자동 재시작 타이머를 시작하자 데몬 태스크가 끝없이 콜백을 불렀고, 우선순위가 낮은 태스크는 한 번도 실행되지 못했습니다.

> ⚠️ 콜백에서 기다리거나 오래 걸리는 일을 함

```c
static void log_flush_cb(TimerHandle_t t)
{
    xQueueReceive(log_q, &item, portMAX_DELAY);  /* the daemon task stops here */
    flash_write(item.buf, 4096);                 /* every other timer waits */
}
```

콜백은 데몬 태스크를 빌려 쓰는 중입니다. 큐에는 대기 시간 0으로 보내고, flash 쓰기처럼 긴 일은 태스크에 신호만 보내 맡깁니다. 콜백이 35 tick 막혔을 때 다른 타이머가 겪는 일은 [PRTOS 4-09](/blog/embedded/rtos/practical-internals/part4-09-software-timer)의 실행 결과에 있습니다.

## 전체 코드로 재현하기

`rdimon.specs`가 들어 있는 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)의 `bin`을 `PATH` 앞에 둡니다. newlib이 없는 배포판(예: Homebrew의 `arm-none-eabi-gcc`)으로 빌드하면 `cannot read spec file 'nano.specs'`로 멈춥니다. 본문의 네 파일과 아래 파일을 한 폴더에 두고 커널을 받습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
```

본문의 결과는 다음 순서로 나옵니다.

```bash
bash run.sh accuracy.c
bash run.sh accuracy.c -DBUSY=1
bash run.sh accuracy.c -DBUSY=1 -DconfigTIMER_TASK_PRIORITY=7
bash run.sh accuracy.c -DBUSY=1 -DHW_US=10000
bash run.sh accuracy.c -DBUSY=1 -DHW_US=50
bash run.sh button.c button-demo.c
bash run.sh button.c button-demo.c -DEVERY_EDGE=1
bash run.sh timeout.c timeout-demo.c
bash run.sh timeout.c timeout-demo.c -DTRUST_TIMER=1
bash run.sh health.c health-demo.c
bash run.sh health.c health-demo.c -DFEED_ALWAYS=1
bash run.sh stop.c
bash run.sh timer-stop.c delete-demo.c -DSTEP=0
bash run.sh timer-stop.c delete-demo.c -DSTEP=1 -DROUNDS=1
bash run.sh timer-stop.c delete-demo.c -DSTEP=1
bash run.sh timer-stop.c delete-demo.c -DSTEP=2 -DROUNDS=1
bash run.sh timer-stop.c delete-demo.c -DSTEP=2
bash run.sh sizing.c
bash run.sh sizing.c -DconfigTICK_RATE_HZ=100
```

내 프로젝트에 옮길 때는 `FreeRTOSConfig.h`의 네 줄을 확인합니다. `timer_stop_sync()`에는 `INCLUDE_xTimerPendFunctionCall`과 `configTASK_NOTIFICATION_ARRAY_ENTRIES` 2가, `health.c`에는 `configSUPPORT_STATIC_ALLOCATION`이 필요합니다. 이것을 켜면 idle 태스크와 데몬 태스크의 메모리도 직접 제공해야 하므로, 커널이 대신 마련해 주는 `configKERNEL_PROVIDED_STATIC_MEMORY`를 함께 1로 둡니다.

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
  $K/tasks.c $K/queue.c $K/list.c $K/timers.c \
  $K/portable/MemMang/heap_4.c $P/port.c -o recipe.elf
qemu-system-arm -M mps2-an385 -icount shift=5 -display none -monitor none \
  -serial stdio -semihosting-config enable=on,target=native \
  -kernel recipe.elf || echo "exit code $?"
```

```c title="FreeRTOSConfig.h"
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#define configCPU_CLOCK_HZ                   25000000UL
#ifndef configTICK_RATE_HZ
#define configTICK_RATE_HZ                   1000
#endif
#define configTICK_TYPE_WIDTH_IN_BITS        TICK_TYPE_WIDTH_32_BITS
#define configUSE_PREEMPTION                 1
#define configMAX_PRIORITIES                 8
#define configMINIMAL_STACK_SIZE             256
#define configTOTAL_HEAP_SIZE                (64 * 1024)
#define configSUPPORT_STATIC_ALLOCATION      1
#define configSUPPORT_DYNAMIC_ALLOCATION     1
#define configKERNEL_PROVIDED_STATIC_MEMORY  1
#define configUSE_IDLE_HOOK                  0
#define configUSE_TICK_HOOK                  0
#define configKERNEL_INTERRUPT_PRIORITY      (7u << 5)
#define configMAX_SYSCALL_INTERRUPT_PRIORITY (5u << 5)

#define configUSE_TIMERS                     1
#ifndef configTIMER_TASK_PRIORITY
#define configTIMER_TASK_PRIORITY            2
#endif
#define configTIMER_QUEUE_LENGTH             10
#define configTIMER_TASK_STACK_DEPTH         256
#define INCLUDE_xTimerPendFunctionCall       1
/* index 0: application, index 1: timer_stop_sync() */
#define configTASK_NOTIFICATION_ARRAY_ENTRIES 2

#define INCLUDE_vTaskDelay                   1
#define INCLUDE_xTaskDelayUntil              1
#define INCLUDE_vTaskSuspend                 1
#define INCLUDE_vTaskPrioritySet             1
#define INCLUDE_uxTaskGetStackHighWaterMark  1
extern void assertion_failed(const char *file, int line);
#define configASSERT(x) do { if (!(x)) assertion_failed(__FILE__, __LINE__); } while (0)
#endif
```

```c title="recipes.h"
/* recipes.h: what the recipe files share with the demos and the board */
#ifndef RECIPES_H
#define RECIPES_H
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include "queue.h"
#include "board.h"

/* button.c */
#ifndef EVERY_EDGE
#define EVERY_EDGE 0                             /* 1: restart on every edge */
#endif
extern volatile unsigned start_ok, start_failed;
void button_init(QueueHandle_t events);
int  button_read(void);                          /* the board provides these four */
void button_irq_ack(void);
void button_irq_off(void);
void button_irq_on(void);                        /* clears a pending edge first */

/* timeout.c */
#ifndef TRUST_TIMER
#define TRUST_TIMER 0                            /* 1: skip the elapsed-time check */
#endif
#define SLOTS 4
enum kind { RESPONSE, TIMEOUT };
typedef struct { enum kind kind; unsigned slot, seq; } event_t;
void timeout_init(QueueHandle_t events);
BaseType_t send_request(unsigned slot, unsigned seq);
void on_event(const event_t *e);

/* health.c */
#ifndef FEED_ALWAYS
#define FEED_ALWAYS 0                            /* 1: feed without checking */
#endif
#define WORKERS 3
extern volatile uint32_t missing;                /* bit n: worker n did not report */
void health_init(void);
void health_report(unsigned worker);
void watchdog_feed(void);                        /* the board provides this */

/* timer-stop.c */
BaseType_t timer_stop_sync(TimerHandle_t t, TickType_t wait);
#endif
```

```c title="board.h"
/* board.h: MPS2 AN385 registers and helpers shared by the recipes */
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#define REG(a)        (*(volatile uint32_t *)(a))
#define TIMER0(off)   REG(0x40000000u + (off))   /* CMSDK timer, IRQ 8 */
#define TIMER1(off)   REG(0x40001000u + (off))   /* free-running clock */
#define T_CTRL        0x0u
#define T_VALUE       0x4u
#define T_RELOAD      0x8u
#define T_INTCLR      0xCu
#define NVIC_ISER     REG(0xE000E100)
#define NVIC_ICER     REG(0xE000E180)
#define NVIC_ISPR     REG(0xE000E200)
#define NVIC_ICPR     REG(0xE000E280)
#define TIMER0_BIT    (1u << 8)
#define BUTTON_BIT    (1u << 6)                  /* IRQ 6: GPIO port 0 */

void pr(const char *fmt, ...);                   /* polled UART0 */
void hosted_exit(int code) __attribute__((noreturn));
void clock_start(void);
uint32_t now_us(void);                           /* wraps after 171 s */
void busy_us(uint32_t us);                       /* burn CPU time */
#endif
```

```c title="board.c"
/* board.c: startup, UART output, microsecond clock for QEMU mps2-an385 */
#include <stdarg.h>
#include <stdio.h>
#include "board.h"

extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss, _estack;
extern int main(void);
void SVC_Handler(void), PendSV_Handler(void), SysTick_Handler(void);

void clock_start(void)                           /* TIMER1 counts down at 25 MHz */
{
    TIMER1(T_RELOAD) = 0xFFFFFFFFu;
    TIMER1(T_VALUE)  = 0xFFFFFFFFu;
    TIMER1(T_CTRL)   = 1;
}
uint32_t now_us(void) { return (0xFFFFFFFFu - TIMER1(T_VALUE)) / 25u; }
void busy_us(uint32_t us)
{
    uint32_t t0 = now_us();
    while (now_us() - t0 < us) {}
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
void NMI_Handler(void)    __attribute__((weak, alias("fault")));
void BUTTON_Handler(void) __attribute__((weak, alias("fault")));
void TIMER0_Handler(void) __attribute__((weak, alias("fault")));

void Reset_Handler(void)
{
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;
    REG(0xE000E404) = 0xC0u << 16;               /* IRQ 6 priority 6 */
    REG(0xE000E408) = 0xC0u;                     /* IRQ 8 priority 6 */
    clock_start();
    hosted_exit(main());
}
__attribute__((section(".vectors"), used))
const void *const vectors[48] = {
    &_estack, Reset_Handler, NMI_Handler, fault, fault, fault, fault,
    [11] = SVC_Handler, [14] = PendSV_Handler, [15] = SysTick_Handler,
    [16 + 6] = BUTTON_Handler, [16 + 8] = TIMER0_Handler,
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
  end = .;
  ASSERT(_ebss + 4096 <= _estack, "RAM does not leave 4K for the main stack")
}
```

</details>

<details>
<summary>실험 코드</summary>

```c title="accuracy.c"
/* accuracy.c: how close a timer gets to the time you asked for.
   -DBUSY=1 adds a priority-3 task, -DHW_US=n uses TIMER0 with an n us period */
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include "board.h"

#ifndef BUSY
#define BUSY 0
#endif
#ifndef HW_US
#define HW_US 0
#endif
#define PERIODS 100
static uint32_t stamp[PERIODS + 1];
static volatile unsigned n;
static volatile uint32_t fired_us;

static void mark(void) { if (n <= PERIODS) stamp[n++] = now_us(); }
static void periodic_cb(TimerHandle_t t) { (void)t; mark(); }
static void once_cb(TimerHandle_t t) { (void)t; fired_us = now_us(); }
void TIMER0_Handler(void) { TIMER0(T_INTCLR) = 1; mark(); }

static void busy_task(void *arg)                 /* 3 ms of work every 7 ms */
{
    (void)arg;
    TickType_t last = xTaskGetTickCount();
    for (;;) {
        busy_us(3000);
        xTaskDelayUntil(&last, pdMS_TO_TICKS(7));
    }
}

static void one_shot(TickType_t ticks)           /* start at 10 points in a tick */
{
    TimerHandle_t t = xTimerCreate("once", ticks, pdFALSE, NULL, once_cb);
    uint32_t lo = UINT32_MAX, hi = 0;
    configASSERT(t != NULL);
    for (uint32_t phase = 0; phase < 1000; phase += 100) {
        vTaskDelay(2);                           /* wake at a tick boundary */
        busy_us(phase);
        uint32_t t0 = now_us();
        configASSERT(xTimerStart(t, 0) == pdPASS);
        vTaskDelay(ticks + 2);
        uint32_t us = fired_us - t0;
        if (us < lo) lo = us;
        if (us > hi) hi = us;
    }
    pr("one-shot %u ticks: fired after %u - %u us\n", (unsigned)ticks,
       (unsigned)lo, (unsigned)hi);
}

static void measure(void *arg)
{
    (void)arg;
    if (!BUSY && !HW_US) {
        one_shot(5);
        one_shot(6);
    }
    if (BUSY)
        configASSERT(xTaskCreate(busy_task, "busy", 256, NULL, 3, NULL) == pdPASS);
    if (HW_US) {
        TIMER0(T_RELOAD) = HW_US * 25u - 1u;     /* 25 MHz clock */
        NVIC_ISER = TIMER0_BIT;
        TIMER0(T_CTRL) = (1u << 3) | 1u;         /* interrupt on, run */
    } else {
        TimerHandle_t t = xTimerCreate("10ms", pdMS_TO_TICKS(10), pdTRUE, NULL,
                                       periodic_cb);
        configASSERT(t != NULL);
        configASSERT(xTimerStart(t, 0) == pdPASS);
    }
    while (n <= PERIODS) vTaskDelay(10);

    uint32_t lo = UINT32_MAX, hi = 0;
    for (int i = 1; i <= PERIODS; i++) {
        uint32_t d = stamp[i] - stamp[i - 1];
        if (d < lo) lo = d;
        if (d > hi) hi = d;
    }
    pr("interval %u - %u us, %d periods took %u us\n", (unsigned)lo,
       (unsigned)hi, PERIODS, (unsigned)(stamp[PERIODS] - stamp[0]));
    hosted_exit(0);
}

int main(void)
{
    configASSERT(xTaskCreate(measure, "measure", 512, NULL, 1, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

```c title="button-demo.c"
/* button-demo.c: TIMER0 replays a bouncing button into button.c */
#include "recipes.h"

static const struct { uint16_t wait_us; uint8_t level; } wave[] = {
    /* press at 20 ms, bounces for about 3 ms */
    {20000,1},{200,0},{150,1},{300,0},{100,1},{250,0},{200,1},{300,0},
    {150,1},{250,0},{200,1},{300,0},{150,1},{300,0},{200,1},
    /* 1 ms noise pulse while held, then release with bounces */
    {60000,0},{1000,1},{60000,0},{200,1},{300,0},{250,1},{400,0},
};
static volatile unsigned step;
static volatile int pin;
static TimerHandle_t screen_off, motor_off;
static QueueHandle_t events;

void TIMER0_Handler(void)
{
    TIMER0(T_INTCLR) = 1;
    pin = wave[step].level;
    NVIC_ISPR = BUTTON_BIT;                      /* the edge raises the pin IRQ */
    if (++step == sizeof wave / sizeof wave[0]) TIMER0(T_CTRL) = 0;
    else TIMER0(T_VALUE) = wave[step].wait_us * 25u;
}
int  button_read(void)    { return pin; }
void button_irq_ack(void) { NVIC_ICPR = BUTTON_BIT; }
void button_irq_off(void) { NVIC_ICER = BUTTON_BIT; }
void button_irq_on(void)  { NVIC_ICPR = BUTTON_BIT; NVIC_ISER = BUTTON_BIT; }

static void log_cb(TimerHandle_t t)              /* shared by both timers */
{
    pr("%4u ms  %s\n", (unsigned)xTaskGetTickCount(), pcTimerGetName(t));
}

static void ui_task(void *arg)
{
    (void)arg;
    int level;
    while (xQueueReceive(events, &level, pdMS_TO_TICKS(600)) == pdPASS) {
        pr("%4u ms  %s\n", (unsigned)xTaskGetTickCount(), level ? "pressed" : "released");
        configASSERT(xTimerReset(screen_off, pdMS_TO_TICKS(10)) == pdPASS);
    }
    pr("%u edges, commands from the ISR: %u accepted, %u rejected\n",
       step, start_ok, start_failed);
    hosted_exit(0);
}
static void motor_task(void *arg)                /* busy from 20 to 25 ms */
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(20));
    busy_us(5000);
    if (xTimerStart(motor_off, 0) != pdPASS)
        pr("%4u ms  motor_off not started: timer queue full\n",
           (unsigned)xTaskGetTickCount());
    vTaskSuspend(NULL);
}

int main(void)
{
    events = xQueueCreate(4, sizeof(int));
    screen_off = xTimerCreate("screen off", pdMS_TO_TICKS(300), pdFALSE, NULL, log_cb);
    motor_off = xTimerCreate("motor off", pdMS_TO_TICKS(50), pdFALSE, NULL, log_cb);
    configASSERT(events != NULL && screen_off != NULL && motor_off != NULL);
    configASSERT(xTaskCreate(ui_task, "ui", 256, NULL, 1, NULL) == pdPASS);
    configASSERT(xTaskCreate(motor_task, "motor", 256, NULL, 5, NULL) == pdPASS);
    button_init(events);
    TIMER0(T_VALUE) = wave[0].wait_us * 25u;
    NVIC_ISER = TIMER0_BIT;
    TIMER0(T_CTRL) = (1u << 3) | 1u;             /* interrupt on, run */
    vTaskStartScheduler();
    return 3;
}
```

```c title="timeout-demo.c"
/* timeout-demo.c: four requests, and a peer that answers early, late or never */
#include "recipes.h"

static QueueHandle_t events;

static void comm_task(void *arg)
{
    (void)arg;
    event_t e;
    for (unsigned i = 0; i < SLOTS; i++)
        configASSERT(send_request(i, i + 1) == pdPASS);
    while (xQueueReceive(events, &e, pdMS_TO_TICKS(100)) == pdPASS) {
        on_event(&e);
        if (e.kind == RESPONSE && e.seq == 2)
            busy_us(4000);                       /* process the data of #2 */
        if (e.kind == RESPONSE && e.seq == 1)    /* slot 0 is free: use it again */
            configASSERT(send_request(0, 5) == pdPASS);
    }
    hosted_exit(0);
}

static void peer_task(void *arg)                 /* the device on the other end */
{
    static const struct { TickType_t at; unsigned slot, seq; } script[] = {
        { 17, 1, 2 }, { 19, 0, 1 }, { 27, 0, 5 }, { 30, 3, 4 },   /* never #3 */
    };
    (void)arg;
    for (unsigned i = 0; i < sizeof script / sizeof script[0]; i++) {
        event_t e = { RESPONSE, script[i].slot, script[i].seq };
        vTaskDelay(script[i].at - xTaskGetTickCount());
        configASSERT(xQueueSend(events, &e, 0) == pdPASS);
    }
    vTaskSuspend(NULL);
}

int main(void)
{
    events = xQueueCreate(2 * SLOTS, sizeof(event_t));
    configASSERT(events != NULL);
    timeout_init(events);
    configASSERT(xTaskCreate(peer_task, "peer", 256, NULL, 4, NULL) == pdPASS);
    configASSERT(xTaskCreate(comm_task, "comm", 256, NULL, 1, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

```c title="health-demo.c"
/* health-demo.c: three workers, one of them hangs after 500 ms */
#include "recipes.h"

#define WDOG(off) REG(0x40008000u + (off))       /* CMSDK watchdog */

void watchdog_feed(void) { WDOG(0x00C) = 1; }    /* INTCLR reloads the counter */

void NMI_Handler(void)                           /* first watchdog timeout */
{
    pr("%4u ms  watchdog fired, missing workers: 0x%x\n",
       (unsigned)(now_us() / 1000u), (unsigned)missing);
    hosted_exit(0);
}

static void worker(void *arg)
{
    unsigned id = (unsigned)(uintptr_t)arg;
    for (;;) {
        if (id == 1 && xTaskGetTickCount() >= 500) {
            pr("%4u ms  worker 1 hangs\n", (unsigned)xTaskGetTickCount());
            vTaskSuspend(NULL);                  /* stands for a wait that never ends */
        }
        health_report(id);
        vTaskDelay(pdMS_TO_TICKS(20 + 10 * id));
    }
}
static void end_task(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(3000));
    pr("%4u ms  watchdog never fired\n", (unsigned)xTaskGetTickCount());
    hosted_exit(0);
}

int main(void)
{
    health_init();
    for (uintptr_t i = 0; i < WORKERS; i++)
        configASSERT(xTaskCreate(worker, "worker", 256, (void *)i, 1, NULL) == pdPASS);
    configASSERT(xTaskCreate(end_task, "end", 256, NULL, 1, NULL) == pdPASS);
    WDOG(0x000) = 25000u * 250u;                 /* LOAD: 250 ms at 25 MHz */
    WDOG(0x008) = 1;                             /* CTRL: interrupt only, no reset */
    vTaskStartScheduler();
    return 3;
}
```

```c title="stop.c"
/* stop.c: callbacks that run after xTimerStop() has returned pdPASS.
   The control task (priority 5) is above the daemon task (priority 2). */
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include "board.h"

static volatile int stopped;
static volatile unsigned before, after;

static void cb(TimerHandle_t t)                  /* takes 1 ms */
{
    (void)t;
    if (stopped) after++; else before++;
    busy_us(1000);
}
static void stop_and_report(const char *name, TimerHandle_t t)
{
    configASSERT(xTimerStop(t, 0) == pdPASS);
    stopped = 1;
    vTaskDelay(60);                              /* let the daemon task run */
    pr("%-28s callbacks before stop %u, after stop %u\n", name, before, after);
    stopped = before = after = 0;
}
static void control(void *arg)
{
    (void)arg;
    TimerHandle_t once = xTimerCreate("once", 10, pdFALSE, NULL, cb);
    TimerHandle_t reload = xTimerCreate("reload", 10, pdTRUE, NULL, cb);
    configASSERT(once != NULL && reload != NULL);

    configASSERT(xTimerStart(once, 0) == pdPASS);
    vTaskDelay(9);                               /* start is processed here */
    busy_us(3000);                               /* expires while we run */
    stop_and_report("expired, daemon was asleep", once);

    configASSERT(xTimerStart(once, 0) == pdPASS);
    busy_us(15000);                              /* start still in the queue */
    stop_and_report("start and stop both queued", once);

    configASSERT(xTimerStart(reload, 0) == pdPASS);
    vTaskDelay(1);
    busy_us(45000);                              /* four periods missed */
    vTaskDelay(2);                               /* daemon starts catching up */
    stop_and_report("auto-reload catching up", reload);
    hosted_exit(0);
}
int main(void)
{
    configASSERT(xTaskCreate(control, "control", 256, NULL, 5, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

```c title="delete-demo.c"
/* delete-demo.c: free the data that a timer callback uses.
   -DSTEP=0 stop and free, 1 wait for the daemon task, 2 also block restarts.
   -DROUNDS=1 makes timer_stop_sync() wait only once. */
#include "recipes.h"

#ifndef STEP
#define STEP 2
#endif
typedef struct { volatile int closing; uint32_t polls; } session_t;
static volatile int freed;
static volatile unsigned late_writes;

static void poll_cb(TimerHandle_t t)             /* one-shot that restarts itself */
{
    session_t *s = pvTimerGetTimerID(t);
    if (STEP == 2 && s->closing) return;
    busy_us(2000);                               /* read a slow sensor */
    if (freed) late_writes++;                    /* for this demo only */
    s->polls++;
    (void)xTimerStart(t, 0);
}

static void control(void *arg)                   /* priority 5, daemon task is 2 */
{
    (void)arg;
    session_t *s = pvPortMalloc(sizeof *s);
    configASSERT(s != NULL);
    *s = (session_t){ 0 };
    TimerHandle_t t = xTimerCreate("poll", pdMS_TO_TICKS(10), pdFALSE, s, poll_cb);
    configASSERT(t != NULL);
    configASSERT(xTimerStart(t, 0) == pdPASS);
    vTaskDelay(11);                              /* wake while the callback runs */

    s->closing = 1;
    if (STEP == 0) configASSERT(xTimerStop(t, 0) == pdPASS);
    else           configASSERT(timer_stop_sync(t, pdMS_TO_TICKS(100)) == pdPASS);
    freed = 1;
    vPortFree(s);

    uint32_t *next = pvPortMalloc(sizeof *s);    /* someone else gets the memory */
    configASSERT((void *)next == (void *)s);
    next[0] = 0;
    next[1] = 1000;
    vTaskDelay(pdMS_TO_TICKS(50));
    pr("STEP %d: %u writes after free, 1000 became %u\n", STEP, late_writes,
       (unsigned)next[1]);
    hosted_exit(0);
}

int main(void)
{
    configASSERT(xTaskCreate(control, "control", 256, NULL, 5, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

```c title="sizing.c"
/* sizing.c: how many timer commands fit, and how much stack callbacks use */
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include "board.h"

#ifndef POLL_MS
#define POLL_MS 5
#endif
#define TIMERS 12
static TimerHandle_t t[TIMERS];
static unsigned accepted_in_main;

static void light_cb(TimerHandle_t x) { (void)x; }
static void print_cb(TimerHandle_t x) { pr("  %s callback prints a line\n", pcTimerGetName(x)); }

static unsigned start_all(TickType_t wait)
{
    unsigned ok = 0;
    for (int i = 0; i < TIMERS; i++) ok += xTimerStart(t[i], wait) == pdPASS;
    return ok;
}
static unsigned daemon_stack_used(void)          /* words */
{
    return configTIMER_TASK_STACK_DEPTH -
           (unsigned)uxTaskGetStackHighWaterMark(xTimerGetTimerDaemonTaskHandle());
}

static void init_task(void *arg)
{
    (void)arg;
    pr("%d starts, queue length %d\n", TIMERS, configTIMER_QUEUE_LENGTH);
    pr("  main(), before the scheduler:    %u accepted\n", accepted_in_main);
    vTaskPrioritySet(NULL, configTIMER_TASK_PRIORITY + 1);
    vTaskDelay(1);
    pr("  task above the daemon, wait 0:   %u accepted\n", start_all(0));
    vTaskDelay(1);
    pr("  task above the daemon, wait 10:  %u accepted\n", start_all(10));
    vTaskPrioritySet(NULL, configTIMER_TASK_PRIORITY - 1);
    pr("  task below the daemon, wait 0:   %u accepted\n", start_all(0));

    vTaskDelay(50);
    pr("daemon stack used: %u words with empty callbacks\n", daemon_stack_used());
    TimerHandle_t p = xTimerCreate("log", 1, pdFALSE, NULL, print_cb);
    configASSERT(p != NULL && xTimerStart(p, 10) == pdPASS);
    vTaskDelay(5);
    pr("daemon stack used: %u words after one pr() callback\n", daemon_stack_used());
    hosted_exit(0);
}

int main(void)
{
    for (int i = 0; i < TIMERS; i++) {
        t[i] = xTimerCreate("poll", pdMS_TO_TICKS(POLL_MS), pdTRUE, NULL, light_cb);
        configASSERT(t[i] != NULL);
    }
    accepted_in_main = start_all(pdMS_TO_TICKS(100));
    configASSERT(xTaskCreate(init_task, "init", 512, NULL, 1, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

</details>

## 정리

- ms 단위의 짧은 일이면 소프트웨어 타이머, tick보다 짧거나 정확해야 하면 하드웨어 타이머, 오래 걸리거나 기다리는 일이면 태스크를 씁니다.
- 타이머 함수는 명령 큐에 부탁을 넣을 뿐입니다. 반환값을 확인하고, 실패했을 때 할 일을 부른 곳마다 정합니다.
- 콜백은 신호만 보내고 판정은 태스크 하나가 합니다. 타임아웃을 받은 태스크는 실제로 지난 시간을 다시 확인합니다.
- 메모리를 해제하기 전에 재시작을 막고, 타이머를 멈추고, 데몬 태스크의 통지를 두 번 기다립니다. 하나만 빠져도 해제된 메모리에 쓸 수 있습니다.
- 큐 길이는 데몬 태스크가 못 도는 동안 쌓일 명령 수로, 스택은 가장 깊은 콜백을 돌린 뒤 잰 값으로 정합니다.

다음 편은 **ISR-Safe API 설계**입니다. 여기서 쓴 `FromISR` 함수와 `woken`의 규칙, ISR과 태스크가 데이터를 나누는 방법을 다룹니다.

## 근거 자료

- FreeRTOS-Kernel V11.2.0: [timers.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c)(명령 처리, 콜백 호출 순서), [timers.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/timers.h)(API와 반환값의 뜻), [projdefs.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/projdefs.h#L41-L43)(`pdMS_TO_TICKS`), [event_groups.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/event_groups.h#L616)(명령 큐를 쓰는 이벤트 그룹 함수), [예제 FreeRTOSConfig.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/examples/template_configuration/FreeRTOSConfig.h#L225-L243)
- QEMU v11.2.0: [mps2.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/mps2.c)(구현되지 않은 GPIO, 25 MHz 클록, NMI에 연결된 watchdog), [qemu-options.hx](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/qemu-options.hx#L5366-L5384)(`-icount`가 재현성은 주지만 실제 cycle과 다르다는 설명)
- Linux v6.12: [kernel/time/timer.c](https://github.com/torvalds/linux/blob/v6.12/kernel/time/timer.c#L1678-L1720)(`timer_delete_sync()`의 조건)

## 관련 항목

- [PRTOS 4-09: Software Timer 분석](/blog/embedded/rtos/practical-internals/part4-09-software-timer) — 데몬 태스크의 타이머 목록과 콜백이 막혔을 때의 동작
- [6-02: Task 설계 패턴](/blog/embedded/modern-recipes/part6-02-task-design) — 콜백에 맞지 않는 주기 작업을 태스크로 만드는 방법
- [6-07: Event Group](/blog/embedded/modern-recipes/part6-07-event-group) — ISR에서 비트를 켤 때 같은 명령 큐를 쓰는 기능
- [6-11: Timer Wheel 분석](/blog/embedded/modern-recipes/part6-11-timer-services) — 타이머가 아주 많을 때의 자료구조
- [6-12: RTOS 디버깅](/blog/embedded/modern-recipes/part6-12-rtos-debugging) — 스택 넘침과 멈춘 태스크를 찾는 방법
