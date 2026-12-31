---
title: "IoT 보안 표준 비교 — ETSI EN 303 645·IEC 62443·NIST 8259·EU CRA"
slug: "embedded/embedded-security/chapter08-iot-standards"
date: 2026-05-21T09:08:00
description: "Wi-Fi 온도계를 EU와 영국에 팔려면 어떤 법이 적용되고 펌웨어 개발자는 무엇을 증거로 내야 할까요? RED·CRA·PSTI의 적용 시점을 따라가며 출고 이미지를 검사하고, 스크립트가 답할 것과 사람이 답할 것을 나눕니다."
tags: [IoT, ETSI, iec-62443, NIST, CRA, Standards]
series: "Embedded Security"
seriesOrder: 8
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **같은 온도계라도 언제, 어디에 내놓느냐에 따라 적용되는 법이 바뀝니다.** 펌웨어 개발자가 할 일은 법 문장을 출고 이미지에 물을 수 있는 질문으로 바꾸고, 그 답을 이미지와 묶어 증거로 남기는 것입니다. 이 글은 일부러 아홉 군데를 틀린 온도계 이미지를 만들어 검사하면서, 스크립트가 답할 수 있는 것과 사람이 답해야 하는 것을 나눕니다.

## 온도계 하나를 팔려는데 문서가 일곱 개입니다

[Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)에서 무엇을 지킬지 정했고, [Ch 7](/blog/embedded/embedded-security/chapter07-side-channel)까지 그것을 지키는 장치를 하나씩 봤습니다. 이제 바깥에서 질문이 들어옵니다. 영업 담당자가 메일을 전달합니다. "EU 유통사가 EN 18031과 CRA 대응 자료를 달라고 합니다. 영국 쪽은 PSTI 문서가 없으면 못 받는답니다. 언제까지 되나요?"

검색하면 ETSI, IEC, NIST, CRA, RED, PSTI, KISA 같은 이름이 한꺼번에 나옵니다. 표로 나란히 비교해도 월요일에 무엇을 해야 하는지는 나오지 않습니다. 그래서 이 글은 제품 하나를 정하고 끝까지 따라갑니다.

**Wi-Fi 온도계 TH-1을 2027년 3월부터 EU와 영국의 소비자에게 팔려고 합니다. 어떤 법이 적용되고, 펌웨어 개발자는 언제까지 무엇을 증거로 내야 할까요?**

이 글은 기기의 보안 요구만 봅니다. 앱 계정의 개인정보(GDPR)와 기기 데이터 접근(EU Data Act)은 따로 확인해야 합니다.

TH-1의 조건은 이렇습니다.

| 항목 | 값 |
|------|------|
| 연결 | Wi-Fi로 인터넷에 붙고, 앱 계정과 우리 회사 클라우드를 씀 |
| 설정 | 기기가 여는 웹 페이지(80번 포트), 라벨에 적힌 비밀번호 |
| 판매 | 2027-03-01 첫 출고, 2028-02-28 마지막 출고 |
| 업데이트 지원 | 2033년 3월까지 |

