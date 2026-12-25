---
title: "RTOS Event Group 활용 — Bit Wait·Sync·Notify"
slug: "embedded/modern-recipes/part6-07-event-group"
date: 2026-04-15T09:06:00
description: "설정이 바뀌었다고 한 번 알렸는데 어떤 태스크는 못 받고 어떤 태스크는 계속 도는 이유를 FreeRTOS event group으로 재현합니다. bit를 누가 지울지 정하는 규칙과, notification·semaphore·큐 가운데 고르는 기준을 정리하고, 깨우는 비용을 함께 비교합니다."
series: "Modern Embedded Recipes"
seriesOrder: 69
tags: [recipes, rtos, event]
topics: ["embedded"]
---

## 한 줄 요약

> **"Event group의 bit는 횟수를 세지 않습니다. 켜져 있거나 꺼져 있을 뿐입니다."** 그래서 bit마다 끄는 쪽을 하나로 정해야 합니다. 여럿이 함께 보는 상태는 켠 쪽이 끄고, 한 번 처리할 사건은 받는 태스크마다 bit를 따로 둡니다.

## 어떤 상황에서 쓰나

사용자가 설정을 바꾸면 화면, 네트워크, 로그 태스크가 모두 새 설정을 읽어야 합니다. 큐에 넣으면 한 태스크만 꺼내 가므로, 여러 태스크를 한꺼번에 깨우는 event group을 골랐습니다. 책상에서는 잘 됩니다. 그런데 현장에서 이런 일이 생깁니다. **화면은 바뀌었는데 네트워크는 옛 주소로 접속하고, 로그는 다음에 설정이 또 바뀔 때까지 옛 설정을 씁니다.** 놓치지 않게 고쳤더니 이번에는 태스크들이 쉬지 않고 돌면서 CPU를 다 씁니다.

이 글은 두 증상을 모두 재현하고, bit를 누가 언제 끄는지로 둘 다 설명합니다. 커널 안에서 대기 목록을 훑는 과정은 [PRTOS 3-08](/blog/embedded/rtos/practical-internals/part3-08-event-group)에 있습니다. semaphore와 큐는 [6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage)와 [6-06](/blog/embedded/modern-recipes/part6-06-queue-usage)에서 다뤘습니다.

실행 환경은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)과 같은 FreeRTOS-Kernel V11.2.0(`ARM_CM3` 포트)과 `mps2-an385` 보드 모델입니다. tick은 1 ms이고, Arm GNU Toolchain 14.2.Rel1 `-O2`로 빌드해 QEMU 11.2.0 `-icount shift=5`에서 돌렸습니다. 명령 하나를 32 ns로 치는 가상 시간이라 다시 돌려도 같은 출력이 나옵니다. 실제 보드에서는 돌리지 않았습니다. 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 핵심 개념

Event group은 bit 여러 개를 담은 변수 하나와, 그 bit를 기다리는 태스크의 목록입니다. 기본 함수는 다섯 개입니다.

| 함수 | 하는 일 |
|---|---|
| `xEventGroupCreate` | event group을 만듦 |
| `xEventGroupSetBits` | bit를 켜고, 조건이 맞은 태스크를 **모두** 깨움 |
| `xEventGroupClearBits` | bit를 끔 |
| `xEventGroupWaitBits` | 조건이 맞을 때까지 기다림 |
| `xEventGroupSync` | 내 bit를 켜고 나머지가 모두 켜질 때까지 기다림 |

기다리는 방법은 `xEventGroupWaitBits()`의 인자로 정합니다.

```c
EventBits_t got = xEventGroupWaitBits(
    eg,              /* event group */
    bits,            /* bits to wait for */
    clear_on_exit,   /* pdTRUE: clear those bits when the wait succeeds */
    wait_all,        /* pdTRUE: all of them (AND), pdFALSE: any of them (OR) */
    timeout);
```

이 글의 주인공은 셋째 인자 `clear_on_exit`입니다. 32비트 tick에서 쓸 수 있는 bit는 0~23번의 24개입니다. 위의 8개는 커널이 씁니다. 16비트 tick이면 8개뿐입니다.

## 한 번 알렸는데 못 받는 태스크

세 태스크가 같은 bit 하나를 기다리게 했습니다. 받은 쪽이 끄도록 `clear_on_exit`는 `pdTRUE`입니다. 다시 읽은 설정을 적용하는 데 5 ms가 걸리고, 로그 태스크는 가끔 flash에 기록하느라 오래 자리를 비웁니다.

```c
/* every subscriber runs this loop on the same bit */
xEventGroupWaitBits(changed, BIT_CHANGED, pdTRUE, pdTRUE, portMAX_DELAY);
reload_settings();                              /* 5 ms */
```

설정은 tick 10, 50, 53에 세 번 바꿨습니다. 최종 버전은 3입니다.

```text
$ bash run.sh settings.c $EG -DWAY=0
tick 200, settings version 3
  display uses 3, reloaded 3 times
  network uses 2, reloaded 2 times   <-- old
  logger uses 1, reloaded 1 times   <-- old
```

