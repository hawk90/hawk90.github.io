---
title: "Priority Inversion 문제 — Mars Pathfinder 사례·Bounded vs Unbounded"
slug: "embedded/rtos/practical-internals/part3-04-priority-inversion"
date: 2026-05-06T09:25:00
description: "10 tick이면 풀릴 잠금을 가장 급한 태스크가 58 tick 기다린 이유를 QEMU에서 재현합니다. 그 대기의 상한을 semaphore와 mutex에서 각각 무엇이 정하는지 계산과 실행으로 비교하고, 같은 구조로 재부팅한 Mars Pathfinder를 1차 자료로 풀어 봅니다."
series: "Practical RTOS Internals"
seriesOrder: 25
tags: [priority-inversion, mars-pathfinder, bounded, unbounded]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **우선순위 역전에서 물어야 할 것은 "얼마나 기다렸나"가 아니라 "그 시간의 상한을 누가 정하나"입니다.** 상속이 없는 잠금에서는 잠금과 상관없는 중간 태스크들이 정하고, 우선순위 상속이 있는 mutex에서는 잠금을 쥔 태스크의 보호 구간이 정합니다.

## 어떤 문제를 푸는가

가장 급한 태스크 H가 낮은 태스크 L이 쥔 잠금을 기다립니다. L은 10 tick이면 잠금을 놓습니다. 그런데 재 보니 H는 58 tick을 기다렸습니다. H보다 높은 태스크는 없고, L의 코드도 10 tick에서 늘지 않았습니다. 나머지 시간은 어디서 왔을까요?

좁은 골목에서 손수레(L) 뒤에 구급차(H)가 섰다고 합시다. 손수레는 10초면 빠져나갑니다. 그런데 골목 끝의 큰길에 승용차(M)들이 줄지어 지나가면 손수레가 나갈 틈이 없습니다. 이제 구급차가 기다리는 시간은 골목 길이가 아니라 큰길의 교통량이 정합니다. 승용차들은 골목에 들어온 적도 없습니다.

이처럼 높은 태스크가 낮은 태스크를 기다리는 현상이 **우선순위 역전**(priority inversion)입니다. 잠금을 쓰는 한 어느 정도는 피할 수 없습니다. 문제는 그 시간의 상한입니다. 이 글은 한 질문을 끝까지 따라갑니다. **H의 대기 시간은 누가 정하고, mutex로 바꾸면 무엇이 정하게 되는가.**

태스크, semaphore, mutex를 써 본 독자를 대상으로 합니다([1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore), [1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)). 잠금을 쥔 태스크를 **소유자**(owner), 잠금을 얻어서 놓을 때까지를 **보호 구간**이라고 부릅니다. 이미 난 문제를 기록으로 진단하는 방법은 [Recipe 6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion)에서 다룹니다.

실험은 FreeRTOS V11.2.0(`ARM_CM3` 포트)을 Arm GNU Toolchain 14.2.Rel1 `-O2`로 빌드해 QEMU 11.2.0의 `mps2-an385`에서 `-icount shift=5`로 돌렸습니다. 우선순위는 숫자가 클수록 높습니다. 모든 일의 길이를 tick 단위로 정해 둔 모델이라 볼 것은 **순서와 tick 수의 관계**입니다. 실물 보드의 시간이 아닙니다. 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 10 tick짜리 잠금을 58 tick 기다리다

세 태스크가 있습니다. L(우선순위 1)이 0 tick에 잠금을 얻어 10 tick 동안 일합니다. H(4)는 2에 깨어나 같은 잠금을 요청하고, 얻은 뒤 5 tick을 일합니다. M(3)은 3에 깨어나 50 tick을 일합니다. **M은 이 잠금을 쓰지 않습니다.** 실험 코드에서 이 장면에 필요한 부분만 줄이면 다음과 같습니다. `at(n)`은 n tick까지 자고, `burn(n)`은 CPU를 n tick 씁니다. 다른 태스크에 밀린 동안은 세지 않습니다. `take()`와 `give()`는 잠금을 얻고 놓습니다. `give()`의 둘째 인자는 뒤의 priority ceiling 실험에서만 쓰입니다.

```c
/* condensed from inversion.c */
static void low(void *arg)      /* priority 1 */
{
    at(0);
    take(a);
    burn(10);                   /* the protected section */
    give(a, 1);                 /* 1 = its own priority */
    done();
}
static void high(void *arg)     /* priority 4 */
{
    at(2);
    take(a);
    give(a, 4);
    burn(5);
    done();
}
static void middle(void *arg)   /* priority 3: never touches a */
{
    at(3);
    burn(50);
    done();
}
```

`a`를 `xSemaphoreCreateBinary()`로 만들 때와 `xSemaphoreCreateMutex()`로 만들 때를 비교했습니다. 나머지 코드는 같습니다.

```text
binary semaphore
  H asks at 2, L gives at 60 with priority 1, H waited 58
  H done at 65, M ran from 3 to 53
mutex
  H asks at 2, L gives at 10 with priority 4, H waited 8
  H done at 15, M ran from 15 to 65
```

![binary semaphore에서는 L이 3 tick에 M에 밀려 M의 50 tick이 끝난 뒤 잠금을 놓아 H가 58 tick을 기다린다. mutex에서는 L이 우선순위 4로 올라 10 tick에 놓고, H는 8 tick만 기다리며 M은 15 tick에 시작한다](/images/blog/rtos/diagrams/part3-04-same-lock-two-waits.svg)

점선 상자가 H의 대기입니다. binary semaphore에서는 그 안에 M의 50 tick이 통째로 들어 있습니다. M이 깨어난 3에 돌 수 있는 태스크는 L과 M이고, 스케줄러는 규칙대로 더 높은 M을 고릅니다. L이 남은 7 tick을 끝내야 H가 돌 수 있다는 사실을 커널은 모릅니다.

mutex에서는 압니다. 커널이 소유자를 기록해 두었다가, H가 기다리려는 순간 L의 우선순위를 H와 같은 4로 올립니다. 이것이 **우선순위 상속**(priority inheritance)입니다. M이 3에 깨어나도 L이 더 높으므로 끼어들지 못합니다. FreeRTOS의 binary semaphore에는 소유자가 없어서 올릴 상대도 없습니다([`queue.c` L1787-L1791](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1785-L1800)은 mutex일 때만 상속합니다). 올리고 되돌리는 코드는 [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)에서 읽습니다.

공짜는 아닙니다. 잠금을 쓰지도 않는 M이 3이 아니라 15에 시작했습니다. 12 tick 가운데 5는 원래 M보다 급한 H의 일이고, 7은 **낮은 L의 보호 구간**입니다. 두 경우 모두 65에 모든 일이 끝났습니다. 상속은 일을 줄이지 않고 순서만 바꿉니다. 그래서 M의 응답 시간을 계산할 때도 M이 쓰지 않는 이 잠금의 보호 구간을 넣어야 합니다.

## 상한은 누가 정하나

58은 어쩌다 나온 값입니다. H가 L의 잠금 직후에 깨어났다면 더 길었습니다. 데드라인을 지키는지 알려면 가장 나쁜 때를 봐야 합니다. 이제 L이 잠금을 얻자마자 H가 깨어나고 1 tick 뒤에 M이 깨어나게 고정합니다. 그 상태로 M의 일, M의 수, L의 보호 구간을 하나씩 바꿉니다.

먼저 손으로 계산합니다. L의 보호 구간을 $C_L$이라 하면(잠금을 쓰는 낮은 태스크가 여럿이면 그중 가장 긴 구간), mutex에서 H의 대기 $W$는 $C_L$입니다. binary semaphore에서는 기다리는 동안 깨어나는 M의 일이 모두 더해집니다. M이 $T_M$마다 깨어나 $C_M$씩 일한다면 다음과 같습니다.

