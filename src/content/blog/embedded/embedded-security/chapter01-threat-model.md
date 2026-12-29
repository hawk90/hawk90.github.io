---
title: "임베디드 보안 위협 모델 — STRIDE·자산·우선순위"
slug: "embedded/embedded-security/chapter01-threat-model"
date: 2026-05-21T09:01:00
description: "출고 전에 보안 작업을 셋만 할 수 있다면 무엇을 고를까요. Wi-Fi 온도계 하나로 자산, 공격자, 신뢰 경계를 적고 STRIDE로 위협 아홉 개를 찾습니다. DREAD 점수가 얼마나 흔들리고 무엇을 놓치는지 계산한 뒤 순서를 정합니다."
tags: [embedded-security, threat-model, STRIDE]
series: "Embedded Security"
seriesOrder: 1
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **위협 모델은 "무엇부터 막을까"에 답하는 문서입니다.** 이 글은 Wi-Fi 온도계 하나를 놓고 위협 아홉 개를 찾아 셋을 고릅니다. 점수로는 확실한 위와 아래만 가리고, 마지막 선택은 두 질문으로 합니다. 한 대에서 성공하면 나머지에도 통하는가, 그리고 출고한 뒤에도 고칠 수 있는가입니다.

## 셋만 고를 수 있다면

Wi-Fi 온도계 TH-1의 첫 출고를 앞두고 있습니다. 보안 작업에 쓸 수 있는 시간은 큰 작업 세 개만큼입니다. 회의에서는 이런 말이 나옵니다. "시큐어 부트는 해야죠." "플래시도 암호화합시다." "TLS(Transport Layer Security, 통신 암호화)는 켰나요?" "디버그 포트는요?" 모두 맞는 말이지만 셋을 고르는 데는 도움이 되지 않습니다.

기술부터 고르면 돈은 썼는데 공격자가 지나가는 길은 그대로 열려 있을 수 있습니다. 그래서 순서를 바꿔 네 가지를 차례로 묻습니다. 무엇을 지키는가, 누구를 막는가, 어디로 들어오는가, 무엇부터 막는가. 이 답을 적은 것이 **위협 모델**(threat model)입니다.

이 글의 질문은 하나입니다. **TH-1이 출고 전에 막아야 할 셋은 무엇이고, 그 이유를 다른 사람에게 어떻게 설명할까요?**

| TH-1의 조건 | 값 |
|---|---|
| 연결 | 집의 Wi-Fi로 인터넷에 붙어 우리 클라우드에 온도를 보냄 |
| 설정 | 기기가 여는 웹 페이지(80번 포트), 라벨에 적힌 비밀번호 |
| 업데이트 | 인터넷의 업데이트 서버에서 받음 |
| 지금 상태 | 펌웨어 서명 없음, 모든 기기가 같은 클라우드 키를 씀, 디버그 포트 열림 |

이 시리즈는 여기서 고른 위협을 부팅 검증(Ch 2), 암호 엔진(Ch 3), 보안 영역(Ch 4), 업데이트(Ch 6)의 순서로 막아 갑니다. 이 온도계는 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 규제와 [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)의 취약점 대응에서 다시 나옵니다. 가상의 제품이고, 아래의 점수는 이 글이 매긴 것입니다.

## 무엇을 지키나 — 자산

먼저 지킬 것, 곧 **자산**의 목록을 만듭니다. 자산마다 세 가지를 묻습니다. 남이 보면 손해인가(기밀성), 바뀌면 손해인가(무결성), 없어지면 손해인가(가용성). 셋을 모두 중요하다고 적으면 표가 쓸모없어지므로 가장 아픈 하나를 고릅니다.

| 자산 | 어디에 있나 | 가장 아픈 것 | 잃으면 |
|---|---|---|---|
| 펌웨어 | 플래시 | 무결성 | 남의 코드가 우리 기기에서 돈다 |
| 클라우드 키 | 플래시 | 기밀성 | 우리 기기인 척할 수 있다 |
| 부팅과 업데이트를 검증할 공개키 | 플래시(지금은 없음) | 무결성 | 남이 서명한 펌웨어를 진짜로 믿는다 |
| 온도 기록과 앱 계정 | 클라우드, RAM | 기밀성 | 집이 비는 시간이 드러난다 |
| 설정 권한 | 설정 페이지 | 무결성 | 남이 Wi-Fi와 계정을 바꾼다 |
| 디버그 포트 | 기판의 핀 | 접근 자체 | 위의 것을 한꺼번에 읽고 쓴다 |

공개키는 비밀이 아닌데도 자산입니다. 남이 읽는 것은 괜찮지만 바꿔치기하면 끝이기 때문입니다. 제품에 따라 옛 버전을 거부하는 카운터, 시각, 인증서도 목록에 들어갑니다.

## 누구를 막나 — 공격자

데스크톱이나 서버와 가장 다른 점은 공격자가 **기기를 손에 쥔다**는 것입니다. 같은 제품을 하나 사면 됩니다. 이 시리즈는 공격자를 다섯 단계로 나눠 부릅니다.