세 태스크가 서로 다른 버전을 쓰고 있습니다. 더 기다려도 저절로 고쳐지지 않습니다. 다음에 누가 설정을 바꿀 때까지 이대로입니다.

![tick 48부터 이어지는 시간표. tick 50에 켠 bit는 기다리던 display와 network를 깨우고 바로 꺼진다. flash에 기록 중인 logger는 못 본다. tick 53에 다시 켠 bit는 켜진 채 남아 있다가 tick 55에 먼저 돌아온 display가 끈다. 뒤이어 온 network와 tick 70에 온 logger에게는 꺼진 bit만 보인다](/images/blog/modern-recipes/diagrams/part6-07-shared-bit.svg)

그림에서 bit가 꺼지는 두 순간을 보면 됩니다.

- **tick 50:** `xEventGroupSetBits()`는 그때 기다리던 태스크를 모두 깨운 다음 bit를 끕니다. display와 network는 받았지만, 기다리고 있지 않던 logger에게는 흔적이 남지 않습니다.
- **tick 53:** 아무도 기다리지 않으므로 bit가 켜진 채 남습니다. tick 55에 먼저 돌아온 display가 보고 끕니다. 바로 뒤에 온 network에게는 꺼진 bit만 보입니다.

둘 중 누가 놓치는지는 우선순위와 적용 시간에 따라 바뀝니다. network의 우선순위를 display보다 높이면 이번에는 display가 옛 설정에 남습니다.

"set 한 번이 모두를 깨운다"는 말은 **그 순간 기다리고 있던 태스크**에게만 맞습니다. 책상에서 잘 됐던 이유도 여기 있습니다. 설정을 천천히 하나씩 바꾸면 모두 기다리고 있을 때 알림이 옵니다.

### 켠 쪽이 바로 꺼도 마찬가지입니다

받는 쪽이 끄는 것이 문제라면, 보내는 쪽이 켜자마자 끄면 될까요?

```c
xEventGroupSetBits(changed, BIT_CHANGED);
xEventGroupClearBits(changed, BIT_CHANGED);
```

```text
$ bash run.sh settings.c $EG -DWAY=2
tick 200, settings version 3
  display uses 2, reloaded 2 times   <-- old
  network uses 2, reloaded 2 times   <-- old
  logger uses 1, reloaded 1 times   <-- old
```

이번에는 셋 다 옛 설정입니다. 기다리던 태스크는 놓치지 않습니다. `xEventGroupSetBits()`가 깨우면서 그 순간의 bit 값을 태스크마다 적어 주므로(`event_groups.c` 626행), 바로 꺼도 깨어난 태스크는 켜진 값을 받습니다. 하지만 tick 53처럼 모두 일하고 있을 때의 알림은 아무도 못 봅니다.

## 놓치지 않게 했더니 계속 도는 태스크

그러면 아무도 끄지 않으면 됩니다. `clear_on_exit`를 `pdFALSE`로 바꿨습니다.

```text
$ bash run.sh settings.c $EG -DWAY=1
tick 200, settings version 3
  display uses 3, reloaded 19878 times
  network uses 3, reloaded 19880 times
  logger uses 3, reloaded 11508 times
```

놓친 태스크는 없습니다. 대신 0.2초 동안 2만 번 가까이 깨어났습니다. 이미 적용한 버전이면 5 ms짜리 적용은 건너뛰게 했으므로, 이 횟수는 거의 다 헛걸음입니다. bit가 켜져 있으면 `xEventGroupWaitBits()`는 기다리지 않고 바로 돌아오기 때문입니다. 횟수는 QEMU의 속도 설정에 따라 달라지지만, 쉬지 않고 도는 것은 같습니다. 세 태스크가 마지막 설정을 적용하고 나면, 이들보다 우선순위가 낮은 일은 전혀 돌지 못합니다. 제품이라면 [watchdog](/blog/embedded/modern-recipes/part4-12-watchdog)이 칩을 리셋하거나 배터리가 빨리 닳는 증상으로 보입니다.

두 증상은 같은 뿌리에서 나옵니다. **bit 하나로는 "logger는 아직 안 봤고 display는 봤다"를 나타낼 수 없습니다.** 일찍 끄면 못 본 태스크가 생기고, 안 끄면 이미 본 태스크가 또 봅니다.

## 고치기: 받는 태스크마다 bit 하나

태스크마다 bit를 따로 줍니다. 보내는 쪽은 모두 켜고, 받는 쪽은 자기 것만 끕니다.

```c
#define BIT_DISPLAY (1u << 0)
#define BIT_NETWORK (1u << 1)
#define BIT_LOGGER  (1u << 2)

/* sender: store the new settings first, then tell everyone */
save_settings(&new_settings);
xEventGroupSetBits(changed, BIT_DISPLAY | BIT_NETWORK | BIT_LOGGER);

/* logger: clears only its own bit, and clears it before reading */
xEventGroupWaitBits(changed, BIT_LOGGER, pdTRUE, pdTRUE, portMAX_DELAY);
reload_settings();
```

```text
$ bash run.sh settings.c $EG -DWAY=3
tick 200, settings version 3
  display uses 3, reloaded 3 times
  network uses 3, reloaded 3 times
  logger uses 3, reloaded 2 times
```

