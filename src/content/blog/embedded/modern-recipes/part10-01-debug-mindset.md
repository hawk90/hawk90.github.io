---
title: "임베디드 디버깅 마인드셋 — 가설·격리·재현·이분탐색"
slug: "embedded/modern-recipes/part10-01-debug-mindset"
date: 2026-04-19T09:00:00
description: "가끔만 나는 버그 하나를 끝까지 쫓습니다. 실패율을 재고 일부러 끌어올린 뒤, 가설마다 틀릴 수 있는 예측을 세우고, git bisect로 바뀐 곳을 찾고, 몇 번 통과해야 고쳤다고 말할 수 있는지 계산합니다."
series: "Modern Embedded Recipes"
seriesOrder: 111
tags: [recipes, debugging, methodology]
topics: ["embedded"]
---

## 한 줄 요약

> **고치기 전에 버그를 더 자주 나게 만듭니다.** 실패율을 알아야 몇 번 시험할지 정할 수 있고, 가설이 틀렸는지도 가릴 수 있습니다. 실패율을 모르면 "스무 번 돌려 봤는데 괜찮다"는 아무 뜻이 없습니다.

## 어떤 상황에서 쓰나

보드가 UART로 로그 6,400바이트를 내보냅니다. 보통은 멀쩡한데 가끔 끝에 엉뚱한 글자가 붙습니다. 세어 보니 6,416바이트가 나갔습니다. 어제는 없던 일입니다.

옆자리에서 송신 큐가 작아서 그런 것 같다며 256바이트를 512바이트로 늘렸습니다. 스무 번 돌려 보니 한 번도 안 납니다. 고친 걸까요? 이 글의 끝에서 보겠지만 **아닙니다.** 이 버그는 고치지 않아도 스무 번쯤은 예사로 통과합니다.

막막한 버그 앞에서 던질 질문은 "어디를 고칠까"가 아니라 **"다음에 무엇을 재면 후보가 줄어드나"**입니다. 이 글은 위의 버그 하나를 네 단계로 쫓습니다.

1. 본 것과 믿는 것을 나눠 적습니다.
2. 실패율을 재고, 일부러 끌어올립니다.
3. 가설마다 예측을 세워 지우고, `git bisect`로 바뀐 곳을 찾습니다.
4. 고친 것이 맞는지 횟수를 정해 확인합니다.