$$W = C_L + \sum_{M} \left\lceil \frac{W}{T_M} \right\rceil C_M$$

$W$가 양쪽에 있는 것은 오래 기다릴수록 M이 더 여러 번 깨어나기 때문입니다. $\lceil\ \rceil$은 올림이고, 기다리는 동안 M이 깨어나는 횟수를 셉니다. $C_L$에서 시작해 값이 변하지 않을 때까지 되풀이해 구합니다. 보호 구간이 10이고 M이 10 tick마다 8씩 일하면 10 → 18 → 26 → 34 → 42 → 50 → 50이 되어 답은 50입니다. 한 번만 도는 M은 $C_M$을 한 번 더합니다. 태스크를 바꾸고 tick을 처리하는 시간은 0으로 봤으므로, 실제 시스템에서는 $C_L$과 $C_M$에 그 비용을 넣습니다. 단위는 tick이고, 계산과 실행이 모든 줄에서 같았으므로 값을 하나만 적었습니다.

| 보호 구간 | M의 일 | binary semaphore | mutex |
| ---: | --- | ---: | ---: |
| 10 | 10 | 20 | 10 |
| 10 | 50 | 60 | 10 |
| 10 | 100 | 110 | 10 |
| 10 | 50 × 태스크 2개 | 110 | 10 |
| 10 | 50 × 태스크 3개 | 160 | 10 |
| 10 | 10 tick마다 8 | 50 | 10 |
| 10 | 10 tick마다 9 | 100 | 10 |
| 5 | 50 | 55 | 5 |
| 20 | 50 | 70 | 20 |

![왼쪽은 M의 일을 150 tick까지 늘리면 semaphore의 대기가 160 tick까지 따라 늘고 mutex는 10에 머무는 그래프. 오른쪽은 보호 구간을 5에서 20 tick으로 늘리면 semaphore는 55에서 70, mutex는 5에서 20으로 늘어나는 그래프](/images/blog/rtos/diagrams/part3-04-what-sets-the-wait.svg)

왼쪽 그림이 답입니다. binary semaphore의 선은 M의 일을 그대로 따라 올라가고, mutex의 선은 움직이지 않습니다. 오른쪽에서는 두 선이 같은 기울기로 올라갑니다. 보호 구간은 어느 쪽에서나 기다려야 하고, mutex는 그것**만** 남깁니다.

두 대기를 가르는 이름이 bounded와 unbounded입니다.

| 구분 | 상한을 정하는 것 | 잠금 코드만 읽고 상한을 알 수 있나 |
| --- | --- | --- |
| 상한이 있는(bounded) 역전 | 소유자의 보호 구간 | 예 |
| 상한이 없는(unbounded) 역전 | L과 같거나 높고 H보다 낮은 모든 태스크의 일 | 아니요. 누가 태스크를 추가하면 바뀜 |

unbounded는 언제나 끝없이 기다린다는 말이 아닙니다. 표에서도 160에 끝났습니다. **잠금을 쓰는 코드 어디에도 그 시간을 제한하는 것이 없다**는 뜻입니다. 표의 '10 tick마다 9'는 M이 CPU의 90%를 쓰는 경우인데, 10 tick짜리 보호 구간이 100 tick으로 늘었습니다. L이 남는 10%로만 일하기 때문입니다. M이 CPU를 다 쓰면 L은 영영 돌지 못합니다. 역전과 그 해법을 정리한 1990년 논문(Sha·Rajkumar·Lehoczky)도 이런 대기가 "arbitrarily long"일 수 있다고 적었습니다.

## Mars Pathfinder는 왜 재부팅했나