모두 최신 설정으로 끝났습니다. logger가 두 번만 읽은 것은 정상입니다. 자리를 비운 사이 두 번 바뀐 것이 bit 하나로 합쳐졌고, 돌아와서 마지막 설정을 한 번 읽었습니다. 설정처럼 **최신 값만 필요한 데이터**에는 이렇게 합쳐지는 편이 오히려 낫습니다. 바뀐 값을 하나도 빠뜨리면 안 되는 데이터라면 event group이 아니라 큐를 씁니다.

설정이 구조체라면 읽는 도중에 바뀔 수도 있습니다. bit는 이것을 막아 주지 않으므로 `save_settings()`와 `reload_settings()` 안에서 [mutex](/blog/embedded/modern-recipes/part6-05-mutex-usage)로 보호합니다.

### 끄고 나서 읽습니다

순서도 중요합니다. bit를 따로 주고도, 설정을 적용한 **다음에** 끄면 다시 놓칩니다.

```c
/* Bad: a change that arrives during reload_settings() is erased */
xEventGroupWaitBits(changed, BIT_DISPLAY, pdFALSE, pdTRUE, portMAX_DELAY);
reload_settings();
xEventGroupClearBits(changed, BIT_DISPLAY);
```

```text
$ bash run.sh settings.c $EG -DWAY=4
tick 200, settings version 3
  display uses 2, reloaded 2 times   <-- old
  network uses 2, reloaded 2 times   <-- old
  logger uses 3, reloaded 2 times
```

tick 50에 깨어나 버전 2를 적용하는 동안 tick 53의 알림이 왔습니다. 이미 켜진 bit를 또 켠 것이라 표시가 나지 않고, tick 55에 끌 때 함께 사라졌습니다. **먼저 끄고 나서 데이터를 읽으면**, 읽는 도중에 온 알림이 bit로 남아 한 번 더 읽게 됩니다. `clear_on_exit`를 `pdTRUE`로 쓰면 이 순서가 저절로 지켜집니다.

## bit가 상태일 때

지금까지의 bit는 "설정이 바뀌었다"는 **사건**이었습니다. 한 번 처리하면 사라져야 합니다. "Wi-Fi가 연결돼 있다"는 다릅니다. 여러 태스크가 몇 번을 봐도 되고, 연결이 끊길 때까지 참이어야 하는 **상태**입니다. Event group은 이쪽에 더 잘 맞습니다.

| | 상태 | 사건 |
|---|---|---|
| 예 | Wi-Fi 연결됨, 시각 동기화됨, 설정을 읽음 | 설정이 바뀜, 버튼이 눌림 |
| 켜는 쪽 | 상태를 아는 태스크 하나 | 사건을 본 쪽 |
| 끄는 쪽 | **켠 그 태스크**가 상태가 끝날 때 | **받는 태스크**가 처리하기 직전 |
| `clear_on_exit` | `pdFALSE` | `pdTRUE` |
| 받는 태스크가 여럿이면 | bit 하나를 함께 봄 | 태스크마다 bit 하나 |

### 부팅 조건 — 모두 켜질 때까지(AND)

Wi-Fi, 시각 동기화, 설정이 모두 준비된 뒤에 애플리케이션을 시작하는 코드입니다. semaphore 세 개를 차례로 기다리면 코드가 기다리는 순서를 정해 버리지만, event group은 어느 것이 먼저 준비되든 한 번만 기다리면 됩니다.

```c
#define BIT_WIFI  (1u << 0)
#define BIT_NTP   (1u << 1)
#define BIT_CFG   (1u << 2)

void on_wifi_up(void)   { xEventGroupSetBits(state, BIT_WIFI); }
void on_wifi_down(void) { xEventGroupClearBits(state, BIT_WIFI); }

void task_app(void *arg)
{
    xEventGroupWaitBits(state, BIT_WIFI | BIT_NTP | BIT_CFG, pdFALSE, pdTRUE, portMAX_DELAY);
    application_main();
}
```

세 bit를 tick 30, 10, 20에 켜자 마지막 bit가 켜진 tick 30에 깨어났습니다. 켜지는 순서는 상관없습니다. 상태 bit를 `pdTRUE`로 기다리면 먼저 본 태스크가 지워 버려, 연결돼 있는데도 다음 태스크가 영원히 기다립니다.

돌려받은 값은 **깨어난 순간의** bit입니다. 그 뒤에 연결이 끊길 수 있으므로, 통신 함수의 오류 처리는 그대로 필요합니다.

### 여러 사건 가운데 하나(OR)

한 태스크가 여러 사건을 기다릴 때는 OR로 기다리고, 돌려받은 값에서 어느 것인지 봅니다.

```c
const EventBits_t mine = BIT_BUTTON | BIT_CMD;
EventBits_t got = xEventGroupWaitBits(eg, mine, pdTRUE, pdFALSE, pdMS_TO_TICKS(1000));

if ((got & mine) == 0) handle_timeout();         /* not: got == 0 */
if (got & BIT_BUTTON)  handle_button();
if (got & BIT_CMD)     handle_command();
```

