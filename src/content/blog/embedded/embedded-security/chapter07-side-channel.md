---
title: "임베디드 Side-channel 공격 — Power·Timing·EM 분석"
slug: "embedded/embedded-security/chapter07-side-channel"
date: 2026-05-21T09:07:00
description: "사이드채널 대책을 넣은 뒤 그것이 듣는지 어떻게 확인할까요. 전력으로 키가 새는 과정을 모의 실험으로 보며 잡음·지연·마스킹을 비교하고, 부팅 검사에서 명령을 하나씩 건너뛰어 옵션마다 달라지는 구멍을 찾습니다."
tags: [Side-channel, power-analysis, timing-attack, fault-injection, ChipWhisperer]
series: "Embedded Security"
seriesOrder: 7
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **대책을 넣었다는 것과 그 대책이 듣는다는 것은 다릅니다.** 이 글은 같은 AES에 대책 다섯 가지를 넣고 키 한 바이트가 드러나는 데 필요한 측정 횟수를 모의 실험으로 비교합니다. 이어서 부팅 검사의 기계어를 한 명령씩 건너뛰어 봅니다. 잘 넣은 대책과 잘못 넣은 대책은 소스에서 거의 같아 보이고, 시험해야 갈립니다.

## 온도계의 코드로 잠금장치를 만들자고 합니다

[Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)의 온도계 TH-1은 칩을 뜯어 전력을 재거나 전압을 흔드는 공격자를 **막지 않는다**고 적었습니다. 기기마다 키가 달라서 한 대가 뚫려도 나머지는 무사하기 때문입니다. 그런데 같은 칩과 코드로 현관 잠금장치를 만들자는 제안이 들어왔습니다. 잠금장치는 한 대만 뚫려도 그 집의 문이 열립니다. 적어 두었던 전제가 깨졌습니다.

개발자는 AES에 마스킹을 넣고, 부팅할 때 서명 결과를 두 번 비교하게 고쳤습니다. 코드 리뷰도 통과했습니다. **이 두 대책이 정말 듣는지는 무엇으로 알 수 있을까요?**

이 글은 대책을 만드는 법보다 **자기 제품의 대책을 시험하는 법**을 다룹니다. 전력 쪽은 PC에서 만든 가짜 파형으로, 부팅 쪽은 실제 Cortex-M4 기계어를 CPU 에뮬레이터에서 돌려 봅니다. 칩의 전력을 재거나 전압을 흔들지는 않았습니다. 그래서 여기 나오는 횟수는 실제 칩의 숫자가 아니라 대책끼리 비교하는 숫자입니다.

## 계산은 맞는데 무엇이 새나

AES의 수학은 멀쩡합니다. 새는 것은 칩이 그 계산을 하면서 바깥에 남기는 흔적입니다. 이런 흔적을 읽는 것을 **사이드채널(side-channel) 공격**이라고 합니다.

| 흔적 | 공격자에게 필요한 것 | 이 글에서 |
|---|---|---|
| 전력 | 칩의 전원선에 작은 저항을 달고 전압을 잼 | 대책 다섯 비교 |
| 전자파(EM) | 칩 가까이에 작은 코일을 댐 | 전력과 같은 계산. 재는 위치가 조건에 더해짐 |
| 시간 | 응답이 돌아오는 시각. **네트워크 너머에서도 됨** | 비교 함수와 표 읽기 |
| 결함 주입(fault injection) | 전압이나 클록을 순간적으로 흔듦 | 부팅 검사 |

마지막 줄은 성격이 다릅니다. 흔적을 읽는 대신 계산을 틀리게 만듭니다. 방어하는 쪽에는 둘 다 "코드는 맞는데 뚫린다"는 같은 문제라서 함께 다룹니다.

## 키를 한 바이트씩 맞힐 수 있는 이유

AES-128의 키는 2의 128제곱 가지라 다 넣어 볼 수 없습니다. 하지만 AES의 첫 단계는 바이트마다 따로 일합니다. 평문 한 바이트와 키 한 바이트를 XOR하고, 그 값을 S-box라는 256칸 표에서 다른 값으로 바꿉니다. 여기에는 키가 한 바이트만 들어가므로 후보가 256개뿐입니다. 열여섯 바이트를 따로 맞히면 되니 다 합쳐도 4,096번입니다.

맞았는지는 전력이 알려 줍니다. 많은 칩에서 전력은 다루는 값에 든 1의 개수(해밍 무게, Hamming weight)에 따라 조금씩 달라집니다. 연산 한 번 동안 잰 전력의 기록을 **파형**(trace)이라고 하겠습니다. 공격자는 파형을 여러 개 모은 뒤 키 후보마다 이렇게 묻습니다.

```text
for each candidate k in 0..255:
    predicted[i] = number of 1 bits in SBOX[ plaintext[i] XOR k ]     (one per trace)
    score[k]     = |correlation( predicted, measured power )|
answer = the k with the largest score
```