| 단계 | 어디까지 오나 | 쓰는 것 |
|---|---|---|
| Level 1 | 인터넷 너머 | 열린 포트, 업데이트 경로, 클라우드 |
| Level 2 | 같은 Wi-Fi나 블루투스 범위 | 도청, 가짜 공유기, 설정 페이지 |
| Level 3 | 기기를 손에 쥠, 흔한 도구 | 드라이버, UART, 디버그 프로브, 플래시 읽기 |
| Level 4 | 손에 쥐고 전문 장비 | 전압·클록 흔들기, 전력과 전자파 측정 |
| Level 5 | 반도체 분석실 | 칩을 열어 전자현미경(SEM)과 집속 이온 빔(FIB)으로 분석 |

이 단계는 이 시리즈가 설명하려고 나눈 것이고 업계의 등급이 아닙니다. 온도계라면 Level 3까지 막고, Level 4와 5는 **막지 않는다고 적습니다**. 적지 않으면 누군가 "시큐어 부트가 있으니 다 막는다"고 읽습니다.

"Level 4를 포기한다"가 "Level 4에게 뚫려도 괜찮다"는 뜻이 되려면 조건이 하나 필요합니다. 한 대를 뚫어서 얻은 것이 다른 기기에 통하지 않아야 합니다. 이 조건이 뒤에서 순서를 가릅니다.

## 어디로 들어오나 — 신뢰 경계

이제 데이터가 흐르는 길을 그립니다. 이런 그림을 DFD(Data Flow Diagram, 데이터 흐름도)라고 합니다. 믿는 정도가 달라지는 곳에 선을 긋는데, 이 선이 **신뢰 경계**(trust boundary)입니다. 화살표가 선을 넘는 곳마다 "넘어온 것을 누가 확인하나"를 물어야 합니다.

![TH-1의 신뢰 경계 세 개. 인터넷 너머의 업데이트 서버와 클라우드에서 T1, T2, T7이, 같은 Wi-Fi의 휴대폰과 PC에서 설정 페이지로 T4, T5, T8이, 케이스를 뜯은 사람에게서 펌웨어와 플래시로 T3, T6, T9이 들어온다. 펌웨어에서 플래시로 가는 화살표에도 T3이 있다](/images/blog/embedded-security/diagrams/ch01-trust-boundaries.svg)

T로 시작하는 번호는 다음 절에서 찾을 위협입니다. 그림에서 먼저 볼 것은 **경계 3**, 케이스입니다. 데스크톱용 그림에는 보통 없는 선입니다. 케이스 안쪽의 플래시를 "우리만 쓰는 곳"으로 여기고 화살표를 그리지 않으면 T3과 T6은 목록에 오르지도 못합니다. T3은 펌웨어에서 플래시로 가는 화살표에도 있습니다. 원격 버그로 펌웨어를 차지한 사람은 케이스를 열지 않고도 플래시의 공개키를 바꿀 수 있기 때문입니다.

칩 안에도 경계가 생길 수 있습니다. 보안 영역을 나누는 칩이라면 일반 코드가 보안 서비스를 부르는 지점이 또 하나의 선입니다([Ch 4](/blog/embedded/embedded-security/chapter04-trustzone)). 경계를 넘는 화살표마다 아래처럼 묻고, 답이 없으면 위협으로 적습니다.

| 화살표 | 물을 것 | TH-1의 지금 답 |
|---|---|---|
| 업데이트 서버 → 펌웨어 | 서버가 진짜라도 이미지가 우리 것인지, 옛 버전은 아닌지 | 확인하지 않음 |
| 펌웨어 → 클라우드 | 어느 기기인지 구별되나 | 키가 모두 같아 구별 못 함 |
| 휴대폰 → 설정 페이지 | 누구인지, 길이와 형식이 맞는지 | 비밀번호만 확인, 횟수 제한 없음 |
| 케이스 밖 → 플래시 | 읽거나 쓸 수 있나 | 둘 다 됨 |

## STRIDE로 빠뜨린 것을 찾습니다

경험만으로 위협을 적으면 익숙한 것만 나옵니다. **STRIDE**는 여섯 가지 질문의 머리글자로, 빠뜨린 칸을 찾게 해 주는 점검표입니다. [Microsoft의 문서](https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats)에 정의가 있습니다.

| 글자 | 위협 | 화살표마다 묻는 말 | 흔한 대책 |
|---|---|---|---|
| S | Spoofing, 신원 위장 | 다른 누구인 척할 수 있나 | 기기 인증, 서버 인증서 확인 |
| T | Tampering, 변조 | 도중에 바꿀 수 있나 | 서명, 인증 태그 |
| R | Repudiation, 부인 | 하고도 안 했다고 할 수 있나 | 지울 수 없는 기록 |
| I | Information disclosure, 정보 노출 | 엿볼 수 있나 | 암호화, 디버그 잠금 |
| D | Denial of service, 서비스 거부 | 멈추게 할 수 있나 | 요청 횟수 제한 |
| E | Elevation of privilege, 권한 상승 | 허락받지 않은 일을 할 수 있나 | 입력 검사, 권한 분리 |