timeout은 반드시 `mine`으로 걸러서 판단합니다. 아무 사건도 없을 때 돌아온 값을 찍어 봤습니다.

```text
no button, no command: returned 0x7, masked 0x0
```

0이 아니라 `0x7`입니다. 돌려받는 값에는 **기다리지 않은 bit도 들어 있기** 때문입니다. 같은 event group에 켜 둔 부팅 상태 세 개가 그대로 보였습니다. `got == 0`으로 검사했다면 timeout을 알아채지 못합니다.

두 사건이 함께 켜졌다면 `got`에도 둘 다 들어 있습니다. OR로 기다려도 기다린 bit는 모두 꺼지므로, `else if`로 하나만 처리하면 나머지를 잃습니다.

### 모두 도착할 때까지(sync)

`xEventGroupSync()`는 여러 태스크가 한 지점에서 만나게 합니다. 계산을 셋으로 나눠 맡기고, 셋이 모두 끝나야 다음 회차를 시작하는 경우입니다. 각자 자기 bit를 켜고, 모두 켜지면 함께 지나갑니다. 이때 bit는 커널이 모두 끄므로 다음 회차에 그대로 다시 부르면 됩니다.

```c
EventBits_t got = xEventGroupSync(barrier, BIT_TASK_A, ALL_TASKS, pdMS_TO_TICKS(10));
if ((got & ALL_TASKS) != ALL_TASKS)
    xEventGroupClearBits(barrier, BIT_TASK_A);   /* I am not waiting any more */
```

`portMAX_DELAY` 대신 제한 시간을 두면 정리할 일이 하나 생깁니다. A와 B가 10 ms만 기다리고 포기한 뒤, C가 20 ms 늦게 도착하는 경우입니다. 위의 `if` 문을 빼고 돌리면 이렇게 됩니다.

```text
$ bash run.sh states.c $EG -DTIDY=0
barrier, C is 20 ms late
  task A: timeout, bits 0x3
  task B: timeout, bits 0x3
  task C: everyone arrived, bits 0x7
```

A와 B는 이미 떠났는데 C는 모두 도착했다고 봅니다. timeout이 나도 자기가 켠 bit는 남기 때문입니다. 포기한 태스크가 자기 bit를 끄면, 그 뒤에 도착한 C도 timeout을 받습니다.

```text
$ bash run.sh states.c $EG -DTIDY=1
barrier, C is 20 ms late
  task A: timeout, bits 0x3
  task B: timeout, bits 0x2
  task C: timeout, bits 0x4
```

그래도 틈은 남습니다. A와 B의 제한 시간이 끝난 순간과 bit를 끄는 순간 사이에 우선순위가 더 높은 C가 도착하면, 여전히 C만 모두 도착했다고 봅니다. C의 우선순위를 3으로 올리고 바로 그 tick에 도착하게 하자 이 결과가 나왔습니다. 셋의 판단이 반드시 같아야 한다면 `portMAX_DELAY`로 기다리거나, 태스크 하나가 도착 여부를 모아 진행할지 정하고 나머지에 알려 줍니다.

## 인터럽트에서 켤 때

인터럽트 핸들러에서는 `xEventGroupSetBitsFromISR()`을 씁니다. 아래는 STM32F4의 버튼 인터럽트에 넣은 모습이고, 뒤에 나오는 출력은 같은 호출을 `states.c`의 타이머 인터럽트에서 돌린 결과입니다.

```c
void EXTI0_IRQHandler(void)
{
    BaseType_t woken = pdFALSE;
    EXTI->PR = EXTI_PR_PR0;                      /* clear the pending flag */
    if (xEventGroupSetBitsFromISR(eg, BIT_BUTTON, &woken) != pdPASS)
        lost_events++;                           /* timer command queue was full */
    portYIELD_FROM_ISR(woken);
}
```

이 함수는 bit를 직접 켜지 않습니다. 소프트웨어 타이머를 처리하는 데몬 태스크에 "켜 달라"는 명령을 보냅니다. 호출한 직후 핸들러 안에서 읽은 bit는 아직 꺼져 있었습니다.

```text
button: 0x0 inside the ISR, 0x8 in the task
```

그래서 두 가지를 챙깁니다. 명령 큐가 가득 차면 `pdPASS`가 아닌 값이 돌아오고 그 알림은 사라집니다. 그리고 데몬 태스크의 우선순위가 낮으면 bit도 그만큼 늦게 켜집니다. 명령 큐 길이와 데몬 태스크 우선순위를 정하는 방법은 [6-08](/blog/embedded/modern-recipes/part6-08-software-timer)에 있습니다. `INCLUDE_xTimerPendFunctionCall`과 `configUSE_TIMERS`도 1이어야 합니다.

핸들러에서 `xEventGroupSetBits()`를 부르면 안 됩니다. 스케줄러를 멈추고 대기 목록을 훑는 태스크용 함수입니다.

## 무엇으로 알릴까