보드 대신 PC에서 같은 구조를 흉내 냈습니다. 타이머 시그널이 `main()`의 어느 명령에서든 끼어들어 송신 인터럽트 노릇을 합니다. Apple M2 Pro, macOS 27.2.1, git 2.54.0에서 실행했고 파일은 [글 끝](#실험에-쓴-파일)에 있습니다. 실패율은 컴퓨터와 그때의 부하에 따라 달라집니다.

## 1단계: 본 것과 믿는 것을 나눕니다

| 구분 | 이 버그에서 |
|---|---|
| 본 것 | 6,400바이트를 넣었는데 가끔 6,416바이트가 나감 |
| 믿는 것 | 큐에 넣은 만큼만 나간다. 인터럽트는 큐가 비면 멈춘다 |
| 어긋난 곳 | 넣지 않은 16바이트가 나갔으므로, 인터럽트가 빈 큐를 비지 않았다고 봤다 |

세 번째 줄까지 적으면 찾을 것이 "UART가 이상하다"에서 "큐가 비었다는 판단이 왜 틀렸나"로 좁아집니다.

믿는 것은 재 보기 전까지 사실이 아닙니다. 코드가 아니라 믿음이 틀린 경우도 있습니다. LED가 안 켜져서 GPIOC의 클록과 출력 레지스터를 디버거로 읽었더니 모두 정상입니다. 회로도를 보니 LED는 GPIOA에 달려 있습니다. 코드는 적힌 대로 돌았고, 틀린 것은 "LED는 GPIOC에 있다"는 믿음이었습니다. 같은 코드를 세 번째 읽고 있다면, 코드 대신 이 믿는 것 칸을 하나씩 잽니다.

말로 설명해 보는 것도 이 칸을 채우는 방법입니다. 동료나 책상 위의 고무 오리에게 "인터럽트를 켰고, 우선순위를 줬고, 핀의 마스크를 풀었고…" 하고 차례로 말하다 보면, 확인하지 않은 줄에서 말이 막힙니다.

## 2단계: 실패율부터 잽니다

같은 프로그램을 1,000번씩 돌렸습니다. 인터럽트 간격은 50 µs입니다.

| 잰 때 | 실패 |
|---|---:|
| 이 프로그램만 돌림 | 32 / 1,000 |
| 몇 분 뒤, 다른 프로그램과 번갈아 돌림 | 2 / 1,000 |

실패율이 3.2%이기도 하고 0.2%이기도 합니다. 코드는 같고 그때 컴퓨터가 하던 다른 일만 달랐습니다. 이래서는 무엇을 바꾼 뒤에 실패가 줄어도 내가 고친 것인지 알 수 없습니다.

### 몇 번 돌려야 하나

한 번에 실패할 확률이 p이고 매번 독립이라면, n번 모두 통과할 확률은 `(1 − p)^n`입니다. 이것이 5%보다 작아지는 n이 "버그가 있다면 95%는 한 번이라도 봤을 횟수"입니다.

| 실패율 p | 95%로 한 번 이상 보려면 | 버그가 있어도 20번 모두 통과할 확률 |
|---:|---:|---:|
| 0.3% | 998번 | 94% |
| 3% | 99번 | 54% |
| 30% | 9번 | 0.08% |

앞의 "스무 번 통과"는 p가 3%여도 절반 넘게 일어나는 일입니다. 거꾸로 n번을 모두 통과했다면, 95% 신뢰도로 p는 대략 `3 ÷ n`보다 작다고 말할 수 있습니다. 1,000번이면 0.3%입니다. 이 계산은 p가 일정하고 앞의 실행이 뒤에 영향을 주지 않을 때만 맞습니다. 실패가 몰려서 나는 버그라면 이보다 더 많이 돌려야 합니다. 3단계에서 실제로 그런 일이 생깁니다.

### 더 자주 나게 만듭니다

998번을 돌리는 것보다 p를 30%로 올리는 편이 낫습니다. 증상이 시간과 관계있어 보이면 그 시간을 건드립니다. 인터럽트 간격을 50 µs에서 10 µs로 줄였습니다.

| 인터럽트 간격 | 실패 |
|---:|---:|
| 50 µs | 32 / 1,000 |
| 10 µs | **514 / 1,000** |

계산대로라면 이제 다섯 번만 돌려도 95%는 실패를 봅니다. 무엇을 바꿨을 때 잘 나는지는 그 자체로 단서입니다. 인터럽트를 자주 부를수록 잘 난다면 인터럽트와 `main()`이 함께 쓰는 데이터부터 의심합니다.

| 바꿔 볼 것 | 잘 나게 되면 의심할 곳 |
|---|---|
| 인터럽트 빈도, 통신 속도 | 인터럽트와 `main()`이 함께 쓰는 데이터 |
| 버퍼를 작게, 메시지를 길게 | 넘침 처리와 끝 위치 계산 |
| 온도, 전원 전압 | 신호 타이밍, 전원, 크리스털 |
| 전원을 켜고 끄는 횟수 | 초기화 순서, 초기화하지 않은 변수 |

> ⚠️ 조건을 세게 하면 **다른 버그**가 드러날 수도 있습니다. 문제가 없던 옛 버전도 같은 조건에서 돌려 봅니다. 여기서는 옛 버전이 10 µs에서 1,000번에 한 번도 실패하지 않았습니다. 증상의 모양도 같은지 봅니다.

## 3단계: 가설을 예측으로 바꿔 지웁니다

"큐가 뭔가 이상하다"는 틀릴 수가 없어서 가설이 아닙니다. 가설은 **맞다면 보여야 할 것**을 함께 적어야 합니다. 그래야 안 보일 때 지울 수 있습니다.

| 가설 | 맞다면 | 실제로 본 것 | 판정 |
|---|---|---|---|
| 큐가 작아 넘친다 | 넣은 것보다 **덜** 나감 | 늘 더 나감 | 지움 |
| PC의 터미널이 잘못 셌다 | 펌웨어가 센 수는 6,400 | 펌웨어가 센 수도 6,416 | 지움 |
| 큐에 남은 수가 실제보다 커진다 | 더 나간 만큼 큐에 남은 수도 큼 | 아직 모름 | 남음 |

첫 줄은 보드를 켜지 않고도 지웠습니다. 큐를 512바이트로 늘린 수정은 이 줄에서 이미 근거를 잃었습니다.

늘어난 양도 봅니다. 10 µs로 실패한 514번 가운데 497번은 6,416, 6,432, 6,448처럼 **16의 배수**만큼 많았습니다. 송신 인터럽트는 한 번에 최대 16바이트를 꺼냅니다. 그러니 인터럽트 한 번이 통째로 안 세어진 것처럼 보입니다.

### 바뀐 곳은 git이 찾아 줍니다

어제는 됐다면 그 사이에 바뀐 것이 있습니다. 먼저 `git log --since="2 days ago" --oneline`으로 목록을 훑습니다. 눈에 띄지 않으면 `git bisect`로 반씩 나눕니다. 정상인 커밋과 고장 난 커밋을 알려 주면 git이 가운데 커밋을 꺼내 주고, 스크립트의 종료 코드로 어느 쪽 절반에 있는지 정합니다.

| 종료 코드 | [git bisect run](https://git-scm.com/docs/git-bisect#_bisect_run)이 읽는 뜻 |
|---|---|
| 0 | 정상 |
| 1~127 (125 제외) | 고장 |
| 125 | 이 커밋은 시험할 수 없으니 건너뜀 |
| 그 밖의 값 | bisect를 중단 |

```bash title="check.sh"
#!/bin/sh
# check.sh RUNS US: 0 = never failed, 1 = failed at least once, 125 = cannot build
cc -O2 -o ../board board.c txq.c || exit 125
i=0
while [ "$i" -lt "$1" ]; do
    ../board "$2" > /dev/null
    case $? in
        0) ;;
        1) exit 1 ;;             # the defect
        *) exit 128 ;;           # crash or tool problem: stop the bisect
    esac
    i=$((i + 1))
done
```

저장소 안에서 고장 난 지금 커밋과 정상인 태그 `v1.0`을 차례로 알려 주고 스크립트를 넘깁니다. 뒤의 두 숫자는 커밋마다 돌릴 횟수와 인터럽트 간격(µs)입니다.

```bash
git bisect start HEAD v1.0          # bad first, then good
git bisect run ../check.sh 100 10
git bisect reset                    # back to where you were
```

빌드 실패는 125, 충돌은 128로 나눴습니다. 둘을 1로 돌려주면 git이 엉뚱한 커밋을 고장으로 기록합니다. 커밋 40개 가운데 23번이 범인인 저장소에서 bisect 전체를 여러 번 되풀이했습니다.

| 커밋마다 시험한 방법 | 23번을 찾은 횟수 | 나머지 |
|---|---:|---|
| 50 µs로 1번 | **0 / 20** | 40번을 지목한 것이 17번, 나머지는 30·36·39번 |
| 10 µs로 20번 | 75 / 80 | 24·26·31번 |
| 10 µs로 100번 | **30 / 30** | 없음 |

실패율은 그때 컴퓨터가 하던 다른 일에 따라 달라지므로, 다시 돌리면 이 횟수도 달라집니다. 부하가 다를 때 둘째 줄을 되풀이했더니 70 / 80이었습니다.

한 번만 돌리면 고장 난 커밋도 거의 통과합니다. git은 그때마다 "여기까지는 정상"으로 믿고 뒤쪽 절반으로 갑니다. 그 끝이 마지막 커밋입니다. bisect는 매번 확신에 찬 답을 내놓으므로, 답이 나왔다고 맞는 것은 아닙니다. **판정 한 번이 믿을 만해야 bisect도 믿을 만합니다.**

판정 한 번을 95%로 맞춰도 bisect 전체는 95%가 아닙니다. 이 저장소에서 23번을 찾으려면 고장 난 커밋인 30, 25, 24, 23번에서 네 번 모두 실패를 봐야 합니다. 매번 독립이라면 그 확률은 0.95⁴, 81%입니다. 한 번을 99%로 올리면 0.99⁴, 96%가 됩니다. p가 30%라면 커밋마다 13번입니다.

20번도 모자랐던 것은 뜻밖입니다. p를 30%로 낮춰 잡아도 고장 난 커밋이 20번을 모두 통과할 확률은 0.08%여야 합니다. 그런데 80번 가운데 5번이 틀렸습니다. 같은 프로그램을 20번씩 묶어 40묶음을 돌려 보니 한 묶음의 실패가 0번부터 15번까지 흩어졌습니다. 실패가 몰려서 나고, 뜸한 때에는 p가 훨씬 낮다는 뜻입니다. **계산한 횟수는 p가 일정할 때의 최솟값입니다.**

실패가 몰리는지는 bisect 전에 고장 난 프로그램을 20번씩 묶어 돌려 보면 압니다.

```bash
for b in $(seq 40); do
    n=0
    for i in $(seq 20); do ./bad 10 > /dev/null || n=$((n + 1)); done
    echo "$n"
done | sort -n | uniq -c
```

왼쪽이 묶음의 수, 오른쪽이 그 묶음에서 실패한 횟수입니다. 40묶음 전체의 실패율을 p로 두고, 한 번도 실패하지 않은 묶음이 몇 개나 나와야 하는지 `40 × (1 − p)^20`으로 계산합니다.

| 전체 실패율 p | 매번 독립일 때 실패가 0번인 묶음 |
|---:|---:|
| 10% | 약 5개 |
| 20% | 0.5개 |
| 50% | 거의 없음 |

실제로 센 수가 이보다 훨씬 많으면 실패가 몰려서 나는 것입니다. 이때는 계산한 횟수를 몇 배로 늘리고, 0번인 묶음이 나오지 않는 크기를 찾습니다. 비슷하다면 99%로 계산한 횟수를 씁니다. 이때 p는 bisect를 돌릴 때와 같은 부하에서 잰 값이어야 합니다.

bisect가 끝나면 지목한 커밋과 바로 앞 커밋을 번갈아 다시 돌려 확인합니다. 지목한 커밋은 실패하고 앞 커밋은 끝까지 통과해야 합니다.

bisect는 정상에서 고장으로 **한 번만** 바뀐 경우에 씁니다. 중간에 고쳤다가 다시 망가졌다면 그 가운데 한 곳만 알려 줍니다. 보드로 시험할 때는 스크립트가 굽고, 리셋하고, UART로 결과를 받는 일까지 해야 합니다. 굽기에 실패했을 때 1을 돌려주지 않도록 특히 조심합니다. 자동으로 굽는 예는 [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#굽고-확인하기를-스크립트로)에 있습니다.

## 원인: 읽고 쓰는 사이에 끼어들었습니다

23번 커밋의 제목은 "show the peak queue usage"입니다. 큐가 가장 많이 찼던 때를 보려고 개수를 세는 변수 `used`를 새로 뒀습니다.

```c
    uint32_t now = used + 1;               /* main(): one more byte */
    if (now > txq_peak) txq_peak = now;
    used = now;
```

인터럽트는 바이트를 꺼낼 때마다 `used`를 1씩 줄입니다. 첫 줄과 마지막 줄 사이에 인터럽트가 들어오면 이렇게 됩니다.

| 순서 | 하는 일 | `used` | 실제로 남은 수 |
|---:|---|---:|---:|
| 1 | `main()`이 100을 읽어 101을 준비함 | 100 | 101 |
| 2 | 인터럽트가 16바이트를 꺼냄 | 84 | 85 |
| 3 | `main()`이 준비한 101을 씀 | **101** | 85 |

인터럽트가 뺀 16이 사라졌습니다. 큐가 비어도 `used`는 16이므로 인터럽트는 이미 보낸 바이트를 16개 더 내보냅니다. 늘어난 양이 16의 배수였던 것도, 인터럽트가 잦을수록 잘 난 것도 설명됩니다. 큐에 16개보다 적게 있을 때 끼어들면 그 수만큼만 늘어나므로 16의 배수가 아닌 17번도 설명됩니다.

PC에서만 생기는 일은 아닙니다. 같은 파일을 Cortex-M4용으로 컴파일하면(Arm GNU Toolchain 14.2.Rel1, `-Os`) `used`를 읽는 명령과 쓰는 명령이 따로 있습니다. 그 사이 어디서든 인터럽트가 들어올 수 있습니다.

```text
  18:	ldr	r2, [r3, #0]                 @ read used
  1a:	ldr.w	r1, [r3, #264]	@ 0x108      @ read txq_peak
  1e:	adds	r2, #1
  20:	cmp	r1, r2
  22:	it	cc
  24:	strcc.w	r2, [r3, #264]	@ 0x108
  28:	movs	r0, #1
  2a:	str	r2, [r3, #0]                 @ write used
```

이런 버그를 보드에서 관찰하고 막는 방법은 [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag)에서 다룹니다.

## 4단계: 고쳤는지 확인합니다

수정 후보가 셋입니다. 하나는 이미 지운 가설에서 나온 것이고, 둘은 원인을 겨냥합니다.

- **큐를 512바이트로 늘리기**
- **`used`를 고치는 동안 인터럽트를 막기**
- **`used`를 없애고 `head - tail`로 계산하기**

마지막 것은 `head`를 `main()`만, `tail`을 인터럽트만 쓰게 두므로 서로 덮어쓸 값이 없습니다. 네 프로그램을 번갈아 돌려 같은 부하를 겪게 했습니다.

| 프로그램 | 50 µs, 20번 | 50 µs, 1,000번 | 10 µs, 1,000번 |
|---|---:|---:|---:|
| 고치지 않음 | 0 | 2 | **517** |
| 큐 512바이트 | 0 | 13 | **543** |
| 인터럽트를 막고 고침 | 0 | 0 | 0 |
| `head - tail`로 계산 | 0 | 0 | 0 |

첫 열만 보면 넷 다 멀쩡합니다. 고치지 않은 것까지 포함해서입니다. 둘째 열도 믿기 어렵습니다. 고치지 않은 프로그램이 1,000번에 두 번밖에 실패하지 않아, 0번과의 차이가 작습니다. 실패율을 끌어올린 셋째 열에서야 셋이 갈립니다.

수정이 진짜인지는 세 가지로 판단합니다.

1. **원인을 말로 설명할 수 있습니다.** "읽고 쓰는 사이에 끼어들어 감소분이 사라졌다"처럼 증상의 모양까지 설명되어야 합니다.
2. **고치지 않은 것이 지금도 실패합니다.** 같은 날 같은 조건에서 옛 버전을 함께 돌립니다. 옛 버전도 통과한다면 수정이 아니라 조건이 바뀐 것입니다.
3. **실패율에 맞는 횟수를 통과합니다.** 셋째 열의 0번은 p가 일정하다면 0.3%보다 작다는 뜻입니다. 0이라는 증명은 아니므로 1번이 함께 있어야 합니다.

`printf`를 한 줄 넣었더니 사라졌다면 1번에 걸립니다. 시간이 밀려 덜 나는 것뿐일 수 있습니다. 코드를 보기 좋게 다듬었더니 사라졌을 때도 마찬가지입니다. 이때는 고치기 전후의 `arm-none-eabi-objdump -d` 출력을 비교합니다. 그 함수의 명령이 같다면 고친 것이 아닙니다.

## 측정이 버그를 바꾸지 않게 합니다

도구도 프로그램의 시간을 건드립니다. 시간에 민감한 버그라면 대체로 표의 아래쪽이 유리합니다.

| 도구 | 프로그램에 끼치는 영향 | 자세한 글 |
|---|---|---|
| breakpoint로 멈추고 읽기 | 코어가 멈춤. 그동안에도 주변장치와 바깥 세계는 계속 움직임 | [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) |
| `printf` | 글자를 만드는 시간과 UART를 기다리는 시간 | [10-11](/blog/embedded/modern-recipes/part10-11-logging-system) |
| SWO, RTT | RAM이나 레지스터에 쓰는 시간. 버퍼가 차면 기다리거나 버림 | [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag) |
| GPIO 토글과 logic analyzer | 레지스터 쓰기 한 번 | [10-10](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) |
| 명령 trace(ETM) | 코어 밖의 회로가 기록함. 칩과 프로브가 지원해야 함 | [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag) |

어디에 심을지도 반씩 나눕니다. 긴 처리라면 가운데에서 **지켜져야 할 조건**을 검사합니다. 이 버그라면 "`used`는 넣은 수에서 꺼낸 수를 뺀 것과 같다"입니다. 조건이 이미 깨졌으면 앞쪽을, 멀쩡하면 뒤쪽을 봅니다. "여기까지 왔다"만 찍는 것보다 낫습니다. 도착했다고 해서 데이터가 멀쩡하다는 뜻은 아니기 때문입니다. 인터럽트와 함께 쓰는 값은 검사하는 동안 인터럽트를 막아야 합니다. 안 그러면 멀쩡한 순간에도 어긋나 보입니다.

## 코드가 그대로인데 결과가 달라졌다면

`git diff`가 비어 있으면 코드 밖에서 바뀐 것을 찾습니다. 잘 될 때 적어 둔 것이 있어야 비교할 수 있습니다.

- 컴파일러 버전(`arm-none-eabi-gcc --version`)과 SDK, 라이브러리 버전
- 보드 revision과 바꿔 단 부품
- 어댑터, USB 포트, 케이블 같은 전원
- 디버그 프로브의 펌웨어와 PC의 운영체제

한 번에 하나씩 되돌립니다. 클록을 낮추고 DMA도 켰더니 동작한다면 무엇이 고쳤는지 알 수 없고, 나중에 하나를 되돌릴 때 다시 처음부터 해야 합니다.

기록은 가설 한 줄에 네 칸이면 됩니다. 이 글의 버그라면 다음과 같습니다.

| 가설 | 맞다면 | 조건과 횟수 | 결과 |
|---|---|---|---|
| 큐가 작다 | 512바이트에서 실패가 사라짐 | 10 µs, 1,000번 | 543번 실패. 지움 |
| `used`가 덮어써진다 | 인터럽트를 막으면 사라짐 | 10 µs, 1,000번 | 0번 실패. 남음 |

조건과 횟수를 적어 두지 않으면 다음 날 같은 가설을 또 시험하게 됩니다.

## 실험에 쓴 파일

<details>
<summary>프로그램, 저장소를 만드는 스크립트, 실행 명령</summary>

`board.c`는 6,400바이트를 큐에 넣고, 타이머 시그널이 한 번에 최대 16바이트씩 꺼냅니다. 끝날 때는 시그널을 막고 남은 것을 비웁니다. macOS에서만 실행했습니다.

```c title="board.c"
/* board.c: a PC stand-in for the board. A timer signal plays the TX interrupt. */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/time.h>
#include "txq.h"

enum { BYTES = 6400 };
static volatile sig_atomic_t sent;

static void tx_isr(int sig)                       /* moves up to 16 bytes to the UART */
{
    uint8_t c;
    (void)sig;
    for (int i = 0; i < 16 && txq_take(&c); i++) sent = sent + 1;
}

int main(int argc, char **argv)
{
    int us = argc > 1 ? atoi(argv[1]) : 50;       /* time between interrupts */
    struct itimerval on = { { 0, us }, { 0, us } };
    struct sigaction sa = { .sa_handler = tx_isr };
    sigset_t alarm_only;
    sigaction(SIGALRM, &sa, NULL);
    setitimer(ITIMER_REAL, &on, NULL);
    for (int i = 0; i < BYTES; i++) {
        for (volatile int d = 0; d < 100; d++) { }          /* format the next byte */
        while (!txq_put((uint8_t)i)) { }
    }
    sigemptyset(&alarm_only);
    sigaddset(&alarm_only, SIGALRM);
    sigprocmask(SIG_BLOCK, &alarm_only, NULL);    /* interrupt off, then empty the queue */
    for (int last = -1; last != sent;) {
        last = sent;
        tx_isr(0);
    }
    printf("put %d sent %d\n", BYTES, (int)sent);
    return sent != BYTES;
}
```

```c title="txq.h"
#include <stdbool.h>
#include <stdint.h>
#define TXQ_SIZE 256u
bool txq_put(uint8_t c);
bool txq_take(uint8_t *c);
```

```c title="txq_good.c"
/* txq.c: byte queue between main() (put) and the TX interrupt (take). */
#include "txq.h"

static uint8_t buf[TXQ_SIZE];
static volatile uint32_t head, tail;     /* head: main only. tail: ISR only. */

bool txq_put(uint8_t c)
{
    if (head - tail == TXQ_SIZE) return false;
    buf[head % TXQ_SIZE] = c;
    head = head + 1;
    return true;
}

bool txq_take(uint8_t *c)
{
    if (head == tail) return false;
    *c = buf[tail % TXQ_SIZE];
    tail = tail + 1;
    return true;
}
```

```c title="txq_bad.c"
/* txq.c: byte queue between main() (put) and the TX interrupt (take). */
#include "txq.h"

static uint8_t buf[TXQ_SIZE];
static volatile uint32_t head, tail;     /* head: main only. tail: ISR only. */
static volatile uint32_t used;           /* bytes waiting */
volatile uint32_t txq_peak;              /* highest value of used */

bool txq_put(uint8_t c)
{
    if (used == TXQ_SIZE) return false;
    buf[head] = c;
    head = (head + 1) % TXQ_SIZE;
    uint32_t now = used + 1;
    if (now > txq_peak) txq_peak = now;
    used = now;
    return true;
}

bool txq_take(uint8_t *c)
{
    if (used == 0) return false;
    *c = buf[tail];
    tail = (tail + 1) % TXQ_SIZE;
    used = used - 1;
    return true;
}
```

`txq_lock.c`는 `used`를 고치는 동안 시그널을 막습니다. MCU에서는 `PRIMASK`를 저장하고, 인터럽트를 끄고, 저장한 값으로 되돌리는 것에 해당합니다.

```c title="txq_lock.c"
/* txq.c: byte queue between main() (put) and the TX interrupt (take). */
#include <signal.h>
#include <stddef.h>
#include "txq.h"

static uint8_t buf[TXQ_SIZE];
static volatile uint32_t head, tail;     /* head: main only. tail: ISR only. */
static volatile uint32_t used;           /* bytes waiting */
volatile uint32_t txq_peak;              /* highest value of used */

bool txq_put(uint8_t c)
{
    if (used == TXQ_SIZE) return false;
    buf[head] = c;
    head = (head + 1) % TXQ_SIZE;
    sigset_t alarm_only, old;
    sigemptyset(&alarm_only);
    sigaddset(&alarm_only, SIGALRM);
    sigprocmask(SIG_BLOCK, &alarm_only, &old);    /* MCU: save PRIMASK, disable */
    uint32_t now = used + 1;
    if (now > txq_peak) txq_peak = now;
    used = now;
    sigprocmask(SIG_SETMASK, &old, NULL);         /* MCU: restore PRIMASK */
    return true;
}

bool txq_take(uint8_t *c)
{
    if (used == 0) return false;
    *c = buf[tail];
    tail = (tail + 1) % TXQ_SIZE;
    used = used - 1;
    return true;
}
```

```c title="txq_peak.c"
/* txq.c: byte queue between main() (put) and the TX interrupt (take). */
#include "txq.h"

static uint8_t buf[TXQ_SIZE];
static volatile uint32_t head, tail;     /* head: main only. tail: ISR only. */
volatile uint32_t txq_peak;              /* main only */

bool txq_put(uint8_t c)
{
    if (head - tail == TXQ_SIZE) return false;
    buf[head % TXQ_SIZE] = c;
    head = head + 1;
    uint32_t now = head - tail;
    if (now > txq_peak) txq_peak = now;
    return true;
}

bool txq_take(uint8_t *c)
{
    if (head == tail) return false;
    *c = buf[tail % TXQ_SIZE];
    tail = tail + 1;
    return true;
}
```

```bash title="make_repo.sh"
#!/bin/sh
# 40 commits; number 23 swaps in txq_bad.c, the others only bump a version number.
set -e
git init -q -b main repo && cd repo
git config user.name lab && git config user.email lab@example.com
cp ../board.c ../txq.h . && cp ../txq_good.c txq.c
for n in $(seq 40); do
    echo "#define FW_VERSION $n" > version.h
    msg="bump version to $n"
    if [ "$n" -eq 23 ]; then cp ../txq_bad.c txq.c; msg="show the peak queue usage"; fi
    git add . && git commit -q -m "$n: $msg"
    if [ "$n" -eq 1 ]; then git tag v1.0; fi
done
```

```bash title="many.sh"
#!/bin/sh
# many.sh TRIES RUNS US: repeat the whole bisect and count which commit it blames
for t in $(seq "$1"); do
    git bisect start HEAD v1.0 > /dev/null 2>&1
    git bisect run ../check.sh "$2" "$3" > ../bisect.log 2>&1
    git log -1 --format=%s "$(awk '/is the first bad commit/ { print $1 }' ../bisect.log)"
    git bisect reset > /dev/null 2>&1
done | sort -n | uniq -c
```

```bash title="compare.sh"
#!/bin/sh
# compare.sh RUNS US PROGRAM...: take turns, so that every program sees the same load
runs=$1; us=$2; shift 2
for p in "$@"; do : > "$p.fail"; done
for i in $(seq "$runs"); do
    for p in "$@"; do "./$p" "$us" > /dev/null || echo x >> "$p.fail"; done
done
for p in "$@"; do printf '%-6s %4d / %d failed\n' "$p" "$(wc -l < "$p.fail")" "$runs"; done
```

```bash
cc -O2 board.c txq_good.c -o good
cc -O2 board.c txq_bad.c  -o bad
cc -O2 board.c txq_lock.c -o lock
cc -O2 board.c txq_peak.c -o peak
mkdir -p big && cp board.c txq_bad.c big/ && sed 's/256u/512u/' txq.h > big/txq.h
cc -O2 big/board.c big/txq_bad.c -o q512

for i in $(seq 1000); do ./bad 10; done | sort | uniq -c   # how much too many?
sh compare.sh 1000 10 good
sh compare.sh 20 50 bad q512 lock peak
sh compare.sh 1000 50 bad q512 lock peak
sh compare.sh 1000 10 bad q512 lock peak

chmod +x check.sh && sh make_repo.sh && cd repo
git bisect start HEAD v1.0 && git bisect run ../check.sh 100 10
git bisect reset
sh ../many.sh 20 1 50                                      # one slow run per commit
sh ../many.sh 80 20 10                                     # 20 fast runs per commit
sh ../many.sh 30 100 10                                    # 100 fast runs per commit
```

</details>

## 정리

- 본 것, 믿는 것, 어긋난 곳을 따로 적습니다. 같은 코드를 자꾸 다시 읽고 있다면 믿는 것을 잴 차례입니다.
- 실패율을 재고, 조건을 바꿔 끌어올립니다. 잘 나게 만든 조건이 곧 단서입니다.
- 가설에는 맞다면 보일 것을 함께 적습니다. 이미 가진 증거로 지울 수 있는 것부터 지웁니다.
- 가끔만 나는 버그를 한 번씩 시험해 bisect하면 엉뚱한 커밋이 나옵니다. 판정 한 번이 99%가 되는 횟수를 실패율로 계산하고, 실패가 몰려서 나면 몇 배로 늘립니다.
- 고쳤다고 말하려면 원인의 설명, 지금도 실패하는 옛 버전, 충분한 횟수가 모두 있어야 합니다.

다음 편은 [JTAG·SWD가 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd)입니다. 재려고 해도 디버거가 붙지 않는 경우를 같은 방법으로 좁힙니다.

## 관련 항목

- [10-09: 타이밍/race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag): 인터럽트와 `main()`이 겹치는 순간을 보드에서 잡는 방법
- [10-04: 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis): 멈춘 자리에서 원인을 거슬러 올라가는 방법
- [10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis): 다시 재현할 수 없는 고장을 남은 기록으로 읽는 방법