TH-1의 화살표에 여섯 질문을 던져 아홉 개를 얻었습니다.

| 번호 | 위협 | STRIDE | 단계 |
|---|---|---|---|
| T1 | 가짜 펌웨어가 업데이트로 설치됨 | T | 1 |
| T2 | 모든 기기가 같은 클라우드 키를 써서, 하나를 얻으면 전부를 위장 | S, I | 1, 3 |
| T3 | 플래시의 검증용 공개키를 바꿔 남의 펌웨어로 부팅 | T | 3 |
| T4 | 설정 페이지의 비밀번호를 여러 번 넣어 맞힘 | S | 2 |
| T5 | 긴 이름을 보내 관리자 권한을 얻음 | E | 2 |
| T6 | 디버그 포트로 펌웨어와 키를 읽음 | I | 3 |
| T7 | 클라우드로 가는 온도를 엿봄 | I | 1, 2 |
| T8 | 설정 요청을 쏟아부어 멈추게 함 | D | 2 |
| T9 | 전압을 흔들어 부팅 검증의 분기를 건너뜀 | T | 4 |

R이 비었습니다. "누가 설정을 바꿨는지 기록이 없다"를 적을 수 있지만, 가정용 온도계에서는 다툴 일이 드물다고 보고 이유와 함께 뺐습니다. 결제 단말기라면 맨 위로 올라갈 항목입니다. **빈칸은 채우는 것이 아니라 비운 이유를 적는 것입니다.** STRIDE의 글자들은 서로 겹치기도 하므로 T2가 S인지 I인지를 두고 다투지 않습니다. 목록에 올랐으면 된 것입니다.

## 점수로는 어디까지 정할 수 있나

아홉 개를 셋으로 줄일 차례입니다. 널리 알려진 방법은 **DREAD**입니다. 다섯 가지에 1~10점을 매겨 평균을 냅니다.

| 글자 | 묻는 것 | 1점 쪽 | 10점 쪽 |
|---|---|---|---|
| Damage | 성공하면 얼마나 나쁜가 | 성가신 정도 | 남의 코드가 돈다 |
| Reproducibility | 할 때마다 되는가 | 운이 따라야 함 | 늘 됨 |
| Exploitability | 얼마나 쉬운가 | 전문 장비와 시간 | 스크립트 한 줄 |
| Affected users | 한 번의 노력으로 몇 대가 당하나 | 뜯은 한 대 | 모든 기기 |
| Discoverability | 찾기 쉬운가 | 내부 사정을 알아야 함 | 이미 공개됨 |