위의 설정 알림은 event group 없이도 풀 수 있습니다. 태스크마다 bit를 준다는 것은 결국 태스크마다 따로 알린다는 뜻이고, FreeRTOS에는 그 일을 하는 태스크 notification이 이미 있습니다. 세 태스크에 `xTaskNotifyGive()`를 부르고 각자 `ulTaskNotifyTake(pdTRUE, ...)`로 기다리게 바꾸자(`-DWAY=5`) 결과가 bit를 나눈 것과 같았습니다.

비용도 비교했습니다. 보내는 함수를 부른 때부터 기다리던 태스크가 다시 돌 때까지의 명령 수입니다.

| 방법 | 객체 하나의 힙 | 태스크에서 보냄 | 인터럽트에서 보냄 |
|---|---:|---:|---:|
| 태스크 notification | 0 B | 203 | 205 |
| binary semaphore | 80 B | 241 | 227 |
| 큐(4바이트 한 칸) | 88 B | 307 | 312 |
| event group | 40 B | 231 | **678** |

notification은 객체를 따로 만들지 않는 대신, 모든 태스크의 TCB(Task Control Block)에 칸마다 5 B가 들어 있습니다.

태스크에서 보내면 203~307개로 차이가 크지 않습니다. 인터럽트에서는 event group이 가장 비싸서 notification의 약 3배, 큐의 약 2.2배입니다. 명령을 큐에 넣고, 데몬 태스크가 꺼내 bit를 켠 다음에야 받는 태스크로 넘어가기 때문입니다. 이 값은 데몬 태스크의 우선순위(2)가 받는 태스크(3)보다 낮을 때입니다. 데몬 태스크를 7로 올리면 1,031개로 늘어납니다. 데몬 태스크가 하던 일을 마친 뒤에야 받는 태스크가 돌기 때문입니다.

 QEMU에서 센 명령 수라서 실제 보드의 cycle은 아니고, 컴파일 옵션이 달라지면 값도 달라집니다. 자주 오는 인터럽트에 event group을 쓰지 않을 근거로만 읽습니다.

고르는 순서는 이렇습니다. 위에서부터 물어 처음 "예"가 나오는 것을 씁니다.

| 질문 | 예라면 |
|---|---|
| 값이나 횟수를 하나도 잃으면 안 되는가 | 큐, 횟수만이면 counting semaphore. 가득 찼을 때의 반환값도 확인 |
| 여러 태스크 가운데 하나만 가져가야 하는가 | semaphore, 값도 함께 넘기면 큐 |
| 여러 조건을 AND로 기다리거나, 여러 태스크가 같은 상태를 보는가 | **event group** |
| 보내는 쪽이 받는 태스크의 핸들을 아는가 | 태스크 notification. 받는 태스크가 몇 개뿐이면 각각 보냄 |
| 핸들은 모르고, 받는 태스크가 하나인가 | binary semaphore |
| 핸들은 모르고, 받는 태스크가 여럿인가 | event group, 태스크마다 bit 하나. 보내는 쪽은 켤 bit를 모두 알아야 함 |

## 내 코드에서 확인하기

이미 event group을 쓰는 코드라면 bit마다 네 가지를 적어 봅니다.

1. **상태인가 사건인가.** 이름으로 드러납니다. `CONNECTED`는 상태, `CHANGED`는 사건입니다.
2. **끄는 곳이 한 군데인가.** `xEventGroupClearBits`(`FromISR` 포함), `pdTRUE`인 `xEventGroupWaitBits`, `xEventGroupSync`를 모두 찾습니다. 같은 bit를 끄는 곳이 둘이면 서로의 알림을 지울 수 있습니다.
3. **사건 bit를 둘 이상이 기다리는가.** 그렇다면 태스크마다 나눕니다.
4. **데이터를 읽기 전에 끄는가.**

시험할 때는 천천히 하나씩 바꾸지 않습니다. 받는 태스크가 일하는 동안 **두 번 이어서** 알림을 보내고, 마지막에 모두 같은 버전을 쓰는지 확인합니다. 위의 `settings.c`가 그 시험입니다.

## 자주 보는 함정

> ⚠️ 24개를 넘는 bit

`1u << 24`부터는 커널이 쓰는 자리입니다. `configASSERT`를 켜 둔 이 빌드는 `event_groups.c` 563행에서 멈췄습니다. 꺼 두면 이 검사가 없습니다. 24개가 모자라면 event group을 하나 더 만듭니다.

> ⚠️ 상태와 사건을 한 번의 AND로 기다림

