---
title: "임베디드 보안 개발 라이프사이클 — Secure SDLC 적용"
slug: "embedded/embedded-security/chapter10-sdlc"
date: 2026-05-21T09:10:00
description: "라이브러리 취약점 하나가 공개됐을 때 출고한 네 버전 중 무엇이 걸리는지 가립니다. 버전 번호가 틀리는 이유, SBOM과 바이너리를 묶는 출고 검사, VEX 판정과 24시간 안의 담당을 개발 단계마다 남길 기록으로 정리합니다."
tags: [SDLC, SDL, SBOM, threat-modeling, supply-chain]
series: "Embedded Security"
seriesOrder: 10
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **취약점이 공개된 날 아침에 답할 수 있는지는 출고하던 날 정해집니다.** 이 글은 일부러 네 번 출고한 온도계 펌웨어를 놓고 "어느 버전이 걸리나"를 버전 번호, 서명, 심볼, 재빌드, 공격 입력의 다섯 가지로 물어봅니다. 버전 번호는 넷 중 셋을 틀립니다. 그다음 답을 가른 기록이 개발의 어느 단계에서 나왔어야 하는지 거슬러 올라갑니다.

## 화요일 아침의 질문

온도계 TH-1을 팔기 시작한 지 석 달이 지났습니다. 설정 데이터를 읽는 데 쓰는 라이브러리 `tlv`에 권고문이 올라왔습니다. "2.3.1보다 낮은 버전은 이름 길이를 확인하지 않는다." 영업 담당자가 묻습니다. "우리 제품도 해당되나요? 고객에게 뭐라고 답하죠?"

앞의 아홉 장에서 시큐어 부트와 키 저장, OTA, TLS를 하나씩 봤지만 이 질문에 답하는 기술은 그 안에 없습니다. 답은 **출고할 때 무엇을 기록해 두었는가**에 있습니다. 소프트웨어를 기획부터 지원 종료까지 다루는 절차를 SDLC(Software Development Life Cycle, 소프트웨어 개발 수명주기)라고 하고, 그 단계마다 보안 활동과 기록을 넣은 것을 보안 SDLC라고 부릅니다. 절차 이름부터 외우면 문서만 늘어나기 쉬우므로, 이 글은 순서를 뒤집어 질문 하나에서 출발합니다.

**출고한 네 버전 가운데 이 취약점에 걸리는 것은 무엇이고, 그 답을 하루 안에 내려면 각 단계에서 무엇을 남겼어야 할까요?**

TH-1은 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 온도계에서 이름과 판매 조건만 빌렸습니다. `tlv` 라이브러리와 권고문은 이 글을 위해 만든 가상의 것이고, 코드와 출력은 실제로 돌린 것입니다.

## 네 번의 출고

`tlv`는 태그 1바이트, 길이 1바이트, 값으로 이어진 데이터를 읽습니다. 태그 1은 기기 이름입니다. 2.3.0의 문제는 이 함수에 있습니다.

```c title="tlv/2.3.0/tlv_name.c"
#include <stddef.h>
#include <string.h>
int tlv_name(const unsigned char *in, size_t n, char *out, size_t capacity)
{
    (void)capacity;                         /* the bug: never compared with the length */
    if (n < 2 || in[0] != 1 || (size_t)in[1] + 2 > n)
        return -1;
    memcpy(out, in + 2, in[1]);
    return 0;
}
```

받는 쪽의 크기 `capacity`를 인자로 받고도 비교하지 않습니다. TH-1은 이름을 16바이트 배열에 받고, 바로 뒤에 관리자 여부를 나타내는 `admin`을 두었습니다.

```c title="th1.c (일부)"
struct settings { char name[16]; unsigned char admin; char reserved[47]; };
```

17바이트짜리 이름을 보내면 마지막 바이트가 `admin`을 덮습니다. 4바이트 이름과 17바이트 이름을 차례로 넣어 봅니다.

```bash
releases/1.1.0/th1 normal.tlv
releases/1.1.0/th1 long.tlv
```

```text
records=1 admin=0
records=1 admin=1
```

프로그램은 죽지 않고 조용히 관리자 권한이 켜졌습니다. 이제 출고 기록입니다.

| 버전 | 개발 기록에 적힌 것 |
|------|------|
| 1.0.0 | `tlv` 2.3.0. 이름 설정 기능(`SETUP_NAME`)은 아직 끔 |
| 1.1.0 | `tlv` 2.3.0. 이름 설정 기능을 켬 |
| 1.2.0 | 시험하다가 긴 이름 문제를 찾아 직접 고침. 버전은 `2.3.0+th1`로 적음 |
| 1.3.0 | `tlv`를 정식 버전 2.3.1로 올림 |