1997년 화성에 내린 Pathfinder의 컴퓨터는 재부팅을 되풀이했습니다. 원인은 앞 절의 왼쪽 그림과 같은 구조였습니다. 비행 소프트웨어 팀을 이끈 JPL(Jet Propulsion Laboratory)의 Glenn Reeves가 두 번 기록을 남겼습니다. [1997년 12월의 메일](https://www.cs.unc.edu/~anderson/teach/comp790/papers/mars_pathfinder_long_version.html)과 [Dr. Dobb's Journal 1999년 11월호의 글](https://jacobfilipp.com/DrDobbs/articles/DDJ/1999/9911/9911a/9911as1.htm)입니다. 아래는 이 두 기록을 따릅니다.

### 125 ms마다 서로를 검사하는 두 태스크

Pathfinder는 CPU 하나에서 Wind River의 상용 RTOS인 VxWorks를 돌렸습니다. 추진기와 센서, 기상 관측 장치는 1553 버스라는 직렬 버스로 이어져 있었고, 소프트웨어는 이 버스의 통신을 8 Hz, 곧 125 ms마다 한 번씩 되풀이했습니다. 태스크 둘이 일을 나눴습니다.

| 태스크 | 우선순위 | 하는 일 |
| --- | --- | --- |
| `bc_sched` | VxWorks의 `tExec`를 빼면 가장 높음 | 다음 주기의 버스 통신을 준비 |
| `bc_dist` | 세 번째(두 번째는 진입·착륙 태스크) | 버스가 받아 온 데이터를 쓸 태스크들에 전달 |
| 여러 중간 태스크 | 그 아래 | 그 밖의 우주선 기능 |
| ASI/MET 태스크 | 더 낮음 | 기상 관측 장치의 데이터 처리 |

두 버스 태스크는 매 주기 상대가 일을 끝냈는지 확인합니다. `bc_sched`가 깨어났는데 `bc_dist`가 아직 끝나지 않았다면 데드라인을 놓친 것이고, 컴퓨터를 재부팅하도록 만들어져 있었습니다. 화성에서 난 오류가 이것입니다.

대부분의 태스크는 `bc_dist`가 공유 메모리의 이중 버퍼에 써 둔 최신 데이터를 읽었습니다. ASI/MET 태스크만 달랐습니다. VxWorks의 `pipe()`로 메시지를 받았고, `select()`로 도착을 기다렸습니다. `select()`는 안에서 '누가 어느 pipe를 기다리는가'를 적은 목록을 관리하고, 그 목록을 mutex 하나로 보호합니다. 역전은 이 mutex에서 일어났습니다.

1. ASI/MET 태스크가 `select()`를 부릅니다. 목록에 자신을 올리고 mutex를 막 놓으려던 참에 중간 태스크들에 밀려납니다.
2. `bc_dist`가 깨어나 새 데이터를 pipe에 씁니다. 쓰는 함수도 같은 목록을 봐야 하므로 mutex를 기다립니다.
3. 중간 태스크들이 계속 돕니다. ASI/MET 태스크는 mutex를 놓지 못합니다.
4. `bc_sched`가 깨어나 `bc_dist`가 끝나지 않은 것을 보고 오류를 선언합니다. 하드웨어와 소프트웨어가 모두 초기화됩니다.

이미 모은 데이터는 RAM에서 되살렸지만, 지상에서 보낸 그날의 남은 작업은 중단되어 다음 날로 밀렸습니다.

### 이름은 mutex였지만 상속은 꺼져 있었다

여기서 헷갈리기 쉬운 점이 있습니다. 문제의 잠금은 semaphore를 잘못 쓴 것이 아니라 진짜 mutex였습니다. VxWorks에서는 mutex를 만들 때 [`SEM_INVERSION_SAFE` 옵션](https://www.ecb.torontomu.ca/~courses/ee8205/Data-Sheets/Tornado-VxWorks/vxworks/ref/semMLib.html)을 줘야 상속합니다. Wind River는 성능을 위해 `select()`의 mutex에서 이 옵션을 뺐고, JPL 팀은 그 사실을 놓쳤습니다. 비행 소프트웨어의 다른 중요한 자료 구조에는 켜 두었는데도 그랬습니다.

커널마다 기본값이 다르므로 이름만 보고 판단할 수 없습니다. FreeRTOS의 mutex에는 상속을 끄는 옵션이 없습니다. `configUSE_MUTEX_PI`라는 설정은 존재하지 않습니다([1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)). POSIX mutex는 만들 때 골라야 합니다([Recipe 6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion#linux와-posix에서는)).

### 찾은 방법과 고친 방법

비행 소프트웨어에는 pipe, `select()`, 인터럽트의 동작을 링 버퍼(ring buffer)에 남기는 기능이 들어 있었고, `bc_sched`는 이 오류를 만나면 기록을 멈추고 내보내게 되어 있었습니다. 기록의 양이 많아 화성에서는 받을 수 없었습니다. 그래서 팀은 같은 작업을 실험실에서 되풀이했고, 18시간이 되기 전에 재현했습니다. 기록을 보자 역전이 분명했습니다.

수정은 mutex의 생성 옵션에 상속을 넣는 것이었습니다. VxWorks가 이 옵션을 전역 변수로 빼 두어서 가능했는데, 그 변수를 바꾸면 이후에 만드는 **모든** `select()` mutex가 함께 바뀝니다. 팀은 성능과 `select()`의 동작이 달라지는지 Wind River에 분석을 맡겼습니다. 성능 영향은 작고, 파일 디스크립터 하나를 태스크 하나만 기다린다면 동작도 같다는 답을 받았습니다. 우주선이 그 조건에 맞는 것을 확인하고 충분히 시험한 뒤에야 화성으로 보냈습니다. 옵션 하나를 바꾸는 데도 '이 잠금을 또 누가 쓰는가'를 따진 것입니다.

발사 전에 잡지 못한 이유도 밝혔습니다. 이 문제는 기상 데이터를 모으면서 **중간 태스크들의 부하가 클 때**만 나타납니다. 시험에서 가정한 가장 좋은 전송 속도보다 화성에서의 전송 속도가 더 높았고, 그만큼 과학 작업도 많았습니다. 착륙 전에도 이 문제를 보았지만 다시 나게 하지 못했고, 재부팅해도 복구되도록 설계했으므로 착륙 준비보다 뒤로 미뤘습니다.

### 널리 퍼진 이야기와 다른 점

이 사건은 [Mike Jones의 글](https://www.cs.cornell.edu/courses/cs614/1999sp/papers/pathfinder.html)로 유명해졌습니다. Wind River의 David Wilner가 한 강연을 요약한 글인데, 며칠 뒤 Reeves가 앞의 메일로 바로잡았습니다. 강연 전에 메모를 찾지 못한 채 Wilner에게 잘못 설명한 것이 자신이라고도 밝혔습니다. 두 글은 막힌 태스크부터 다르게 적습니다.

| 널리 퍼진 이야기 | Reeves의 기록 |
| --- | --- |
| 우선순위가 높은 버스 관리 태스크가 막힘 | 막힌 것은 세 번째인 `bc_dist`. 더 높은 `bc_sched`가 그것을 발견 |
| '정보 버스'라는 공유 메모리의 mutex | `select()` 안에서 대기 목록을 보호하는 mutex |
| 통신 태스크 하나가 끼어듦 | 여러 중간 태스크 |
| 워치독 타이머가 만료되어 재부팅 | `bc_sched`가 매 주기 하는 검사에서 오류를 선언해 재부팅 |
| 우주선에 남겨 둔 C 인터프리터로 변수를 고침 | 인터프리터는 쓰지 않음. 바뀐 부분만 보내 전용 소프트웨어가 검증하고 고침 |

### 작은 모델로 다시 만들기

같은 구조를 태스크 다섯 개로 줄였습니다. 125 tick마다 30에 `bc_dist`가 깨어나 10 tick 일한 뒤 pipe에 쓰고, 110에 `bc_sched`가 검사합니다. 그러므로 `bc_dist`가 잠금을 기다릴 수 있는 시간은 110 − 30 − 10 = **70 tick**입니다. ASI/MET는 `select()`를 흉내 낸 함수에서 잠금을 2 tick 쥐고, 중간 태스크 둘은 200 tick마다 45, 230 tick마다 55를 씁니다.

돌리기 전에 상한부터 계산합니다. `LOAD`는 중간 태스크의 일을 줄이는 비율(%)입니다. 기다리는 동안 두 중간 태스크는 한 번씩만 깨어납니다.

| 잠금 | `LOAD` | 대기의 상한 | 70 tick 안인가 | 2,000주기 실행 결과 |
| --- | ---: | --- | --- | --- |
| 상속 없음 | 50 | 2 + 22 + 27 = 51 | 예 | 재부팅 없음, 가장 긴 대기 0 |
| 상속 없음 | 80 | 2 + 36 + 44 = 82 | **아니요** | 재부팅 없음, 가장 긴 대기 50 |
| 상속 없음 | 100 | 2 + 45 + 55 = 102 | **아니요** | 369번째 주기에 재부팅 |
| 상속 있음 | 100 | 2 | 예 | 재부팅 없음, 가장 긴 대기 1 |

`LOAD=100`에서 상속 없이 돌리면 이렇게 끝납니다.

```text
cycle 369, tick 110: bc_dist is not done -> reset
  tick -1: ASI/MET took the list
  tick 40: bc_dist began to wait, then
    ASI/MET  ran  0 ticks
    medium B ran 55 ticks
    medium A ran 15 ticks
booted again, 368 samples still in RAM
```

![369번째 주기의 시간표. ASI/MET가 주기 직전에 잠금을 얻고 0 tick부터 돌지 못한다. bc_dist는 40 tick부터 70 tick 동안 기다리고 medium A와 B가 15와 55 tick을 쓴다. 110 tick에 bc_sched가 검사하고 재부팅한다](/images/blog/rtos/diagrams/part3-04-pathfinder-cycle.svg)

`bc_dist`가 기다린 70 tick 동안 소유자인 ASI/MET는 1 tick도 돌지 못했습니다. 상속을 켜면 `bc_dist`가 기다리는 순간 ASI/MET가 남은 1 tick을 끝내고 잠금을 놓습니다.

표에서 가장 눈여겨볼 줄은 `LOAD=80`입니다. 2,000주기, 가상 시간으로 4분 넘게 돌렸는데도 재부팅이 없었습니다. 시험만 했다면 통과입니다. 하지만 상한 82는 70을 넘습니다. 상한은 두 중간 태스크가 `bc_dist`의 요청과 동시에 깨어나는 가장 나쁜 때를 가정한 값인데, 이 실행에서는 그런 때가 오지 않았습니다. 아무도 설계하지 않은 여유입니다.

그 여유는 잠금과 상관없는 변경에 사라집니다. ASI/MET가 데이터를 처리하는 시간을 10~59 tick에서 10~69 tick으로 늘려 봤습니다(`-DLOAD=80 -DSPREAD=60`). 잠금을 쥐는 시간도 중간 태스크도 그대로인데 746번째 주기에 재부팅했습니다. 상한이 70 안인 `LOAD=50`은 같은 변경에서 10 tick까지만 기다렸습니다. **시험은 겪은 부하만 말해 주고, 상한은 겪지 않은 부하까지 말해 줍니다.**

이 모델에서 Reeves의 기록을 따른 것은 태스크의 이름과 우선순위 순서, 주기 125 ms, 잠금과 검사의 구조입니다. 일의 길이와 중간 태스크의 수는 결과가 보이도록 정한 값입니다. 특히 잠금을 쥐는 2 tick은 크게 과장했습니다. 진입·착륙 태스크는 뺐고, VxWorks의 상속을 끈 mutex는 FreeRTOS에 없으므로 binary semaphore로 대신했습니다.

## mutex로 바꿔도 남는 대기

mutex로 바꾸면 상한이 보호 구간 하나가 된다고 했습니다. 그 말이 맞으려면 조건이 있습니다. 소유자가 잠금 안에서 자지 않고, 다른 잠금을 기다리지 않고, H가 잠금을 하나만 써야 합니다. H와 우선순위가 같은 다른 태스크도 없어야 합니다. 있으면 상속받은 L과 번갈아 돌기 때문입니다. 앞의 세 조건을 하나씩 깨 봤습니다. 보호 구간 10, M의 일 50은 그대로이고 첫 줄만 빼고 H는 2에 깨어납니다.

| mutex를 썼는데 | 상한 | 실행 | 상한을 정하는 것 |
| --- | --- | ---: | --- |
| 소유자가 잠금을 쥔 채 15 tick 잠 | 10 + 15 = 25 | 25 | 보호 구간 + 자는 시간 |
| H가 기다리는 잠금의 소유자가 L이 쥔 다른 잠금을 또 기다림 | 10 + 50 + 그 소유자의 보호 구간(여기서는 0) = 60 | 58 | **다시 M** |
| H가 잠금 두 개를 차례로 쓰고, 두 소유자가 서로 다름 | 10 + 10 = 20 | 18 | 두 보호 구간의 합 |
| 바로 위와 같고 priority ceiling을 적용 | 10 | 8 | 가장 긴 보호 구간 하나 |

- **자는 소유자.** 우선순위를 아무리 올려도 자고 있는 태스크는 돌지 못합니다. 플래시 쓰기나 응답을 기다리는 함수를 잠금 안에서 부르면 그 장치가 상한을 정합니다.
- **이어진 잠금.** FreeRTOS는 H가 기다리는 잠금의 소유자만 올립니다. 그 소유자가 다시 L을 기다리고 있으면 L은 올라가지 않아 M에 밀립니다. mutex를 쓰고도 상한이 M에게 돌아갑니다. Linux의 rtmutex는 이 사슬을 따라가며 차례로 올립니다. 두 방식은 [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#chained-inheritance)에서 비교합니다.
- **잠금 두 개.** 두 소유자가 이미 하나씩 쥐고 있으면 H는 둘 다 기다립니다. 논문의 Theorem 3과 6에 따르면 상속에서 H가 막히는 횟수는 '잠금을 쓰는 낮은 태스크의 수'와 'H를 막을 수 있는 잠금의 수' 가운데 작은 쪽을 넘지 않습니다. 이 보장은 상속이 사슬을 따라갈 때의 것이라, FreeRTOS에서는 잠금을 겹쳐 쥐지 않을 때만 믿을 수 있습니다.
- **priority ceiling.** 잠금마다 그것을 쓰는 태스크 중 가장 높은 우선순위(ceiling)를 적어 두고, 잠금을 쥐는 순간 그 값까지 올립니다. 그러면 두 번째 소유자가 끼어들어 잠금을 쥘 틈이 없어 하나만 기다립니다. 논문의 원래 규약인 PCP(Priority Ceiling Protocol)는 규칙이 조금 다르지만 대기의 상한은 같습니다(Theorem 12). 구현과 비용은 [3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling)에 있습니다.

> ⚠️ Zephyr의 `CONFIG_PRIORITY_CEILING`은 이 규약을 켜는 설정이 아닙니다. 상속으로 올라갈 수 있는 우선순위의 한계를 정합니다([3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling#실제-rtos-옵션-확인)).

상속은 교착 상태(deadlock)도 막지 못합니다. 서로의 잠금을 기다리는 두 태스크는 우선순위가 얼마든 돌 수 없습니다. 논문의 PCP는 막지만 몇 가지 전제가 필요합니다([3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling#deadlock-방지-성질의-전제)). 잠금 순서를 정하는 방법은 [3-10](/blog/embedded/rtos/practical-internals/part3-10-deadlock)에 있습니다.

## 역전처럼 보이지만 아닌 것

H가 늦었다고 모두 역전은 아닙니다. mutex로 바꿔도 달라지지 않는 두 경우를 같은 길이로 돌렸습니다.

| 상황 | H의 지연 | mutex로 바꾸면 |
| --- | ---: | --- |
| M의 우선순위가 H보다 높음(5), 잠금은 mutex | 60 | 이미 mutex. 달라지지 않음 |
| L이 `taskENTER_CRITICAL()`로 10 tick 동안 인터럽트를 막음. 잠금 없음 | 8 | 바꿀 잠금이 없음 |

첫 줄의 60은 앞 표의 binary semaphore와 같은 숫자입니다. 하지만 이번에는 더 급하다고 정한 태스크가 먼저 돈 것이니 스케줄러가 시킨 대로 한 결과입니다. CPU가 모자란 것이고, 고칠 곳은 우선순위나 일의 양입니다.

둘째 줄에는 잠금이 아예 없습니다. H를 깨울 인터럽트가 2에 왔지만 L이 인터럽트를 여는 10에야 처리됐습니다. 이때 L은 우선순위와 상관없이 모든 태스크를 막습니다. 상한은 시스템에서 **가장 긴 인터럽트 금지 구간**이고, H가 L과 아무것도 공유하지 않아도 생깁니다. 측정하는 방법은 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis#source-1-interrupt-disable)에 있습니다.

## 잠금을 없애면 상한도 사라진다

상한을 줄이는 마지막 방법은 기다릴 일을 없애는 것입니다. H가 L의 결과를 읽기만 한다면 잠금이 필요 없습니다. L이 자기 변수에서 10 tick 동안 일한 뒤 완성된 값을 길이 1인 큐에 덮어쓰고, H는 거기 있는 최신 값을 읽습니다.

```c
/* L: work on a private copy, then publish */
xQueueOverwrite(box, &value);

/* H: never waits for L */
if (xQueuePeek(box, &value, 0) == pdPASS) { /* use value */ }
```

같은 시점으로 돌리자 H의 대기는 **0 tick**이었습니다. 대신 H는 L이 만들던 새 값(2)이 아니라 이전 값(1)을 읽었습니다. Pathfinder의 다른 태스크들이 쓰던 이중 버퍼도 같은 생각입니다. 화성에서 문제가 된 것은 이 버퍼가 아니라 pipe를 쓰는 길이었습니다.

| H가 하려는 일 | 알맞은 설계 |
| --- | --- |
| 조금 오래돼도 되는 최신 값 읽기 | 길이 1 큐나 이중 버퍼. 기다리지 않음 |
| 결과를 기다리지 않는 요청 보내기 | 자원을 소유한 태스크 하나에 큐로 맡김 |
| 요청하고 결과를 받아야 다음으로 감 | mutex. 자원 태스크로 바꿔도 그 태스크가 끝내기를 기다려야 함 |
| 읽고 고쳐 쓰기 | mutex와 짧은 보호 구간 |

큐도 값을 복사하는 동안 커널 API를 부르는 인터럽트를 막으므로 큰 데이터를 통째로 넣지 않습니다. 큐로 최신 값을 전달하는 방법은 [1-09](/blog/embedded/rtos/practical-internals/part1-09-queues#mailbox)에 있습니다.

## 내 코드에 적용하기

### 어떤 대기인지 가른다

H가 늦은 한 번을 골라, H가 기다린 시간을 **그동안 돈 태스크별로 나눕니다**. 누가 돌았는지는 [Recipe 6-10의 기록기](/blog/embedded/modern-recipes/part6-10-priority-inversion#누가-잠금을-쥐고-있었나)로 볼 수 있습니다. 한 번의 대기에 여러 줄이 함께 해당할 수 있으므로 표를 끝까지 보고, 가장 큰 몫부터 고칩니다.

| 질문 | 그 몫의 상한을 정하는 것 | 바꿀 것 |
| --- | --- | --- |
| 1. 잠금을 기다린 적이 없나 | 인터럽트 금지 구간, 더 높은 태스크, H 자신의 일 | 그 구간과 일의 길이. 잠금은 그대로이고 아래 질문은 건너뜀 |
| 2. 소유자도 아니고 H보다 낮은 태스크가 돌았나 | **그 태스크: 상한 없는 역전** | 상속이 있는 mutex. 이미 그렇다면 이어진 잠금을 의심 |
| 3. H보다 높은 태스크가 돌았나 | 그 태스크의 일 | 우선순위와 일의 양 |
| 4. 소유자가 잠금을 쥔 채 잤나 | 소유자가 기다리는 장치나 태스크 | 기다림을 잠금 밖으로 |
| 5. 소유자가 돈 시간은 얼마인가 | 보호 구간 | 구간을 줄이거나 잠금을 없앰 |

첫 실험의 58 tick은 M이 50, 소유자 L이 8을 썼습니다. 2번이 가장 큰 몫이므로 보호 구간을 줄이기 전에 잠금의 종류부터 바꿉니다.

이미 mutex인데도 2번이 나오는 경우가 하나 더 있습니다. 대기 시간을 0으로 주고 되풀이해 시도하면 상속이 일어나지 않습니다([Recipe 6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion#대기-시간-0과-timeout)).

### 기다려도 되는 시간을 먼저 정한다

상한을 구해 데드라인과 맞춰 보는 것보다, 데드라인에서 거꾸로 **쓸 수 있는 대기**를 구하면 설계할 값이 바로 나옵니다.

$$W_{\max} = D - C_H - I$$

$D$는 데드라인, $C_H$는 H 자신의 일, $I$는 H보다 높은 태스크와 인터럽트가 그동안 쓰는 시간에 가장 긴 인터럽트 금지 구간을 더한 값입니다. H의 데드라인이 30 tick이고 $C_H = 5$, $I = 3$이라고 하면 22 tick까지 기다릴 수 있습니다. 이 식은 H가 일하는 도중 다시 자지 않을 때의 것입니다. H보다 높은 태스크가 낮은 태스크와 잠금을 나눠 쓴다면, H가 그 잠금을 쓰지 않아도 그 보호 구간까지 대기에 넣습니다. 앞에서 M이 L의 보호 구간만큼 밀린 것과 같은 이유입니다.

앞에서 구한 상한을 여기에 대 봅니다.

| 설계 | 대기의 상한 | 22 tick 안인가 |
| --- | ---: | --- |
| binary semaphore, M의 일 50 | 60 | 아니요 |
| mutex | 10 | 예 |
| mutex, 잠금 안에서 15 tick 잠 | 25 | 아니요 |
| mutex 두 개, 소유자가 다름 | 20 | 예. 남는 것은 2 tick |
| 길이 1 큐 | 0 | 예 |

첫 줄은 M의 일을 줄여도 고쳤다고 하기 어렵습니다. M의 일이 12 tick 이하여야 하는데, 다음 달에 새 태스크가 들어오면 다시 깨집니다. 둘째 줄부터는 잠금을 쓰는 코드만 지키면 됩니다. $I$에서 높은 태스크가 여러 번 깨어나는 것까지 정확히 넣으려면 이 대기를 응답 시간 분석의 $B_i$ 항에 넣습니다([1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis#blocking을-넣으면-결론이-달라집니다)).

식의 입력은 보드에서 잽니다. 보호 구간은 들어갈 때와 나올 때의 시각 차가 아니라 **밀려난 시간을 뺀 CPU 시간**에, 잠금 안에서 자는 시간을 더한 값이어야 합니다. 시각 차로 재면 M이 끼어든 시간까지 보호 구간으로 셉니다. 잰 최댓값에는 겪은 경로만 들어 있으므로, 코드에서 가장 긴 경로를 골라 그 경로를 지나게 하고 잽니다.

## 전체 코드로 재현하기

`rdimon.specs`가 들어 있는 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)의 `bin`을 `PATH` 앞에 두고, `qemu-system-arm`을 설치합니다. 아래 일곱 파일을 한 폴더에 두고 실행합니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
bash run.sh inversion.c
bash run.sh pathfinder.c -DLOAD=50
bash run.sh pathfinder.c -DLOAD=80
bash run.sh pathfinder.c
bash run.sh pathfinder.c -DINHERIT=1
bash run.sh pathfinder.c -DLOAD=80 -DSPREAD=60
bash run.sh pathfinder.c -DLOAD=50 -DSPREAD=60
```

`inversion.c`는 앞의 두 장면에 이어 다음 표를 찍습니다. `calc`는 식으로 구한 값, `ran`은 실행한 값입니다.

```text
hold  M                     semaphore       mutex
                          calc  ran   calc  ran
  10  1 x  10              20   20     10   10
  10  1 x  50              60   60     10   10
  10  1 x 100             110  110     10   10
  10  2 x  50             110  110     10   10
  10  3 x  50             160  160     10   10
  10  1 x   8 every 10     50   50     10   10
  10  1 x   9 every 10    100  100     10   10
   5  1 x  50              55   55      5    5
  20  1 x  50              70   70     20   20

mutex, section 10, M 50
  L sleeps 15 inside      25
  L blocks a lock owner   58
  H needs two locks       18
  same with a ceiling     8
  M is above H            60
  no lock, a mailbox      0 (H read value 1)
  no lock, L masks irqs   8
```

`pathfinder.c`의 여섯 실행은 차례로 이렇게 끝납니다. 재부팅한 실행은 첫 줄만 옮겼고, 셋째의 전체 출력은 [본문](#작은-모델로-다시-만들기)에 있습니다.

```text
2000 cycles without a reset, bc_dist waited 0 ticks at most
2000 cycles without a reset, bc_dist waited 50 ticks at most
cycle 369, tick 110: bc_dist is not done -> reset
2000 cycles without a reset, bc_dist waited 1 ticks at most
cycle 746, tick 110: bc_dist is not done -> reset
2000 cycles without a reset, bc_dist waited 10 ticks at most
```

값을 바꿔 보려면 `inversion.c`의 `row(보호 구간, M의 일, M의 수, 주기)`에 자기 시스템의 숫자를 넣습니다. 주기 0은 한 번만 도는 M이고, M은 6개까지 넣을 수 있습니다. M들이 CPU를 다 쓰는 조합을 넣으면 `calc`가 1000을 넘고, L이 돌지 못해 그 줄에서 멈춥니다. 그때는 Ctrl+C로 끝냅니다.

<details>
<summary>실험 코드: inversion.c, pathfinder.c</summary>

```c title="inversion.c"
/* inversion.c: how long does H wait, and what does that time depend on? */
#include "lab.h"

enum lock { SEM, MUTEX, CEILING };        /* how the resources are protected */
enum shape { PLAIN, NESTED, TWO, MAILBOX };
enum { L = 1, N, H, M };                  /* task numbers; M, M+1, ... */

typedef struct {
    enum lock lock;
    unsigned hold;                        /* L keeps the resource this long */
    unsigned m_len, m_count, m_period;    /* M's work; period 0 = run once */
    enum shape shape;
    unsigned nap;                         /* L sleeps this long inside */
    unsigned m_prio;                      /* 0 = the usual 3 */
    int h_at, m_at;                       /* 0 = worst moment for H */
    unsigned h_work;                      /* H's own work afterwards */
} scene_t;

static scene_t s;
static SemaphoreHandle_t a, b;            /* the resources */
static QueueHandle_t box;                 /* MAILBOX: holds the newest value */
static TaskHandle_t control, h_task;
static TickType_t t0;
static struct { int l_give, l_prio, h_ask, h_got, h_done, m_start, m_done, seen; } t;

static int now(void) { return (int)(xTaskGetTickCount() - t0); }
static void at(int tick)                  /* sleep until this tick of the scene */
{
    if (tick > now()) vTaskDelay((TickType_t)(tick - now()));
}
static void done(void) { xTaskNotifyGive(control); vTaskSuspend(NULL); }

static void take(SemaphoreHandle_t r)
{
    if (s.lock == CEILING) vTaskPrioritySet(NULL, 4);    /* before waiting */
    while (xSemaphoreTake(r, portMAX_DELAY) != pdPASS) {}
}
static void give(SemaphoreHandle_t r, UBaseType_t base)
{
    xSemaphoreGive(r);
    if (s.lock == CEILING) vTaskPrioritySet(NULL, base);  /* not for nested locks */
}

static void low(void *arg)                /* priority 1: owns the resource first */
{
    SemaphoreHandle_t r = s.shape == NESTED ? b : a;
    (void)arg;
    at(0);
    if (s.shape != MAILBOX) take(r);
    if (s.h_at == 0) xTaskNotifyGive(h_task);            /* H wakes right now */
    burn(s.hold - 1);
    if (s.nap) vTaskDelay(s.nap);
    burn(1);
    t.l_give = now();
    t.l_prio = (int)uxTaskPriorityGet(NULL);
    if (s.shape == MAILBOX) xQueueOverwrite(box, &(int){ 2 });
    else give(r, 1);
    done();
}
static void next(void *arg)               /* priority 2: only NESTED and TWO */
{
    (void)arg;
    at(1);
    if (s.shape == NESTED) { take(a); take(b); give(b, 2); give(a, 2); }
    else                   { take(b); burn(s.hold); give(b, 2); }
    done();
}
static void high(void *arg)               /* priority 4 */
{
    (void)arg;
    if (s.h_at == 0) (void)ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    else at(s.h_at);
    t.h_ask = now();
    if (s.shape == MAILBOX) (void)xQueuePeek(box, &t.seen, 0);
    else {
        take(a); give(a, 4);
        if (s.shape == TWO) { take(b); give(b, 4); }
    }
    t.h_got = now();
    burn(s.h_work);
    t.h_done = now();
    done();
}
static void middle(void *arg)             /* priority 3: never uses the resource */
{
    (void)arg;
    at(s.m_at);
    for (TickType_t from = xTaskGetTickCount(); ; ) {
        if (!t.m_start) t.m_start = now();
        burn(s.m_len);
        t.m_done = now();
        if (!s.m_period) done();
        (void)xTaskDelayUntil(&from, s.m_period);
    }
}

static unsigned play(scene_t scene)       /* ticks from H's wake-up to its lock */
{
    TaskHandle_t h[8];
    unsigned n = 0, two = scene.shape == NESTED || scene.shape == TWO;
    configASSERT(scene.m_count <= 6);     /* h[] also holds H and L */
    s = scene;
    if (!s.m_at) s.m_at = 1;
    t.m_start = 0;
    if (s.lock == SEM) {
        a = xSemaphoreCreateBinary(); xSemaphoreGive(a);
        b = xSemaphoreCreateBinary(); xSemaphoreGive(b);
    } else {
        a = xSemaphoreCreateMutex();
        b = xSemaphoreCreateMutex();
    }
    xQueueOverwrite(box, &(int){ 1 });
    vTaskDelay(1);                        /* start right after a tick */
    t0 = xTaskGetTickCount() + 1;
    h[n++] = h_task = start(high, H, 4, NULL);
    h[n++] = start(low, L, 1, NULL);
    if (two) h[n++] = start(next, N, 2, NULL);
    for (unsigned i = 0; i < s.m_count; i++)
        h[n++] = start(middle, M + i, s.m_prio ? s.m_prio : 3, NULL);
    for (unsigned i = s.m_period ? s.m_count : 0; i < n; i++)
        (void)ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
    while (n) vTaskDelete(h[--n]);
    vSemaphoreDelete(a); vSemaphoreDelete(b);
    return (unsigned)(t.h_got - s.h_at);
}

static void story(const char *name, enum lock lock)
{
    unsigned w = play((scene_t){ lock, .hold = 10, .m_len = 50, .m_count = 1,
                                 .h_at = 2, .m_at = 3, .h_work = 5 });
    printf("%s\n  H asks at %d, L gives at %d with priority %d, H waited %u\n"
           "  H done at %d, M ran from %d to %d\n", name, t.h_ask, t.l_give,
           t.l_prio, w, t.h_done, t.m_start, t.m_done);
}

/* The bound for one lock: the section, plus every task that may run before L. */
static unsigned bound(enum lock lock, unsigned hold, unsigned len, unsigned count,
                      unsigned period)
{
    unsigned w = hold, before;
    if (lock != SEM) return hold;
    do {
        unsigned jobs = period ? (w + period - 1) / period : 1;
        before = w;
        w = hold + count * jobs * len;
    } while (w != before && w < 1000);
    return w;
}
static void row(unsigned hold, unsigned len, unsigned count, unsigned period)
{
    printf("%4u  %u x %3u", hold, count, len);
    if (period) printf(" every %2u", period); else printf("         ");
    for (enum lock k = SEM; k <= MUTEX; k++) {
        printf("   %4u", bound(k, hold, len, count, period));
        fflush(stdout);                   /* show it even if play() never ends */
        printf(" %4u", play((scene_t){ .lock = k, .hold = hold, .m_len = len,
                                       .m_count = count, .m_period = period }));
    }
    printf("\n");
}

static TickType_t due;
void TIMER0_Handler(void)
{
    BaseType_t woken = pdFALSE;
    REG(0x4000000C) = 1;
    vTaskNotifyGiveFromISR(h_task, &woken);
    portYIELD_FROM_ISR(woken);
}
static unsigned late;
static void listener(void *arg)           /* H with no lock at all */
{
    (void)arg;
    (void)ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    late = (CLOCK() - due) / PER_TICK;
    done();
}
static void masker(void *arg)             /* L closes interrupts for 10 ticks */
{
    (void)arg;
    taskENTER_CRITICAL();
    uint32_t from = CLOCK();
    due = from + 2 * PER_TICK;            /* the interrupt that should wake H */
    REG(0x40000004) = 2 * PER_TICK;
    REG(0x40000000) = (1u << 3) | 1u;
    while (CLOCK() - from < 10 * PER_TICK) {}
    REG(0x40000000) = 0;
    taskEXIT_CRITICAL();
    done();
}

static void control_task(void *arg)
{
    (void)arg;
    box = xQueueCreate(1, sizeof(int));
    story("binary semaphore", SEM);
    story("mutex", MUTEX);

    printf("\nhold  M                     semaphore       mutex\n"
           "                          calc  ran   calc  ran\n");
    row(10, 10, 1, 0); row(10, 50, 1, 0); row(10, 100, 1, 0);
    row(10, 50, 2, 0); row(10, 50, 3, 0);
    row(10, 8, 1, 10); row(10, 9, 1, 10);
    row(5, 50, 1, 0);  row(20, 50, 1, 0);

    printf("\nmutex, section 10, M 50\n");
    scene_t base = { .lock = MUTEX, .hold = 10, .m_len = 50, .m_count = 1 };
    scene_t x = base; x.nap = 15;
    printf("  L sleeps 15 inside      %u\n", play(x));
    x = base; x.shape = NESTED; x.h_at = 2; x.m_at = 3;
    printf("  L blocks a lock owner   %u\n", play(x));
    x = base; x.shape = TWO; x.h_at = 2; x.m_at = 3;
    printf("  H needs two locks       %u\n", play(x));
    x.lock = CEILING;
    printf("  same with a ceiling     %u\n", play(x));
    x = base; x.m_prio = 5;
    printf("  M is above H            %u\n", play(x));

    x = base; x.shape = MAILBOX; x.h_at = 2; x.m_at = 3;
    unsigned w = play(x);
    printf("  no lock, a mailbox      %u (H read value %d)\n", w, t.seen);

    REG(0xE000E408) = 6u << 5;            /* timer 0: a priority that may notify */
    REG(0xE000E100) = 1u << 8;
    h_task = start(listener, H, 4, NULL);
    start(masker, L, 1, NULL);
    (void)ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
    printf("  no lock, L masks irqs   %u\n", late);
    finish(0);
}
int main(void)
{
    control = start(control_task, 0, 7, NULL);
    vTaskStartScheduler();
    return 0;
}
```

```c title="pathfinder.c"
/* pathfinder.c: the Mars Pathfinder reset, reduced to five tasks. The task
   names and their order follow Glenn Reeves; every length here is made up. */
#include "lab.h"

#ifndef INHERIT
#define INHERIT 0                         /* 1 = the patch sent to Mars */
#endif
#ifndef LOAD
#define LOAD 100                          /* percent of the medium tasks' work */
#endif
#ifndef SPREAD
#define SPREAD 50                         /* ASI/MET works 10 .. 9+SPREAD ticks */
#endif
enum { ASI_MET = 1, MEDIUM_B, MEDIUM_A, BC_DIST, BC_SCHED };    /* = priority */
static const char *const name[] = { "", "ASI/MET", "medium B", "medium A" };
#define CYCLE   125                       /* 8 Hz, one tick is 1 ms */
#define T2      30                        /* bus traffic done, bc_dist wakes */
#define T4      110                       /* bc_sched wakes and checks bc_dist */
#define CYCLES  2000

static SemaphoreHandle_t list_lock;       /* inside select(): the wait list */
static QueueHandle_t pipe;
static volatile unsigned dist_cycle;      /* cycles bc_dist has finished */
static unsigned at_wait[TASKS];           /* used[] when bc_dist began to wait */
static volatile unsigned owner, taken, waits, longest;

/* RAM that survives a reset, as the collected data did on the spacecraft */
static struct { uint32_t magic, resets, samples; } kept
    __attribute__((section(".noinit")));

static void lock(void)
{
    while (xSemaphoreTake(list_lock, portMAX_DELAY) != pdPASS) {}
    owner = uxTaskGetTaskNumber(xTaskGetCurrentTaskHandle());
    taken = xTaskGetTickCount();
}
static void unlock(void) { xSemaphoreGive(list_lock); }

static void bc_sched(void *arg)           /* sets up the next bus cycle */
{
    TickType_t next = 0;
    (void)arg;
    (void)xTaskDelayUntil(&next, T4);
    for (unsigned cycle = 1; cycle <= CYCLES; cycle++) {
        if (dist_cycle != cycle) {        /* hard deadline: declare the error */
            unsigned t1 = (cycle - 1) * CYCLE;
            printf("cycle %u, tick %d: bc_dist is not done -> reset\n", cycle, T4);
            printf("  tick %d: %s took the list\n", (int)(taken - t1), name[owner]);
            printf("  tick %d: bc_dist began to wait, then\n", (int)(waits - t1));
            for (unsigned i = ASI_MET; i <= MEDIUM_A; i++)
                printf("    %-8s ran %2u ticks\n", name[i], used[i] - at_wait[i]);
            fflush(stdout);
            kept.resets++;
            REG(0xE000ED0C) = 0x05FA0004; /* AIRCR.SYSRESETREQ */
            for (;;) {}
        }
        burn(5);
        (void)xTaskDelayUntil(&next, CYCLE);
    }
    printf("%u cycles without a reset, bc_dist waited %u ticks at most\n",
           CYCLES, longest);
    finish(0);
}
static void bc_dist(void *arg)            /* hands the new bus data to its users */
{
    TickType_t next = 0;
    (void)arg;
    (void)xTaskDelayUntil(&next, T2);
    for (unsigned cycle = 1; ; cycle++) {
        burn(10);
        for (unsigned i = 0; i < TASKS; i++) at_wait[i] = used[i];
        waits = xTaskGetTickCount();
        lock();                           /* pipeWrite() looks for sleepers */
        unlock();
        unsigned waited = xTaskGetTickCount() - waits;
        if (waited > longest) longest = waited;
        (void)xQueueSend(pipe, &cycle, 0);
        dist_cycle = cycle;
        (void)xTaskDelayUntil(&next, CYCLE);
    }
}
static void medium(void *arg)             /* knows nothing about the list */
{
    const unsigned *m = arg;              /* { period, ticks of work } */
    TickType_t next = 0;
    for (;;) {
        burn(m[1] * LOAD / 100);
        (void)xTaskDelayUntil(&next, m[0]);
    }
}
static void asi_met(void *arg)            /* meteorology: lowest priority */
{
    uint32_t x = 2463534242u;             /* xorshift: a different length each time */
    unsigned message;
    (void)arg;
    for (;;) {
        lock();                           /* select() joins the wait list */
        burn(2);
        unlock();
        (void)xQueueReceive(pipe, &message, portMAX_DELAY);
        kept.samples++;
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        burn(10 + x % SPREAD);            /* work on the measurement */
    }
}
int main(void)
{
    static const unsigned a[] = { 200, 45 }, b[] = { 230, 55 };
    if (kept.magic == 0x5041u && kept.resets) {
        printf("booted again, %u samples still in RAM\n", (unsigned)kept.samples);
        finish(0);
    }
    kept.magic = 0x5041u;
    kept.resets = kept.samples = 0;
    pipe = xQueueCreate(4, sizeof(unsigned));
    if (INHERIT) list_lock = xSemaphoreCreateMutex();
    else { list_lock = xSemaphoreCreateBinary(); xSemaphoreGive(list_lock); }
    start(asi_met, ASI_MET, ASI_MET, NULL);
    start(medium, MEDIUM_B, MEDIUM_B, (void *)b);
    start(medium, MEDIUM_A, MEDIUM_A, (void *)a);
    start(bc_dist, BC_DIST, BC_DIST, NULL);
    start(bc_sched, BC_SCHED, BC_SCHED, NULL);
    vTaskStartScheduler();
    return 1;
}
```

</details>

<details>
<summary>공통 코드와 빌드 파일: lab.h, lab.c, FreeRTOSConfig.h, link.ld, run.sh</summary>

```c title="lab.h"
/* lab.h: helpers shared by inversion.c and pathfinder.c */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"

#define REG(a)     (*(volatile uint32_t *)(a))
#define CLOCK()    (0xFFFFFFFFu - REG(0x40001004))    /* timer 1, 25 MHz, counts down */
#define PER_TICK   (configCPU_CLOCK_HZ / configTICK_RATE_HZ)
#define TASKS      16

extern volatile unsigned used[TASKS];     /* CPU ticks each task has consumed */
void burn(unsigned ticks);                /* use the CPU for this many ticks */
TaskHandle_t start(TaskFunction_t f, unsigned number, UBaseType_t prio, void *arg);
_Noreturn void finish(int code);          /* print what is left and leave QEMU */
```

```c title="lab.c"
/* lab.c: startup code and CPU accounting for QEMU mps2-an385 */
#include "lab.h"

volatile unsigned used[TASKS];

/* Charge the tick that just ended to the task that was running in it. */
void vApplicationTickHook(void)
{
    used[uxTaskGetTaskNumber(xTaskGetCurrentTaskHandle()) % TASKS]++;
}
void burn(unsigned ticks)
{
    unsigned me = uxTaskGetTaskNumber(xTaskGetCurrentTaskHandle());
    unsigned end = used[me] + ticks;
    while (used[me] != end) {}            /* does not advance while preempted */
}
TaskHandle_t start(TaskFunction_t f, unsigned number, UBaseType_t prio, void *arg)
{
    TaskHandle_t h;
    vTaskSuspendAll();                    /* number it before it can run */
    BaseType_t ok = xTaskCreate(f, "lab", 384, arg, prio, &h);
    if (ok == pdPASS) vTaskSetTaskNumber(h, number);
    (void)xTaskResumeAll();
    configASSERT(ok == pdPASS);
    return h;
}

extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
extern int main(void);
extern void initialise_monitor_handles(void);
void SVC_Handler(void), PendSV_Handler(void), SysTick_Handler(void);

_Noreturn void finish(int code)
{
    uint32_t block[2] = { 0x20026u, (uint32_t)code };
    fflush(stdout);
    register uint32_t r0 __asm("r0") = 0x20;    /* SYS_EXIT_EXTENDED */
    register void *r1 __asm("r1") = block;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    for (;;) {}
}
void lab_assert(const char *file, int line)
{
    printf("ASSERT %s:%d\n", file, line);
    finish(1);
}
static void fault(void) { lab_assert("unexpected exception", 0); }
void TIMER0_Handler(void) __attribute__((weak, alias("fault")));

void Reset_Handler(void)
{
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;    /* .noinit is not touched */
    REG(0x40001008) = REG(0x40001004) = 0xFFFFFFFFu;
    REG(0x40001000) = 1;                  /* timer 1 runs freely */
    initialise_monitor_handles();         /* printf over semihosting */
    main();
    finish(1);
}
__attribute__((section(".vectors"), used))
const void *const vectors[48] = {
    &_estack, Reset_Handler, fault, fault, fault, fault, fault,
    [11] = SVC_Handler, [14] = PendSV_Handler, [15] = SysTick_Handler,
    [16 + 8] = TIMER0_Handler,
};
```

```c title="FreeRTOSConfig.h"
#define configCPU_CLOCK_HZ                   25000000UL
#define configTICK_RATE_HZ                   1000
#define configTICK_TYPE_WIDTH_IN_BITS        TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                 8
#define configMINIMAL_STACK_SIZE             256
#define configTOTAL_HEAP_SIZE                (32 * 1024)
#define configUSE_PREEMPTION                 1
#define configUSE_IDLE_HOOK                  0
#define configUSE_TICK_HOOK                  1
#define configUSE_TRACE_FACILITY             1    /* task numbers for used[] */
#define configUSE_MUTEXES                    1
#define configKERNEL_INTERRUPT_PRIORITY      (7u << 5)
#define configMAX_SYSCALL_INTERRUPT_PRIORITY (5u << 5)
#define INCLUDE_vTaskDelay                   1
#define INCLUDE_xTaskDelayUntil              1
#define INCLUDE_vTaskDelete                  1
#define INCLUDE_vTaskSuspend                 1
#define INCLUDE_vTaskPrioritySet             1
#define INCLUDE_uxTaskPriorityGet            1
#define INCLUDE_xSemaphoreGetMutexHolder     1
#define INCLUDE_xTaskGetCurrentTaskHandle    1
extern void lab_assert(const char *file, int line);
#define configASSERT(x)  do { if (!(x)) lab_assert(__FILE__, __LINE__); } while (0)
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
}
```

```bash title="run.sh"
# usage: bash run.sh file.c [-Dflags]    build one program and run it in QEMU
set -e
K=FreeRTOS-Kernel
P=$K/portable/GCC/ARM_CM3
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -Wall -Wextra \
  -nostartfiles -T link.ld --specs=nano.specs --specs=rdimon.specs \
  -DvPortSVCHandler=SVC_Handler -DxPortPendSVHandler=PendSV_Handler \
  -DxPortSysTickHandler=SysTick_Handler -I. -I$K/include -I$P "$@" lab.c \
  $K/tasks.c $K/queue.c $K/list.c \
  $K/portable/MemMang/heap_4.c $P/port.c -o lab.elf
qemu-system-arm -M mps2-an385 -icount shift=5 -display none -monitor none \
  -serial none -semihosting-config enable=on,target=native \
  -kernel lab.elf || echo "exit code $?"
```

</details>

## 정리

- H가 58 tick을 기다린 것은 잠금이 길어서가 아닙니다. 상속이 없는 잠금에서는 M이 L을 밀어낼 수 있어, 대기의 상한이 M의 일과 수를 따라갑니다.
- 상속이 있는 mutex는 상한을 보호 구간으로 바꿉니다. 소유자가 잠금 안에서 자거나 다른 잠금을 기다리면 그 약속이 깨집니다.
- Pathfinder는 라이브러리 안의 mutex에 상속이 꺼져 있다는 것을 몰랐습니다. 내 코드의 잠금뿐 아니라 부르는 함수 안의 잠금도 같은 질문을 받아야 합니다.
- 시험에서 재부팅이 없었다는 결과로는 모자랍니다. `LOAD=80`처럼 상한이 허용 대기를 넘으면, 잠금과 상관없는 일이 조금만 바뀌어도 재부팅할 수 있습니다.

결론은 순서로 남깁니다. **먼저 허용 대기를 구하고, 잠금을 없앨 수 있으면 없애고, 남는 잠금은 상속이 켜진 mutex로 만들어 보호 구간을 그 안에 맞춥니다.**

다음 [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)에서는 FreeRTOS가 L의 우선순위를 올리고 되돌리는 코드를 따라갑니다. 이어진 잠금에서 L이 올라가지 않은 이유도 거기서 확인합니다.

## 근거 자료

- Glenn E. Reeves: ["What really happened on Mars? — Authoritative Account"](https://www.cs.unc.edu/~anderson/teach/comp790/papers/mars_pathfinder_long_version.html), 1997년 12월 15일 메일(태스크 순서, 125 ms 주기, 함수 호출 순서, 수정 절차). ["Priority Inversion: How We Found It, How We Fixed It"](https://jacobfilipp.com/DrDobbs/articles/DDJ/1999/9911/9911a/9911as1.htm), Dr. Dobb's Journal, 1999년 11월(기록 기능, 18시간, 전역 변수)
- Mike Jones, ["What really happened on Mars Rover Pathfinder"](https://www.cs.cornell.edu/courses/cs614/1999sp/papers/pathfinder.html), 1997년 12월 7일(David Wilner 강연의 요약)
- [VxWorks Reference Manual, `semMLib`](https://www.ecb.torontomu.ca/~courses/ee8205/Data-Sheets/Tornado-VxWorks/vxworks/ref/semMLib.html)(`SEM_INVERSION_SAFE`의 뜻)
- L. Sha, R. Rajkumar, J. P. Lehoczky, ["Priority Inheritance Protocols: An Approach to Real-Time Synchronization"](https://www.math.unipd.it/~tullio/RTS/2009/SRL-1990.pdf), IEEE Transactions on Computers 39(9), 1990(II절 Example 1: 상한 없는 역전, Lemma 4: 잠금을 쓰지 않는 태스크가 밀리는 조건, Theorem 3·6: 상속의 상한, Theorem 12: PCP의 상한)
- FreeRTOS-Kernel V11.2.0: [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1785-L1800)(상속을 부르는 조건), [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6639)(소유자 하나만 올리는 `xTaskPriorityInherit()`)

## 관련 항목

- [1-08: Mutex 개념](/blog/embedded/rtos/practical-internals/part1-08-mutex) — 소유자 기록과 FreeRTOS mutex의 기본 사용법
- [3-03: Mutex 내부 구현](/blog/embedded/rtos/practical-internals/part3-03-mutex-impl) — 올라간 우선순위가 언제 내려오는지, mutex를 하나와 둘 쥐었을 때의 비교
- [3-05: Priority Inheritance 구현](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) — 우선순위를 올리고 되돌리는 코드, 여러 잠금에서의 한계
- [3-06: Priority Ceiling Protocol](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling) — 잠금 두 개를 하나의 대기로 줄이는 규약
- [Recipe 6-10: Priority Inversion](/blog/embedded/modern-recipes/part6-10-priority-inversion) — 현장에서 난 역전을 기록으로 진단하고 고치는 절차
- [Performance Engineering 4-05: Mutex](/blog/embedded/performance-engineering/part4-05-mutex) — Linux에서 상속을 켜고 끈 mutex의 대기 비교