답의 뼈대는 이렇습니다. 첫 판매일인 2027-03-01 전에 EU에는 RED의 EU DoC(적합성 선언서)와 기술 문서, CRA 14조의 보고 담당자를 갖추고, 영국에는 PSTI의 적합성 선언서와 지원 종료일 공개를 갖춥니다. 2027-12-11부터 EU에 내놓는 기기는 CRA 전체를 따릅니다. 약어와 근거는 차례로 설명하고, 전체 표는 [순서와 멈춰야 할 조건](#순서와-멈춰야-할-조건)에 있습니다.

이 글은 법률 조언이 아닙니다. 조문을 읽고 개발 작업으로 옮기는 방법을 보여 줄 뿐이고, 우리 제품이 어느 분류인지와 어떤 평가 절차를 밟을지는 법률 전문가와 인증기관이 확인해야 합니다. 그 경계가 어디인지는 뒤의 검사 결과에서 다시 나눠 봅니다.

## 어떤 문서가 적용되나

### 법, 표준, 지침, 인증은 하는 일이 다릅니다

일곱 이름이 헷갈리는 까닭은 종류가 다른 문서를 한 줄에 세우기 때문입니다. 법은 지키지 않으면 팔 수 없습니다. 표준은 법을 지켰음을 입증하는 방법 가운데 하나이고, 지침은 참고 자료이며, 인증은 정해진 범위를 시험받았다는 기록입니다.

| 문서 | 종류 | 대상 | TH-1에는 |
|------|------|------|------|
| RED(Radio Equipment Directive) 2014/53/EU와 위임규정 2022/30 | EU 법 | 무선기기 | 적용 |
| CRA(Cyber Resilience Act), 규정 2024/2847 | EU 법 | 디지털 요소가 있는 제품 | 시기에 따라 일부 또는 전체 적용 |
| PSTI Act(Product Security and Telecommunications Infrastructure Act) 2022와 2023년 규정 | 영국 법 | 소비자용 연결 제품 | 적용 |
| ETSI EN 303 645 | 표준 | 소비자 IoT | PSTI 일부를 입증하는 방법, 설계 점검표 |
| IEC 62443 | 표준 | 산업 자동화·제어 시스템 | 산업용으로 바꿀 때 |
| NIST IR 8259 계열, IR 8425 | 지침 | IoT 제조사와 소비자 제품 | 미국 판매를 준비할 때 참고 |
| KISA IoT 보안인증 | 인증 | IoT 제품과 연동 앱 | 한국에서 인증을 받을 때 |

차량이면 여기에 UN R155와 R156이 더해집니다. 산업용과 차량용, 미국과 한국은 [뒤에서](#제품이나-시장이-바뀌면) 따로 봅니다.

### EU — RED에서 CRA로 넘어갑니다

TH-1에는 무선 송수신기가 있으므로 RED가 적용됩니다. RED 3조 3항에는 원래 (d) 네트워크에 해를 주지 않을 것, (e) 개인정보를 보호할 것, (f) 사기를 막을 것이라는 요구가 있고, 어떤 기기에 적용할지는 위임규정이 정합니다. [위임규정 (EU) 2022/30](http://data.europa.eu/eli/reg_del/2022/30/oj) 1조에 TH-1을 대어 보면 다음과 같습니다.

| RED 3조 3항 | 위임규정의 조건 | TH-1 |
|------|------|------|
| (d) 네트워크 보호 | 직접이든 다른 장비를 거치든 인터넷으로 통신 | 해당 |
| (e) 개인정보 보호 | 개인정보나 트래픽·위치 데이터를 처리할 수 있음 | 앱 계정과 연결되므로 해당한다고 보고 확인 |
| (f) 사기 방지 | 돈이나 가상 화폐를 옮길 수 있음 | 해당 없음 |

조화표준(harmonised standard)은 EU 집행위원회의 요청으로 만들어 관보에 이름을 올린 표준입니다. 이 표준대로 만들면 법의 해당 요구를 지킨 것으로 추정해 주므로, 무선기기의 보안 요구를 제조사가 스스로 평가할 수 있습니다. 추정을 받지 못하면 정부가 지정한 외부 평가 기관인 인증기관(notified body)을 거쳐야 할 수 있습니다. 조화표준을 쓰지 않거나 일부만 쓴 경우의 절차는 RED 17조 4항이 정합니다.

RED의 이 요구를 지켰음을 입증할 때 흔히 쓰는 것이 EN 18031 시리즈입니다. -1이 (d), -2가 (e), -3이 (f)에 대응합니다. 그런데 EN 18031은 **제한이 붙은 채** 관보에 실렸습니다. [이행결정 (EU) 2025/138](http://data.europa.eu/eli/dec_impl/2025/138/oj)에 따르면, 이 표준을 적용하면서 사용자가 비밀번호를 설정해 쓰지 않아도 되게 두면 추정 효과가 없습니다. TH-1은 라벨에 적힌 비밀번호를 쓰므로 비밀번호 없이 들어갈 수는 없습니다. 다만 사용자가 비밀번호를 직접 정하지 않는 이 방식이 제한에 걸리지 않는지는 뒤의 증거 표에서 `radio` 줄에 적어 인증기관에 확인합니다.

TH-1의 설정 화면에 "비밀번호 없이 계속" 단추를 하나 넣는 순간, 자체 평가로 끝날 일이 인증기관을 거치는 일로 바뀔 수 있습니다. 화면 설계가 평가 절차를 바꾸는 예이므로, 개발자가 먼저 알아채야 합니다.

이 보안 요구는 끝나는 날이 정해져 있습니다. [위임규정 (EU) 2026/339](http://data.europa.eu/eli/reg_del/2026/339/oj)가 2022/30을 2027-12-11부로 폐지하고, 같은 날부터 CRA가 그 자리를 맡습니다. RED의 나머지 요구, 곧 안전과 전자파와 무선 스펙트럼은 그대로 남습니다.

CRA는 무선기기만 보지 않습니다. EU 시장에 내놓고 기기나 네트워크와 데이터를 주고받는 제품이면 대상이고, Wi-Fi를 쓰는 TH-1도 들어갑니다. 연결이 직접이든 간접이든 같습니다. 영리 활동으로 내놓지 않는 제품은 대상이 아니고, 의료기기, 차량, 항공 인증 제품처럼 다른 EU 법이 이미 다루는 것도 빠집니다(2조).

### 영국 — 세 가지 요구와 SoC

영국의 PSTI 제도는 2024-04-29부터 시행 중입니다. [2023년 규정](https://www.legislation.gov.uk/uksi/2023/1007/contents)의 별표 1이 요구하는 것은 세 가지입니다. 여기서는 그레이트브리튼 판매를 다룹니다. 북아일랜드에 내놓는 제품은 별표 3의 1항에 따라 EU 법이 대신 적용될 수 있어 따로 확인합니다.

| 요구 | 준비할 증거 | 실패 예 |
|------|------|------|
| 비밀번호(1항) | 제품마다 고유하거나 사용자가 정한 값, 만든 방법 | 전 제품 공통 `admin`, 번호만 늘린 값, 공개 정보나 일련번호에서 만든 값 |
| 보안 문제 신고(2항) | 연락처, 수신 확인과 처리 상태를 언제 알려 주는지 | 메일 주소만 있고 답을 언제 주는지 없음 |
| 보안 업데이트 기간(3항) | 종료일이 들어간 지원 기간 공개 | 종료일이 없거나 판매 페이지와 다름, 공개한 뒤에 줄임 |

일련번호 같은 고유 식별자에서 비밀번호를 만드는 방법이 완전히 막힌 것은 아닙니다. 업계에서 인정하는 암호화나 키를 쓰는 해시로 만들면 됩니다. 키 없는 해시는 안 됩니다. 이 차이는 뒤의 실험에서 스크립트가 놓치는 자리로 다시 나옵니다.

제조사는 여기에 SoC(Statement of Compliance)나 그 요약본을 붙여야 합니다. 이 글의 SoC는 칩(System on Chip)이 아니라 이 선언서입니다. [뒤에 나오는 라벨 예외](#한국--kisa-iot-보안인증)가 아니면 이것 없이 제품을 내놓을 수 없고(PSTI Act 9조), 들어갈 항목은 [규정의 별표 4](https://www.legislation.gov.uk/uksi/2023/1007/schedule/4)가 정합니다. 제품 종류와 배치, 제조사 이름과 주소, 지원 기간, 서명한 사람과 날짜 등입니다. [정부 안내](https://www.gov.uk/government/publications/the-uk-product-security-and-telecommunications-infrastructure-product-security-regime)는 종이가 아니라 디지털 문서여도 된다고 설명합니다. PSTI는 지원 기간을 몇 년으로 하라고 정하지 않습니다. 제조사가 정해서 공개하고, 공개한 뒤에는 줄이지 못합니다.

ETSI EN 303 645의 해당 조항을 따르면 세 요구를 지킨 것으로 봐 주는 길도 있습니다(별표 2). 이때 별표가 가리키는 판은 최신판이 아니라 **V2.1.1(2020-06)** 이므로 SoC에 표준을 적을 때 판 번호와 발행일까지 맞춰야 합니다. 의료기기, 스마트미터, 전기차 충전기, 차량(그레이트브리튼), 그리고 컴퓨터 일부는 별표 3이 제외합니다.

### 한 장으로 보면

![TH-1에 적용되는 문서 지도. EU에 2027년 12월 10일까지 내놓는 기기는 RED 3조 3항과 CRA 14조 보고, 12월 11일부터는 CRA 전체와 RED의 무선 요구, 영국은 PSTI를 따른다. 열마다 위에서 아래로 법, 입증 방법, 갖출 문서가 이어진다](/images/blog/embedded-security/diagrams/ch08-which-rules.svg)

위에서 아래로 읽습니다. 법이 먼저 있고, 그 법을 지켰음을 입증하는 방법이 있고, 그래서 갖춰야 할 문서가 있습니다. EU DoC(Declaration of Conformity)는 제조사가 법을 지켰다고 서명하는 선언서이고, CE 표시는 그 선언을 제품에 나타내는 표시입니다. 기술 문서는 그 선언을 뒷받침하는 설계, 위험 평가, 시험 기록의 묶음이며, SBOM(Software Bill of Materials)은 제품에 든 소프트웨어 목록입니다.

문서마다 받는 사람이 다릅니다. SoC는 제품과 함께 갑니다. 기술 문서는 미리 제출하지 않고 보관하다가 감독기관이 요청하면 냅니다. CRA의 SBOM도 이 기술 문서의 일부이고, 고객에게 공개할지는 제조사가 정합니다. EU의 DoC와 영국의 SoC는 이름이 비슷해도 근거 법과 항목이 다르므로 하나로 둘을 대신하지 못합니다. 첫째 열과 둘째 열은 같은 모델입니다. 무엇이 둘을 가르는지가 다음 이야기입니다.

## 언제까지인가 — 모델이 아니라 한 대마다 봅니다

"2027년 3월에 출시했으니 12월에 시작하는 CRA는 우리와 상관없다"고 생각하기 쉽습니다. 이 생각은 틀립니다. [집행위원회의 CRA 지침](http://data.europa.eu/eli/C/2026/6013/oj)은 시장 출시를 모델이 아니라 **개별 제품 한 대마다** 따진다고 설명합니다(11항).

기준은 만든 날이나 공장에서 나간 날이 아니라, EU에서 유통사나 사용자에게 처음 공급한 날입니다. 12월 10일에 우리 창고나 수입자 창고에 남아 있던 재고는 아직 내놓은 것이 아니고, 이미 유통사에 넘긴 재고는 내놓은 것입니다([EU 제품 규칙 안내서 Blue Guide](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:52022XC0629%2804%29) 2.3절). 이 글의 "출고"는 계산을 쉽게 하려고 이 공급한 날과 같다고 둡니다. 실제 일정에서는 운송과 수입에 걸리는 시간을 넣고 수입자와 날짜를 확인합니다.

TH-1을 2028년 2월까지 만들어 팔면, 2027-12-11부터 새로 내놓는 기기는 같은 모델이라도 CRA 전체를 지켜야 합니다.

![2024년부터 2033년까지의 시간표. 영국 PSTI는 2024-04-29부터, EU RED 보안 요구는 2025-08-01부터 2027-12-10까지 내놓은 기기에, CRA 14조 보고는 2026-09-11부터 이미 판 제품에도, CRA 전체는 2027-12-11부터 내놓는 기기에 적용된다. TH-1은 2027-03-01부터 2028-02-28까지 출고하고 2033년 3월까지 지원하므로 판매 기간 안에 2027-12-11이 들어 있다](/images/blog/embedded-security/diagrams/ch08-timeline.svg)

빨간 점선이 TH-1의 판매 막대를 가르는 자리를 보세요. 점선 왼쪽에서 나간 기기와 오른쪽에서 나간 기기는 다른 법을 따릅니다. 3월에는 RED와 PSTI, CRA 14조 보고를 준비해 두어야 하고, 개발 일정은 거기서 끝나지 않고 이 점선까지 이어집니다.

| 날짜 | 시작하는 것 | 근거 |
|------|------|------|
| 2024-04-29 | 영국 PSTI 시행 | 2023년 규정 1조 |
| 2024-12-10 | CRA 발효(의무는 아래 날짜부터) | CRA 71조 |
| 2025-08-01 | RED의 보안 요구 적용 | 위임규정 2022/30, 2023/2444 |
| 2026-06-11 | CRA의 인증기관을 지정하고 알리는 규정 적용(회원국의 일, TH-1의 새 의무는 없음) | CRA 71조 2항 |
| 2026-09-11 | CRA 14조 보고 의무 적용 | CRA 71조 2항 |
| 2027-12-11 | CRA 나머지 전체 적용, 위임규정 2022/30 폐지 | CRA 71조 2항, 위임규정 2026/339 |

이미 판 제품은 두 규칙으로 갈립니다. 2027-12-11 전에 나간 기기는 나중에 실질적으로 변경하지 않는 한 CRA의 설계 요구를 받지 않습니다(69조 2항). 그러나 14조 보고 의무는 그 기기에도 적용됩니다(69조 3항). 집행위원회 지침은 지원 기간이 끝난 뒤에도 보고 의무가 이어진다고 봅니다(210항).

설계를 새로 해야 한다는 뜻은 아닙니다. 같은 지침은 예전에 설계한 제품이라도 위험 평가를 해서 기존 대책으로 충분하다고 보일 수 있으면 다시 설계하지 않아도 된다고 설명합니다(33~36항). 다만 그 설명을 뒷받침할 증거가 있어야 합니다.

지키지 않았을 때의 상한은 이렇습니다. CRA는 부속서 I과 13조·14조 위반에 최대 1,500만 유로 또는 전 세계 연 매출의 2.5% 가운데 큰 쪽을 두었습니다(64조 2항). 영국은 최대 1,000만 파운드 또는 전 세계 매출의 4% 가운데 큰 쪽이고, 계속되는 위반에는 하루 최대 2만 파운드가 더해질 수 있습니다(PSTI Act 36조, 38조).

### 지원 기간은 마지막 한 대부터 셉니다

지원 종료일은 펌웨어 팀의 일정에 가장 오래 영향을 줍니다. CRA 13조 8항은 지원 기간을 최소 5년으로 두고, 제품을 쓸 것으로 예상되는 기간이 5년보다 짧을 때만 그 기간으로 줄일 수 있게 합니다. 5년은 바닥이지 기본값이 아닙니다. 5년보다 오래 쓸 것으로 예상되는 제품은 지원 기간도 더 길게 정해야 합니다(전문 60항, 집행위원회 지침 126항). 벽에 붙여 10년을 쓰는 온도계라면 5년으로는 부족할 수 있고, 기간을 정할 때 무엇을 따졌는지 기술 문서에 적습니다.

TH-1에서 5년을 첫 출고일부터 세면 2032년 3월입니다. 그러면 2028년 2월에 나간 마지막 한 대는 4년밖에 지원받지 못합니다. 출시를 한 대마다 따지므로 [집행위원회 FAQ 4.5절](https://ec.europa.eu/newsroom/dae/redirection/document/122331)의 설명대로 지원 기간도 새로 나가는 기기마다 맞아야 합니다. 마지막 한 대까지 5년을 채우는 가장 이른 날은 2033-02-28이므로, 이 예제는 2033년 3월로 정했습니다. 생산을 여섯 달 늘리면 이 날짜도 함께 밀립니다. 이것은 날짜 계산의 바닥일 뿐입니다. TH-1을 5년보다 오래 쓸 것으로 예상한다면 더 늘려야 하고, 그 판단은 뒤의 증거 표에서 사람이 답할 `lifetime` 줄로 남깁니다.

지원 기간 말고도 오래 남는 의무가 둘 있습니다. 내놓은 보안 업데이트는 최소 10년 또는 남은 지원 기간 가운데 긴 쪽 동안 받을 수 있어야 하고(13조 9항), 기술 문서와 EU DoC는 10년 또는 지원 기간 가운데 긴 쪽 동안 보관합니다(13조 13항). 지원 종료일은 월과 연까지 구매 시점에 알기 쉽게 보여 줍니다(13조 19항). 업데이트 서버와 서명 키의 수명을 계획할 때 이 숫자를 씁니다.

### 제품 분류가 평가 절차를 정합니다

CRA의 분류는 소비자용인지 산업용인지가 아니라, 제품의 **핵심 기능**이 부속서의 목록에 있는지로 정해집니다(7조). I, II, III처럼 한 줄로 늘어선 등급도 아닙니다.

| 분류 | 예 | 적합성평가(32조) |
|------|------|------|
| 일반 제품 | 목록에 없는 나머지 | 자체 평가 가능, 제3자 평가도 선택 가능 |
| 중요 제품 Class I(부속서 III) | 운영체제, 부트 관리자, 도어락·보안 카메라 같은 보안용 스마트홈 제품 | 조화표준 등을 모두 적용했으면 자체 평가, 아니면 제3자 평가 |
| 중요 제품 Class II(부속서 III) | 하이퍼바이저, 방화벽, 변조 방지 MCU | 제3자 평가 또는 인증 제도 |
| 핵심 제품(부속서 IV) | 스마트미터 게이트웨이, 스마트카드, 보안 요소 | 지정된 인증 제도, 없으면 Class II와 같은 절차 |

TH-1은 온도를 재는 제품이라 일반 제품으로 보입니다. 안에 운영체제가 들어 있고 보안 기능이 있는 MCU를 썼다고 완제품이 중요 제품이 되지는 않습니다. 다만 제품에 "온도가 오르면 경보를 울려 집을 지킨다"는 기능을 더하고 그렇게 광고하면 보안용 스마트홈 제품에 가까워집니다. 이런 판단은 기능 목록과 광고 문구를 들고 법률 전문가에게 물을 일입니다.

TH-1의 클라우드도 빠뜨리기 쉽습니다. 제조사가 책임지고 만든 원격 처리가 없으면 제품 기능이 동작하지 않을 때, CRA는 그 부분을 제품에 넣어서 봅니다. 집행위원회 지침은 스마트 온도 조절기를 예로 들어 이것을 설명합니다(8.3.2절). 펌웨어만 평가하고 끝낼 수 없습니다.

## 법 문장을 이미지에 물을 질문으로 바꾸기

법 조문은 "무단 접근에서 보호할 것"처럼 넓게 적혀 있어 그대로는 시험할 수 없습니다. 이때 [ETSI EN 303 645](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/03.01.03_60/en_303645v030103p.pdf)가 쓸모 있습니다. 법이 아니라 표준이지만, 소비자 IoT가 지킬 것을 13개 절로 나누고 각 조항이 필수(shall)인지 권고(should)인지 밝혀 둡니다. 최신판은 V3.1.3(2024-09)이고, 13개 절은 PSTI가 가리키는 [V2.1.1](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/02.01.01_60/en_303645v020101p.pdf)과 같습니다.

아래 표는 각 절에서 대표 조항을 골라 TH-1에 물을 질문으로 바꾼 것입니다. 한 절에 필수와 권고가 섞여 있으므로 고른 조항의 번호를 함께 적었고, 절의 원래 제목과 나머지 조항은 원문에서 확인합니다. CRA 번호는 가까운 요구를 찾아 붙인 것으로, 공식 대응표가 아닙니다. CRA의 I은 부속서 I의 1부(제품의 요구), II는 부속서 I의 2부(취약점 처리)입니다. 맨 아래에서 둘째 줄의 "부속서 II"만 사용자 안내를 정한 부속서 II 자체를 가리킵니다.

| 절 | TH-1에 묻는 질문 | 조항 | 누가 답하나 |
|------|------|------|------|
| 5.1 비밀번호 | 공장 초기 상태를 벗어나면 비밀번호가 기기마다 다르거나 사용자가 정한 값인가 | EN 5.1-1, 5.1-2(필수) / CRA I(2)(b)(d) | 스크립트 + 사람 |
| 5.2 취약점 신고 | 신고할 곳과 답을 받는 때가 공개돼 있나 | EN 5.2-1(필수) / CRA II(5)(6) | 스크립트 + 사람 |
| 5.3 업데이트 | 네트워크로 받은 업데이트의 출처와 무결성을 확인하나, 지원 기간을 공개했나 | EN 5.3-10, 5.3-13(필수) / CRA I(2)(c), II(7)(8), 13조 | 스크립트 + 사람 |
| 5.4 비밀 값 저장 | 이미지에 모든 기기가 나눠 쓰는 비밀 키가 있나 | EN 5.4-3, 5.4-4(필수) / CRA I(2)(d)(e)(f) | 스크립트 + 사람 |
| 5.5 통신 | 클라우드 연결이 상대를 확인하고 암호화하나 | EN 5.5-1(필수) / CRA I(2)(e)(f) | 사람 |
| 5.6 노출된 접점 | 쓰지 않는 포트와 디버그 접속이 닫혔나 | EN 5.6-1, 5.6-4A(필수) / CRA I(2)(j) | 스크립트 + 사람 |
| 5.7 소프트웨어 무결성 | 부팅할 때 소프트웨어를 검증하나 | EN 5.7-1(권고) / CRA I(2)(f) | 사람 |
| 5.8 개인정보 | 민감한 개인정보를 암호화해 보내나, 센서를 문서에 밝혔나 | EN 5.8-2, 5.8-3(필수) / CRA I(2)(e) | 사람 |
| 5.9 장애에서 복구 | 인터넷이나 전원이 끊겼다 돌아와도 정상으로 돌아오나 | EN 5.9(권고) / CRA I(2)(h)(i) | 사람 |
| 5.10 상태 데이터 점검 | 수집한 상태 데이터에서 보안 이상을 살피나 | EN 5.10-1(권고) / CRA I(2)(l) | 사람 |
| 5.11 사용자 데이터 삭제 | 사용자가 쉽게 자기 데이터를 지울 수 있나 | EN 5.11-1(필수) / CRA I(2)(m) | 사람 |
| 5.12 설치와 유지보수 | 안전한 설정 방법을 안내하나 | EN 5.12(권고) / CRA 부속서 II | 사람 |
| 5.13 입력 검사 | 화면과 네트워크로 들어온 이상한 입력을 거르나 | EN 5.13-1A, 5.13-1B(필수) / CRA 13조 위험 평가 | 사람 |

6장에는 개인정보 보호 조항이 따로 있습니다. V3.1.3은 V2.1.1의 4장에 있던 "Reporting implementation"을 5.0으로 옮겨 13개 절 앞에 두었습니다. 따르지 않았거나 해당하지 않는 권고마다 이유를 적으라는 조항이고, 서식은 부속서의 Table B.1입니다. 예를 들어 [Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot)는 5.7-1에서 권고입니다. 넣지 않을 수는 있지만 조용히 넘어갈 수는 없습니다.

조건도 함께 읽어야 합니다. 5.1-1은 비밀번호를 **쓰는 경우**에, 그리고 공장 초기 상태가 **아닐 때**에 적용됩니다. 비밀번호가 없는 기기라면 이 조항은 해당하지 않고, 대신 왜 없는지와 접근을 어떻게 막는지를 적습니다.

표에서 PSTI가 법으로 만든 것은 5.1, 5.2, 5.3의 일부뿐입니다. 나머지 10개 절은 영국에서 PSTI의 의무가 아닙니다. EU에서 CRA를 준비하려면 표의 나머지 줄도 필요합니다.

## 출고 이미지에 직접 물어보기

표가 있어도 "포트는 닫았습니다"라는 말은 증거가 아닙니다. 출고할 바로 그 이미지를 열고 실행해서 확인한 기록이 증거입니다. 그래서 작은 온도계 이미지를 만들고 검사 도구를 붙여 봅니다.

![증거 표를 만드는 흐름. 출고 이미지 thermo.img, boot.sh가 남긴 실행 기록 runtime.txt, 공장 라벨과 SBOM과 공개 페이지가 evidence.py로 들어가고, 실행 기록과 사람의 답이 이미지 해시로 묶인다. 결과는 스크립트가 본 MACHINE, 팀이 정하고 서명하는 PERSON, 법률가와 인증기관과 시험소에 물을 EXPERT의 세 갈래로 나온다](/images/blog/embedded-security/diagrams/ch08-evidence-flow.svg)

왼쪽의 재료가 도구를 거쳐 세 갈래로 나뉩니다. 이미지 해시로 묶는 것은 실행 기록과 사람의 답입니다. 라벨과 공개 페이지가 이 이미지의 것인지는 도구가 확인하지 못합니다. 도구에는 "적합"이나 "통과"라는 결과가 없습니다. 쓰는 말은 다음과 같습니다.

| 결과 | 뜻 |
|------|------|
| `problem` | 어긋난 것을 봤음 |
| `no evidence` | 확인할 재료가 없거나 다른 이미지의 것임 |
| `seen` | 원하는 동작이나 문서를 실제로 봤음 |
| `not found` | 이 방법으로 찾았지만 문제를 보지 못함. 없다는 증명은 아님 |
| `open`, `answered` | 사람의 답을 기다림, 이름과 날짜가 있는 답이 있음 |

실행 환경은 Debian 13 arm64 가상 머신이고 root로 돌립니다. 예제 이미지는 24 MB짜리 ext4 파일이며, BusyBox와 `openssl` 명령만 든 작은 Linux입니다. 여섯 파일은 [글 끝](#전체-코드)에 있습니다. 시험은 이 가상 머신 안에서만 하고 바깥 주소에는 아무것도 보내지 않습니다.

```bash
apt-get update
apt-get install -y --no-install-recommends busybox-static openssl python3 e2fsprogs iproute2
chmod +x *.sh *.py
```

### 아홉 군데를 틀린 이미지

먼저 흔한 실수를 모두 넣은 이미지를 만들어 바로 검사합니다. `BAD`에 적은 이름이 실수 하나씩입니다.

```bash
BAD="login label key port uart update sbom contact support" ./make-product.sh thermo
./evidence.py thermo | sed -n '/MACHINE/,/^$/p'
```

```text
built thermo/thermo.img
MACHINE: what a script saw
  login      problem     root can log in, same password on all units
  label      problem     TH1-2700000: the password is part of md5(public id)
  key        problem     /etc/cloud.key is the same private key on all units
  port       no evidence no file runtime.txt
  uart       problem     shell without login: ttyS0::askfirst:/bin/sh
  update     no evidence no file runtime.txt
  sbom       problem     7 of 8 programs are not in it: ld-linux-aarch64.so.1, libc.so.6, libcrypto.so.3 ...
  contact    problem     security.html does not say: within 3 working days
  support    problem     2029-03 is less than 5 years after the last unit (2028-02-28)
```

일곱 줄이 `problem`입니다. 몇 가지만 짚어 보겠습니다.

- **login**: `/etc/shadow`에 root 비밀번호의 해시가 있습니다. 이미지는 모든 기기에 똑같이 들어가므로, 이미지에 든 비밀번호는 강해도 전 제품 공통입니다.
- **label**: 라벨 비밀번호가 기기마다 다르기는 합니다. 그러나 MAC 주소의 MD5 앞 8자리입니다. MAC 주소는 같은 네트워크에서 보이므로 누구나 계산할 수 있습니다.
- **sbom**: 이미지가 완성되기 전에 만들어서 `openssl`과 라이브러리까지 일곱 개가 빠졌습니다. 파일이 있다는 사실만 확인했다면 지나쳤을 실수입니다.
- **support**: 지원 종료일은 공개했지만 마지막 출고일에서 5년이 안 됩니다. PSTI는 연수를 정하지 않으므로 영국에서는 문제가 되지 않습니다. CRA에서는 5년보다 짧게 쓸 제품이라는 근거가 없으면 문제입니다. 도구는 그 근거를 읽지 못하므로 5년보다 짧으면 모두 `problem`으로 표시합니다.

`port`와 `update`는 `no evidence`입니다. 설정 파일만 읽어서는 실제로 어떤 포트가 열리는지, 업데이트 프로그램이 가짜를 거르는지 알 수 없기 때문입니다. 도구는 모르는 것을 문제없음으로 치지 않습니다.

### 켜 봐야 아는 두 가지

`boot.sh`는 이미지를 읽기 전용으로 붙이고, 바깥과 끊긴 네트워크 공간에서 초기화 스크립트를 실행합니다. 그다음 열린 포트를 읽고 업데이트 다섯 개를 넣어 봅니다. `boot.sh`의 핵심은 다음 반복문입니다. `$m`은 이미지를 붙인 폴더이고, 이미지 안의 `/tmp`에는 시험할 업데이트 다섯 개가 들어 있습니다. 설치됐는지를 프로그램의 메시지가 아니라 펌웨어 파일이 생겼는지로 판단합니다.

```bash
for n in good changed unsigned other-key swapped; do
    rm -f "$m/data/firmware"; chroot "$m" /sbin/apply-update "/tmp/$n" > /dev/null || true
    if [ -e "$m/data/firmware" ]; then echo "update $n installed"; else echo "update $n refused"; fi
done
```

`changed`는 서명한 뒤 내용을 바꾼 것, `unsigned`는 서명 파일이 없는 것, `other-key`는 남의 키로 서명한 것, `swapped`는 다른 업데이트의 서명을 붙인 것입니다.

```bash
./boot.sh thermo
./evidence.py thermo | tail -1
```

```text
image 9324c12b23cf2bd4864350b85c322c2bce0bf3ff7a08c08a7f37c351dacecc57
port tcp/23
port tcp/80
update good installed
update changed refused
update unsigned installed
update other-key refused
update swapped refused
9 problem, 0 no evidence, 9 open. Evidence only, not a verdict of conformity.
```

두 가지가 드러났습니다. 선언하지 않은 23번 포트(telnet)가 열려 있습니다. 그리고 서명이 **틀린** 업데이트는 거절하는데 서명이 **없는** 업데이트는 설치합니다. 개발할 때 편하려고 "서명 파일이 없으면 그냥 설치"하게 둔 분기가 남은 것입니다. 변조된 파일만 시험했다면 서명 검증이 잘 된다고 적었을 것입니다. 업데이트 시험에는 정상인 것 하나와 여러 가지로 틀린 것이 함께 있어야 합니다. 정상 업데이트까지 거절하는 프로그램도 가짜는 모두 막기 때문입니다.

### 고친 이미지

실수를 뺀 이미지를 다시 만들고, 실행 기록을 남기기 전에 먼저 검사해 봅니다.

```bash
./make-product.sh thermo
./evidence.py thermo | tail -1
```

```text
built thermo/thermo.img
0 problem, 2 no evidence, 9 open. Evidence only, not a verdict of conformity.
```

`problem`은 0이지만 `no evidence`가 2입니다. 이미지가 바뀌었으니 예전 실행 기록은 증거가 되지 못합니다. 이 규칙은 실행 기록에 적힌 이미지의 SHA-256이 하나뿐이고 지금 이미지와 같은지 비교해서 지킵니다.

```python
def runtime(kind):
    lines = [line.split() for line in text("evidence/runtime.txt").splitlines()]
    if [line[1:] for line in lines if line[0] == "image"] != [[image]]: raise Missing("runtime.txt was recorded for another image")
    return [line[1:] for line in lines if line[0] == kind]
```

검사 함수가 던진 예외는 이유가 무엇이든 `no evidence`로 표에 남습니다. 파일이 없거나 형식이 깨졌다고 그 줄이 표에서 사라지지 않습니다. 이제 실행 기록을 만들고 전체 결과를 봅니다.

```bash
./boot.sh thermo
./evidence.py thermo; echo "exit $?"
```

```text
image 92694a7a9c2bc719a733282031c61245b350b1c0b3d21239a9653816e07255f7
port tcp/80
update good installed
update changed refused
update unsigned refused
update other-key refused
update swapped refused
image 92694a7a9c2b  version 1.0.0

MACHINE: what a script saw
  login      not found   no account in the image has a password
  label      not found   200 labels: no copy, no decimal counter, no plain hash of serial or MAC
  key        not found   no PEM private key in the image
  port       seen        open ports match the declared list: tcp/80
  uart       not found   no shell line in inittab
  update     seen        good update installed, 4 bad ones refused
  sbom       seen        all 8 programs and libraries are listed
  contact    seen        contact, reply time and news interval are published
  support    seen        2033-03 is on both pages, 5 years or more after the last unit

PERSON: the team decides and signs
  generator  open        how label passwords are made
  services   open        why each open port is needed
  known-cves open        known vulnerabilities in the SBOM parts
  risk       open        risk assessment covers app and cloud
  lifetime   open        why this support period is long enough
  erase      open        factory reset erases user data on a real unit

EXPERT: ask a lawyer, a notified body or a test lab
  class      open        product class and assessment route
  radio      open        which RED points apply, how to test
  roles      open        who is manufacturer and importer, who signs

0 problem, 0 no evidence, 9 open. Evidence only, not a verdict of conformity.
exit 1
```

스크립트는 아홉 줄에서 문제를 찾지 못했습니다. 그 가운데 `seen` 다섯 줄은 원하는 것을 실제로 봤고, `not found` 네 줄은 이 방법으로는 보지 못했다는 뜻일 뿐입니다. 그런데도 종료 코드는 1입니다. 사람이 답할 여섯 줄과 전문가에게 물을 세 줄이 비어 있기 때문입니다. **표의 열여덟 줄 가운데 아홉 줄은 스크립트가 답할 수 없습니다.** 줄 수가 일의 양이나 법을 지킨 정도를 뜻하지는 않습니다.

답은 `evidence/decisions.csv`에 항목, 이미지 해시, 이름, 날짜, 내용을 적어 채웁니다.

```text
item,image,who,date,answer
services,<sha256 of thermo.img>,J. Park,2027-02-01,port 80 is the setup page
```

이름이 비면 답으로 치지 않고, 이미지가 바뀌면 다시 `open`이 됩니다. 답을 모두 채우면 종료 코드는 0이 됩니다. 이것은 빈 줄이 없다는 뜻이지 법에 적합하다는 뜻이 아닙니다. 도구는 답이 맞는지 읽지 않으므로 "확인 못 함"이라고 적어도 `answered`가 됩니다. 답의 내용은 서명하는 사람이 책임집니다.

각 줄이 어느 조항의 재료인지는 `evidence.csv`에 함께 들어갑니다. 이미지 해시 열은 길어서 빼고 세 줄만 봅니다.

```bash
cut -d, -f2- thermo/evidence/evidence.csv | grep '^machine,[pu]'
```

```text
machine,port,seen,open ports match the declared list: tcp/80,EN 5.6-1 | CRA I(2)(j)
machine,uart,not found,no shell line in inittab,EN 5.6-4A | CRA I(2)(j)
machine,update,seen,"good update installed, 4 bad ones refused",EN 5.3-10 | CRA II(7)
```

EN은 ETSI EN 303 645 V3.1.3, UK는 2023년 규정 별표 1의 항 번호, CRA I과 II는 부속서 I의 1부와 2부입니다. PSTI가 가리키는 네 조항(5.1-1, 5.1-2, 5.2-1, 5.3-13)은 V2.1.1에서도 번호가 같습니다. 그 밖의 조항은 다를 수 있어, 디버그 접속을 막는 5.6-4A는 V2.1.1에서 5.6-4입니다.

### 도구가 실수를 정말 잡는지

검사 도구도 틀릴 수 있습니다. `try.sh`는 실수를 하나씩만 넣은 제품을 만들어 도구가 그 줄에서 알아채는지 봅니다. 왼쪽 열이 넣은 실수입니다.

```bash
./try.sh
```

```text
login           login      problem     root can log in, same password on all units
label           label      problem     TH1-2700000: the password is part of md5(public id)
key             key        problem     /etc/cloud.key is the same private key on all units
port            port       problem     open but not declared: tcp/23
uart            uart       problem     shell without login: ttyS0::askfirst:/bin/sh
update          update     problem     installed: unsigned
sbom            sbom       problem     7 of 8 programs are not in it: ld-linux-aarch64.so.1, libc.so.6, libcrypto.so.3 ...
contact         contact    problem     security.html does not say: within 3 working days
support         support    problem     2029-03 is less than 5 years after the last unit (2028-02-28)
label:counter   label      problem     the passwords differ only in digits
label:serial    label      problem     the passwords differ only in digits
label:recipe    label      not found   200 labels: no copy, no decimal counter, no plain hash of serial or MAC
stale runtime   update     no evidence runtime.txt was recorded for another image
two images      update     no evidence runtime.txt was recorded for another image
no runtime      port       no evidence no file runtime.txt
4 trials        update     no evidence runtime.txt has fewer than 5 update trials
empty sbom      sbom       no evidence cannot read it: KeyError('components')
old contact     contact    problem     security.txt has expired
signed          services   answered    J. Park: port 80 is the setup page
no name         services   open        why each open port is needed
rebuilt         services   open        why each open port is needed
```

실수 아홉 가지는 해당 줄에서만 잡혔습니다. 다른 이미지의 기록, 두 이미지가 섞인 기록, 빠진 기록, 네 번만 한 업데이트 시험, 빈 SBOM은 `no evidence`로 남았습니다. 마지막 세 줄은 사람의 답도 이름이 없거나 이미지가 바뀌면 인정하지 않는다는 것을 보여 줍니다.

### 도구가 못 보는 것

`label:recipe` 줄은 `not found`입니다. 실수를 넣었는데 못 잡았습니다. 이 라벨은 `TH-1/일련번호`라는 글자의 SHA-256입니다. 키가 없으니 규칙을 아는 사람은 모든 기기의 비밀번호를 계산할 수 있고, PSTI 별표 1이 막는 방법입니다. 스크립트가 시도해 본 계산식에 이것이 없었을 뿐입니다. 계산식을 백 개로 늘려도 백한 번째는 남습니다. 비밀번호가 어떻게 만들어졌는지는 출력이 아니라 **공장의 생성 코드**를 봐야 알 수 있어서, `generator`를 사람의 질문으로 따로 두었습니다.

두 번째 빈틈은 SBOM입니다. `seen`으로 끝난 SBOM에서 BusyBox 항목을 열어 봅니다.

```bash
dpkg-query -W libc6
grep -A1 debian:built-using thermo/evidence/sbom.json
zcat /usr/share/doc/libc6/changelog.Debian.gz | sed -n '1,/deb13u4)/p' | grep -o 'CVE-[0-9]*-[0-9]*' | sort -u | wc -l
```

```text
libc6:arm64	2.41-12+deb13u6
     "name": "debian:built-using",
     "value": "glibc (= 2.41-12+deb13u4)"
22
```

이미지의 `libc.so.6`은 `deb13u6`인데, 정적으로 링크한 BusyBox 안에는 그보다 두 번 전 수정판인 `deb13u4`의 glibc가 들어 있습니다. 그 사이의 변경 기록에는 CVE 번호가 22개 나옵니다. 파일을 해시로 세는 검사는 "프로그램 8개가 모두 목록에 있다"고만 말하고, 그 안에 섞인 예전 라이브러리는 말하지 않습니다. 여기서는 Debian 패키지가 `Built-Using`에 적어 둔 덕분에 보였습니다. 직접 빌드한 정적 바이너리라면 빌드 기록에서 가져와야 합니다.

22개가 모두 TH-1의 문제라는 뜻은 아닙니다. BusyBox가 그 함수를 부르는지, 밖에서 그 입력을 넣을 수 있는지를 따져야 합니다. 그 판단이 `known-cves`의 답입니다. 결과를 "영향 없음", "조사 중"처럼 정해진 값으로 적는 형식이 VEX(Vulnerability Exploitability eXchange)이고, [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)에서 다룹니다.

신고 창구에도 비슷한 빈틈이 있습니다. [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html)의 `security.txt`는 연락처(`Contact`)와 만료일(`Expires`)을 요구하지만, 수신 확인과 진행 상황을 언제 알려 주는지 적는 항목은 없습니다. 그 파일 하나로는 PSTI 별표 1의 2항을 채우지 못하므로, `Policy`가 가리키는 페이지에 적고 도구도 그 페이지를 확인하게 했습니다. 글이 있다고 실제로 답장이 온다는 뜻도 아닙니다. 그 주소로 시험 메일을 보내 며칠 만에 답이 오는지는 사람이 재야 합니다.

그 밖에 이 도구가 보지 못하는 것은 이렇습니다.

- **늦게 뜨는 서비스.** `boot.sh`는 `rcS`를 실행하고 1초 뒤에 포트를 한 번만 봅니다. `inittab`이 따로 띄우는 서비스가 있으면 `no evidence`로 남기지만, 몇 초 뒤에 스스로 열리는 포트는 놓칩니다.
- **글의 뜻.** 공개 페이지는 약속한 문구가 들어 있는지만 봅니다. "2033-03은 처음 계획이었다"고 적혀 있어도 `seen`입니다.
- **다른 형식의 비밀.** 키는 PEM만, 라벨의 연속 번호는 10진수만 찾습니다. 80번 웹 페이지의 로그인도 보지 않습니다.

## 판 뒤에 도는 시계 — CRA 보고

TH-1을 판 뒤 어느 화요일 아침, 외부 연구자가 우리 온도계가 봇넷에 쓰이는 증거를 보냅니다. 이때부터 시계가 돕니다. CRA 14조의 대상은 두 가지입니다. 제품의 취약점이 실제로 **악용되고 있는** 경우와, 제품 보안에 영향을 주는 **심각한 사고(incident)** 입니다. CVE가 등록됐다는 것만으로는 보고 대상이 아닙니다.

| 단계 | 악용 중인 취약점 | 심각한 사고 |
|------|------|------|
| 조기 경고 | 인지 후 24시간 이내 | 인지 후 24시간 이내 |
| 통지 | 인지 후 72시간 이내 | 인지 후 72시간 이내 |
| 최종 보고 | 시정·완화 조치를 제공한 뒤 14일 이내 | 72시간 통지를 낸 뒤 1개월 이내 |

최종 보고의 출발점이 서로 다릅니다. TH-1의 경우를 날짜로 옮기면 이렇습니다.

| 때 | 일 |
|------|------|
| 2027-06-01 10:00 | 초기 확인을 마치고 악용을 인지 |
| 2027-06-02 10:00까지 | 조기 경고. 아직 원인을 몰라도 냄 |
| 2027-06-04 10:00까지 | 통지. 취약점의 성격과 취한 조치 |
| 2027-06-15 | 수정한 펌웨어 배포 |
| 2027-06-29까지 | 최종 보고 |

"인지"는 메일이 도착한 순간이 아닙니다. 집행위원회 지침은 초기 평가를 거쳐 합리적으로 확신한 때라고 설명합니다(213항). 그렇다고 확인을 미뤄도 된다는 뜻은 아니므로, 신고를 받은 때와 확신한 때를 모두 기록해 둡니다. 가져다 쓴 라이브러리의 취약점이라도 우리 제품에서 악용되지 않았다면 의무 보고 대상이 아닙니다(218항).

보고는 ENISA가 운영하는 [단일 보고 플랫폼(SRP, Single Reporting Platform)](https://portal.cra-srp.enisa.europa.eu/)으로 냅니다. 로그인해야 열리므로 절차는 [집행위원회 보고 안내](https://digital-strategy.ec.europa.eu/en/policies/cra-reporting)에서 먼저 봅니다. 받는 곳은 제조사의 주 사업장이 있는 회원국의 CSIRT(Computer Security Incident Response Team, 국가의 침해 사고 대응 기관)이고, EU의 사이버보안 기관인 ENISA도 함께 받습니다. 한국 회사처럼 EU에 주 사업장이 없으면 대리인, 수입자, 유통사, 사용자가 가장 많은 나라 순으로 정합니다(14조 7항). 사고가 난 뒤에 찾기 시작하면 24시간이 부족하므로 출시 전에 정해 둡니다. 영향받은 사용자에게도 알려야 합니다(14조 8항).

오픈소스 소프트웨어 관리자(open-source software steward)의 보고 의무는 2027-12-11부터입니다. 24시간 안에 누가 결정하고 누가 대신하는지, SBOM으로 영향받은 판을 찾는 절차는 [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)에서 다룹니다.

## 한 번 만든 증거를 여러 제도에 쓰기

제도마다 처음부터 다시 시험할 필요는 없습니다. 같은 시험 기록을 여러 문서에서 가리키면 됩니다. 다만 정상 동작만 적은 기록은 어디에도 쓰기 어렵습니다. 아래 표는 제도 사이의 동등성을 뜻하지 않고, 어떤 시험을 준비할지 정하는 출발점입니다.

| 영역 | 정상 확인 | 실패·예외 확인 |
|------|------|------|
| 초기 인증 | 허용한 사용자만 등록 | 공통이거나 추측할 수 있는 비밀번호, 재등록 |
| 부팅·업데이트 | 허용한 키·제품·버전을 받아들임 | 변조, 서명 없음, 다른 제품용, 예전 버전, 도중의 전원 차단 |
| 통신·저장 | 신뢰하는 인증서와 키의 소유자, 보호 범위 | 만료, 폐기, 분실, 복구 |
| 취약점 대응 | 담당자, 지원 종료일, 배포한 버전 식별 | 담당자가 없을 때의 대리인, 영향 판단이 늦어질 때 |
| SBOM | 배포한 파일과 목록의 대응 | 정적 링크한 라이브러리, 고친 소스, 잘못된 경보 |

이 글의 예제는 업데이트 줄에서 네 가지 실패만 시험했습니다. 다른 제품용 이미지, 예전 버전, 도중의 전원 차단은 시험하지 않았습니다. 무엇을 어떻게 시험할지는 [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)의 실패 시험 목록을 보고 실제 부트로더와 보드에서 시험합니다.

### 순서와 멈춰야 할 조건

처음의 질문에 답할 차례입니다. TH-1의 답을 날짜로 모으면 이렇습니다.

| 언제까지 | 갖출 것 | 펌웨어 팀의 몫 |
|------|------|------|
| 2027-03-01 첫 판매 전, EU | RED의 EU DoC, CE 표시, 기술 문서 | (d)와 (e)의 시험 기록 |
| 2027-03-01 첫 판매 전, 영국 | 제품에 함께 주는 SoC, 신고 창구, 지원 종료일 공개 | 비밀번호 생성 방법, 지원 종료일 |
| 2027-03-01 첫 판매 전, EU 보고 | CRA 14조 보고 담당자와 대리인 | 배포한 버전과 SBOM을 찾는 방법 |
| 2027-12-11부터 EU 시장에 내놓는 기기 | CRA의 위험 평가, EU DoC, CE 표시, SBOM이 든 기술 문서 | 부속서 I의 요구마다 이미지 해시와 묶은 증거 |
| 2033년 3월까지 | 보안 업데이트 | 서명 키와 업데이트 서버 유지 |

일은 다음 순서로 합니다. 오른쪽 열이 비어 있으면 다음 단계로 넘어가지 않습니다.

| 단계 | 남길 결과 | 이것이 없으면 다음으로 가지 않음 |
|------|------|------|
| 1. 시장과 제품 정하기 | 판매할 나라, 기기·앱·클라우드의 경계 | 수입자, 마지막 출고일 |
| 2. 적용 여부 판단 | 규정 번호와 판, 날짜, 제품 분류 | 적용하는 조문. 인증 이름만으로는 부족 |
| 3. 요구를 질문으로 | 요구마다 설계·시험·문서 연결 | "TLS 사용" 같은 구현 이름 말고 확인할 동작 |
| 4. 시험 | 이미지 해시, 환경, 입력, 결과, 남은 한계 | 실패 시험. 돌리지 않은 시험은 돌리지 않았다고 기록 |
| 5. 평가와 표시 | DoC, SoC, 기술 문서, CE 표시 | 문서와 제품의 버전·지원 종료일 일치 |
| 6. 판매 뒤 | 변경마다 재평가, 보고 담당자 | 출고한 기기와 버전을 잇는 기록 |

TH-1에서는 1~2단계를 가장 먼저, 늦어도 하드웨어를 확정하기 전에 끝내야 합니다. 디버그 단자를 막는 방법이나 키를 저장할 칩은 나중에 펌웨어로 바꾸기 어렵기 때문입니다.

시험소에 ETSI 평가를 맡기면 문서 이름이 셋 더 나옵니다. ICS(Implementation Conformance Statement)는 조항마다 지원 여부를 적는 표이고 EN 303 645의 Table B.1이 그 서식입니다. IXIT(Implementation eXtra Information for Testing)는 시험에 필요한 구현 정보로, 비밀번호 생성 방법이나 업데이트 방식 같은 것을 적습니다. 실제 시험 방법은 [ETSI TS 103 701](https://www.etsi.org/deliver/etsi_ts/103700_103799/103701/02.01.01_60/ts_103701v020101p.pdf)(최신 V2.1.1, 2025-05)이 정합니다. ICS와 IXIT는 신청하는 쪽이 채우므로 펌웨어 팀의 일이 됩니다.

## 제품이나 시장이 바뀌면

여기까지가 EU와 영국에 파는 소비자용 TH-1의 답입니다. 다른 곳에 팔 계획이 없다면 이 절은 건너뛰어도 됩니다. 같은 온도 센서라도 공장 제어반이나 자동차에 들어가면 적용되는 문서가 달라집니다. 바뀌는 것은 요구의 세기보다 **누가 무엇을 평가받는가**입니다.

| | 소비자용 TH-1 | 공장 제어 시스템용 | 차량용 부품 |
|------|------|------|------|
| 주로 보는 문서 | CRA, RED, PSTI | CRA, 무선이면 RED, 고객이 요구하는 IEC 62443 | UN R155·R156 |
| 평가받는 단위 | 완제품과 클라우드 | 개발 절차, 부품, 시스템을 따로 | 제조사의 관리체계와 차량 형식 |
| 펌웨어 팀이 내는 것 | 이 글의 증거 표 | 부품이 낼 수 있는 보안 수준과 개발 절차 기록 | 차량 제조사가 요구하는 공급자 증거 |

### 산업용 — IEC 62443

공장용으로 팔아도 데이터 연결이 있는 제품이면 CRA는 그대로 적용됩니다. PSTI는 소비자용 제품이 대상이지만, 같은 제품을 소비자에게도 팔면 기업에 파는 기기까지 대상이 될 수 있습니다(PSTI Act 54조). "B2B"라는 이름만으로 빠지지 않습니다.

여기에 고객이 IEC 62443을 요구하는 일이 많습니다. 유료 표준이라 이 글은 IEC가 공개한 소개 범위에서만 말합니다.

| 문서 | 대상 | 묻는 것 |
|------|------|------|
| [IEC 62443-3-3:2013](https://webstore.iec.ch/en/publication/7033) | 제어 시스템 | 나눈 구역(zone)과 그 사이 통로(conduit)에서 시스템이 어떤 요구를 충족하나 |
| [IEC 62443-4-1:2018](https://webstore.iec.ch/en/publication/33615) | 공급자의 개발 절차 | 요구, 설계, 검증, 결함 처리, 패치, 지원 종료의 절차가 있나 |
| [IEC 62443-4-2:2019](https://webstore.iec.ch/en/publication/34421) | 부품 | 부품이 어떤 보안 기능을 낼 수 있나 |

3-3과 4-2는 일곱 가지 기본 요구(foundational requirement)를 공유하고 보안 수준(SL, Security Level)을 정합니다. SL-C(Capability)는 제품이 **낼 수 있는** 수준이고, SL-T(Target)는 시스템이 **목표로 하는** 수준입니다. 견적서에 "SL 2 부품"이라고 적혀 있어도 그 부품을 단 공장이 SL 2를 이룬 것은 아닙니다. 구역을 나누고 목표를 정하는 일은 시스템을 만드는 쪽의 몫입니다.

### 차량용 — UN R155와 R156

[UN R155](https://treaties.un.org/doc/Publication/MTDSG/Volume%20I/Chapter%20XI/XI-B-16-155.en.xml)는 차량 사이버보안과 그 관리체계(CSMS, Cyber Security Management System)를, [UN R156](https://treaties.un.org/doc/Publication/MTDSG/Volume%20I/Chapter%20XI/XI-B-16-156.en.xml)은 소프트웨어 업데이트와 그 관리체계(SUMS, Software Update Management System)를 다룹니다. 둘 다 2021-01-22에 발효했고 이후 개정이 있었습니다. EU에서는 규정 (EU) 2019/2144가 R155를 형식승인에 연결해, 2022-07-06부터 새 형식에, 2024-07-07부터 새로 등록하는 차에 적용했습니다. 적용하는 나라와 차종은 따로 확인해야 합니다.

의무를 지는 쪽은 형식승인을 받는 **차량 제조사**입니다. 부품 회사는 법에 직접 답하지 않지만, R155 7.2.2.5항이 제조사에게 공급자에 대한 의존을 어떻게 관리하는지 보이라고 하므로 요구가 계약으로 내려옵니다. 업데이트에 서명하는 기능은 R156의 일부(7.1.3항)일 뿐이고, 어떤 차에 어떤 판이 들어갔는지 관리하는 체계가 함께 있어야 합니다. 차량 전용으로 만든 부품은 CRA에서 빠지지만, 차에도 쓰이는 범용 부품은 CRA 대상입니다(집행위원회 지침 241~245항). 이륜차 등 규정 168/2013 대상도 [위임규정 (EU) 2025/1535](http://data.europa.eu/eli/reg_del/2025/1535/oj)가 CRA에서 뺐습니다. 다만 페달로 움직이게 설계한 L1e 차량은 CRA 대상으로 남습니다.

### 미국 — NIST 문서는 법이 아닙니다

[NIST IR 8259 계열](https://www.nist.gov/itl/applied-cybersecurity/nist-cybersecurity-iot-program/nistir-8259-series)은 제조사를 위한 지침이고 그 자체로 의무를 만들지 않습니다. 조달 계약이나 인증이 이 문서를 가리킬 때 요구가 됩니다. 8259는 제조사의 활동(2026-04 Rev. 1), 8259A는 기기의 기술 기능(2020-05), 8259B는 문서와 고객 대응 같은 비기술 지원(2021-08)입니다. [8259A](https://nvlpubs.nist.gov/nistpubs/ir/2020/NIST.IR.8259A.pdf)의 여섯 기능은 앞의 증거와 이렇게 이어집니다.

| 8259A의 기능 | 확인할 증거 |
|------|------|
| Device Identification | 재부팅·재등록 뒤에도 같은 식별자인지, 중복이 없는지 |
| Device Configuration | 설정을 바꿀 수 있는 사람, 변경 기록, 초기화 |
| Data Protection | 저장·전송에서 보호하는 범위와 키의 수명 |
| Logical Access to Interfaces | 포트와 디버그 접속의 인증, 끄는 방법(`port`, `uart`) |
| Software Update | 업데이트할 수 있는 사람, 서명 확인, 실패했을 때 복구(`update`) |
| Cybersecurity State Awareness | 보안 상태를 누구에게 알리고 누가 볼 수 있는지 |

소비자 제품이라면 [IR 8425](https://csrc.nist.gov/pubs/ir/8425/final)(2022-09)를 봅니다. 기기 하나가 아니라 앱과 클라우드를 포함한 IoT 제품 전체에 적용한다고 밝힌다는 점이 CRA와 닮았습니다.

### 한국 — KISA IoT 보안인증

[KISA의 정보통신망연결기기 보안인증](https://www.kisa.or.kr/1050608)은 IoT 제품과 연동 모바일 앱을 대상으로 하고, Lite·Basic·Standard 세 등급이 있습니다. 시험은 KTC·TTA·KTR이, 인증은 KISA가 맡습니다.

해외 제도와 이어지는 길은 상대와 등급까지 확인해야 합니다. [싱가포르 CSA](https://www.csa.gov.sg/our-programmes/certification-and-labelling-schemes/cybersecurity-labelling-scheme/about/)와는 상호 인정 약정이 있어, Basic 이상을 받으면 CLS(IoT) Level 3 요구를 충족한 것으로 인정합니다. 반대로 CLS(IoT) Level 3 이상을 받으면 KISA의 Basic을 충족한 것으로 인정합니다. 이 약정은 EU나 영국에 대한 것이 아닙니다. ETSI 표준에 맞춰 만들었다는 이유로 국내 시험이 면제된다고 볼 수도 없습니다.

영국은 2025-12-04부터 유효한 일본 JC-STAR STAR-1 라벨이나 싱가포르 CLS(Cybersecurity Labelling Scheme) 라벨(모든 등급)이 있으면 PSTI의 세 요구를 지킨 것으로 보고, SoC를 붙일 의무도 지킨 것으로 봅니다(2023년 규정 별표 2와 2A, [S.I. 2025/1267](https://www.legislation.gov.uk/uksi/2025/1267/contents/made)). KISA 인증은 이 목록에 없습니다. CSA는 상호 인정으로 받은 CLS 라벨을 다른 제도의 신청에 쓸 수 없다고 밝히므로, KISA 인증을 CLS로 바꿔 영국에 쓰는 길도 기대할 수 없습니다.

## 자주 하는 실수

- **스캔 결과를 적합성으로 적습니다.** 열린 포트가 80번뿐이라는 결과는 포트 이야기입니다. 그 페이지의 로그인이 안전한지는 말해 주지 않습니다.
- **예전 이미지의 시험 기록을 냅니다.** 버전 번호가 같아도 다시 빌드한 이미지는 다른 파일입니다. 해시로 묶습니다.
- **보안 칩이나 인증받은 부품으로 완제품을 설명합니다.** 부품의 인증서는 재료 하나입니다. 완제품의 범위, 판 번호, 시험 결과가 따로 있어야 합니다.
- **지원 기간을 5년으로 고정합니다.** 5년은 CRA의 최소값이고, 첫 출고일이 아니라 나가는 기기마다 맞아야 합니다.
- **SBOM을 한 번만 만듭니다.** 배포하는 이미지마다 다시 만들고 이미지의 파일과 맞춰 봅니다.

## 바뀌는 날짜는 여기서 확인합니다

법의 날짜와 목록은 개정으로 바뀝니다. RED의 보안 요구도 처음 정한 날짜에서 1년 미뤄진 적이 있습니다. 이 글의 날짜와 조문은 2026년 12월에 공개된 원문을 기준으로 합니다. 문서를 낼 때는 이 글이 아니라 원본을 확인하세요. 사고 신고 창구를 하나로 합치자는 제안(COM(2025) 837)도 나와 있습니다. 제안문은 CRA 14조의 기한을 바꾸지 않지만, 보고 창구는 확인해야 합니다.

| 확인할 것 | 보는 곳 |
|------|------|
| CRA를 처음 읽을 때 | 집행위원회의 [요약](https://digital-strategy.ec.europa.eu/en/policies/cra-summary), [제조사의 의무](https://digital-strategy.ec.europa.eu/en/policies/cra-manufacturers), [적합성평가](https://digital-strategy.ec.europa.eu/en/policies/cra-conformity-assessment) |
| CRA 조문과 정정 | [EUR-Lex의 규정 2024/2847](http://data.europa.eu/eli/reg/2024/2847/oj)에서 통합본(consolidated version)과 정정 |
| CRA 표준과 시행 준비 상황 | [집행위원회 시행 안내](https://digital-strategy.ec.europa.eu/en/factpages/cyber-resilience-act-implementation) |
| 보고 창구와 방법 | [집행위원회 보고 안내](https://digital-strategy.ec.europa.eu/en/policies/cra-reporting) |
| 조화표준이 실렸는지, 제한이 있는지 | EU 관보의 이행결정. 표준 이름만 보지 말고 제한 조건까지 |
| 영국 규정 | [legislation.gov.uk](https://www.legislation.gov.uk/uksi/2023/1007/contents)의 최신 개정본 |
| ETSI 표준의 판 | [ETSI 문서 목록](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/) |

## 정리

- TH-1에는 EU의 RED와 CRA, 영국의 PSTI가 적용됩니다. ETSI와 EN 18031은 법이 아니라 법을 지켰음을 입증하는 데 쓰는 표준입니다.
- 출시는 모델이 아니라 한 대마다 따집니다. 2027-12-11부터 나가는 기기는 같은 모델이라도 CRA 전체를 따르고, 보고 의무는 이미 판 기기에도 붙습니다.
- 지원 종료일은 마지막 출고일에서 셉니다. CRA는 최소 5년이고 더 오래 쓸 제품이면 더 길어야 합니다. PSTI는 연수를 정하지 않습니다.
- 실행 기록과 사람의 답은 출고 이미지의 해시와 묶습니다. 이미지가 바뀌면 둘 다 다시 받습니다.
- 스크립트는 공통 비밀번호, 선언하지 않은 포트, 서명 없는 업데이트, SBOM 누락처럼 이 글에서 심은 실수를 찾았습니다. 비밀번호 생성 방법, 정적 링크된 라이브러리의 영향, 제품 분류는 사람이 답합니다.
- `not found`는 안전하다는 뜻이 아니고, 증거가 모두 모여도 적합 판정은 아닙니다.

## 다음 편 예고

이번 글에서는 우리가 만든 이미지를 우리가 열어 봤습니다. [Ch 9: 펌웨어 분석](/blog/embedded/embedded-security/chapter09-firmware-analysis)에서는 소스 없이 펌웨어 파일만 받은 사람이 무엇을 찾아낼 수 있는지 봅니다.

## 근거 자료

- EU CRA: [규정 (EU) 2024/2847](http://data.europa.eu/eli/reg/2024/2847/oj)의 2, 7, 13, 14, 32, 64, 69, 71조와 부속서 I~IV, [집행위원회 지침 C/2026/6013](http://data.europa.eu/eli/C/2026/6013/oj)(구속력 없는 해석), [집행위원회 FAQ](https://ec.europa.eu/newsroom/dae/redirection/document/122331)
- EU RED: [지침 2014/53/EU](http://data.europa.eu/eli/dir/2014/53/oj)의 3, 17조, 위임규정 [2022/30](http://data.europa.eu/eli/reg_del/2022/30/oj), [2023/2444](http://data.europa.eu/eli/reg_del/2023/2444/oj), [2026/339](http://data.europa.eu/eli/reg_del/2026/339/oj), 이행결정 [2025/138](http://data.europa.eu/eli/dec_impl/2025/138/oj)
- 영국: [PSTI Act 2022](https://www.legislation.gov.uk/ukpga/2022/46/contents)의 9, 36, 38, 54조, [2023년 규정](https://www.legislation.gov.uk/uksi/2023/1007/contents)의 별표 1~4와 2A
- 표준과 지침: [ETSI EN 303 645 V3.1.3](https://www.etsi.org/deliver/etsi_en/303600_303699/303645/03.01.03_60/en_303645v030103p.pdf), [ETSI TS 103 701 V2.1.1](https://www.etsi.org/deliver/etsi_ts/103700_103799/103701/02.01.01_60/ts_103701v020101p.pdf), [NIST IR 8259 Rev. 1](https://csrc.nist.gov/pubs/ir/8259/r1/final), [NIST IR 8425](https://csrc.nist.gov/pubs/ir/8425/final), [ISA의 62443 소개](https://www.isa.org/standards-and-publications/isa-standards/isa-iec-62443-series-of-standards), [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html)
- 차량: EU 관보판 [UN R155](http://data.europa.eu/eli/reg/2021/387/oj)와 [UN R156](http://data.europa.eu/eli/reg/2021/388/oj), [규정 (EU) 2019/2144](http://data.europa.eu/eli/reg/2019/2144/oj) 부속서 II

## 전체 코드

버려도 되는 Debian 13 arm64 가상 머신의 빈 폴더에 여섯 파일을 저장하고, 그 안에서 root로 본문의 명령을 차례로 돌립니다. 평소 쓰는 PC에서는 돌리지 않습니다. `try.sh`까지 1분 안에 끝납니다. 이미지에는 매번 새로 만든 키가 들어가므로 해시는 돌릴 때마다 달라집니다. 패키지를 새로 받으면 버전과 CVE 개수도 달라질 수 있습니다. 예제의 업데이트 키는 폴더 안에 그대로 있으므로 실제 제품에 쓰면 안 됩니다. 제품의 서명 키를 두는 곳은 [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)에서 다룹니다.

<details>
<summary>make-product.sh, labels.py, sbom.py, boot.sh, evidence.py, try.sh</summary>

`make-product.sh`는 예제 제품을 만듭니다. `BAD`에 적은 실수를 남깁니다.

```bash title="make-product.sh"
#!/bin/bash
# usage: [BAD="login port ..."] make-product.sh DIR    build the example thermometer
# BAD lists the mistakes to leave in: login label key port uart update sbom contact support
set -euo pipefail; cd "$(dirname "$0")"; PATH=$PATH:/usr/sbin
d=$1 r=$1/rootfs; bad() { [[ " ${BAD:-} " == *" $1 "* ]]; }
[ ! -e "$d" ] || [ -e "$d/copied.txt" ] || { echo "$d is not an example product"; exit 1; }
rm -rf "$d"; mkdir -p "$r"/{bin,sbin,lib,etc/init.d,www,proc,dev,tmp,data} "$d"/{public/.well-known,factory,evidence}

# programs: BusyBox, the openssl command and the libraries it needs
put() { mkdir -p "$r$(dirname "$2")"; cp -L "$1" "$r$2"; echo "$(realpath "$1") $2" >> "$d/copied.txt"; }
put /usr/bin/busybox /bin/busybox
bad sbom && ./sbom.py "$d"                              # too early: openssl is not there yet
put /usr/bin/openssl /bin/openssl
ldd /usr/bin/openssl | grep -o '/[^ ]*' | while read -r f; do put "$f" "$f"; done
for a in sh cat cp echo sleep httpd telnetd login; do ln -s busybox "$r/bin/$a"; done
bad sbom || ./sbom.py "$d"

# accounts: "*" means that no password can open the account
hash='*'; bad login && hash=$(openssl passwd -6 -salt thermo admin1234)
echo 'root:x:0:0:root:/:/bin/sh' > "$r/etc/passwd"
echo "root:$hash:20000:0:99999:7:::" > "$r/etc/shadow"

# services
echo '<h1>TH-1 setup</h1>' > "$r/www/index.html"
{ echo '#!/bin/sh'; echo 'httpd -p 80 -h /www'
  bad port && echo 'telnetd -p 23 -l /bin/login'; echo 'exit 0'; } > "$r/etc/init.d/rcS"
echo '::sysinit:/etc/init.d/rcS' > "$r/etc/inittab"
bad uart && echo 'ttyS0::askfirst:/bin/sh' >> "$r/etc/inittab"

# update: the device holds the public key and checks FILE.sig before installing
openssl genpkey -algorithm ed25519 -out "$d/factory/update.key"
openssl pkey -in "$d/factory/update.key" -pubout -out "$r/etc/update.pub"
skip=''; bad update && skip='[ -f "$1.sig" ] || { cp "$1" /data/firmware; exit 0; }'
cat > "$r/sbin/apply-update" <<EOF
#!/bin/sh
$skip
openssl pkeyutl -verify -pubin -inkey /etc/update.pub -rawin -in "\$1" \\
    -sigfile "\$1.sig" > /dev/null 2>&1 || { echo refused; exit 1; }
cp "\$1" /data/firmware
EOF
chmod +x "$r/etc/init.d/rcS" "$r/sbin/apply-update"
bad key && openssl genpkey -algorithm ed25519 -out "$r/etc/cloud.key"

# factory labels: one password per unit
label=random; bad label && label=mac; ./labels.py ${LABEL:-$label} > "$d/factory/labels.csv"

# what the team declares, and what a customer can read
end=2033-03 ack='within 3 working days' news='every 14 days'
bad support && end=2029-03
cat > "$d/product.json" <<EOF
{"model": "TH-1", "version": "1.0.0", "ports": {"tcp/80": "setup page"},
 "last_unit": "2028-02-28", "support_end": "$end",
 "report_ack": "$ack", "report_news": "$news"}
EOF
bad contact && ack='as soon as we can' news=''
cat > "$d/public/.well-known/security.txt" <<EOF
Contact: mailto:security@example.com
Policy: https://example.com/security.html
Expires: $(date -u -d '+300 days' +%Y-%m-%dT00:00:00Z)
EOF
echo "<p>We confirm a report $ack and send news $news until it is fixed.</p>" > "$d/public/security.html"
echo "<p>TH-1 gets security updates until $end.</p>" > "$d/public/support.html"
echo "defined support period: until $end" > "$d/public/statement-uk.txt"
truncate -s 24M "$d/thermo.img"; mke2fs -q -t ext4 -F -d "$r" "$d/thermo.img"
echo "built $d/thermo.img"
```

`labels.py`는 공장 라벨 200장을 만듭니다.

```python title="labels.py"
#!/usr/bin/env python3
# usage: labels.py random|mac|counter|serial|recipe    print 200 label rows
import csv, hashlib, secrets, sys
rows = csv.writer(sys.stdout, lineterminator="\n")
rows.writerow(["serial", "mac", "password"])
for n in range(200):
    serial, mac = f"TH1-27{n:05d}", f"02:00:00:00:{n >> 8:02x}:{n & 255:02x}"
    rows.writerow([serial, mac, {
        "random": secrets.token_hex(6),
        "mac": hashlib.md5(mac.encode()).hexdigest()[:8],
        "counter": f"thermo{n:04d}",
        "serial": "pw" + serial[-5:],
        "recipe": hashlib.sha256(f"TH-1/{serial}".encode()).hexdigest()[:12],
    }[sys.argv[1]]])
```

`sbom.py`는 이미지에 복사한 파일이 어느 Debian 패키지에서 왔는지 찾아 CycloneDX 1.6 형식으로 적습니다.

```python title="sbom.py"
#!/usr/bin/env python3
# usage: sbom.py DIR    write DIR/evidence/sbom.json for the programs copied so far
import hashlib, json, pathlib, subprocess, sys, urllib.parse
top = pathlib.Path(sys.argv[1])
def dpkg(*args): return subprocess.run(["dpkg-query", *args], capture_output=True, text=True, check=True).stdout
packages = {}
for line in (top / "copied.txt").read_text().splitlines():
    source, target = line.split()
    name = dpkg("-S", source).split(": ")[0].split(":")[0]
    version, inside = dpkg("-W", "-f", "${Version}\t${Built-Using}\n", name).splitlines()[0].split("\t")
    item = packages.setdefault(name, {"type": "library", "bom-ref": name, "name": name, "version": version,
                                      "purl": f"pkg:deb/debian/{name}@{urllib.parse.quote(version, safe='')}",
                                      "components": []})
    if inside: item["properties"] = [{"name": "debian:built-using", "value": inside}]
    digest = hashlib.sha256((top / "rootfs" / target[1:]).read_bytes()).hexdigest()
    item["components"].append({"type": "file", "name": target, "hashes": [{"alg": "SHA-256", "content": digest}]})
(top / "evidence/sbom.json").write_text(json.dumps({
    "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
    "metadata": {"component": {"type": "firmware", "name": "TH-1", "version": "1.0.0"}},
    "components": list(packages.values())}, indent=1) + "\n")
```

`boot.sh`는 이미지를 격리된 네트워크에서 실행하고 결과를 `runtime.txt`에 남깁니다.

```bash title="boot.sh"
#!/bin/bash
# usage: boot.sh DIR    run the image in its own network and record what it really does (root)
set -euo pipefail; cd "$(dirname "$0")"
d=$1 m=$(mktemp -d) w=$(mktemp -d); trap 'rm -rf "$m" "$w"' EXIT

# five updates: only the first one may be installed
openssl genpkey -algorithm ed25519 -out "$w/other.key"
for n in good changed unsigned other-key swapped; do echo "firmware $n" > "$w/$n"; done
for n in good changed swapped; do openssl pkeyutl -sign -inkey "$d/factory/update.key" -rawin -in "$w/$n" -out "$w/$n.sig"; done
openssl pkeyutl -sign -inkey "$w/other.key" -rawin -in "$w/other-key" -out "$w/other-key.sig"
echo "one more line" >> "$w/changed"; cp "$w/good.sig" "$w/swapped.sig"; rm "$w/other.key"

export m w img="$d/thermo.img" log="$d/evidence/runtime.txt"
unshare --mount --net --pid --fork bash -euc '
    ip link set lo up
    mount -o loop,ro "$img" "$m"; mount -t proc proc "$m/proc"; mount --bind /dev "$m/dev"
    mount -t tmpfs tmpfs "$m/data"; mount --bind "$w" "$m/tmp"; mount -t proc proc /proc
    echo "image $(sha256sum < "$img" | cut -d" " -f1)"
    chroot "$m" /etc/init.d/rcS; sleep 1
    ss -Hlntu | while read -r proto _ _ _ addr _; do echo "port $proto/${addr##*:}"; done | sort -u
    for n in good changed unsigned other-key swapped; do
        rm -f "$m/data/firmware"; chroot "$m" /sbin/apply-update "/tmp/$n" > /dev/null || true
        if [ -e "$m/data/firmware" ]; then echo "update $n installed"; else echo "update $n refused"; fi
    done' > "$log.new"
mv "$log.new" "$log"; cat "$log"
```

`evidence.py`는 재료를 모아 세 갈래의 표를 만듭니다.

```python title="evidence.py"
#!/usr/bin/env python3
"""usage: evidence.py DIR    collect evidence for one image. This is not a verdict of conformity."""
import csv, datetime, hashlib, json, pathlib, re, subprocess, sys, tempfile
top = pathlib.Path(sys.argv[1]); today = datetime.date.today()
image = hashlib.sha256((top / "thermo.img").read_bytes()).hexdigest()
FOUND, SEEN, NONE = "problem", "seen", "not found"      # "not found": this search saw nothing
class Missing(Exception): pass
def text(name): return (top / name).read_text()
def product(): return json.loads(text("product.json"))

def runtime(kind):
    lines = [line.split() for line in text("evidence/runtime.txt").splitlines()]
    if [line[1:] for line in lines if line[0] == "image"] != [[image]]: raise Missing("runtime.txt was recorded for another image")
    return [line[1:] for line in lines if line[0] == kind]

def login(root):
    rows = [line.split(":") for name in ("passwd", "shadow") for line in (root / "etc" / name).read_text().splitlines()]
    if not rows: raise Missing("no account in the image")
    usable = [row[0] for row in rows if row[1] != "x" and not row[1].startswith(("*", "!"))]
    return (FOUND, f"{', '.join(usable)} can log in, same password on all units") if usable \
        else (NONE, "no account in the image has a password")

def label(root):
    rows = list(csv.DictReader(text("factory/labels.csv").splitlines())); words = [r["password"] for r in rows]
    if not rows or not all(words): raise Missing("labels.csv has no passwords")
    if len(set(words)) < len(words): return FOUND, "two units share a password"
    stems = {re.sub(r"\d", "", w) for w in words}
    if len(stems) == 1 and (stems != {""} or len({int(b) - int(a) for a, b in zip(words, words[1:])}) == 1):
        return FOUND, "the passwords differ only in digits"
    for row in rows:
        for public in (row["serial"], row["mac"], row["mac"].replace(":", "")):
            for form in (public, public.lower(), public.upper()):
                if form in row["password"] or re.sub(r"\W", "", form)[-6:] in row["password"]:
                    return FOUND, f"{row['serial']}: the password contains a public id"
                for name in ("md5", "sha1", "sha256"):
                    if row["password"].lower() in hashlib.new(name, form.encode()).hexdigest():
                        return FOUND, f"{row['serial']}: the password is part of {name}(public id)"
    return NONE, f"{len(rows)} labels: no copy, no decimal counter, no plain hash of serial or MAC"

def secret(root):
    files = [p for p in root.rglob("*") if p.is_file() and not p.is_symlink()]
    if not files: raise Missing("no file in the image")
    hits = [f"/{p.relative_to(root)}" for p in files if re.search(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/]{16}",
                                                                p.read_bytes())]
    return (FOUND, f"{', '.join(hits)} is the same private key on all units") if hits \
        else (NONE, "no PEM private key in the image")

def port(root):
    opened = {row[0] for row in runtime("port")}; declared = set(product()["ports"])
    unrun = [line for line in (root / "etc/inittab").read_text().splitlines()
             if re.search(r"^[^#:]*:[^:]*:(respawn|once|wait):", line) and not re.search(r"/(ba|a|da)?sh(\s|$)|getty", line)]
    if unrun: raise Missing(f"boot.sh runs only rcS, not {unrun[0]}")
    if not opened: raise Missing("no port was open, so the services did not start")
    if opened - declared: return FOUND, f"open but not declared: {', '.join(sorted(opened - declared))}"
    if declared - opened: return FOUND, f"declared but closed: {', '.join(sorted(declared - opened))}"
    return SEEN, f"open ports match the declared list: {', '.join(sorted(opened))}"

def uart(root):
    shells = [line for line in (root / "etc/inittab").read_text().splitlines()
              if re.search(r"^[^#:]*:[^:]*:(?!sysinit|shutdown|ctrlaltdel)\w+:.*?/(ba|a|da)?sh(\s|$)", line)]
    return (FOUND, f"shell without login: {shells[0]}") if shells else (NONE, "no shell line in inittab")

def update(root):
    result = {name: what for name, what in runtime("update")}
    if len(result) < 5: raise Missing("runtime.txt has fewer than 5 update trials")
    if result["good"] != "installed": return FOUND, "the good update was refused"
    wrong = [name for name, what in result.items() if name != "good" and what == "installed"]
    return (FOUND, f"installed: {', '.join(wrong)}") if wrong else (SEEN, "good update installed, 4 bad ones refused")

def sbom(root):
    known = {h["content"] for c in json.loads(text("evidence/sbom.json"))["components"]
             for f in c["components"] for h in f["hashes"]}
    elf = [p for p in root.rglob("*") if p.is_file() and not p.is_symlink() and p.read_bytes()[:4] == b"\x7fELF"]
    if not elf: raise Missing("no program in the image")
    lost = sorted(p.name for p in elf if hashlib.sha256(p.read_bytes()).hexdigest() not in known)
    return (FOUND, f"{len(lost)} of {len(elf)} programs are not in it: {', '.join(lost[:3])} ...") if lost \
        else (SEEN, f"all {len(elf)} programs and libraries are listed")

def contact(root):
    fields = {key.lower(): value for key, value in
              re.findall(r"^(\w+): *(\S+)$", text("public/.well-known/security.txt"), re.M)}
    page = text("public/security.html")
    if "contact" not in fields: return FOUND, "security.txt has no Contact"
    if datetime.date.fromisoformat(fields.get("expires", "0001-01-01")[:10]) <= today: return FOUND, "security.txt has expired"
    for key in ("report_ack", "report_news"):
        if not product()[key] or product()[key] not in page: return FOUND, f"security.html does not say: {product()[key]}"
    return SEEN, "contact, reply time and news interval are published"

def support(root):
    end, last = product()["support_end"], product()["last_unit"]
    for name in ("support.html", "statement-uk.txt"):
        if end not in text(f"public/{name}"): return FOUND, f"{name} does not say {end}"
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", end): return FOUND, f"{end} is not a year and month"
    if end < f"{int(last[:4]) + 5}{last[4:7]}": return FOUND, f"{end} is less than 5 years after the last unit ({last})"
    return SEEN, f"{end} is on both pages, 5 years or more after the last unit"

MACHINE = [("login", login, "EN 5.1-1 | UK 1 | CRA I(2)(d)"), ("label", label, "EN 5.1-2 | UK 1(3) | CRA I(2)(d)"),
           ("key", secret, "EN 5.4-4 | CRA I(2)(d)(e)(f)"), ("port", port, "EN 5.6-1 | CRA I(2)(j)"),
           ("uart", uart, "EN 5.6-4A | CRA I(2)(j)"), ("update", update, "EN 5.3-10 | CRA II(7)"),
           ("sbom", sbom, "CRA II(1)"), ("contact", contact, "EN 5.2-1 | UK 2 | CRA II(5)(6)"),
           ("support", support, "EN 5.3-13 | UK 3 | CRA 13(8)(19)")]
PERSON = [("generator", "how label passwords are made", "UK 1(3)"), ("services", "why each open port is needed", "CRA I(2)(j)"),
          ("known-cves", "known vulnerabilities in the SBOM parts", "CRA I(2)(a)"),
          ("risk", "risk assessment covers app and cloud", "CRA 13(2)-(4)"),
          ("lifetime", "why this support period is long enough", "CRA 13(8)"),
          ("erase", "factory reset erases user data on a real unit", "EN 5.11-1 | CRA I(2)(m)")]
EXPERT = [("class", "product class and assessment route", "CRA 7, 32"), ("radio", "which RED points apply, how to test", "RED 3(3)"),
          ("roles", "who is manufacturer and importer, who signs", "UK Act 7, 9 | CRA 3")]

table = []
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(["/usr/sbin/debugfs", "-R", f"rdump / {tmp}", top / "thermo.img"], capture_output=True, check=True)
    for name, check, clause in MACHINE:
        try: state, note = check(pathlib.Path(tmp))
        except Missing as why: state, note = "no evidence", str(why)
        except FileNotFoundError as why: state, note = "no evidence", f"no file {pathlib.Path(why.filename).name}"
        except Exception as why: state, note = "no evidence", f"cannot read it: {why!r}"
        table.append(("machine", name, state, note, clause))
try: signed = {(r["item"], r["image"]): r for r in csv.DictReader(text("evidence/decisions.csv").splitlines())}
except FileNotFoundError: signed = {}
for group, items in (("person", PERSON), ("expert", EXPERT)):
    for name, question, clause in items:
        row = signed.get((name, image))
        done = row and all((row.get(k) or "").strip() for k in ("who", "date", "answer"))
        table.append((group, name, "answered" if done else "open", f"{row['who']}: {row['answer']}" if done else question, clause))

with open(top / "evidence/evidence.csv", "w", newline="") as out:
    csv.writer(out).writerows([("image", "group", "item", "state", "note", "clause"), *((image, *row) for row in table)])
print(f"image {image[:12]}  version {product()['version']}")
title = {"machine": "MACHINE: what a script saw", "person": "PERSON: the team decides and signs",
         "expert": "EXPERT: ask a lawyer, a notified body or a test lab"}
for group in title:
    print(f"\n{title[group]}")
    for row in table:
        if row[0] == group: print(f"  {row[1]:<10} {row[2]:<11} {row[3]}")
count = {state: sum(row[2] == state for row in table) for state in ("problem", "no evidence", "open")}
print("\n" + ", ".join(f"{n} {state}" for state, n in count.items()) + ". Evidence only, not a verdict of conformity.")
sys.exit(any(count.values()))
```

`try.sh`는 실수를 하나씩 넣어 도구를 시험합니다.

```bash title="try.sh"
#!/bin/bash
# usage: try.sh    plant one mistake at a time and see whether evidence.py notices (root)
cd "$(dirname "$0")"; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
show() { ./evidence.py "$t/p" | grep -E "^  ${2:-$1} " | sed "s/^ */$(printf '%-16s' "$1")/"; }
clean() { ./make-product.sh "$t/p" > /dev/null; ./boot.sh "$t/p" > /dev/null; }

for b in login label key port uart update sbom contact support; do
    BAD=$b clean; show "$b" "$b"
    n=$(./evidence.py "$t/p" | grep -c ' problem  '); [ "$n" = 1 ] || echo "  expected 1 problem, got $n"
done
for l in counter serial recipe; do LABEL=$l clean; show "label:$l" label; done
clean
echo "x" >> "$t/p/thermo.img";                   show "stale runtime" update
clean; sed -i "1i image 0000" "$t/p/evidence/runtime.txt"; show "two images" update
clean; rm "$t/p/evidence/runtime.txt";           show "no runtime" port
clean; sed -i '/unsigned/d' "$t/p/evidence/runtime.txt"; show "4 trials" update
clean; echo '{}' > "$t/p/evidence/sbom.json";    show "empty sbom" sbom
clean; sed -i 's/Expires: ..../Expires: 2025/' "$t/p/public/.well-known/security.txt"; show "old contact" contact
sign() { echo "item,image,who,date,answer"; echo "services,$1,$2,2027-02-01,port 80 is the setup page"; }
clean; i=$(sha256sum < "$t/p/thermo.img" | cut -d' ' -f1)
sign "$i" "J. Park" > "$t/p/evidence/decisions.csv"; show "signed" services
sign "$i" "" > "$t/p/evidence/decisions.csv";        show "no name" services
sign "$i" "J. Park" > "$t/p/evidence/decisions.csv"; clean; show "rebuilt" services
```

</details>

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — CRA 13조가 요구하는 위험 평가의 재료가 되는, 무엇을 누구에게서 지킬지 정하는 방법
- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — EN 303 645의 5.7이 권고하는 부팅 검증을 실제로 만드는 법
- [Ch 6: OTA 업데이트](/blog/embedded/embedded-security/chapter06-ota-update) — 예전 버전 거부와 되돌리기가 어떤 조건에서 동작하는지
- [Ch 7: 사이드채널 공격](/blog/embedded/embedded-security/chapter07-side-channel) — 문서와 스크립트로는 보이지 않는 물리 공격
- [Ch 9: 펌웨어 분석](/blog/embedded/embedded-security/chapter09-firmware-analysis) — 소스 없이 펌웨어 파일을 받은 사람이 구조와 문자열을 찾아내는 방법
- [Ch 10: 보안 SDLC와 SBOM](/blog/embedded/embedded-security/chapter10-sdlc) — 이 글의 표와 보고 기한을 릴리스마다 돌리는 절차