"연결돼 있고 버튼이 눌리면"을 `clear_on_exit = pdTRUE`로 기다리면 연결 상태까지 꺼집니다. 끄는 대상을 고를 수 없기 때문입니다. 사건 bit만 기다린 뒤 돌려받은 값에서 상태를 봅니다.

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. 빌드 스크립트와 보드 코드는 [6-08의 전체 코드](/blog/embedded/modern-recipes/part6-08-software-timer#전체-코드로-재현하기)를 그대로 씁니다. 그 글의 `run.sh`, `FreeRTOSConfig.h`, `board.h`, `board.c`, `link.ld`와 아래 세 파일을 한 폴더에 두고 커널을 받습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
EG=FreeRTOS-Kernel/event_groups.c
for way in 0 1 2 3 4 5; do bash run.sh settings.c $EG -DWAY=$way; done
# both states.c runs end with the bit 24 assert, exit code 70
bash run.sh states.c $EG -DTIDY=0
bash run.sh states.c $EG -DTIDY=1
bash run.sh states.c $EG -DTIDY=1 -DC_AT=10 -DC_PRIO=3   # C slips through
bash run.sh cost.c $EG
bash run.sh cost.c $EG -DFROM_ISR=1
bash run.sh cost.c $EG -DFROM_ISR=1 -DconfigTIMER_TASK_PRIORITY=7
```

<details>
<summary>settings.c — 설정 변경을 알리는 여섯 가지 방법</summary>

```c title="settings.c"
/* settings.c: one task changes the settings three times, three tasks must follow.
   -DWAY=0 one bit, wait clears it        1 one bit, nobody clears it
          2 one bit, the sender clears it 3 one bit per task
          4 one bit per task, cleared after the reload
          5 task notifications instead of an event group */
#include "FreeRTOS.h"
#include "task.h"
#include "event_groups.h"
#include "board.h"
#ifndef WAY
#define WAY 0
#endif
enum { DISPLAY, NETWORK, LOGGER, TASKS };
static const char *const name[TASKS] = { "display", "network", "logger" };
static EventGroupHandle_t changed;
static TaskHandle_t handle[TASKS];
static volatile unsigned settings;               /* version number, 0 at boot */
static unsigned using[TASKS], reloads[TASKS];

#define OWN_BITS  (WAY >= 3)
#define BIT_OF(t) (OWN_BITS ? (EventBits_t)1 << (t) : (EventBits_t)1)
#define ALL_BITS  (OWN_BITS ? ((EventBits_t)1 << TASKS) - 1 : (EventBits_t)1)

static void change_settings(void)
{
    settings++;                                  /* new data first, then the bit */
    if (WAY == 5) {
        for (int t = 0; t < TASKS; t++) xTaskNotifyGive(handle[t]);
        return;
    }
    xEventGroupSetBits(changed, ALL_BITS);
    if (WAY == 2) xEventGroupClearBits(changed, ALL_BITS);
}

static void reload(int me)                       /* read, then 5 ms to apply */
{
    const BaseType_t same = using[me] == settings;
    using[me] = settings;
    reloads[me]++;
    if (same) return;                            /* already applied */
    vTaskDelay(pdMS_TO_TICKS(5));
}

static void subscriber(void *arg)
{
    const int me = (int)arg;
    const BaseType_t clear = (WAY == 0 || WAY == 3) ? pdTRUE : pdFALSE;
    for (;;) {
        if (WAY == 5) ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        else xEventGroupWaitBits(changed, BIT_OF(me), clear, pdTRUE, portMAX_DELAY);
        reload(me);
        if (WAY == 4) xEventGroupClearBits(changed, BIT_OF(me));
        if (me == LOGGER && xTaskGetTickCount() < 40)
            vTaskDelay(pdMS_TO_TICKS(55));       /* writing a log page to flash */
    }
}

static void admin(void *arg)
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(10)); change_settings();
    vTaskDelay(pdMS_TO_TICKS(40)); change_settings();        /* tick 50 */
    vTaskDelay(pdMS_TO_TICKS(3));  change_settings();        /* tick 53 */
    vTaskDelay(pdMS_TO_TICKS(147));
    pr("tick %u, settings version %u\n", (unsigned)xTaskGetTickCount(), settings);
    for (int t = 0; t < TASKS; t++)
        pr("  %s uses %u, reloaded %u times%s\n", name[t], using[t], reloads[t],
           using[t] == settings ? "" : "   <-- old");
    hosted_exit(0);
}