틀린 후보의 예측은 전력과 상관이 없으므로 점수가 0 근처에 머뭅니다. 맞는 후보만 파형이 늘수록 잡음 위로 떠오릅니다. 이 방법이 CPA(Correlation Power Analysis)이고, 두 무리로 나눠 평균을 비교하는 원조가 [1999년의 DPA(Differential Power Analysis)](https://www.paulkocher.com/doc/DifferentialPowerAnalysis.pdf)입니다. 그 논문은 당시 표준 암호이던 DES의 키를 스마트카드에서 파형 1,000개로 찾아 보였습니다. 조건 분기처럼 차이가 큰 것은 파형 하나를 눈으로 봐도 드러나는데, 이것을 SPA(Simple Power Analysis)라고 합니다.

그래서 방어하는 쪽의 질문은 "막히나"가 아니라 **"몇 개가 필요해지나"**입니다.

## 대책 다섯을 같은 조건에서 비교합니다

[글 끝의 `leak.py`](#전체-코드)는 S-box를 읽을 때마다 1의 개수만큼 올라가는 파형을 만들고, 잡음을 섞은 뒤 위의 계산으로 첫 키 바이트를 찾습니다. 대책은 이 신호를 숨기는 방식이 서로 다릅니다.

![찾는 바이트가 나타나는 자리. 대책이 없으면 모든 파형의 같은 칸에 있다. 임의 지연은 파형마다 밀려 있고, 순서 섞기는 파형마다 다른 칸에 있다. 마스킹은 같은 칸에 있지만 두 조각으로 나뉘어 있다](/images/blog/embedded-security/diagrams/ch07-where-byte-shows.svg)

붉은 칸이 찾는 바이트입니다. 마스킹에서는 붉은 칸과 푸른 칸이 그 바이트를 나눈 두 조각입니다. 지연과 순서 섞기는 붉은 칸을 **흩어 놓을** 뿐이고, 신호는 그대로 있습니다. 이런 대책을 하이딩(hiding)이라고 합니다. **마스킹**(masking)은 값을 둘로 나눕니다. 매번 새 난수 `m`을 뽑아 `m`과 `값 XOR m`을 따로 다루므로, 한 칸만 봐서는 난수로 보입니다.

```bash
python3 -m venv venv && venv/bin/pip install numpy==2.6.0 unicorn==2.1.4
venv/bin/python leak.py traces
```

```text
noise 2, 20 runs each, doubling from 25 traces
countermeasure      as is  prepared
none                  100         -
noise                1600         -
delay               12800      1600
shuffle              6400      1600
mask               >51200      1600
mask-reg              100         -
```

숫자는 첫 키 바이트를 스무 번 가운데 열여덟 번 이상 맞히는 데 필요한 파형 수입니다. 25개부터 두 배씩 늘려 가며 봤으므로 실제 값은 적힌 수와 그 절반 사이이고, 두 수의 비율은 두 배까지 틀릴 수 있습니다. `as is`는 파형을 그대로 넣은 것이고, `prepared`는 **어떤 대책이 들어갔는지 아는 사람**이 파형을 먼저 손질한 것입니다. 지연이라면 이웃한 칸을 더하고, 순서를 섞었다면 S-box 열여섯 번을 모두 더하고, 마스킹이라면 두 조각의 칸을 곱합니다.

- **지연의 효과는 보이는 것의 8분의 1쯤입니다.** 그대로 분석하면 12,800개가 들지만 손질하면 1,600개입니다. 순서 섞기도 6,400개에서 1,600개로 내려옵니다. DPA 논문은 이미 "단순한 분석만 해 본 심사를 통과했다가 뚫린 제품이 여럿"이라며, 심사할 때는 시간 흔들기를 **끌 수 있어야 한다**고 적었습니다(6절).
- **잡음을 네 배로 키운 `noise`도 1,600개입니다.** 잡음이 신호보다 크면, 필요한 파형은 대체로 잡음의 제곱에 비례해 늘어납니다.
- **`mask-reg`는 마스킹을 넣었는데 100개입니다.** 아무것도 하지 않은 것과 같습니다.

마지막 줄이 가장 위험합니다. 이 줄은 두 조각이 **같은 레지스터를 차례로 지나가는** 상황입니다. 레지스터의 전력은 바뀐 비트의 수를 따라가기도 하는데, `m`이 있던 자리에 `값 XOR m`을 덮으면 바뀐 비트는 `m XOR (값 XOR m)`, 곧 원래 값입니다. C 소스에서는 두 변수가 분명히 나뉘어 있어도 어느 레지스터에 놓을지는 컴파일러가 정합니다. 마이크로컨트롤러 두 종으로 이 문제를 잰 [2014년의 논문](https://doi.org/10.1007/978-3-319-16763-3_5)은 어셈블리를 주의 없이 만들면 마스킹의 차수, 곧 공격자가 함께 봐야 하는 조각 수의 기준이 절반으로 떨어진다고 정리합니다.

### 마스킹은 잡음이 있어야 값을 합니다

위 표만 보면 마스킹도 1,600개라 잡음이나 지연과 비슷합니다. 하지만 두 배씩 늘린 눈금으로는 배율을 말하기 어렵습니다. 두 배 사이를 여덟 단계로 나누고 백 번씩 돌려, 잡음의 크기를 바꿔 가며 다시 셌습니다.

```bash
venv/bin/python leak.py fine
```

```text
100 runs each, eight steps per doubling
noise    none   delay    mask   mask/none
    1      25     872     519          21
    2      77    1467    1903          25
    4     259    4150   19740          76
```

`delay`와 `mask`는 손질한 뒤의 수이고, 마지막 열은 마스킹이 대책 없는 쪽의 몇 배인지입니다. 눈금 한 단계가 약 9%이므로 그 정도의 차이는 읽지 않습니다. 잡음이 1에서 4로 커질 때 대책 없는 쪽은 약 10배, 지연은 약 5배, 마스킹은 약 38배가 됐습니다. 마스킹은 조각 둘의 잡음이 함께 곱해지기 때문입니다. 그래서 이득이 21배에서 76배로 커집니다. 반대로 잡음이 1일 때는 마스킹이 지연보다 적은 파형으로 풀렸습니다. 마스킹은 혼자 쓰기보다 잡음을 늘리는 대책과 함께 씁니다.

AES에 마스킹을 직접 만들어 넣는 일은 권하지 않습니다. S-box는 XOR에 대해 선형이 아니어서 `S(x XOR m)`이 `S(x) XOR m`과 다릅니다. 입력에 난수를 섞고 원래 표를 쓰면 답이 틀리므로, 난수에 맞춰 표나 계산을 바꾸는 검증된 구현이 필요합니다.

## 키를 찾지 않고도 새는지 봅니다

앞의 계산은 어디를 볼지 알아야 합니다. 제품을 시험할 때는 더 단순한 질문을 먼저 합니다. **"파형이 데이터에 따라 달라지기는 하나?"** 같은 키로, 한 무리는 늘 같은 평문을, 다른 무리는 매번 다른 평문을 암호화합니다. 두 무리의 평균이 어느 한 칸에서라도 뚜렷이 다르면 무언가 새는 것입니다. 이 방법을 TVLA(Test Vector Leakage Assessment)라고 하고, 차이가 우연인지는 t 값으로 봅니다. [방법을 제안한 문서](https://csrc.nist.gov/csrc/media/events/non-invasive-attack-testing-workshop/documents/08_goodwill.pdf)는 ±4.5를 기준으로 삼고, 서로 다른 데이터로 두 번 해서 같은 칸이 같은 방향으로 넘을 때 불합격으로 봅니다.

```bash
venv/bin/python leak.py ttest 5000
venv/bin/python leak.py ttest 50000
```

두 출력에서 `first order`(한 칸씩 본 것)와 `pairs`(두 조각의 칸을 곱해 본 것)의 가장 큰 t 값을 모았습니다. 4.5를 넘은 값이 굵은 글씨입니다.

| 대책 | 한 칸씩, 무리마다 5,000개 | 한 칸씩, 50,000개 | 두 칸을 곱함, 50,000개 |
|---|---:|---:|---:|
| `none` | **44.9** | **143.3** | 1.6 |
| `noise` | **12.7** | **40.9** | 1.7 |
| `delay` | **6.9** | **23.2** | **18.9** |
| `shuffle` | 3.0 | **7.8** | 1.8 |
| `mask` | 2.9 | 2.7 | **27.8** |
| `mask-reg` | **46.4** | **141.9** | **27.8** |
| `broken setup` | 2.8 | 2.8 | 1.8 |

`mask-reg`를 바로 잡아냅니다. 키를 몰라도, 어느 레지스터가 문제인지 몰라도 됩니다. 그런데 통과한 줄도 셋으로 나뉩니다.

- **파형이 모자라서 통과한 `shuffle`.** 5,000개에서는 3.0이지만 50,000개에서 7.8로 걸립니다. 합격에는 늘 "몇 개까지"가 붙습니다.
- **그 검사가 볼 수 없는 것이라 통과한 `mask`.** 한 칸씩 보면 50,000개에서도 조용하지만 두 칸을 곱하면 27.8입니다. 마스킹은 한 칸만 보는 공격을 막겠다는 약속이고, 약속한 만큼만 지켰습니다.
- **시험이 고장 나서 통과한 `broken setup`.** 대책이 하나도 없는데 2.8입니다. 두 무리에 같은 평문을 보내도록 스크립트를 망가뜨린 것입니다.

셋째 때문에 시험은 **대책을 끈 펌웨어로 먼저** 합니다. 여기서 크게 걸려야 장비와 스크립트가 일을 하는 것입니다. 꺼도 조용하다면 트리거, 측정 위치, 평문을 만드는 코드부터 봅니다. 가장 많이 새는 `none`도 두 칸을 곱한 열에서는 1.6입니다. 한 가지 검사로 모든 누출을 볼 수는 없습니다.

파형 수의 기준은 제품에서 가져옵니다. **공격자가 한 키로 암호화를 몇 번 시킬 수 있는지**를 세고, 그보다 많은 파형으로 시험합니다. 한 키를 1,000번만 쓰고 바꾸는 제품과, 케이블만 꽂으면 밤새 같은 키로 암호화해 주는 제품은 같은 결과를 놓고도 판정이 다릅니다. 횟수를 줄이는 것 자체가 좋은 대책이지만, 새 키를 만드는 계산에 쓰는 원래 키도 같은 시험을 거쳐야 합니다.

## 시간은 뜯지 않아도 샙니다

시간으로 새는 문제는 순서가 다릅니다. 온도계처럼 뜯는 공격자를 포기한 제품도 막아야 합니다. 네트워크에서 응답 시각만 재면 되기 때문입니다. 코드에서 찾을 것은 세 가지입니다.

**비밀에 따라 갈리는 분기.** `memcmp`는 다른 바이트를 만나면 바로 끝날 수 있어서, 걸린 시간이 앞에서 몇 바이트나 맞았는지 알려 줍니다. 메시지 인증 코드(MAC)나 비밀번호의 비교에는 [Ch 3](/blog/embedded/embedded-security/chapter03-mcu-crypto)의 `mbedtls_ct_memcmp()`처럼 끝까지 비교하는 함수를 씁니다. 직접 만들면 컴파일러가 조기 종료로 바꿀 수 있습니다.

**비밀에 따라 달라지는 주소.** 표를 읽는 AES는 키에 따라 읽는 자리가 다르고, 캐시가 있으면 자리에 따라 시간이 달라집니다. [Bernstein의 2005년 실험](https://cr.yp.to/antiforgery/cachetiming-20050414.pdf)은 이것만으로 다른 컴퓨터에서 850 MHz Pentium III 서버의 AES 키 전체를 찾았습니다. OpenSSL 0.9.7a를 쓰는 실험용 서버가 응답에 시각까지 넣어 준 유리한 조건이었지만, 논문은 시각을 빼도 왕복 시간을 더 많이 재면 된다고 설명합니다. [Ch 1에서 크기를 잰](/blog/embedded/embedded-security/chapter01-threat-model#대책이-칩에-들어가는지-봅니다) Mbed TLS의 기본 AES도 표를 읽습니다. 캐시가 있는 Cortex-M7이나 Cortex-A라면 AES 엔진이나 표를 쓰지 않는 구현을 먼저 검토합니다.

**값에 따라 시간이 달라지는 명령.** 분기도 표도 없는데 명령 자체의 시간이 값을 따라갑니다. [Cortex-M3 매뉴얼](https://developer.arm.com/documentation/ddi0337/h/programmers-model/instruction-set-summary/cortex-m3-instructions)은 나눗셈을 2~12클록, 64비트 결과를 내는 곱셈을 3~5클록으로 적고, 입력값에 따라 일찍 끝난다고 설명합니다. 비밀 값에 `/`나 `%`, `uint64_t` 곱셈을 쓰는 코드를 자기 칩의 매뉴얼과 대조합니다.

시험은 앞과 같은 방법으로 합니다. 파형 대신 걸린 클록 수를 넣고, 첫 바이트부터 틀린 입력과 마지막 바이트만 틀린 입력을 섞어 보내 두 무리의 t 값을 봅니다. 여기서도 `memcmp`로 먼저 해서 걸리는지 확인합니다.

## 부팅 검사에서 명령 하나를 건너뜁니다

이제 두 번째 대책입니다. 서명이 맞는지 보는 코드는 결국 분기 하나로 끝납니다. 전압이나 클록을 순간적으로 흔드는 것을 글리치(glitch)라고 하는데, 방어하는 쪽이 가장 먼저 따지는 결과가 **명령 하나를 건너뛰는 것**입니다.

보드가 없어도 따져 볼 수 있습니다. `boot.c`는 이미지의 해시가 기대한 값과 같으면 `boot()`, 아니면 `stop()`으로 갑니다. 판정하는 방식만 다섯 가지입니다.

| 함수 | 판정 |
|---|---|
| `plain` | `if (check() == 0)` |
| `twice` | 결과를 변수에 담고 `if (rc == 0 && rc == 0)` |
| `called_twice` | `check()`를 두 번 부르고 결과를 `volatile` 변수에 담아 각각 비교 |
| `fih` | [MCUboot v2.1.0의 FIH 매크로](https://github.com/mcu-tools/mcuboot/blob/9c99326b9756dbcc35b524636d99ed5f3e6cb29b/boot/bootutil/include/bootutil/fault_injection_hardening.h#L10-L79)로 한 번 호출 |
| `fih_two` | 같은 매크로로 두 번 호출하고, 멈추는 줄도 두 번 |

FIH(Fault Injection Hardening)는 오픈 소스 부트로더 MCUboot가 글리치에 대비해 만든 매크로 묶음입니다. 성공을 0이 아닌 복잡한 값으로 나타내고, 중요한 값은 두 벌로 두고, 함수가 정말 불렸는지 세어 봅니다. `skip.py`는 컴파일한 결과를 에뮬레이터에 올려 **잘못된 이미지**를 넣고, 실행되는 명령을 하나씩 빼 가며 끝까지 돌립니다. `boot()`에 도착하면 뚫린 것입니다.

```bash
./build.sh -O2
venv/bin/python skip.py boot.elf
```

```text
plain            156 tries  boot    6  stop    130  fault    12  lost    8  0x8042, 0x8046
twice            164 tries  boot    6  stop    138  fault    12  lost    8  0x8042, 0x8046
called_twice     168 tries  boot    8  stop    140  fault    12  lost    8  0x8070, 0x8004
fih             1336 tries  boot    4  stop   1258  fault    66  lost    8  0x8142
fih_two         1352 tries  boot    0  stop   1280  fault    64  lost    8
```

잘못된 이미지 둘과 시작할 때의 레지스터 값 두 가지를 조합해 네 번씩 돌립니다. `tries`는 네 실행에서 뺀 명령을 모두 더한 수라서, `boot`에는 한 자리가 네 번까지 들어갑니다. 반복문 안의 자리는 돌 때마다 더 셉니다. 끝의 주소가 뚫린 자리입니다. `fault`는 잘못된 주소를 건드려 멈춘 것, `lost`는 명령 3,000개가 지나도 끝나지 않은 것입니다.

- **`twice`는 `plain`과 같은 곳에서 뚫립니다.** 컴파일러가 두 번의 비교를 하나로 합쳤습니다. 기계어를 열어 보면 `twice`는 `plain`을 부르기만 합니다. 합치지 않아도 막지 못합니다. `-O0`에서는 비교가 둘 다 남지만, `check()`를 한 번만 부르므로 그 결과가 틀리면 두 비교가 함께 통과합니다.
- **`called_twice`는 비교를 정말 두 번 하는데 더 많이 뚫립니다.** 비교가 아니라 멈추는 줄이 문제입니다.

![called_twice의 마지막 세 명령. 검사를 통과하면 8074의 bl boot로 간다. 실패하면 8070의 bl stop으로 가는데, 이 명령 하나를 건너뛰면 바로 다음 줄인 bl boot가 실행된다](/images/blog/embedded-security/diagrams/ch07-skip-into-boot.svg)

컴파일러가 `bl stop` 바로 뒤에 `bl boot`를 놓았습니다. 멈추라는 명령을 건너뛰면 그대로 부팅입니다. 또 하나의 주소 `0x8004`는 `stop()` 안의 무한 반복입니다. 이것을 건너뛰면 뒤에 놓인 `check()`가 실행되고, 거기서 돌아오는 자리가 역시 `bl boot`입니다. `fih`가 뚫린 `0x8142`도 같은 모양으로, `fih_panic_loop`로 가는 `b.w` 다음 줄이 `bl boot`입니다. 소스에는 이 배치가 보이지 않습니다.

### 옵션을 바꾸면 구멍이 옮겨 갑니다

소스를 그대로 두고 최적화 옵션만 바꿔 뚫린 횟수를 셌습니다(`arm-none-eabi-gcc` 16.2.0).

| 함수 | `-O0` | `-O1` | `-Os` | `-O2` | `-O3` |
|---|---:|---:|---:|---:|---:|
| `plain` | 12 | 6 | 6 | 6 | 6 |
| `twice` | 12 | 6 | 6 | 6 | 6 |
| `called_twice` | 0 | 8 | 0 | 8 | 8 |
| `fih` | 8 | 4 | 64 | 4 | 4 |
| `fih_two` | 0 | 0 | 0 | 0 | 0 |

`called_twice`는 `-Os`에서만 시험했다면 통과입니다. 반대로 `fih`는 `-Os`에서 가장 나쁩니다. 해시를 비교하는 반복문의 끝에 있는 `b.n` 뒤에 컴파일러가 성공을 적는 코드를 놓아서, 그 분기를 건너뛰면 몇 바이트만 비교하고 성공이 됩니다. 반복할 때마다 기회가 있으므로 횟수가 많습니다. **매크로를 쓴다고 검사 함수까지 단단해지지는 않습니다.** 이것은 이 글의 `check_fih()`를 시험한 결과이고, MCUboot의 이미지 검증 코드를 시험한 것은 아닙니다.

그래서 이 시험은 소스가 아니라 **출고할 바이너리의 옵션**으로 하고, 컴파일러를 올릴 때마다 다시 합니다. 큰 횟수가 더 위험하다는 뜻으로 읽지도 않습니다. 글리치를 노리는 사람에게는 한 자리면 충분합니다.

### 두 번 건너뛰면

`fih_two`의 0은 "한 번 건너뛰기"에 대한 답입니다. 명령 둘을 빼는 모든 조합을 넣으면 `-O2`에서는 180,588번 가운데 0번이지만, `-Os`에서는 229,706번 가운데 1,024번 뚫립니다. 앞의 약한 반복문을 두 번 다 건너뛴 경우입니다. 두 번 부르는 것은 약한 검사를 강하게 만드는 것이 아니라, 정확한 때를 두 번 맞히도록 요구합니다.

MCUboot는 여기에 무작위 지연을 더해 때를 맞히기 어렵게 합니다. 이 지연은 `HIGH`에서만 켜지고 난수 발생기가 있어야 합니다. `boot.c`는 `MEDIUM`으로 빌드했습니다.

| 설정 | `LOW` | `MEDIUM` | `HIGH` |
|---|:---:|:---:|:---:|
| 실패하면 한곳의 멈춤 반복문으로 | O | O | O |
| 함수가 불렸는지 세기 | O | O | O |
| 중요한 값을 두 벌로 | | O | O |
| 무작위 지연 | | | O |

헤더의 첫머리에도 "모든 컴파일러에서 안전하다고 보장하지 않는다"고 적혀 있습니다. 위의 표가 그 까닭입니다.

## 내 제품에서는 무엇부터 하나

위에서부터 내려오며 멈출 곳을 찾습니다.

| 질문 | 아니오 | 예 |
|---|---|---|
| 비밀을 비교하거나 표에서 찾는 코드가 네트워크에 닿나 | 다음 줄 | 시간 문제를 고침. 뜯는 공격자를 포기한 제품도 함 |
| 한 대에서 꺼낸 키가 다른 기기에도 통하나 | 다음 줄 | **키부터 기기마다 다르게.** 전력 대책보다 먼저 |
| 한 대만 뚫려도 피해가 큰가 | 막지 않는 위험으로 적고 끝 | 다음 줄 |
| 전력, 전자파, 결함 주입까지 평가받은 칩으로 바꿀 수 있나 | 소프트웨어 대책을 넣고 이 글의 시험을 함 | 키와 서명을 그 칩에 맡기고, 결과를 받는 MCU의 분기를 시험 |

온도계는 셋째 줄에서 끝나고 잠금장치는 넷째 줄까지 갑니다. 보안 칩(secure element)을 쓰더라도 "서명이 맞다"는 답을 받아 부팅을 정하는 `if`는 MCU에 남습니다. 그 분기는 `skip.py`의 대상입니다.

칩을 고를 때는 인증의 이름보다 **평가 범위**를 읽습니다. Common Criteria는 제품마다 공개되는 보안 목표 명세서(Security Target)에, [FIPS 140-3](https://csrc.nist.gov/pubs/fips/140-3/final)은 인증서와 보안 정책(Security Policy) 문서에 무엇을 평가했는지 나옵니다. 거기에 전력 분석이나 결함 주입이 없으면 그 부분은 모르는 것입니다.

### 실물에서 잴 때 남길 것

파형 시험은 결국 보드에서 해야 합니다. NewAE의 [ChipWhisperer](https://chipwhisperer.readthedocs.io/)는 이 일을 배우고 자기 보드를 재는 데 쓰는 공개 도구입니다. 자기 소유의 시험용 보드에, 시험용 키를 넣고 합니다. 결과를 나중에 비교하려면 이만큼은 적어 둡니다.

- 펌웨어의 해시, 컴파일러와 옵션, 대책을 켰는지 껐는지
- 칩의 클록, 저항이나 코일의 위치와 방향, 증폭과 필터, 표본화 속도
- 파형 수, 대책을 끈 펌웨어의 t 값, 켠 펌웨어의 t 값
- 볼 수 없었던 것: 한 칸씩만 봤는지, 어느 구간을 뺐는지

코일의 위치를 옮겨 신호가 커졌다고 누출이 커진 것은 아닙니다. 키와 관계없는 클록의 전자파가 커졌을 수도 있으므로 t 값으로 비교합니다.

## 결과가 이상할 때

| 증상 | 먼저 의심할 것 | 가르는 방법 |
|---|---|---|
| 대책을 꺼도 t 값이 작음 | 트리거, 측정 위치, 두 무리의 평문이 같음 | 보낸 평문을 기록해 두 무리를 비교. 다르다면 파형을 겹쳐 그려 S-box 자리가 맞는지 봄 |
| 대책을 껐는데 키 찾기가 안 됨 | 파형과 평문의 번호가 하나씩 밀림. `leak.py`의 평문을 한 줄 밀어 보니 파형 3,200개로도 50번 모두 실패 | 첫 파형과 마지막 파형의 평문을 장치가 받은 값과 비교 |
| 마스킹을 켰는데 끈 것만큼 큼 | 두 조각이 같은 레지스터를 지남, 또는 난수가 0으로 고정됨 | 난수를 출력해 봄. 정상이면 t 값이 튀는 시각의 기계어를 봄 |
| 파형 수를 늘리니 불합격이 됨 | 원래 새고 있었음 | t 값이 파형 수의 제곱근에 비례해 커지면 누출. 두 번째 데이터에서 사라지면 우연 |
| 대책을 넣으니 시험이 더 잘 통과하는데 불안함 | 지연이나 순서 섞기로 흩어 놓기만 함 | 지연을 끄거나, 칸을 더해 손질한 뒤 다시 |
| `skip.py`가 어제는 0, 오늘은 뚫림 | 컴파일러나 옵션이 바뀜 | 뚫린 주소의 앞뒤 명령을 `objdump -d`로 확인 |

## 이 실험이 말하지 않는 것

- **파형은 가짜입니다.** 전력이 1의 개수를 정확히 따르고 잡음이 고르다고 놓았습니다. 실제 칩은 칸마다 다르게 새고, 잡음의 크기도 모릅니다. 파형 1,600개라는 수를 제품의 안전 기준으로 옮기면 안 됩니다.
- **손질하는 방법은 가장 간단한 것만 썼습니다.** 지연을 되돌려 맞추는 기법이나, 똑같은 칩으로 먼저 배워 두는 공격은 더 적은 파형으로 됩니다. DPA 논문은 그런 변형 하나가 대부분의 스마트카드에서 DES 키를 15개 미만으로 찾는다고 적었습니다. `prepared` 열도 상한이지 하한이 아닙니다.
- **`skip.py`는 건너뛰기만 압니다.** 실제 글리치는 읽은 값이나 레지스터를 바꾸기도 하고, 여러 명령을 한꺼번에 망가뜨리기도 합니다. 0은 "이 모형에서는 못 찾았다"입니다. 반대로 뚫린 자리는 고칠 이유가 충분합니다.
- **전력 쪽은 AES만 봤습니다.** RSA와 ECDSA의 개인키 연산은 비밀 값의 비트에 따라 계산 순서가 갈리는지부터 봐야 하고, 여기의 파형 수를 옮길 수 없습니다. 기기 안에서 개인키로 서명한다면 그 연산을 따로 시험합니다.
- **떼어 낸 함수만 봅니다.** 부팅을 정하는 코드 뒤에 다른 진입로가 있으면 여기 나오지 않습니다. 건너뛰기 전에 레지스터에 남은 값도 `0`과 `0xAAAAAAAA` 두 가지만 넣었습니다.

## 정리

- 처음 질문의 답은 이렇습니다. 두 대책 모두 소스로는 알 수 없습니다. 마스킹은 레지스터를 함께 쓰면 100개로 돌아갔고, 두 번 비교는 컴파일러가 하나로 합쳤고, 합치지 않은 빌드도 결과 하나를 두 번 봤을 뿐입니다.
- 전력 대책은 막는 것이 아니라 필요한 파형 수를 늘립니다. **대책을 아는 사람 기준으로** 센 수를, 공격자가 한 키로 얻을 수 있는 횟수와 비교합니다.
- t 검정은 대책을 끈 펌웨어에서 먼저 걸려야 믿을 수 있습니다. 합격에는 파형 수와 본 범위를 함께 적습니다.
- 부팅 판정은 출고 옵션으로 만든 바이너리에서 명령을 하나씩 빼 봅니다. 비교뿐 아니라 멈추는 줄 다음에 무엇이 놓였는지가 갈랐습니다.
- 그보다 먼저 할 일은 키를 기기마다 다르게 하는 것과, 네트워크에서 잴 수 있는 시간 차이를 없애는 것입니다.

다음은 [Ch 8: IoT 보안 표준](/blog/embedded/embedded-security/chapter08-iot-standards)입니다. 지금까지 넣은 대책을 법과 표준이 묻는 말에 맞춰 증거로 정리합니다.

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model): 뜯는 공격자를 막을지 정하고, 막지 않는 위험을 적는 방법
- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot): 이 글의 `check()` 자리에 들어가는 서명 검증
- [10-09: 타이밍과 race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag): 같은 에뮬레이터로 명령 사이마다 인터럽트를 넣는 시험

## 근거 자료

- Kocher, Jaffe, Jun, [Differential Power Analysis](https://www.paulkocher.com/doc/DifferentialPowerAnalysis.pdf)(1999): 3절 DES의 파형 1,000개, 4절 15개 미만의 변형, 6절 대책과 심사
- Brier, Clavier, Olivier, [Correlation Power Analysis with a Leakage Model](https://www.iacr.org/cryptodb/data/paper.php?pubkey=625)(CHES 2004)
- Goodwill 외, [A testing methodology for side-channel resistance validation](https://csrc.nist.gov/csrc/media/events/non-invasive-attack-testing-workshop/documents/08_goodwill.pdf)(NIST 워크숍, 2011): 고정·무작위 데이터의 t 검정과 4.5
- Balasch 외, [On the Cost of Lazy Engineering for Masked Software Implementations](https://doi.org/10.1007/978-3-319-16763-3_5)(CARDIS 2014)
- Kocher, [Timing Attacks on Implementations of Diffie-Hellman, RSA, DSS, and Other Systems](https://www.paulkocher.com/doc/TimingAttacks.pdf)(1996): 실행 시간으로 키를 찾는 첫 논문

## 전체 코드

다섯 파일을 한 폴더에 둡니다. `leak.py`에는 numpy만, `skip.py`에는 unicorn과 `arm-none-eabi` 도구가 필요합니다. 두 칸을 곱할 때 어느 칸이 짝인지는 `leak.py`가 미리 알고 있습니다. 실제로는 짝을 찾는 일도 해야 합니다.

<details>
<summary>leak.py — 대책별 필요한 파형 수와 t 검정</summary>

```python title="leak.py"
#!/usr/bin/env python3
"""leak.py: how many simulated power traces does each countermeasure cost? (needs numpy)
usage: leak.py traces [NOISE] | leak.py fine | leak.py ttest [N]"""
import sys
import numpy as np

SAMPLES, FIRST, STEP = 80, 8, 3          # 16 S-box look-ups, one every STEP samples
GRID = [25 * 2**i for i in range(12)]    # 25 .. 51,200 traces
KEY = np.frombuffer(bytes.fromhex("2b7e151628aed2a6abf7158809cf4f3c"), np.uint8)
HW = np.array([bin(v).count("1") for v in range(256)], np.uint8)

def make_sbox():
    """The AES S-box: inverse in GF(2^8), then the affine step."""
    rotl = lambda v, n: ((v << n) | (v >> (8 - n))) & 0xFF
    box, p, q = [0] * 256, 1, 1
    while True:
        p ^= ((p << 1) ^ (0x11B if p & 0x80 else 0)) & 0xFF          # p *= 3
        q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xFF             # q /= 3
        if q & 0x80: q ^= 0x09
        box[p] = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63
        if p == 1: break
    box[0] = 0x63
    return np.array(box, np.uint8)
SBOX = make_sbox()

def capture(rng, plain, how, sigma=2):
    """One trace per row: noise, plus the number of 1 bits each look-up handles."""
    n = len(plain)
    trace = rng.normal(0, 4 * sigma if how == "noise" else sigma, (n, SAMPLES)).astype(np.float32)
    value, row = SBOX[plain ^ KEY], np.arange(n)
    order = np.tile(np.arange(16), (n, 1))
    if how == "shuffle":
        order = rng.permuted(order, axis=1)
    start = rng.integers(0, 16, n) if how == "delay" else np.zeros(n, int)
    for slot in range(16):
        byte = order[:, slot]
        v, at = value[row, byte], start + FIRST + STEP * slot
        if how.startswith("mask"):
            mask = rng.integers(0, 256, n, dtype=np.uint8)
            trace[row, at] += HW[mask]                               # share 1
            trace[row, at + 1] += HW[v ^ mask]                       # share 2
            if how == "mask-reg":
                trace[row, at + 2] += HW[mask ^ (v ^ mask)]          # one register, both shares
        else:
            trace[row, at] += HW[v]
    return trace

def prepare(trace, trick):
    """What an evaluator who knows the countermeasure does before looking."""
    if trick == "sum16":                                             # delay: add a window up
        return np.lib.stride_tricks.sliding_window_view(trace, 16, axis=1).sum(-1)
    if trick == "sum-all":                                           # shuffle: add all look-ups
        return trace[:, FIRST:FIRST + 16 * STEP:STEP].sum(1, keepdims=True)
    if trick == "pair":                                              # masking: multiply the shares
        c = trace - trace.mean(0)
        return c[:, FIRST:FIRST + 16 * STEP:STEP] * c[:, FIRST + 1:FIRST + 1 + 16 * STEP:STEP]
    return trace

def best_guess(trace, plain):
    """The byte whose predicted 1-bit counts follow the traces best."""
    guess = HW[SBOX[plain[:, :1] ^ np.arange(256, dtype=np.uint8)]].astype(np.float32)
    guess -= guess.mean(0)
    t = trace - trace.mean(0)
    r = guess.T @ t / np.sqrt((guess**2).sum(0)[:, None] * (t**2).sum(0)[None])
    return np.abs(r).max(1).argmax()

def enough(how, trick, sigma, n, runs):
    """Do N traces give the right byte in at least 90 % of the runs?"""
    missed = 0
    for run in range(runs):
        rng = np.random.default_rng([run, n])
        plain = rng.integers(0, 256, (n, 16), dtype=np.uint8)
        missed += best_guess(prepare(capture(rng, plain, how, sigma), trick), plain) != KEY[0]
        if missed > runs // 10: return False
    return True

def traces(sigma, runs=20):
    print(f"noise {sigma}, {runs} runs each, doubling from {GRID[0]} traces")
    print(f"{'countermeasure':16}{'as is':>9}{'prepared':>10}")
    for how, trick in (("none", None), ("noise", None), ("delay", "sum16"), ("shuffle", "sum-all"),
                       ("mask", "pair"), ("mask-reg", None)):
        cells = []
        for t in ([None, trick] if trick else [None]):
            found = next((n for n in GRID if enough(how, t, sigma, n, runs)), None)
            cells.append(f"{found}" if found else f">{GRID[-1]}")
        print(f"{how:16}{cells[0]:>9}{cells[1] if trick else '-':>10}", flush=True)

def fine(runs=100):
    """Search between the doubled steps: eight steps per doubling, 100 runs each."""
    steps = [round(25 * 2 ** (i / 8)) for i in range(-8, 89)]        # 12 .. 51,200
    print(f"{runs} runs each, eight steps per doubling\nnoise    none   delay    mask   mask/none")
    for sigma in (1, 2, 4):
        cells = []
        for how, trick in (("none", None), ("delay", "sum16"), ("mask", "pair")):
            low, high = 0, len(steps) - 1
            while low < high:                                        # more traces never hurt
                middle = (low + high) // 2
                if enough(how, trick, sigma, steps[middle], runs): high = middle
                else: low = middle + 1
            cells.append(steps[low])
        print(f"{sigma:5}{cells[0]:8}{cells[1]:8}{cells[2]:8}{cells[2] / cells[0]:12.0f}", flush=True)

def peak_t(a, b):
    """Largest |t| over all samples (Welch's t-test)."""
    return np.abs((a.mean(0) - b.mean(0)) / np.sqrt(a.var(0, ddof=1) / len(a) + b.var(0, ddof=1) / len(b))).max()

def ttest(n):
    print(f"{n} fixed + {n} random traces, limit 4.5\n{'countermeasure':16}{'first order':>12}{'pairs':>8}")
    for how in ("none", "noise", "delay", "shuffle", "mask", "mask-reg", "broken setup"):
        rng = np.random.default_rng(7)
        fixed = np.tile(np.frombuffer(bytes.fromhex("da39a3ee5e6b4b0d3255bfef95601890"), np.uint8), (n, 1))
        rand = rng.integers(0, 256, (n, 16), dtype=np.uint8)
        real = how if how != "broken setup" else "none"
        if how == "broken setup": rand = fixed                       # the script sent one input only
        a, b = capture(rng, fixed, real), capture(rng, rand, real)
        # prepare() centres each group on its own mean, so "pairs" does not see first-order leaks
        print(f"{how:16}{peak_t(a, b):12.1f}{peak_t(prepare(a, 'pair'), prepare(b, 'pair')):8.1f}")

if sys.argv[1:2] == ["traces"]: traces(float(sys.argv[2]) if len(sys.argv) > 2 else 2)
elif sys.argv[1:2] == ["fine"]: fine()
elif sys.argv[1:2] == ["ttest"]: ttest(int(sys.argv[2]) if len(sys.argv) > 2 else 5000)
else: sys.exit(__doc__)
```

</details>

<details>
<summary>boot.c — 부팅을 정하는 다섯 가지 방법</summary>

```c title="boot.c"
/* boot.c: five ways to decide "boot or stop" on the result of an image check */
#include <stdint.h>
#include "bootutil/fault_injection_hardening.h"

const uint8_t expected[16] = { 0x39, 0xd9, 0x99, 0x93, 0x6f, 0xcd, 0x0f, 0x5d,
                               0x59, 0xc5, 0xc1, 0xd3, 0xe5, 0xe8, 0xee, 0x44 };
uint8_t digest[16];                          /* of the image in flash; the test fills it in */

__attribute__((noinline)) void boot(void) { for (;;) { } }
__attribute__((noinline)) void stop(void) { for (;;) { } }

__attribute__((noinline)) int check(void)    /* 0: the image is ours */
{
    uint8_t diff = 0;
    for (unsigned i = 0; i < sizeof expected; i++)
        diff |= digest[i] ^ expected[i];
    return diff;
}

void plain(void)
{
    if (check() == 0)
        boot();
    stop();
}

void twice(void)                             /* looks like two tests */
{
    int rc = check();
    if (rc == 0 && rc == 0)
        boot();
    stop();
}

void called_twice(void)                      /* two calls, two tests */
{
    volatile int first = check();
    if (first == 0) {
        volatile int second = check();
        if (second == 0)
            boot();
    }
    stop();
}

__attribute__((noinline)) fih_ret check_fih(void)
{
    FIH_DECLARE(rc, FIH_FAILURE);
    uint8_t diff = 0;
    volatile unsigned i;
    for (i = 0; i < sizeof expected; i++)
        diff |= digest[i] ^ expected[i];
    if (i == sizeof expected)                /* the loop really ran to its end */
        rc = fih_ret_encode_zero_equality(diff);
    FIH_RET(rc);
}

void fih(void)                               /* one call through MCUboot's macros */
{
    FIH_DECLARE(rc, FIH_FAILURE);
    FIH_CALL(check_fih, rc);
    if (FIH_EQ(rc, FIH_SUCCESS))
        boot();
    FIH_PANIC;
}

void fih_two(void)                           /* two calls, and two lines to stop */
{
    FIH_DECLARE(first, FIH_FAILURE);
    FIH_DECLARE(second, FIH_FAILURE);
    FIH_CALL(check_fih, first);
    if (FIH_EQ(first, FIH_SUCCESS)) {
        FIH_CALL(check_fih, second);
        if (FIH_EQ(second, FIH_SUCCESS))
            boot();
    }
    FIH_PANIC;
    FIH_PANIC;
}
```

</details>

`build.sh`는 MCUboot의 두 파일을 받아 함께 컴파일합니다. 자기 함수를 시험하려면 `boot.c`의 함수를 바꾸고, 성공하는 길은 `boot()`로, 실패하는 길은 `stop()`이나 `FIH_PANIC`으로 끝나게 합니다. 함수 이름은 `skip.py` 끝의 목록에 적습니다.

<details>
<summary>build.sh — 빌드</summary>

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh [-O2|-Os|...]      makes boot.elf from boot.c and MCUboot's two FIH files
set -eu
R=https://raw.githubusercontent.com/mcu-tools/mcuboot/9c99326b9756dbcc35b524636d99ed5f3e6cb29b/boot/bootutil
mkdir -p bootutil mcuboot_config
[ -s bootutil/fault_injection_hardening.h ] ||
    curl -sSf -o bootutil/fault_injection_hardening.h $R/include/bootutil/fault_injection_hardening.h
[ -s fault_injection_hardening.c ] ||
    curl -sSf -o fault_injection_hardening.c $R/src/fault_injection_hardening.c
echo '#define MCUBOOT_FIH_PROFILE_MEDIUM' > mcuboot_config/mcuboot_config.h
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb "${1:--O2}" -Wall -Wextra -Wno-ignored-qualifiers \
    -ffreestanding -nostdlib -I. -Ttext=0x8000 -Tdata=0x20000000 -Wl,-e,0 \
    boot.c fault_injection_hardening.c -o boot.elf
```

</details>

`skip.py`는 시작할 때 두 가지를 확인합니다. 맞는 이미지는 부팅하고, 잘못된 이미지는 건너뛰지 않으면 멈춰야 합니다. 명령을 둘씩 빼려면 끝에 `2`를 붙입니다. `-O2`에서 1분 반쯤 걸렸습니다.

<details>
<summary>skip.py — 명령을 하나씩 건너뛰기</summary>

```python title="skip.py"
#!/usr/bin/env python3
"""skip.py: skip one instruction (or two) of a boot decision and see whether a bad image boots.
usage: skip.py ELF [2]      needs unicorn 2.1.4 and arm-none-eabi binutils"""
import hashlib, subprocess, sys
from collections import Counter
from unicorn import *
from unicorn.arm_const import *

ELF, PAIRS, RAM = sys.argv[1], sys.argv[2:] == ["2"], 0x20000000
LIMIT = 3000                                 # instructions; more than this is "lost"
GOOD, *BAD = [hashlib.sha256(b"image 1.%d" % i).digest()[:16] for i in range(3)]

SYM = {}
for line in subprocess.check_output(["arm-none-eabi-nm", ELF], text=True).splitlines():
    address, _, name = line.split()
    SYM[name] = int(address, 16) & ~1
for part in (".text", ".rodata", ".data"):
    subprocess.run(["arm-none-eabi-objcopy", "-O", "binary", "-j", part, ELF, ELF + part], check=True)
    globals()[part[1:].upper()] = open(ELF + part, "rb").read()
RO = int(next(l.split()[3] for l in subprocess.check_output(["arm-none-eabi-objdump", "-h", ELF], text=True)
              .splitlines() if " .rodata" in l), 16)

uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
uc.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
uc.mem_map(0, 0x10000, UC_PROT_READ | UC_PROT_EXEC); uc.mem_map(RAM, 0x10000)
uc.mem_write(0x8000, TEXT); uc.mem_write(RO, RODATA)
LOW = [UC_ARM_REG_R0 + i for i in range(13)]
ENDS = {SYM["boot"]: "boot", SYM["stop"]: "stop", SYM["fih_panic_loop"]: "stop"}
seen = []
uc.hook_add(UC_HOOK_CODE, lambda uc, pc, size, _: (seen.append(pc), pc in ENDS and uc.emu_stop()))

def size(pc):
    half = int.from_bytes(uc.mem_read(pc, 2), "little")
    return 4 if half >> 11 in (0b11101, 0b11110, 0b11111) else 2

def go(pc, count):
    """Run until an end point, a fault, or COUNT instructions; return (next pc, outcome)."""
    del seen[:]
    try:
        uc.emu_start(pc | 1, 0xFFFFFFFE, count=count)
    except UcError:
        return None, "fault"
    if seen[-1] in ENDS:
        return seen[-1], ENDS[seen[-1]]
    return uc.reg_read(UC_ARM_REG_PC) & ~1, "lost"

def run(name, digest, junk, skips=()):
    """Run NAME; junk = what the registers held before; skips = instructions executed before each skip."""
    uc.mem_write(RAM, bytes(0x10000)); uc.mem_write(RAM, DATA); uc.mem_write(SYM["digest"], digest)
    for r in LOW: uc.reg_write(r, junk)
    uc.reg_write(UC_ARM_REG_SP, RAM + 0x8000); uc.reg_write(UC_ARM_REG_LR, SYM["stop"] | 1)
    pc, where = SYM[name], []
    for n in skips:
        if n:
            pc, how = go(pc, n)
            if how == "boot" or pc is None: return how, where
        where.append(pc)
        pc += size(pc)                       # the skip
    return go(pc, LIMIT)[1], where

for name in ("plain", "twice", "called_twice", "fih", "fih_two"):
    total, result, spots = 0, Counter(), Counter()
    for junk in (0, 0xAAAAAAAA):
        assert run(name, GOOD, junk)[0] == "boot", name + " does not boot a good image"
        for bad in BAD:
            assert run(name, bad, junk)[0] == "stop", name + " boots a bad image unaided"
            n = len(seen)                    # the last one is the endless loop itself
            plan = [(k,) for k in range(n)]
            if PAIRS:                        # the second skip: anywhere on the path after the first
                plan = [(k, b) for (k,) in plan
                        if run(name, bad, junk, (k,))[0] == "stop" for b in range(len(seen))]
            for skips in plan:
                how, where = run(name, bad, junk, skips)
                result[how] += 1; total += 1
                if how == "boot": spots[tuple(where)] += 1
    text = ", ".join(" and ".join(f"{pc:#x}" for pc in w) for w in list(spots)[:4])
    print(f"{name:13}{total:7} tries  boot {result['boot']:4}  stop {result['stop']:6}  "
          f"fault {result['fault']:5}  lost {result['lost']:4}  {text}", flush=True)
```

</details>