1.0.0과 1.1.0, 1.3.0은 같은 빌드 PC `pc-a`에서, 1.2.0은 `pc-b`에서 만들었습니다. 버전마다 부품 목록인 SBOM(Software Bill of Materials)을 만들고, 그 안에 바이너리의 SHA-256을 적어 회사 키로 서명했습니다. [전체 코드](#전체-코드)의 `release.sh`가 이 일을 합니다.

## 버전 번호는 셋을 틀립니다

권고문의 "2.3.1보다 낮은 버전"을 SBOM의 버전과 비교하면 답이 바로 나옵니다. 1.0.0, 1.1.0, 1.2.0은 해당되고 1.3.0은 안전합니다. 이 답이 맞는지 바이너리에도 물어봅니다. `check.py`는 버전마다 다섯 가지를 봅니다.

| 열 | 묻는 것 |
|------|------|
| `version` | SBOM의 버전이 권고문의 범위에 드는가 |
| `signature` | SBOM의 서명이 맞고, 바이너리의 해시가 SBOM에 적힌 값과 같은가 |
| `tlv_name` | 바이너리에 문제의 함수가 들어 있는가 |
| `rebuild` | 적힌 버전의 소스를 빈 폴더에서 다시 빌드하면 같은 파일이 나오는가 |
| `long.tlv` | 17바이트 이름을 넣으면 어떻게 되는가 |

```bash
./check.py; echo "exit $?"
```

```text
release  tlv        version   signature  tlv_name  rebuild    long.tlv
1.0.0    2.3.0      affected  ok         no        same       records=1 admin=0
1.1.0    2.3.0      affected  ok         yes       same       records=1 admin=1
1.2.0    2.3.0+th1  affected  ok         yes       same       rejected
1.3.0    2.3.1      ok        ok         yes       DIFFERENT  records=1 admin=1
exit 1
```

버전 번호의 답과 실제가 이렇게 갈립니다.

| 버전 | 버전 번호의 답 | 실제 | 왜 다른가 |
|------|------|------|------|
| 1.0.0 | 해당 | 영향 없음 | 문제의 함수가 이미지에 들어가지 않음 |
| 1.1.0 | 해당 | **취약** | 일치 |
| 1.2.0 | 해당 | 고쳐짐 | 수정만 옮겨 심어 번호가 2.3.0에 머묾 |
| 1.3.0 | 안전 | **취약** | SBOM에는 2.3.1, 바이너리에는 2.3.0의 코드 |

1.0.0과 1.2.0은 헛걸음으로 끝나는 오답입니다. 필요 없는 업데이트를 서두르거나 고객을 놀라게 하지만, 조사하면 밝혀집니다. 위험한 쪽은 1.3.0입니다. "안전"이라는 답은 조사를 끝내 버리기 때문입니다.

### 1.3.0에서 무슨 일이 있었나

`pc-a`에 남은 오브젝트 파일과 2.3.1 소스의 날짜를 비교합니다. 이 명령은 macOS의 것이고, Linux에서는 `ls -l --time-style=full-iso`로 봅니다.

```bash
ls -lT cache/pc-a/tlv_name.o tlv/2.3.1/tlv_name.c
cmp releases/1.1.0/th1 releases/1.3.0/th1 && echo same
```

```text
-rw-r--r--@ 1 hawk  wheel  616 12월 27 13:40:24 2026 cache/pc-a/tlv_name.o
-rw-r--r--@ 1 hawk  wheel  260 11월 20 09:00:00 2026 tlv/2.3.1/tlv_name.c
same
```

`make`는 소스가 오브젝트보다 새로울 때만 다시 컴파일합니다. 배포 묶음을 풀면 소스 파일에는 배포한 날의 날짜가 남습니다. 2.3.1의 소스는 11월 20일 것이고, `pc-a`의 `tlv_name.o`는 그 뒤에 2.3.0으로 만든 것입니다. `make`가 보기에는 새로 할 일이 없습니다. 그래서 1.1.0과 1.3.0은 **한 바이트도 다르지 않은 같은 파일**이 되었습니다.

![1.1.0과 1.3.0의 빌드 비교. 1.1.0에서는 tlv 2.3.0 소스를 컴파일한 tlv_name.o가 링크된다. 1.3.0에서는 소스가 2.3.1로 바뀌었지만 컴파일을 건너뛰어 pc-a에 남은 2.3.0 오브젝트가 링크되고, SBOM에는 빌드할 때 지정한 버전인 2.3.1이 적힌다](/images/blog/embedded-security/diagrams/ch10-stale-object.svg)

`release.sh`는 빌드할 때 받은 버전 인자를 SBOM에 그대로 적었을 뿐이고, 컴파일이 실제로 일어났는지는 보지 않았습니다. 문제는 **SBOM과 바이너리가 서로 다른 것을 보고 만들어졌다**는 데 있습니다. 서명도 `ok`입니다. 서명은 이 파일을 우리가 내보냈고 그 뒤로 바뀌지 않았다는 것만 말합니다. 잘못 만든 파일에 서명해도 서명은 맞습니다.

반대로 `rebuild` 열은 취약점을 전혀 모르는데도 1.3.0만 `DIFFERENT`로 골라냈습니다. 이 검사는 1.3.0을 출고하던 날에도 돌릴 수 있었습니다.

### CVE / CWE / OSV — 추적

실제 제품에서는 권고문을 한 장씩 읽을 수 없으므로 데이터베이스에 묻습니다. 이름이 비슷해서 헷갈리지만 하는 일이 다릅니다.

| 이름 | 하는 일 |
|------|------|
| CVE(Common Vulnerabilities and Exposures) | 공개된 취약점 하나에 붙는 번호 |
| CWE(Common Weakness Enumeration) | 약점의 종류. `tlv_name`은 크기를 확인하지 않는 복사 |
| [NVD](https://nvd.nist.gov/) | CVE에 점수와 영향받는 버전 등을 덧붙인 미국 NIST의 데이터베이스 |
| [OSV.dev](https://osv.dev/) | 패키지 이름과 버전으로 물으면 해당하는 항목을 돌려줌 |

여기서도 버전을 어떻게 적느냐가 답을 바꿉니다. [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 이미지에 들어 있던 Debian 13의 glibc를 [OSV의 조회 API](https://google.github.io/osv.dev/post-v1-query/)에 세 가지로 물었습니다. 원래 버전만 적은 것, BusyBox에 정적으로 링크된 것(`deb13u4`), 이미지의 `libc.so.6`(`deb13u6`)입니다.

```bash
./osv.sh 2.41 2.41-12+deb13u4 2.41-12+deb13u6
```

```text
2.41               45
2.41-12+deb13u4    34
2.41-12+deb13u6    11
```

2026-12-27의 결과이고, 데이터베이스가 바뀌면 숫자도 바뀝니다. SBOM에 `2.41`이라고만 적었다면 이미 고친 `deb13u6`에도 34건이 더 따라붙습니다. 1.2.0과 같은 오답입니다. 배포판은 원래 버전을 그대로 둔 채 수정만 옮겨 심고 뒤의 숫자를 올리므로, **SBOM에는 배포판 버전을 끝까지** 적습니다. `deb13u4`와 `deb13u6`의 차이 23건은 보안 공지(DSA) 1건과 CVE 22건이고, 이 22라는 수는 Ch 8이 패키지의 변경 기록에서 센 것과 같습니다.

남은 11건도 곧바로 "취약"은 아닙니다. 그 함수를 부르는지, 밖에서 입력을 넣을 수 있는지를 가려야 합니다. 조회 결과는 답이 아니라 **조사할 목록**입니다.

## 판정을 적어 둡니다 — VEX

네 버전의 답을 메신저에 남기면 다음 달에 누군가 같은 조사를 다시 합니다. VEX(Vulnerability Exploitability eXchange)는 "이 제품은 이 취약점에 영향이 있는가"를 정해진 값으로 적는 형식입니다. [CycloneDX 1.6의 스키마](https://github.com/CycloneDX/specification/blob/1.6/schema/bom-1.6.schema.json)를 쓰면 네 버전은 이렇게 적힙니다.

| 버전 | `state` | 근거로 남길 것 | 다시 판단할 때 |
|------|------|------|------|
| 1.0.0 | `not_affected`, 이유는 `code_not_present` | 빌드 옵션, 심볼, 재빌드 일치 | 기능을 켤 때 |
| 1.1.0 | `exploitable` | `long.tlv`의 결과 | 업데이트를 내보냈을 때 |
| 1.2.0 | `resolved` | 고친 내용(diff), `long.tlv` 거부 | `tlv`를 바꿀 때 |
| 1.3.0 | `exploitable` | 1.1.0과 같은 파일이라는 비교 결과 | 업데이트를 내보냈을 때 |

아직 모를 때 쓰는 값은 `in_triage`(조사 중)입니다. 모르면서 `not_affected`로 적으면 1.3.0처럼 조사가 끝나 버립니다. 스키마의 설명은 `not_affected`에 이유를 함께 적으라고 하므로, 이유 칸을 채울 수 없으면 아직 `in_triage`입니다. 이유는 정해진 아홉 가지 가운데서 고릅니다. 코드가 없으면 `code_not_present`, 들어 있지만 실행될 길이 없으면 `code_not_reachable`, 특정 설정에서만 취약하면 `requires_configuration`입니다. 1.2.0의 `resolved`는, 고친 내용(diff)을 SBOM의 그 부품에 `pedigree`로 넣었다면 `resolved_with_pedigree`로 적습니다. 1.0.0의 기록은 이렇게 나옵니다.

```bash
./vex.py 1.0.0 not_affected code_not_present \
    "SETUP_NAME is off; tlv_name is not linked; clean rebuild is identical"
```

```json
{
 "id": "EXAMPLE-2027-001",
 "analysis": {
  "state": "not_affected",
  "detail": "SETUP_NAME is off; tlv_name is not linked; clean rebuild is identical",
  "justification": "code_not_present"
 },
 "affects": [
  {
   "ref": "TH-1@1.0.0"
  }
 ]
}
```

`vex.py`는 사람이 정한 값을 형식에 맞춰 쓰기만 합니다. 위 출력은 파일의 취약점 항목만 보여 줍니다. 만든 SBOM과 이 VEX 파일은 위 스키마로 검증했습니다. 고객이 받은 버전과 대조할 수 있도록 VEX도 버전마다 따로 두고, 판정이 바뀌면 고쳐서 다시 냅니다.

## 24시간 안에 누가 정하나

EU의 CRA(Cyber Resilience Act)는 제품의 취약점이 **실제로 악용되고 있음**을 알게 되면 24시간 안에 조기 경고를 내라고 합니다. 권고문이 나왔다는 것만으로는 보고 대상이 아닙니다. 심각한 사고까지 포함한 조건과 기한, 보고받는 곳은 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards#판-뒤에-도는-시계--cra-보고)에 있습니다. 여기서는 그 시간 안에 사람이 움직일 순서를 정합니다. 아래 시간과 역할은 이 글이 정한 예이므로 회사에 맞게 바꿉니다.

| 신고 뒤 | 할 일 | 결정하는 사람 | 없으면 |
|------|------|------|------|
| 1시간 | 받은 시각을 적고 담당자를 정함 | 보안 담당 | 당번 개발자 |
| 4시간 | SBOM으로 후보 버전을 고르고, 바이너리로 확인 | 펌웨어 책임자 | 빌드 담당 |
| 8시간 | 악용된 증거가 있는지 판단하고 그 시각을 적음 | 보안 담당과 법무 | 제품 책임자 |
| 12시간 | 임시 조치를 정함(이름 설정 기능 끄기 등) | 제품 책임자 | 펌웨어 책임자 |
| 20시간 | 보고 대상이면 조기 경고를 냄 | 미리 지정한 보고 담당 | 지정한 대리인 |

표에서 자주 비는 곳은 마지막 열입니다. 휴가 기간에 신고가 오는 경우, 라이브러리 관리자가 답하지 않는 경우, 어느 버전인지 모르는 경우를 넣고 한 번 연습해 보면 빈칸이 드러납니다. 4시간 줄은 `check.py` 같은 도구가 이미 있고 **출고한 바이너리와 그 소스를 보관하고 있을 때**만 지킬 수 있습니다.

신고가 우리에게 도착하는 길도 있어야 합니다. [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html)의 `security.txt`는 웹 사이트의 `/.well-known/security.txt`에 연락처를 두는 형식이고, `Contact`와 `Expires`가 꼭 있어야 합니다. `Expires`는 이 날짜가 지나면 내용을 믿지 말라는 표시이고, 1년을 넘기지 않기를 권합니다(2.5.5절). 갱신할 담당자도 정해 둡니다. 아래의 주소는 예시용 도메인입니다.

```text title="security.txt"
Contact: mailto:security@example.com
Policy: https://example.com/security/policy
Preferred-Languages: en, ko
Expires: 2027-06-30T23:59:59Z
```

## 일곱 단계에서 남겼어야 할 것

이제 거꾸로 갑니다. 화요일 아침에 쓴 기록이 각각 어느 단계에서 나오는지 표로 모았습니다. 단계는 [Microsoft SDL(Security Development Lifecycle)](https://www.microsoft.com/en-us/securityengineering/sdl/practices)의 열 가지 실천 항목을 참고해 이 글에서 일곱으로 묶은 것입니다. 미국 NIST의 [SSDF(Secure Software Development Framework)](https://csrc.nist.gov/pubs/sp/800/218/final)도 비슷한 활동을 다르게 묶습니다. 이름보다 마지막 열이 중요합니다.

| 단계 | TH-1이 남길 것 | 없으면 화요일에 생기는 일 |
|------|------|------|
| 교육 | 지난 결함과 그 원인을 적은 목록 | 1.2.0에서 고친 실수를 다른 코드에서 되풀이 |
| 요구 | "배열보다 긴 이름은 거부한다"와 그 시험 | 무엇이 정상 동작인지부터 논쟁 |
| 설계 | 설정 데이터가 외부 입력이라는 위협 모델 | 밖에서 닿을 수 있는지 다시 조사 |
| 구현 | 쓴 라이브러리의 버전과 직접 고친 내용 | 1.2.0을 취약하다고 오판 |
| 검증 | `long.tlv`와 기대 결과 | 고쳤는지 확인할 방법이 없음 |
| 출고 | 바이너리, SBOM, 서명, 빌드 환경, 재빌드 결과 | 1.3.0을 안전하다고 오판 |
| 대응 | VEX, 담당자와 대리인, 지원 종료일 | 판정이 메신저에만 남음 |

### 요구와 설계 — 판정할 수 있는 문장으로

"입력을 검증한다"는 요구는 통과했는지 알 수 없습니다. "15바이트를 넘는 이름은 거부하고 설정을 바꾸지 않는다"는 `long.tlv` 하나로 어긴 것을 잡을 수 있습니다. 위협을 찾고 분류하는 방법은 [Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)에 있습니다. 설계 문서에는 어떤 데이터가 신뢰 경계를 넘는지와 함께, 검증 키를 누가 가지고 있고 언제 바꾸는지, 업데이트가 실패하면 어디로 돌아가는지도 적습니다. TLS 인증서와 펌웨어 서명 키는 바꾸는 절차가 다르므로 항목을 나눕니다.

### 구현 — 크기를 받았으면 비교합니다

2.3.1은 이름의 길이가 `capacity`보다 작은지 확인합니다. 버퍼를 복사하는 코드가 여러 곳이라면 비교를 한 함수에 모으는 편이 낫습니다.

```c title="copy-bytes.c"
#include <stddef.h>
#include <string.h>

int copy_bytes(void *dst, size_t capacity, const void *src, size_t length)
{
    if (length == 0)
        return 0;
    if (dst == NULL || src == NULL || length > capacity)
        return -1;
    memcpy(dst, src, length);
    return 0;
}
```

용량과 길이를 각각 0~32바이트로 바꿔 가며 1,089개 조합을 넣고 앞뒤의 여유 바이트까지 확인했을 때, 용량을 넘는 복사는 모두 `-1`로 끝났고 경계 밖은 바뀌지 않았습니다. 이 함수는 바이트 수만 봅니다. 16바이트 배열에 16바이트를 넣으면 받아 줍니다. 이름처럼 끝에 0이 필요한 문자열이라면 `capacity - 1`을 넘겨야 2.3.1과 같이 15바이트까지만 들어갑니다. 호출하는 쪽이 `capacity`를 실제보다 크게 넘기는 것은 알 수 없고, 두 영역이 겹치지 않아야 합니다.

### 검증 — 도구가 조용하다고 안전하지 않습니다

컴파일러의 보호 옵션과 검사 도구가 이 결함을 잡는지 2.3.0으로 확인했습니다(Apple clang, macOS).

| 빌드 | 입력 | 결과 |
|------|------|------|
| `-D_FORTIFY_SOURCE=2 -fstack-protector-all` | `long.tlv` | `admin=1`, 조용히 끝남 |
| `-fsanitize=address,undefined` | `long.tlv` | `admin=1`, 경고 없음 |
| `-fsanitize=address,undefined` | 100바이트 이름 | `stack-buffer-overflow` |

`_FORTIFY_SOURCE`는 컴파일러가 받는 배열의 크기를 알 때만 `memcpy`에 검사를 붙입니다. `tlv_name`은 포인터만 받으므로 크기를 모르고, 그런 호출은 그대로 둡니다([glibc 문서](https://sourceware.org/glibc/manual/latest/html_node/Source-Fortification.html)). 크기를 아는 경우에는 잡습니다. 같은 함수 안의 `char small[16]`에 복사하는 작은 프로그램을 같은 옵션으로 빌드하니, 호출이 검사가 붙은 `__memcpy_chk`로 바뀌었고 17바이트를 넣자 복사하는 자리에서 멈췄습니다. 메모리 오류를 찾는 도구인 ASan(AddressSanitizer)은 변수의 바깥쪽을 감시합니다. `name`과 `admin`은 한 구조체 안에 있어서, [구조체 안에서 넘친 것](https://github.com/google/sanitizers/wiki/AddressSanitizerIntraObjectOverflow)은 놓칩니다. 100바이트처럼 구조체 밖까지 나가야 보입니다.

그래서 시험에는 "죽지 않았다"가 아니라 "거부했고 `admin`이 그대로다"라는 **기대 결과**가 필요합니다. 입력을 자동으로 만들어 넣는 퍼징(fuzzing)도 마찬가지입니다. 이런 옵션이 쓸모없다는 뜻은 아닙니다. 다만 CPU를 가리는 것도 있어서, `-fcf-protection`은 [x86 전용](https://gcc.gnu.org/onlinedocs/gcc/Instrumentation-Options.html)이고 Arm에는 듣지 않습니다. 양산 이미지에 실제로 들어갔는지 확인하는 방법은 [Buildroot Ch 18](/blog/embedded/buildroot/chapter18-security-cve#hardening-flags)에 있습니다. 코드 리뷰와 정적 분석, 외부 침투 시험도 이 단계에 들어가고, 완성된 이미지에서 비밀이 새는지 보는 자체 점검은 [Ch 9](/blog/embedded/embedded-security/chapter09-firmware-analysis)에서 했습니다.

### 대응 — 언제까지 책임지나

지원을 끝내는 날과 마지막 업데이트, 그 뒤에 사용자가 할 일을 출고 전에 정합니다. 라이브러리의 지원이 먼저 끝나도 고객에게 약속한 제품의 지원 기간은 줄지 않습니다. 관리자가 사라진 라이브러리는 1.2.0처럼 우리가 직접 고치게 되므로, 고친 내용을 남기는 습관이 이때 쓰입니다.

## 출고 전에 막습니다

1.3.0은 어떻게 했어야 할까요. 새 폴더에서 빌드하고, 출고 전에 같은 검사를 통과시킵니다. `check.py`는 서명이 틀리거나, 다시 빌드한 결과가 다르거나, 공격 입력이 통하면 `1`로 끝나므로 CI(Continuous Integration, 변경할 때마다 자동으로 빌드하고 시험하는 서버)에서 그대로 멈춤 조건이 됩니다.

```bash
./release.sh 1.4.0 2.3.1 new-1.4.0 -DSETUP_NAME
./check.py 1.4.0; echo "exit $?"
```

```text
release  tlv        version   signature  tlv_name  rebuild    long.tlv
1.4.0    2.3.1      ok        ok         yes       same       rejected
exit 0
```

검사가 정말 거부하는지도 봐야 합니다. 1.4.0을 세 가지로 망가뜨려 넣었습니다.

| 바꾼 것 | 결과 |
|------|------|
| 바이너리 끝에 1바이트를 붙임 | `signature BAD`, `rebuild DIFFERENT` |
| `strip`으로 심볼을 지움 | `signature BAD`, `tlv_name stripped`, `rebuild DIFFERENT` |
| 다른 최적화 옵션으로 컴파일한 오브젝트가 캐시에 남음 | 서명은 `ok`, `rebuild DIFFERENT` |

세 번째가 1.3.0과 같은 종류입니다. 이번에는 취약하지 않은데도 거부합니다. 기록과 실제가 다르면 취약한지와 관계없이 멈추는 것이 이 검사의 역할입니다.

### 서명과 빌드 기록은 다릅니다

서명 말고 "이 파일이 어떤 소스에서, 어느 빌드 시스템에서 나왔다"를 적은 기록이 따로 있습니다. 이것을 출처 증명(provenance)이라고 합니다. [SLSA 1.2의 Build track](https://slsa.dev/spec/v1.2/build-track-basics)은 이 기록을 얼마나 믿을 수 있는지를 단계로 나눕니다.

| 단계 | 요구 | 막으려는 것 |
|------|------|------|
| L1 | 어떻게 빌드했는지 적은 출처 증명이 있음 | 실수, 기록 누락 |
| L2 | 호스팅된 빌드 시스템이 서명한 출처 증명을 만듦 | 빌드한 뒤의 변조 |
| L3 | 빌드 시스템 자체를 강화함 | 빌드하는 도중의 변조 |

출처 증명이 있다는 것만으로 1.3.0의 실수가 사라지지는 않습니다. 빌드가 오래된 캐시를 썼다면 출처 증명에는 2.3.1 소스가 적히고 바이너리에는 2.3.0이 들어갈 수 있습니다. 빈 폴더에서 빌드하거나, 다시 빌드해 비교하는 일이 따로 필요합니다. Sigstore의 cosign으로 서명을 확인할 때는 [검증 문서](https://docs.sigstore.dev/cosign/verifying/verify/)의 예처럼 `--certificate-identity`와 `--certificate-oidc-issuer`로 누가 서명했는지까지 지정합니다. 이 글에서 cosign은 실행하지 않았습니다.

## 이 검사가 못 보는 것

다섯 열도 각자 틀릴 수 있습니다.

- **심볼이 없다고 코드가 없는 것은 아닙니다.** 2.3.0을 `clang -O2 -flto`로 빌드하면 `tlv_name`이 `nm`에서 사라지는데, `long.tlv`의 결과는 그대로 `admin=1`입니다. 1.0.0을 `code_not_present`로 적을 수 있었던 까닭은 링크 시점 최적화(LTO)를 쓰지 않았고, 빌드 옵션과 재빌드 결과가 함께 있었기 때문입니다.
- **공격 입력 하나는 그 입력만 말합니다.** `rejected`는 17바이트 이름을 거부했다는 뜻입니다. 권고문에 다른 경로가 있으면 입력을 더 만듭니다.
- **재빌드가 같다는 것은 우리가 보관한 소스로 만들었다는 뜻입니다.** 그 소스가 정말 2.3.2인지는 말하지 않습니다. 2.3.0의 소스를 `tlv/2.3.2` 폴더에 넣고 출고해 보니 버전은 `ok`, 서명은 `ok`, 재빌드는 `same`이었고 `long.tlv`만 `admin=1`로 걸렸습니다. 소스를 받을 때 배포 묶음의 해시를 배포처가 공개한 값과 비교하고, 그 해시를 출고 기록에 남깁니다.
- **재빌드가 같으려면 조건이 같아야 합니다.** 컴파일러 버전이나 옵션이 바뀌면 멀쩡한 파일도 `DIFFERENT`가 됩니다. 그래서 빌드 환경을 함께 보관합니다. 이미지 전체를 똑같이 다시 만드는 방법은 [BSP Ch 20](/blog/embedded/bsp/chapter20-production)에 있습니다.
- **소스가 없는 부품이 있습니다.** 칩 제조사가 라이브러리 파일만 준다면 재빌드로 비교할 수 없습니다. 받은 파일의 해시를 적고, 취약점이 나왔을 때 누구에게 물을지 계약에 적어 둡니다.
- **이미지는 프로그램 하나가 아닙니다.** 부트로더, 커널, 스크립트까지 SBOM에 있는지는 [Ch 8의 검사](/blog/embedded/embedded-security/chapter08-iot-standards#출고-이미지에-직접-물어보기)처럼 이미지의 파일을 세어 확인합니다.

모든 취약점에 다섯 가지를 다 할 시간은 없습니다. 먼저 SBOM으로 후보를 고르고, 밖에서 닿을 수 있는 부품부터 바이너리로 확인합니다. 후보에서 빠진 버전도 인터넷에 노출된 기능이라면 공격 입력을 한 번 넣어 봅니다. 출고 때 재빌드를 비교하지 않았다면 1.3.0은 그렇게 해야 드러납니다.

## 증상에서 원인으로

| 증상 | 먼저 의심할 것 | 확인 방법 |
|------|------|------|
| 스캐너가 이미 고친 취약점을 계속 알림 | 수정만 옮겨 심어 버전이 그대로 | 패키지 버전을 끝까지 적었는지, 고친 내용이 있는지 |
| 올렸는데 공격 입력이 여전히 통함 | 오래된 오브젝트나 정적 라이브러리 | 빈 폴더에서 빌드해 `cmp` |
| 두 버전의 해시가 같음 | 변경이 빌드에 들어가지 않음 | 빌드 로그에 그 파일의 컴파일이 있는지 |
| 재빌드가 늘 다름 | 날짜, 경로, 컴파일러 버전이 섞임 | 같은 PC에서 두 번 빌드해 비교 |
| 서명은 맞는데 SBOM이 의심스러움 | SBOM에 버전 인자만 옮겨 적음 | 적힌 버전의 소스로 재빌드해 비교 |
| 어느 버전이 나갔는지 모름 | 출고한 파일을 보관하지 않음 | 기기에서 읽은 버전과 라인 기록 |

## 정리

- 처음 질문의 답은 **1.1.0과 1.3.0**입니다. 버전 번호만 보면 1.0.0, 1.1.0, 1.2.0이라고 답하게 되고, 넷 가운데 셋을 틀립니다.
- SBOM은 후보를 고르는 목록입니다. SBOM이 바이너리와 다른 것을 보고 만들어졌다면 "안전"이라는 답도 틀립니다.
- 서명은 누가 내보냈는지를 말하고, 재빌드 비교는 보관한 소스에서 만들어졌는지를 말합니다. 1.3.0의 서명은 맞았습니다.
- 재빌드 비교는 취약점을 몰라도 출고하는 날 돌릴 수 있습니다. 고친 결함의 공격 입력은 다음 출고부터 시험에 넣습니다.
- 판정은 근거와 함께 VEX로 남기고, 모르면 `in_triage`로 둡니다. 24시간 표에는 담당자가 없을 때의 대리인까지 적습니다.

다음은 [Ch 11: PCIe·CXL IDE](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)입니다. 지금까지는 장치 하나를 지켰습니다. 이제 장치와 장치를 잇는 링크에서 무엇이 보이고 무엇을 가릴 수 있는지 봅니다.

## 근거 자료

- [CycloneDX 1.6 스키마](https://github.com/CycloneDX/specification/blob/1.6/schema/bom-1.6.schema.json)의 `impactAnalysisState`와 `impactAnalysisJustification`: VEX의 값
- [SLSA 1.2 Build: Track Basics](https://slsa.dev/spec/v1.2/build-track-basics): 출처 증명의 단계
- [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html) 2.5.3절과 2.5.5절: `Contact`와 `Expires`
- [OSV `POST /v1/query`](https://google.github.io/osv.dev/post-v1-query/): 패키지와 버전으로 묻는 방법
- [Microsoft SDL Practices](https://www.microsoft.com/en-us/securityengineering/sdl/practices), [NIST SP 800-218](https://csrc.nist.gov/pubs/sp/800/218/final): 단계별 활동

## 전체 코드

`bash`, `make`, C 컴파일러, Python 3, OpenSSL 3 이상이 있으면 됩니다. 아래 다섯 파일을 한 폴더에 두고 순서대로 실행합니다. 본문의 출력은 Apple Silicon macOS의 Apple clang, GNU Make 3.81, OpenSSL 4.1.1에서 얻었습니다. `setup.sh`가 만드는 `release.key`는 암호 없이 폴더에 놓이는 시험용 키입니다. 제품의 서명 키는 [BSP Ch 20](/blog/embedded/bsp/chapter20-production#서명-키를-꺼낼-수-없게-둔다)처럼 파일로 꺼낼 수 없는 곳에 둡니다.

```bash
chmod +x *.sh *.py && ./setup.sh .
./release.sh 1.0.0 2.3.0     pc-a
./release.sh 1.1.0 2.3.0     pc-a -DSETUP_NAME
./release.sh 1.2.0 2.3.0+th1 pc-b -DSETUP_NAME
./release.sh 1.3.0 2.3.1     pc-a -DSETUP_NAME
./check.py
```

<details>
<summary>setup.sh — 라이브러리 세 버전, 펌웨어 소스, Makefile, 시험 입력, 서명 키</summary>

```bash title="setup.sh"
#!/bin/bash
# usage: setup.sh DIR    write the example library, the firmware source and the Makefile into DIR
set -eu
mkdir -p "$1" && cd "$1"
for v in 2.3.0 2.3.0+th1 2.3.1; do mkdir -p "tlv/$v"; done

# a record is: tag (1 byte), length (1 byte), value. tag 1 = device name
cat > tlv/2.3.0/tlv_count.c <<'C'
#include <stddef.h>
int tlv_count(const unsigned char *in, size_t n)
{
    int records = 0;
    for (size_t at = 0; at + 2 <= n && at + 2 + in[at + 1] <= n; at += 2 + in[at + 1])
        records++;
    return records;
}
C
cat > tlv/2.3.0/tlv_name.c <<'C'
#include <stddef.h>
#include <string.h>
int tlv_name(const unsigned char *in, size_t n, char *out, size_t capacity)
{
    (void)capacity;                         /* the bug: never compared with the length */
    if (n < 2 || in[0] != 1 || (size_t)in[1] + 2 > n)
        return -1;
    memcpy(out, in + 2, in[1]);
    return 0;
}
C
for v in 2.3.0+th1 2.3.1; do
    cp tlv/2.3.0/tlv_count.c "tlv/$v/"
    sed -e '/(void)capacity/d' -e 's/ > n)/ > n || in[1] >= capacity)/' \
        tlv/2.3.0/tlv_name.c > "tlv/$v/tlv_name.c"
done
# like tar: the unpacked source keeps the date on which upstream released it
touch -t 202611200900 tlv/2.3.1/*.c

cat > th1.c <<'C'
#include <stdio.h>
#include <string.h>
int tlv_count(const unsigned char *in, size_t n);
int tlv_name(const unsigned char *in, size_t n, char *out, size_t capacity);
struct settings { char name[16]; unsigned char admin; char reserved[47]; };

int main(int argc, char **argv)
{
    unsigned char in[256];
    struct settings s = {0};
    FILE *f = argc == 2 ? fopen(argv[1], "rb") : NULL;
    if (!f)
        return 2;
    size_t n = fread(in, 1, sizeof in, f);
    fclose(f);
#ifdef SETUP_NAME
    if (tlv_name(in, n, s.name, sizeof s.name) != 0) {
        puts("rejected");
        return 1;
    }
#endif
    printf("records=%d admin=%d\n", tlv_count(in, n), s.admin);
    return 0;
}
C
cat > Makefile <<'M'
# usage: make B=builddir TLV=2.3.0 [DEF=-DSETUP_NAME]
CFLAGS = -O2 -Wall -Wextra
$(B)/th1: th1.c $(B)/libtlv.a
	$(CC) $(CFLAGS) $(DEF) -o $@ th1.c $(B)/libtlv.a
$(B)/libtlv.a: $(B)/tlv_count.o $(B)/tlv_name.o
	rm -f $@ && $(AR) rcs $@ $^
$(B)/%.o: tlv/$(TLV)/%.c
	$(CC) $(CFLAGS) -c -o $@ $<
M
# normal.tlv: a 4-byte name.  long.tlv: a 17-byte name whose last byte is 1
printf '\001\004hall' > normal.tlv
printf '\001\021aaaaaaaaaaaaaaaa\001' > long.tlv
openssl genpkey -algorithm ed25519 -out release.key 2> /dev/null
openssl pkey -in release.key -pubout -out release.pub
```

</details>

<details>
<summary>release.sh — 빌드하고 SBOM을 만들어 서명</summary>

```bash title="release.sh"
#!/bin/bash
# usage: release.sh VERSION TLV BUILDER [DEF]    build, write the SBOM and sign
# BUILDER is the build machine: its object files stay there between releases
set -eu
v=$1 tlv=$2 builder=$3 def=${4-} out=releases/$1
mkdir -p "$out" "cache/$builder"
rm -f "cache/$builder/th1"
make -s B="cache/$builder" TLV="$tlv" DEF="$def"
cp "cache/$builder/th1" "$out/th1"
python3 - "$out" "$v" "$tlv" "$def" <<'P'
import hashlib, json, pathlib, sys
out, version, tlv, define = sys.argv[1:]
digest = hashlib.sha256(pathlib.Path(out, "th1").read_bytes()).hexdigest()
sbom = {"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
        "metadata": {"component": {"type": "firmware", "name": "TH-1", "version": version,
                                   "hashes": [{"alg": "SHA-256", "content": digest}],
                                   "properties": [{"name": "th1:define", "value": define}]}},
        "components": [{"type": "library", "name": "tlv", "version": tlv}]}
pathlib.Path(out, "sbom.json").write_text(json.dumps(sbom, indent=1) + "\n")
P
openssl pkeyutl -sign -rawin -inkey release.key -in "$out/sbom.json" -out "$out/sbom.sig"
```

</details>

<details>
<summary>check.py — 다섯 가지 검사</summary>

```python title="check.py"
#!/usr/bin/env python3
# usage: check.py [VERSION...]    ask five questions about each release; exit 1 if one must not ship
import hashlib, json, pathlib, subprocess, sys, tempfile

FIXED_IN = (2, 3, 1)                       # what the advisory says

def run(*command):
    return subprocess.run(command, capture_output=True, text=True)

def by_version(tlv):
    return "affected" if tuple(map(int, tlv.split("+")[0].split("."))) < FIXED_IN else "ok"

def signature(d):
    r = run("openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-inkey", "release.pub",
            "-in", f"{d}/sbom.json", "-sigfile", f"{d}/sbom.sig")
    digest = hashlib.sha256((d / "th1").read_bytes()).hexdigest()
    listed = json.loads((d / "sbom.json").read_text())["metadata"]["component"]["hashes"][0]["content"]
    return "ok" if r.returncode == 0 and digest == listed else "BAD"

def linked(d):
    names = [line.split()[-1].lstrip("_") for line in run("nm", str(d / "th1")).stdout.splitlines()]
    if "main" not in names:
        return "stripped"                  # no symbols: absence proves nothing
    return "yes" if "tlv_name" in names else "no"

def rebuilt(d, tlv, define):
    with tempfile.TemporaryDirectory(dir=".") as empty:
        r = run("make", "-s", f"B={empty}", f"TLV={tlv}", f"DEF={define}")
        same = r.returncode == 0 and (pathlib.Path(empty, "th1").read_bytes() == (d / "th1").read_bytes())
    return "same" if same else "DIFFERENT"

def attack(d):
    r = run(str(d / "th1"), "long.tlv")
    return r.stdout.strip() or f"exit {r.returncode}"

bad = False
wanted = sys.argv[1:] or sorted(d.name for d in pathlib.Path("releases").iterdir())
print(f"{'release':8} {'tlv':10} {'version':9} {'signature':10} {'tlv_name':9} {'rebuild':10} long.tlv")
for d in (pathlib.Path("releases", version) for version in wanted):
    sbom = json.loads((d / "sbom.json").read_text())
    tlv = sbom["components"][0]["version"]
    define = sbom["metadata"]["component"]["properties"][0]["value"]
    row = [by_version(tlv), signature(d), linked(d), rebuilt(d, tlv, define), attack(d)]
    bad |= row[1] != "ok" or row[3] != "same" or "admin=0" not in row[4] and row[4] != "rejected"
    print(f"{d.name:8} {tlv:10} {row[0]:9} {row[1]:10} {row[2]:9} {row[3]:10} {row[4]}")
sys.exit(bad)
```

</details>

<details>
<summary>vex.py와 osv.sh — 판정 기록과 데이터베이스 조회</summary>

```python title="vex.py"
#!/usr/bin/env python3
# usage: vex.py VERSION STATE JUSTIFICATION|- DETAIL    write releases/VERSION/vex.json; a person decides STATE
import json, pathlib, sys
version, state, why, detail = sys.argv[1:]
ref = f"TH-1@{version}"
analysis = {"state": state, "detail": detail}
if state == "not_affected":
    analysis["justification"] = why
vex = {"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
       "metadata": {"component": {"type": "firmware", "name": "TH-1", "version": version, "bom-ref": ref}},
       "vulnerabilities": [{"id": "EXAMPLE-2027-001", "analysis": analysis, "affects": [{"ref": ref}]}]}
text = json.dumps(vex, indent=1)
pathlib.Path("releases", version, "vex.json").write_text(text + "\n")
print(json.dumps(vex["vulnerabilities"][0], indent=1))
```

```bash title="osv.sh"
#!/bin/bash
# usage: osv.sh VERSION...    count the OSV entries for Debian 13's glibc at each version
for v in "$@"; do
    curl -s -d '{"package":{"ecosystem":"Debian:13","name":"glibc"},"version":"'"$v"'"}' \
        https://api.osv.dev/v1/query > osv.json
    printf '%-18s %d\n' "$v" "$(python3 -c 'import json; print(len(json.load(open("osv.json"))["vulns"]))')"
done
```

</details>

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 외부 입력과 신뢰 경계를 찾는 방법
- [Ch 6: OTA 업데이트](/blog/embedded/embedded-security/chapter06-ota-update) — 고친 버전을 안전하게 내보내고 되돌리는 순서
- [Ch 8: IoT 표준과 인증](/blog/embedded/embedded-security/chapter08-iot-standards) — 보고 기한과 출고 이미지 검사
- [Buildroot Ch 18: 보안과 CVE](/blog/embedded/buildroot/chapter18-security-cve) — SBOM 생성과 CVE 대조를 실제 빌드에서 실행
- [BSP Ch 20: 양산](/blog/embedded/bsp/chapter20-production) — 이미지 전체의 재현 빌드와 보드별 출고 기록