int main(void)
{
    changed = xEventGroupCreate();
    configASSERT(changed != NULL);
    for (int t = 0; t < TASKS; t++)
        configASSERT(xTaskCreate(subscriber, name[t], 256, (void *)t, 2, &handle[t]) == pdPASS);
    configASSERT(xTaskCreate(admin, "admin", 512, NULL, 3, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

</details>

<details>
<summary>states.c — 부팅 조건, OR 대기, 인터럽트, barrier, bit 24</summary>

```c title="states.c"
/* states.c: bits that describe a state, a barrier with a late task, a bit set by an interrupt.
   -DTIDY=1 removes the own bit after a barrier timeout */
#include "FreeRTOS.h"
#include "task.h"
#include "event_groups.h"
#include "board.h"
#ifndef TIDY
#define TIDY 0
#endif
#ifndef C_AT
#define C_AT   30
#define C_PRIO 2
#endif
#define BIT_WIFI   (1u << 0)
#define BIT_NTP    (1u << 1)
#define BIT_CFG    (1u << 2)
#define BOOT_BITS  (BIT_WIFI | BIT_NTP | BIT_CFG)
#define BIT_BUTTON (1u << 3)
#define BIT_CMD    (1u << 4)
#define TASK_A     (1u << 0)
#define TASK_B     (1u << 1)
#define TASK_C     (1u << 2)
#define ALL_TASKS  (TASK_A | TASK_B | TASK_C)

static EventGroupHandle_t eg, barrier;
static volatile EventBits_t seen_in_isr;

static void boot_step(void *arg)                 /* bits 31..8: delay, 7..0: bit */
{
    uint32_t v = (uint32_t)arg;
    vTaskDelay(v >> 8);
    xEventGroupSetBits(eg, v & 0xFFu);
    vTaskSuspend(NULL);
}

static void part(void *arg)                      /* A and B wait 10 ms, C comes at C_AT ms */
{
    const EventBits_t me = (EventBits_t)(uint32_t)arg;
    if (me == TASK_C) vTaskDelay(pdMS_TO_TICKS(C_AT));
    EventBits_t got = xEventGroupSync(barrier, me, ALL_TASKS, pdMS_TO_TICKS(10));
    BaseType_t ok = (got & ALL_TASKS) == ALL_TASKS;
    if (!ok && TIDY) xEventGroupClearBits(barrier, me);
    pr("  task %c: %s, bits 0x%x\n", me == TASK_A ? 'A' : me == TASK_B ? 'B' : 'C',
       ok ? "everyone arrived" : "timeout", (unsigned)got);
    vTaskSuspend(NULL);
}

void TIMER0_Handler(void)
{
    BaseType_t woken = pdFALSE;
    configASSERT(xEventGroupSetBitsFromISR(eg, BIT_BUTTON, &woken) == pdPASS);
    seen_in_isr = xEventGroupGetBitsFromISR(eg) & BIT_BUTTON;
    portYIELD_FROM_ISR(woken);
}

static void app(void *arg)
{
    (void)arg;
    EventBits_t got = xEventGroupWaitBits(eg, BOOT_BITS, pdFALSE, pdTRUE, portMAX_DELAY);
    pr("boot: bits 0x%x at tick %u\n", (unsigned)got, (unsigned)xTaskGetTickCount());

    got = xEventGroupWaitBits(eg, BIT_BUTTON | BIT_CMD, pdTRUE, pdFALSE, pdMS_TO_TICKS(10));
    pr("no button, no command: returned 0x%x, masked 0x%x\n", (unsigned)got,
       (unsigned)(got & (BIT_BUTTON | BIT_CMD)));

    NVIC_ISER = TIMER0_BIT;
    NVIC_ISPR = TIMER0_BIT;                      /* raise the interrupt by hand */
    got = xEventGroupWaitBits(eg, BIT_BUTTON, pdTRUE, pdTRUE, pdMS_TO_TICKS(10));
    pr("button: 0x%x inside the ISR, 0x%x in the task\n", (unsigned)seen_in_isr,
       (unsigned)(got & BIT_BUTTON));

    pr("barrier, C is 20 ms late\n");
    for (uint32_t bit = TASK_A; bit <= TASK_C; bit <<= 1)
        configASSERT(xTaskCreate(part, "part", 256, (void *)bit, bit == TASK_C ? C_PRIO : 2, NULL) == pdPASS);
    vTaskDelay(pdMS_TO_TICKS(60));

    pr("set bit 24\n");
    xEventGroupSetBits(eg, 1u << 24);
    hosted_exit(0);
}

int main(void)
{
    eg = xEventGroupCreate();
    barrier = xEventGroupCreate();
    configASSERT(eg != NULL && barrier != NULL);
    configASSERT(xTaskCreate(boot_step, "wifi", 256, (void *)(30u << 8 | BIT_WIFI), 2, NULL) == pdPASS);
    configASSERT(xTaskCreate(boot_step, "ntp", 256, (void *)(10u << 8 | BIT_NTP), 2, NULL) == pdPASS);
    configASSERT(xTaskCreate(boot_step, "cfg", 256, (void *)(20u << 8 | BIT_CFG), 2, NULL) == pdPASS);
    configASSERT(xTaskCreate(app, "app", 512, NULL, 3, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

</details>

<details>
<summary>cost.c — 객체 크기와 깨우는 데 드는 명령 수</summary>

`TIMER1`은 40 ns마다 하나씩 줄고, `-icount shift=5`는 명령 하나를 32 ns로 칩니다. 그래서 센 값에 5/4를 곱하면 명령 수가 됩니다. 스무 번 가운데 가장 작은 값을 찍습니다.

```c title="cost.c"
/* cost.c: heap bytes per object, and instructions from the signal until the waiting task runs.
   -DFROM_ISR=1 sends from an interrupt handler */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
#include "event_groups.h"
#include "board.h"
#ifndef FROM_ISR
#define FROM_ISR 0
#endif
enum { NOTIFY, SEMAPHORE, QUEUE, EVENT, KINDS };
static const char *const name[KINDS] = { "notification", "binary semaphore", "queue 1 x 4 B", "event group" };
static SemaphoreHandle_t sem;
static QueueHandle_t q;
static EventGroupHandle_t eg;
static TaskHandle_t rx;
static volatile int kind;
static volatile uint32_t woke_at;
static uint32_t item;

#define NOW() TIMER1(T_VALUE)                    /* counts down, 40 ns = 1.25 instructions */

static void receiver(void *arg)
{
    (void)arg;
    for (;;) {
        switch (kind) {
        case NOTIFY:    ulTaskNotifyTake(pdTRUE, portMAX_DELAY); break;
        case SEMAPHORE: xSemaphoreTake(sem, portMAX_DELAY); break;
        case QUEUE:     xQueueReceive(q, &item, portMAX_DELAY); break;
        case EVENT:     xEventGroupWaitBits(eg, 1, pdTRUE, pdTRUE, portMAX_DELAY); break;
        }
        woke_at = NOW();
        vTaskSuspend(NULL);                      /* the sender picks the next kind */
    }
}

static void send(void)
{
    switch (kind) {
    case NOTIFY:    xTaskNotifyGive(rx); break;
    case SEMAPHORE: xSemaphoreGive(sem); break;
    case QUEUE:     xQueueSend(q, &item, 0); break;
    case EVENT:     xEventGroupSetBits(eg, 1); break;
    }
}
static volatile uint32_t isr_at;
void TIMER0_Handler(void)
{
    BaseType_t woken = pdFALSE;
    isr_at = NOW();
    switch (kind) {
    case NOTIFY:    vTaskNotifyGiveFromISR(rx, &woken); break;
    case SEMAPHORE: xSemaphoreGiveFromISR(sem, &woken); break;
    case QUEUE:     xQueueSendFromISR(q, &item, &woken); break;
    case EVENT:     xEventGroupSetBitsFromISR(eg, 1, &woken); break;
    }
    portYIELD_FROM_ISR(woken);
}

static void sender(void *arg)
{
    (void)arg;
    size_t before = xPortGetFreeHeapSize(), bytes[KINDS] = { 0 };
    sem = xSemaphoreCreateBinary();     bytes[SEMAPHORE] = before - xPortGetFreeHeapSize();
    before = xPortGetFreeHeapSize();
    q = xQueueCreate(1, 4);             bytes[QUEUE] = before - xPortGetFreeHeapSize();
    before = xPortGetFreeHeapSize();
    eg = xEventGroupCreate();           bytes[EVENT] = before - xPortGetFreeHeapSize();
    configASSERT(sem && q && eg);
    NVIC_ISER = TIMER0_BIT;
    for (int k = 0; k < KINDS; k++) {
        uint32_t lo = UINT32_MAX;
        for (int i = 0; i < 20; i++) {
            kind = k;
            vTaskResume(rx);                     /* higher priority: runs until it waits */
            vTaskDelay(1);
            uint32_t t0 = NOW();
            if (FROM_ISR) { NVIC_ISPR = TIMER0_BIT; __asm volatile("dsb\n\tisb"); t0 = isr_at; }
            else send();
            uint32_t d = t0 - woke_at;
            if (d < lo) lo = d;
        }
        pr("%s: %u bytes, %u instructions\n", name[k], (unsigned)bytes[k], (unsigned)(lo * 5 / 4));
    }
    hosted_exit(0);
}

int main(void)
{
    configASSERT(xTaskCreate(receiver, "rx", 256, NULL, 3, &rx) == pdPASS);
    configASSERT(xTaskCreate(sender, "tx", 512, NULL, 1, NULL) == pdPASS);
    vTaskStartScheduler();
    return 3;
}
```

</details>

## 정리

- bit는 켜짐과 꺼짐만 기억합니다. 두 번 켜도 한 번과 같고, 누가 봤는지도 모릅니다.
- 여러 태스크가 bit 하나를 사건으로 나눠 쓰면, 끄는 시점에 따라 못 받거나 계속 돕니다. 태스크마다 bit를 주거나 notification을 씁니다.
- 사건 bit는 끄고 나서 데이터를 읽습니다. 상태 bit는 켠 쪽만 끕니다.
- 돌려받은 값은 기다린 bit로 걸러서 봅니다. barrier에서 포기했다면 자기 bit를 끕니다.
- 인터럽트에서 켜는 bit는 데몬 태스크를 거칩니다. 자주 오는 인터럽트라면 notification이 낫습니다.

다음 편은 **Software Timer**입니다. 여기서 bit를 대신 켜 준 데몬 태스크가 원래 하는 일을 다룹니다.

## 근거 자료

- FreeRTOS-Kernel V11.2.0 [`event_groups.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/event_groups.c): `xEventGroupSync()` 185행, `xEventGroupWaitBits()` 312행, `xEventGroupSetBits()` 547행, `vTaskRemoveFromUnorderedEventList()` 호출 626행
- FreeRTOS-Kernel V11.2.0 [`event_groups.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/event_groups.h): control bit의 정의, `xEventGroupSetBitsFromISR()` 매크로 615행(`configUSE_TRACE_FACILITY`가 1이면 `event_groups.c` 817행의 함수)

## 관련 항목

- [6-04: Semaphore 활용](/blog/embedded/modern-recipes/part6-04-semaphore-usage) — 횟수를 세는 알림과 notification의 제약
- [6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — 값을 하나도 잃지 않아야 할 때
- [6-08: Software Timer](/blog/embedded/modern-recipes/part6-08-software-timer) — 데몬 태스크의 우선순위와 명령 큐
- [PRTOS 3-08: Event Group](/blog/embedded/rtos/practical-internals/part3-08-event-group) — 대기 목록과 control bit의 구현