이 방법을 책 *Writing Secure Code*에 소개한 두 사람 가운데 David LeBlanc는 2007년 글 ["DREADful"](https://learn.microsoft.com/en-us/archive/blogs/david_leblanc/dreadful)에서 평균이 문제라고 스스로 적었습니다. Damage만 1이고 나머지가 10인 성가신 문제와, Discoverability만 1이고 나머지가 10인 재앙이 똑같이 8.2점이 됩니다. 6점과 7점의 차이가 무엇인지 아무도 모른다는 말도 있습니다. 그는 높음·중간·낮음만 매기고 피해를 무겁게 치는 다른 계산법을 제안하면서, 자기 회사에서도 널리 쓰지 않는다고 덧붙였습니다.

TH-1의 Affected users는 이렇게 매겼습니다. 케이스를 뜯어야 하는 T3, T6, T9는 1점입니다. T4, T5, T8은 뜯지 않고 옆집으로 옮겨 다닐 수 있어 3~4점입니다. T1과 T2는 모든 기기에 닿으므로 10점입니다.

그렇다면 점수는 어디까지 믿을 수 있을까요? [글 끝의 `rank.py`](#전체-코드)로 세 가지를 비교했습니다. 평균, LeBlanc의 계산법, 그리고 **모든 점수를 1점이나 2점씩 무작위로 흔들었을 때 상위 셋에 드는 비율**입니다. 옆 사람이 매겼다면 그 정도는 달랐을 테니까요.

```bash
python3 rank.py
```

```text
threat                         average  LeBlanc  top3 +-1  top3 +-2
T1 fake firmware update            8.6        8      100%      100%
T2 one cloud key for all           7.6        6       99%       87%
T4 guessed setup password          7.0        8       76%       58%
T7 temperature overheard           6.4        6       10%       20%
T8 setup page flooded              6.4        6       10%       15%
T5 long name gives admin           6.2        5        4%       12%
T6 firmware read by debugger       6.0        6        2%        6%
T3 boot public key replaced        5.8        5        0%        2%
T9 boot check glitched             3.6        2        0%        0%
```

네 부분으로 읽습니다.

- **T1과 T2는 흔들어도 거의 늘 상위 셋에 듭니다.** 2점씩 흔들었을 때 T2가 87%입니다. 여기서는 토론을 멈추고 일을 시작하면 됩니다.
- **셋째 자리는 점수로 정할 수 없습니다.** 평균은 T4가 셋째지만 2점씩 흔들면 58%만 상위 셋에 남습니다. 나머지는 주로 T5, T6, T7, T8이 나눠 가집니다.
- **T9는 어떻게 흔들어도 올라오지 않습니다.** 막지 않는 위협의 후보입니다.
- **T3은 여덟째입니다.** 피해는 T1과 같은 10점인데, 뜯은 한 대에만 통해서 평균이 내려갔습니다. LeBlanc가 걱정한 대로 큰 피해가 평균에 가려졌습니다. 이 순위를 그대로 믿을지는 점수 밖에서 따져야 합니다.

LeBlanc의 계산법에도 정할 것이 남습니다. 몇 점부터 "높음"인지입니다. 여기서는 8점으로 했는데, 9점으로 바꾸면 성가신 정도인 T8이 T1, T6과 나란히 맨 위로 올라옵니다. T3은 7점, 8점, 9점 가운데 무엇으로 나눠도 맨 위에 오지 않습니다.

점수는 확실한 위와 아래를 가르는 데 쓰고, 나머지는 다른 질문으로 정합니다.

## 나머지를 가르는 두 질문

기기를 팔아서 남의 손에 넘기는 제품에는 점수표에 없는 질문이 둘 있습니다.

1. **한 대에서 성공하면 나머지에도 통하나요?** 공격자는 한 대를 사서 몇 달이고 뜯어볼 수 있습니다. 거기서 얻은 것이 모든 기기에 통하면, 한 번의 어려운 공격이 쉬운 대량 공격으로 바뀝니다.
2. **출고한 뒤에도 고칠 수 있나요?** 서버의 버그는 오늘 고치면 되지만, 공장에서 넣는 키와 퓨즈는 이미 팔린 기기에서 바꾸기 어렵습니다.

| 위협 | 한 대의 성공이 | 출고 뒤에 고치려면 |
|---|---|---|
| T1 가짜 펌웨어 | 모든 기기에 통함 | 검증 코드를 업데이트로 넣을 수는 있지만, 그 업데이트가 진짜인지 확인할 방법이 없음 |
| T2 같은 클라우드 키 | 모든 기기에 통함 | 새 키를 나눠 주려 해도 누가 진짜 기기인지 구별할 수 없음 |
| T3 공개키 바꾸기 | 뜯은 한 대. 플래시를 쓸 수 있는 원격 버그와 합치면 여러 대에 눌러앉음 | 키의 해시를 퓨즈에 굽는 일. 업데이트로 구울 수 있는 칩이라도, 그 전에 키가 바뀐 기기는 남의 키를 굽게 됨 |
| T4 비밀번호 맞히기 | 그 집 한 대. 비밀번호를 일련번호에서 만들었다면 모두 | 횟수 제한은 업데이트로 추가 가능 |
| T5 긴 이름으로 관리자 권한 | 그 집 한 대. 같은 버그는 모든 기기에 있음 | 길이 확인은 업데이트로 추가 가능 |

**큰 작업 셋은 T1, T2, T3입니다.** T1과 T2는 점수로도, 두 질문으로도 위에 있습니다. T3은 점수가 고른 것이 아니라 우리가 올린 것입니다. 첫 질문에서는 약하지만 피해가 가장 크고, 출고 뒤에 고치기 어렵습니다. 그리고 T1의 서명 검사는 플래시의 공개키를 믿으므로, 그 키가 바뀐 기기에서는 T1의 대책도 소용이 없습니다. 다른 팀이 "뜯은 한 대는 포기하자"고 정하면 T3은 빠질 수 있습니다. 그때는 그 판단을 막지 않는 위험으로 적습니다.

T4와 T5는 큰 작업이 아니고 업데이트로도 고칠 수 있습니다. 그래서 **T1을 먼저 막아 업데이트를 믿을 수 있다면** 첫 업데이트로 미룰 수도 있습니다. 다만 두 경우에는 출고 전으로 옵니다.

- **ETSI EN 303 645를 지킨다고 적는 제품.** 이 [소비자 IoT 표준 V3.1.3](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/03.01.03_60/en_303645v030103p.pdf)은 네트워크로 비밀번호를 끝없이 맞혀 보지 못하게 하는 것(5.1-5)과 사용자 화면과 네트워크로 들어온 입력을 검사하는 것(5.13-1A, 5.13-1B)을 필수로 둡니다. 5.1-5에는 기기의 자원이 모자라 구현할 수 없을 때의 예외가 있습니다. TH-1을 EU와 영국에 파는 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 계획에서 이 표준을 쓴다면 T4와 T5도 출고 전입니다.
- **라벨의 비밀번호를 일련번호에서 계산해 낸 제품.** 규칙이 한 번 알려지면 모든 기기가 뚫리고 라벨은 다시 붙일 수 없습니다. 비밀번호를 무작위로 만드는 일은 언제나 출고 전에 합니다.

### 순위가 낮은 T6이 T2의 문입니다

T6, 디버그 포트로 읽기는 표에서 거의 끝에 있습니다. 읽힌 것은 한 대뿐이니까요. 그런데 그 한 대의 플래시에 **모든 기기가 함께 쓰는 키**가 들어 있습니다. T6으로 키를 읽고 T2로 전체를 위장하는 두 걸음짜리 공격입니다. 위협을 한 줄씩 채점하는 방법은 이런 연결을 보지 못합니다.

그래서 목록을 만든 뒤에는 거꾸로 묻습니다. **이 위협이 성공하면 다른 줄의 무엇이 쉬워지나요?** TH-1에서는 연결을 두 군데에서 끊을 수 있습니다.

- 기기마다 다른 키를 넣으면 T6으로 얻는 것은 그 한 대의 키뿐입니다. 표의 점수도 달라집니다. T2의 피해를 8에서 4로, 영향받는 기기를 10에서 1로 내리면 평균은 7.6에서 5.0이 됩니다(계산값).
- 디버그 포트를 잠그면 읽기가 어려워집니다. 다만 잠금은 Level 3을 막는 것이고, 칩마다 뚫린 사례가 있는지는 따로 봐야 합니다.

둘 중 하나만 고른다면 앞의 것입니다. 잠금이 뚫려도 피해가 한 대에 머물기 때문입니다.

디버그 포트 잠금은 큰 작업 셋에 넣지 않았지만 출고 전에 합니다. 공장 공정에 한 단계를 더하는 작은 일이기 때문입니다. 나중에 업데이트로 잠글 수 있는 칩도 있습니다. 그래도 미루지 않는 이유는, 업데이트가 닿기 전에 뜯긴 기기의 키는 이미 새어 나갔기 때문입니다. **값싸고, 늦으면 되찾을 수 없는 것을 지키는 일은 순위와 상관없이 먼저 합니다.** ETSI EN 303 645도 디버그 단자를 끄거나 인증으로 막는 것을 필수로 둡니다(5.6-4A).

> ⚠️ 디버그 잠금의 가장 높은 단계는 되돌릴 수 없는 칩이 있습니다. STM32L5는 옵션 바이트의 RDP(Read-out Protection) Level 2를 켜면 [Level 1이나 0으로 돌아갈 수 없습니다](https://github.com/STMicroelectronics/stm32l5xx-hal-driver/blob/8a45ae313e26ff92273fbaee75275b191c3bb81e/Inc/stm32l5xx_hal_flash.h#L278-L283). 업데이트와 복구가 디버거 없이 되는지 확인한 뒤, 버려도 되는 보드에서 먼저 해 봅니다. 값과 주의할 점은 [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot#stm32의-rdp는-서명-검증이-아니다)에 있습니다.

## 고른 것을 시험할 수 있게 적습니다

"시큐어 부트 적용"은 했는지 안 했는지 다투게 되는 문장입니다. 공격을 그대로 해 보고 거부하는지를 적으면 판정할 수 있습니다.

| 위협 | 대책 | 통과 조건 | 자세히 |
|---|---|---|---|
| T1 | 이미지 서명과 버전 확인 | 1비트를 바꾼 이미지, 다른 키로 서명한 이미지, 옛 버전을 모두 거부하고 원래 펌웨어로 계속 동작 | [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update) |
| T2 | 기기마다 다른 키 | A 기기에서 꺼낸 키로 B인 척 접속하면 클라우드가 거부. A만 따로 차단 가능 | 키를 넣는 공장 공정과 클라우드의 기기 등록 |
| T3 | 공개키 해시를 퓨즈에 고정 | 플래시의 공개키를 바꾸고 그 짝으로 서명한 이미지로 부팅하면 거부 | [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot) |
| T6 | 디버그 포트 잠금 | 생산이 끝난 기기에 프로브를 꽂아 플래시를 읽으면 거절 | [Ch 9](/blog/embedded/embedded-security/chapter09-firmware-analysis) |
| T4 | 틀린 횟수 제한 | 열 번 틀린 뒤에는 맞는 비밀번호도 정한 시간 동안 거부 | 표준을 쓰면 출고 전, 아니면 첫 업데이트 |
| T5 | 입력 길이 확인 | 정한 길이보다 1바이트 긴 이름을 거부하고 설정을 바꾸지 않음 | T4와 같은 때 |
| T9 | 막지 않음 | 한 대가 뚫려도 다른 기기의 키가 나오지 않음(T2의 시험으로 확인) | [Ch 7](/blog/embedded/embedded-security/chapter07-side-channel) |

마지막 줄처럼 막지 않는 것도 적습니다. 이것이 **잔여 위험**입니다. T7과 T8은 구현하면서 함께 처리할 항목으로 남깁니다. T7은 TLS로 막되 서버 인증서까지 확인합니다. 확인하지 않으면 가짜 서버와 암호 통신을 할 뿐입니다. 다른 인증서를 단 서버에 접속을 거부하는지도 시험합니다. 이렇게 "고르지 않음"과 "안 함"을 구별해 두어야 합니다. T5를 잊으면 무슨 일이 생기는지는 [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)에서 봅니다.

## 대책이 칩에 들어가는지 봅니다

T1과 T3은 서명 검증이 필요하고 T7은 AES가 필요합니다. 고른 대책이 플래시와 RAM에 들어가지 않으면 순서를 다시 정해야 하므로 먼저 재 봅니다. 순서를 정하는 방법만 필요하다면 이 절은 건너뛰어도 됩니다. [Mbed TLS 3.6.4](https://github.com/Mbed-TLS/mbedtls/tree/c765c831e5c2a0971410692f92f7a81d6ec65ec2)를 Cortex-M4용으로 컴파일한 오브젝트의 크기입니다(`arm-none-eabi-gcc` 14.2.1, `-Os`).

| 하는 일 | 모듈 | 플래시 (B) | RAM (B) |
|---|---|---:|---:|
| AES | `aes`, 기본 설정 | 8,057 | 8,748 |
| | `aes`, `MBEDTLS_AES_ROM_TABLES` | 16,253 | 0 |
| | 위에 `MBEDTLS_AES_FEWER_TABLES` 추가 | 10,129 | 0 |
| AES-GCM | `gcm` | 5,675 | 0 |
| 해시 | `sha256` | 3,482 | 0 |
| ECDSA P-256 | `ecdsa`, `ecp`, `bignum`, `bignum_core`, 곡선은 P-256만 | 25,959 | 30 |
| | 위의 `ecp_curves`를 기본 설정(곡선 전체)으로 | 58,185 | 30 |
| RSA | `rsa`, `rsa_alt_helpers`, `bignum`, `bignum_core` | 22,938 | 0 |

설정 두 줄이 결과를 크게 바꿉니다. AES는 기본 설정에서 실행 중에 표를 만들어 RAM 8,748바이트(약 8.5 KB)를 쓰는데, 표를 플래시에 두면 0이 됩니다. RAM이 20 KB인 칩이라면 이 한 줄이 되고 안 되고를 정합니다. 쓰지 않는 타원 곡선을 빼면 플래시 32 KB가 줄어듭니다. ECDSA와 RSA의 코드 크기는 비슷하고, 차이는 [서명의 크기](/blog/embedded/embedded-security/chapter02-secure-boot#서명이-차지하는-자리)에서 납니다.

링크하기 전의 크기라서 완성된 이미지에서는 쓰지 않는 함수만큼 더 줄어듭니다. 실행 시간과 스택은 들어 있지 않습니다. 들어가지 않는다고 바로 포기하지 말고, 칩의 부트 ROM이 서명 검증을 대신해 주는지부터 봅니다.

## 뜯어야만 보이는 공격

손에 쥔 공격자가 쓰는 길은 따로 적어 두지 않으면 회의에서 빠집니다. 내 제품에 해당하는 줄이 있는지 확인합니다.

| 길 | 무슨 일이 생기나 | 단계 | 대책의 방향 |
|---|---|---|---|
| 디버그 포트와 UART | 메모리를 읽고 쓰거나 콘솔에 들어감 | 3 | 양산에서 잠그고 실제로 잠겼는지 읽어 확인 |
| 외부 저장장치 바꿔 끼우기 | SD 카드를 PC에서 고쳐 되돌려 놓음 | 3 | 내용 검증([dm-verity](https://www.kernel.org/doc/html/v6.12/admin-guide/device-mapper/verity.html) 등). 디스크 암호화만으로는 바뀐 것을 알아채지 못할 수 있음 |
| 전압·클록 흔들기(glitch) | 서명이 맞는지 보는 `if` 하나를 건너뜀 | 4 | 두 번 확인하는 코드만으로는 부족함. [Ch 7](/blog/embedded/embedded-security/chapter07-side-channel)처럼 출고할 바이너리에서 명령을 하나씩 건너뛰어 시험 |
| 전력과 전자파 측정 | 계산 중의 소비 전력에서 키를 추정 | 4 | 마스킹, 키를 기기마다 다르게 |
| 전원을 끈 DRAM 읽기 | 잔상처럼 남은 키를 읽음 | 4 | 쓴 키를 바로 지움 |

마지막 줄은 뜻밖일 수 있습니다. DRAM은 전원을 꺼도 바로 비지 않습니다. [2008년의 실험](https://www.usenix.org/legacy/event/sec08/tech/full_papers/halderman/halderman.pdf)에서는 보통 온도에서도 다 지워지는 데 빠른 것은 약 2.5초, 느린 것은 평균 35초가 걸렸고, 영하 50도쯤으로 식히면 10분 뒤에도 1%가 채 지워지지 않았습니다. 외부 DRAM을 쓰는 Linux 보드라면 해당하고, 칩 안의 SRAM만 쓰는 TH-1에는 그대로 적용할 수 없는 수치입니다.

## 이 방법이 틀리는 때

- **목록에 없는 위협은 점수도 없습니다.** 위의 아홉 개에도 빠진 것이 둘 있습니다.
  - **설정 페이지의 도청.** 80번 포트의 HTTP는 암호화되지 않으므로, 같은 Wi-Fi에서 엿듣는 사람은 비밀번호를 맞힐 필요 없이 그대로 읽습니다. T4의 횟수 제한은 여기에 소용이 없습니다. 설정 페이지를 HTTPS로 바꾸거나, 기기에 직접 연결한 짧은 시간에만 설정을 받습니다.
  - **서명용 개인키의 유출.** 기판에 없는 키라서 그림에도 없습니다. 이 키가 회사의 빌드 서버에서 새면 T1의 검사를 통과하는 가짜 펌웨어를 만들 수 있습니다. 개인키를 따로 보관하고, 예비 키의 해시를 [퓨즈에 함께 구워](/blog/embedded/embedded-security/chapter02-secure-boot#퓨즈를-굽기-전에) 바꿀 길을 남깁니다.
- **한 대의 피해가 큰 제품에는 첫 질문이 약합니다.** 현관 잠금장치나 의료기기는 한 대만 뚫려도 사람이 다칩니다. 이때는 "나머지에도 통하나"보다 Damage를 먼저 보고, 한 대만 노리는 T4나 T9도 위로 올립니다.
- **흔들어 본 결과는 처음 점수에 달려 있습니다.** 모두가 T2를 모르고 낮게 매겼다면 아무리 흔들어도 올라오지 않습니다. 이 계산은 점수의 떨림만 보여 주고, 함께 틀린 판단은 보여 주지 않습니다.
- **출고 뒤에 고칠 수 있다는 말에는 조건이 있습니다.** 사용자가 업데이트를 켜 두었고, 기기가 인터넷에 붙어 있고, 업데이트 경로가 안전해야 합니다. 인터넷에 붙지 않는 제품이라면 T4와 T5도 출고 전으로 옵니다.
- **이미 공격이 벌어지고 있으면 순서가 바뀝니다.** 그때는 점수보다 지금 새는 곳을 먼저 막습니다.

위협 모델은 한 번 쓰고 끝나지 않습니다. 새 화살표가 생길 때, 곧 블루투스를 붙이거나 앱에 기능을 더하거나 키를 넣는 공장이 바뀔 때 그림부터 다시 봅니다.

## 자주 하는 실수

위협 모델을 처음 쓸 때 표가 있어도 결론이 흐려지는 이유는 대개 다음 다섯 가지입니다.

| 실수 | 왜 문제인가 | 대신 |
|---|---|---|
| "AES를 쓰자"로 시작 | 무엇을 누구에게서 지키는지 정하지 않아 끝났는지도 모름 | 자산 표부터 |
| 플래시 안은 안전하다고 봄 | 케이스는 드라이버로 열림 | 경계 3을 그림 |
| 모든 공격자를 막는다고 적음 | 비용이 끝이 없고 실제로는 거짓말이 됨 | 막지 않는 단계를 적음 |
| 평균이 높은 셋을 그대로 고름 | 셋째 자리는 점수를 흔들면 바뀌고, 피해가 큰 T3은 여덟째로 밀림 | 두 질문으로 정하고 이유를 적음 |
| 잠금 설정이 스크립트에 있으니 됐다고 봄 | 생산 라인에서 실제로 적용됐는지는 다른 문제 | 완성된 기기에서 읽어 확인 |

## 정리

- TH-1의 셋은 **T1 이미지 서명, T2 기기마다 다른 키, T3 퓨즈에 고정한 공개키**입니다. 여기에 값싼 T6 디버그 잠금을 공장 공정에 더합니다. T4와 T5는 ETSI EN 303 645를 쓰면 출고 전, 아니면 첫 업데이트입니다.
- 자산, 공격자, 신뢰 경계, STRIDE는 빠뜨린 위협을 찾는 도구입니다. 빈칸에는 비운 이유를 적습니다.
- 점수는 확실한 위와 아래를 가릅니다. 셋째 자리는 흔들렸고, 피해가 큰 T3은 여덟째로 밀렸습니다.
- 나머지는 "한 대의 성공이 나머지에도 통하나"와 "출고 뒤에 고칠 수 있나"로 정하고, 위협끼리 이어지는 길도 봅니다.
- 고른 것은 공격을 해 보는 시험으로, 고르지 않은 것은 잔여 위험으로 적습니다.

다음은 [Ch 2: Secure Boot 분석](/blog/embedded/embedded-security/chapter02-secure-boot)입니다. 셋 가운데 가짜 펌웨어와 공개키 바꾸기를 부팅에서 어떻게 막는지, 작은 부트 ROM에 검사를 하나씩 더해 가며 봅니다.

## 관련 항목

- [Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone): 칩 안에 신뢰 경계를 하나 더 만드는 방법
- [Ch 8: IoT 보안 표준](/blog/embedded/embedded-security/chapter08-iot-standards): 같은 TH-1에 법이 요구하는 것과 이 위험 평가의 쓰임
- [Practical RTOS Internals 4-11: TrustZone과 TF-M](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm): 태스크와 보안 영역 사이의 경계

## 근거 자료

- D. LeBlanc, ["DREADful"](https://learn.microsoft.com/en-us/archive/blogs/david_leblanc/dreadful)(2007): DREAD의 계산, 평균의 약점, `rank.py`에 옮긴 다른 계산법
- [ETSI EN 303 645 V3.1.3](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/03.01.03_60/en_303645v030103p.pdf)(2024-09): 조항 5.1-5, 5.6-4A, 5.13-1A, 5.13-1B
- Microsoft, [STRIDE의 정의](https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats)
- Halderman 외, ["Lest We Remember"](https://www.usenix.org/legacy/event/sec08/tech/full_papers/halderman/halderman.pdf)(USENIX Security 2008): DRAM에 남는 데이터

## 전체 코드

`rank.py`는 Python 3만 있으면 됩니다. 난수의 시작값을 고정해 두어 같은 결과가 나옵니다. `THREATS`의 숫자를 자기 제품의 것으로 바꿔 씁니다. LeBlanc의 글에는 높음·중간·낮음을 몇 점에서 나누는지가 없으므로, 8점 이상과 4점 이상이라는 경계는 이 글이 정했습니다. 위쪽 경계를 7~9점, 아래쪽을 3~5점으로 바꾼 아홉 조합 가운데 T1이 맨 위(공동 포함)에 오지 못한 것은 9점과 3점일 때 하나였습니다.

<details>
<summary>rank.py — 평균과 LeBlanc 계산법, 점수를 흔들었을 때의 상위 셋</summary>

```python title="rank.py"
#!/usr/bin/env python3
"""Rank the TH-1 threats three ways. usage: python3 rank.py [TRIALS]"""
import random, sys

# name: damage, reproducibility, exploitability, affected users, discoverability (1-10, our estimate)
THREATS = {
    "T1 fake firmware update":     (10, 9, 6, 10, 8),
    "T2 one cloud key for all":    ( 8, 9, 5, 10, 6),
    "T3 boot public key replaced": (10, 9, 4,  1, 5),
    "T4 guessed setup password":   ( 6, 9, 8,  4, 8),
    "T5 long name gives admin":    ( 7, 9, 6,  4, 5),
    "T6 firmware read by debugger":( 4, 9, 7,  1, 9),
    "T7 temperature overheard":    ( 2, 9, 7,  6, 8),
    "T8 setup page flooded":       ( 2, 9, 9,  3, 9),
    "T9 boot check glitched":      ( 7, 4, 2,  1, 4),
}
TOP = 3

def average(s):
    return sum(s) / 5

def leblanc(s):
    """D. LeBlanc, "DREADful": severity 1-5 plus a priority boost 0-4."""
    d, r, e, a, di = (3 if x >= 8 else 2 if x >= 4 else 1 for x in s)   # the cut points are ours
    severity = d + (2 if r + a > 4 else 1 if r + a > 3 else 0)
    boost = {(3, 3): 4, (2, 3): 3, (1, 3): 2, (2, 2): 1}.get(tuple(sorted((e, di))), 0)
    return severity + boost

def top(scores):
    return sorted(scores, key=scores.get, reverse=True)[:TOP]

def main():
    trials = int(sys.argv[1]) if len(sys.argv) > 1 else 10000
    rng = random.Random(1)
    share = {}
    for wobble in (1, 2):                          # every score may be off by this much
        hits = dict.fromkeys(THREATS, 0)
        for _ in range(trials):
            noisy = {n: average([min(10, max(1, x + rng.randint(-wobble, wobble))) for x in s])
                     + rng.random() * 1e-6 for n, s in THREATS.items()}      # break ties by chance
            for n in top(noisy):
                hits[n] += 1
        share[wobble] = {n: 100 * h / trials for n, h in hits.items()}
    print(f"{'threat':30}{'average':>8}{'LeBlanc':>9}{'top3 +-1':>10}{'top3 +-2':>10}")
    for n, s in sorted(THREATS.items(), key=lambda kv: -average(kv[1])):
        print(f"{n:30}{average(s):8.1f}{leblanc(s):9}{share[1][n]:9.0f}%{share[2][n]:9.0f}%")

main()
```

</details>

`sizes.sh`는 앞의 크기 표를 만듭니다. 라이브러리를 푼 폴더를 인자로 줍니다. 출력의 `text`가 플래시, `bss`가 RAM입니다.

<details>
<summary>sizes.sh — Mbed TLS 모듈의 크기</summary>

```bash title="sizes.sh"
#!/bin/bash
# usage: ./sizes.sh MBEDTLS_DIR      object sizes of the crypto modules for a Cortex-M4
set -eu
cd "$1"; O=$(mktemp -d)
cc() { arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections -Iinclude -Ilibrary "$@"; }
for f in aes gcm sha256 bignum bignum_core ecp ecp_curves ecdsa rsa rsa_alt_helpers; do
    cc -c library/$f.c -o $O/$f.o
done
cc -DMBEDTLS_AES_ROM_TABLES -c library/aes.c -o $O/aes_rom.o
cc -DMBEDTLS_AES_ROM_TABLES -DMBEDTLS_AES_FEWER_TABLES -c library/aes.c -o $O/aes_rom_fewer.o
{   echo '#include "mbedtls/mbedtls_config.h"'
    grep -o 'MBEDTLS_ECP_DP_[A-Z0-9]*_ENABLED' include/mbedtls/mbedtls_config.h | sort -u |
        grep -v SECP256R1 | sed 's/^/#undef /'
} > $O/p256.h
cc -DMBEDTLS_CONFIG_FILE="\"$O/p256.h\"" -c library/ecp_curves.c -o $O/ecp_curves_p256.o
cd $O && arm-none-eabi-size *.o
```

</details>
