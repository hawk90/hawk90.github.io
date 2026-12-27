---
title: "SPDM과 CMA 인증 흐름 — 디바이스 신원과 펌웨어 측정 검증"
slug: "embedded/embedded-security/chapter12-spdm-cma"
date: 2026-06-17T09:02:00
description: "인증서가 진짜인 PCIe 카드에 데이터를 맡겨도 될까요? 가짜 카드, 옛 펌웨어, 재사용한 답, 중계 공격을 모델에 넣어 SPDM의 어느 단계가 무엇을 거르는지 확인하고, Linux의 authenticated 파일이 말해 주지 않는 것을 짚습니다."
series: "Embedded Security"
seriesOrder: 12
tags: [spdm, cma, attestation, pcie-security, cxl-security, dice]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **SPDM은 "누가, 지금, 어떤 펌웨어로 돌고 있다"는 증거를 주고, 그것을 받아들일지는 호스트가 정합니다.** 서명이 맞아도 옛 펌웨어일 수 있고, 측정값이 맞아도 답한 카드가 슬롯에 꽂힌 카드가 아닐 수 있습니다. 확인한 상대와 세션을 열고 그 안으로 데이터를 보내야 끝납니다.

[Ch 11](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)의 IDE(Integrity and Data Encryption)는 슬롯과 카드 사이의 데이터를 암호화합니다. 하지만 키를 나눠 가진 상대가 누구인지는 묻지 않습니다. 가짜 카드와 키를 나누면 가짜 카드에게 안전하게 데이터를 보내게 됩니다.

서버에 SSD를 새로 꽂았다고 하겠습니다. 이름은 `acme-ssd`이고 인증서도 있습니다. **이 카드에 데이터를 맡겨도 될까요?** 이 글은 수상한 카드 일곱 장을 차례로 꽂아 보면서, 호스트가 무엇까지 확인해야 하는지 봅니다. 확인에 쓰는 도구가 SPDM(Security Protocol and Data Model)입니다. DMTF가 만든 표준이고, 이 글은 [DSP0274 1.2.3](https://www.dmtf.org/sites/default/files/standards/documents/DSP0274_1.2.3.pdf)(2024년 8월)을 따릅니다.

## 메시지는 다섯 단계로 나뉜다

SPDM에는 메시지가 많지만 하는 일로 묶으면 다섯 단계입니다. 맨 오른쪽의 "걸림"이 그 단계에서 걸리는 카드입니다.

![호스트와 카드가 주고받는 SPDM 메시지의 다섯 단계. 버전과 방식 정하기, 신원 확인, 측정값 받기, 호스트의 정책, 세션 열기 순서다. 이름이나 인증서만 베낀 카드는 신원 확인에서, 지난번 답은 측정값에서, 옛 펌웨어는 정책에서, 중계는 세션에서 걸린다](/images/blog/embedded-security/diagrams/ch12-spdm-stages.svg)

| 단계 | 메시지 | 카드가 내놓는 것 |
|---|---|---|
| 1. 방식 정하기 | `GET_VERSION`, `GET_CAPABILITIES`, `NEGOTIATE_ALGORITHMS`와 그 답 | 버전, 할 수 있는 일, 쓸 알고리즘 |
| 2. 신원 확인 | `GET_DIGESTS`, `GET_CERTIFICATE`, `CHALLENGE`와 그 답 | 인증서 체인, nonce에 대한 서명 |
| 3. 측정값 받기 | `GET_MEASUREMENTS`와 그 답 | 펌웨어와 설정의 측정값, 서명 |
| 4. 정책 | (메시지 없음) | 호스트가 스스로 판단 |
| 5. 세션 열기 | `KEY_EXCHANGE`, `FINISH`와 그 답 | 세션 키를 만들 재료와 서명 |

4단계에 메시지가 없는 것이 핵심입니다. DSP0274 3절은 이 표준이 정책에 필요한 정보를 줄 뿐, 개별 정책 결정은 정하지 않는다고 적습니다. 인증서 없이 미리 나눠 가진 비밀로 세션을 여는 방식(`PSK_EXCHANGE`)도 있습니다. 이 글은 인증서를 쓰는 길만 봅니다.

메시지를 나르는 길은 SPDM 밖에서 정합니다. MCTP(Management Component Transport Protocol)라는 관리용 통로로 나르는 방법은 [DSP0275](https://www.dmtf.org/dsp/DSP0275)가 따로 정합니다. PCIe에서는 설정 공간의 우편함인 DOE(Data Object Exchange)를 씁니다. 이렇게 SPDM을 PCIe 장치에 적용하는 방법을 CMA(Component Measurement and Authentication)라고 합니다([PCI-SIG 자료](https://pcisig.com/sites/default/files/files/PCIe%20Security%20Webinar_Aug%202020_PDF.pdf) 6쪽). CXL 장치도 CXL.io의 DOE로 같은 인증을 합니다([CXL 컨소시엄 웨비나](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_CXL-IDE-Webinar_FINAL.pdf) 4~5쪽).

## 수상한 카드를 꽂아 본다

[`attest.mjs`](#전체-코드로-재현하기)는 카드 여덟 장과 호스트의 확인 수준 다섯 가지를 맞춰 보는 모델입니다. SPDM의 메시지 형식은 쓰지 않고 서명과 nonce와 키 교환의 역할만 옮겼습니다. 열은 왼쪽부터 이름만 보기, 인증서까지, nonce 서명까지, 정책까지, 세션까지입니다. 오른쪽 열은 왼쪽의 확인을 모두 포함합니다. 이 다섯 열은 앞의 다섯 단계와 하나씩 맞지 않습니다. 모델은 2단계의 `CHALLENGE`와 3단계의 측정값 서명을 하나로 합쳐 `nonce` 열에서 확인합니다. `reads`는 슬롯에 꽂힌 카드가 결국 데이터를 읽었다는 뜻입니다. Node 24.23.0에서 돌렸습니다.

```text
$ node attest.mjs
                          name     cert     nonce    policy   session
genuine, current          reads    reads    reads    reads    reads
copied name               reads    -        -        -        -
copied certificate        reads    reads    -        -        -
other maker               reads    -        -        -        -
old firmware              reads    reads    reads    -        -
old, replays good answer  reads    reads    -        -        -
debug port open           reads    reads    reads    -        -
relay to a genuine card   reads    reads    reads    reads    -
```

첫 줄만 끝까지 `reads`여야 맞습니다. 한 줄씩 무엇이 걸렀는지 봅니다.

### 인증서는 비밀이 아니다

`copied name`은 이름만 같은 카드입니다. PCIe의 장치 번호나 모델 이름은 누구나 똑같이 적을 수 있으니, 이름으로 판단하면 여덟 장이 모두 통과합니다. 인증서를 확인하면 믿는 제조사가 서명하지 않은 두 장이 떨어집니다.

`copied certificate`는 진짜 카드의 인증서를 그대로 베낀 카드입니다. 인증서는 물어보면 누구에게나 보여 주는 것이라 베낄 수 있습니다. 베낄 수 없는 것은 인증서에 적힌 공개키의 짝인 개인키입니다. 그래서 호스트가 매번 새로운 난수(nonce)를 주고 서명해 보라고 합니다. SPDM의 `CHALLENGE`가 이 일을 합니다. **인증서 확인은 신분증을 받는 것이고, nonce 서명 확인이 얼굴을 대조하는 것입니다.**

### 서명이 맞아도 옛 펌웨어일 수 있다

`old firmware`는 진짜 제조사의 진짜 카드입니다. 알려진 취약점이 있는 1.0이 돌고 있을 뿐입니다. 이 카드의 서명에는 아무 문제가 없습니다. 서명은 "이 카드가 이 값을 말했다"까지만 보장하고, 그 값이 괜찮은지는 말해 주지 않습니다.

그래서 호스트에 허용 목록이 있어야 합니다. 모델에서는 다음 함수가 서명과 허용 목록을 함께 봅니다. 마지막 줄의 두 조건이 서로 다른 질문이라는 점을 봅니다.

```js title="measurement-policy-demo.mjs"
import {verify, timingSafeEqual} from 'node:crypto';

export function acceptDemo(trustedKey, expectedNonce, allowedDigest,
                           nonce, digest, signature) {
  if (![expectedNonce, allowedDigest, nonce, digest]
        .every(b => Buffer.isBuffer(b) && b.length === 32) ||
      !Buffer.isBuffer(signature) || signature.length < 8 ||
      signature.length > 72)
    return false;
  if (!timingSafeEqual(nonce, expectedNonce))
    return false;
  const message = Buffer.concat([
    Buffer.from('MEASUREMENT-DEMO-v1\0'), nonce, digest
  ]);
  return verify('sha256', message, trustedKey, signature) &&
         timingSafeEqual(digest, allowedDigest);
}
```

서명 형식은 이 데모만의 것입니다. `verify`는 카드가 이 nonce에 이 값을 말했는지를, `timingSafeEqual`은 그 값이 허용한 값인지를 묻습니다.

`old, replays good answer`는 옛 펌웨어의 카드가 진짜 카드의 인증서를 베끼고, 그 카드의 지난주 답까지 녹음해 두었다가 내는 경우입니다. 답 안의 nonce가 지금 준 것과 달라 떨어집니다. SPDM에서는 측정값을 요청할 때 `SignatureRequested`를 켜야 nonce와 서명이 붙습니다. **서명 없이 받은 측정값은 카드의 주장일 뿐입니다.** 카드가 서명을 지원하는지는 1단계의 `MEAS_CAP`이 `10b`인지로 압니다(표 38, 39).

### 답한 카드가 꽂힌 카드가 아닐 수 있다

마지막 줄이 가장 까다롭습니다. 슬롯의 가짜 카드가 호스트의 질문을 다른 곳에 있는 진짜 카드에게 그대로 넘기고, 답을 받아 전달합니다. 인증서도, nonce 서명도, 측정값도 모두 진짜입니다. 정책까지 통과합니다. 이때 호스트가 "확인했다"며 평문으로 데이터를 보내면 가짜 카드가 읽습니다.

해결책은 확인과 데이터를 묶는 것입니다. `KEY_EXCHANGE_RSP`에서 카드는 키 교환의 재료에 자기 개인키로 서명합니다. 그래서 세션 키는 답을 서명한 진짜 카드와 호스트만 압니다. 가짜 카드는 여전히 중계할 수 있지만 암호문만 봅니다. IDE의 키도 이 세션 안으로 보내므로 슬롯의 가짜 카드는 IDE 키를 얻지 못합니다.

그래서 순서가 중요합니다. 측정값을 확인한 카드의 공개키와 세션을 연 상대의 공개키가 같은지 봅니다. 미리 나눠 가진 비밀을 쓰는 `PSK_EXCHANGE`에는 이 연결이 없습니다. DSP0274도 `CHALLENGE_AUTH`나 서명된 `MEASUREMENTS`를 받은 뒤에 `PSK_EXCHANGE`를 쓰지 말라고 경고합니다(563항).

이 방법도 진짜 카드가 어디에 있는지는 알려 주지 않습니다. 공격자가 진짜 카드를 자기 방에 두고 연결했다면 데이터는 그 방의 진짜 카드까지 갑니다. 카드 자체를 빼앗기는 문제는 물리 보안과 저장 데이터의 암호화로 다룹니다.

## 측정값에서 무엇을 읽나

허용 목록을 만들려면 카드가 무엇을 내놓는지 알아야 합니다. `GET_MEASUREMENTS`는 번호(index)로 측정값을 하나씩, 또는 `0xFF`로 모두 요청합니다. 번호에 뜻이 정해진 것은 `0xFD`(측정값 목록의 설명서)와 `0xFE`(장치의 상태) 둘뿐이고, `0xF0`~`0xFC`는 예약되어 있습니다(표 40). 나머지 번호에 무엇이 있는지는 카드마다 다르므로, 번호만 보고 "1번은 펌웨어"라고 가정하면 안 됩니다. 값에 붙은 종류를 읽습니다(표 43).

종류는 1바이트이고, 아래 일곱 비트가 다음 표의 값입니다. 맨 위 비트는 값의 형식으로, 0이면 해시, 1이면 원래 값입니다. 장치 상태는 언제나 원래 값이라 바이트로는 `0x85`가 옵니다. `0x05`와 그대로 비교하면 디버그 상태를 놓치므로 `type & 0x7f`로 맨 위 비트를 떼고 비교합니다. 버전 번호인 `0x6`과 `0x7`도 원래 값으로 보내는 것이 권장이라 `0x86`, `0x87`로 올 수 있습니다.

| 종류 | 무엇 | 허용 목록에서 보는 법 |
|---|---|---|
| `0x0` | 바꿀 수 없는 ROM | 제품과 리비전마다 고정된 값 |
| `0x1` | 바꿀 수 있는 펌웨어 | 허용한 버전들의 해시 |
| `0x2`, `0x3` | 하드웨어 설정, 펌웨어 설정 | 허용한 설정의 해시 |
| `0x4` | 측정값 목록의 설명서 | 형식은 제조사가 정함 |
| `0x5` | 디버그 등 장치의 상태 | 아래의 비트 |
| `0x6` | 펌웨어 버전 번호 | 사람이 읽을 기록 |
| `0x7` | 보안 버전 번호 | "이 번호 이상"으로 검사 |

해시는 새 펌웨어가 나올 때마다 목록에 더해야 합니다. 보안 버전 번호는 취약점을 고칠 때 올리는 번호라, "3 이상"처럼 한 번 정하면 덜 고쳐도 됩니다. 대신 제조사가 번호를 제때 올린다고 믿는 것입니다.

장치 상태(`0x5`)에는 놓치기 쉬운 비트가 있습니다. 디버그가 **지금 켜져 있는지**와 **이번에 리셋한 뒤 켜진 적이 있는지**가 따로 있습니다. 누군가 디버그로 메모리를 고친 뒤 끄면 앞의 비트는 0입니다. 뒤의 비트까지 봐야 걸립니다. 장치에 더 깊이 손댈 수 있는 디버그(invasive debug)에는 비트가 하나 더 있습니다. **공장을 나온 뒤 한 번이라도 켜진 적이 있는지**입니다. 리셋 주기와 상관없이 남는 기록이라, 중고 카드나 유통 중에 손댄 카드를 의심할 때 봅니다. 이런 비트를 보고할 수 있는 카드인지도 함께 적혀 있으니, 0이 "없었다"인지 "모른다"인지 먼저 구분합니다.

> ⚠️ 값이 언제 잰 것인지도 봅니다. `MEAS_FRESH_CAP`이 0인 카드는 마지막으로 리셋했을 때 계산한 값을 돌려줄 수 있습니다. nonce는 서명이 새것임을 보장할 뿐 측정이 새것임을 보장하지 않습니다. 이런 카드는 리셋한 뒤 다시 물어야 합니다(DSP0274 410항).

기준값도 따로 구해야 합니다. 카드가 스스로 내놓은 값을 처음 보고 기준으로 삼으면, 처음부터 바뀌어 있던 카드를 정상으로 등록하게 됩니다. 제조사에게서 인증된 경로로 받고 제품, 리비전, 버전과 함께 묶어 둡니다.

## 한 번 확인하면 끝인가

확인한 뒤에 펌웨어를 업데이트하면 앞의 결과는 옛 이야기입니다. DSP0274에는 이때 어떻게 할지를 고르는 항목이 있습니다. `KEY_EXCHANGE`의 세션 정책에서 `TerminationPolicy`를 0으로 두면, 실행 중에 측정 대상이 바뀐 카드는 세션을 끊어야 합니다. 1로 두면 끊을지 말지를 카드가 정합니다(표 57). 0을 쓰면 업데이트할 때마다 다시 인증하게 되지만, 모르는 사이에 바뀌는 일은 줄어듭니다.

다시 확인해야 하는 때를 정해 두는 것이 정책의 나머지 절반입니다. 카드를 리셋했을 때, 펌웨어를 올렸을 때, 전원을 절약하다 깨어났을 때, 그리고 허용 목록에서 어떤 버전을 뺐을 때입니다.

## Linux에서 보이는 것과 보이지 않는 것

카드가 인증을 지원하는지는 파일 이름으로 압니다. 경로의 주소는 `lspci`에서 찾은 값으로 바꿉니다.

```bash
ls /sys/bus/pci/devices/0000:5e:00.0/doe_features/
cat /sys/bus/pci/devices/0000:5e:00.0/authenticated
```

`0001:01`이 있으면 CMA-SPDM을, `0001:02`가 있으면 암호화된 세션까지 지원합니다([커널 문서](https://github.com/torvalds/linux/blob/v7.4/Documentation/ABI/testing/sysfs-bus-pci)). 앞의 `0001`은 PCI-SIG의 번호입니다. 이 이름은 우편함이 있다는 뜻이고, 인증에 성공했다는 뜻이 아닙니다.

`authenticated`는 이름 때문에 오해하기 쉽습니다. Linux 7.4에서 이 파일은 [`tsm/connect`와 같은 함수](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/tsm.c#L618-L626)를 부릅니다. TSM(TEE Security Manager)은 기밀 가상 머신에 붙일 장치를 연결하는 플랫폼 쪽 관리자입니다. 그러니 읽히는 값은 연결된 TSM의 이름이고, **측정값이 내 허용 목록과 맞았다는 판정이 아닙니다.**

| 보이는 것 | 말해 주는 것 | 말해 주지 않는 것 |
|---|---|---|
| `doe_features/0001:01` | SPDM을 받을 우편함이 있음 | 카드가 진짜인지 |
| `authenticated`에 이름이 있음 | TSM이 카드와 연결했음 | 펌웨어 버전, 내 정책의 통과 여부 |
| `authenticated`가 비어 있음 | 연결하지 않았음 | 카드가 가짜라는 증거는 아님 |
| `authenticated`가 없음 | TSM 드라이버가 없거나 장치가 지원하지 않음 | 둘 중 어느 쪽인지 |

커널이 TSM 없이 직접 SPDM으로 카드를 인증하는 코드는 7.4에 없습니다(`drivers/pci/cma.c`와 `lib/spdm`이 없습니다). 7.4의 AMD 드라이버에는 측정값을 가져오는 명령의 [구조체](https://github.com/torvalds/linux/blob/v7.4/drivers/crypto/ccp/sev-dev-tio.c#L259-L276)가 있지만 이 드라이버에서 쓰는 곳은 없고, 명령 번호를 모아 둔 `psp-sev.h`에도 이 명령의 번호가 없습니다. 펌웨어 버전으로 카드를 가려야 한다면, 측정값을 실제로 받아 견주는 프로그램이 어디에 있는지를 제품마다 확인해야 합니다. `connect`와 `bound`를 읽는 법은 [Ch 13](/blog/embedded/embedded-security/chapter13-cxl-tee)에서 이어집니다. 그 글은 Linux v7.0을 기준으로 하므로 줄 번호와 드라이버의 범위가 이 글과 다를 수 있습니다.

## 카드의 키는 어디서 오나: DICE

지금까지 카드의 개인키는 안전하다고 가정했습니다. 펌웨어가 장악되면 어떨까요? 키 하나를 펌웨어가 늘 읽을 수 있다면, 바뀐 펌웨어도 그 키로 "나는 정상"이라고 서명할 수 있습니다.

DICE(Device Identifier Composition Engine)는 이 문제를 키가 펌웨어에 따라 달라지게 해서 풉니다. 칩에 박힌 비밀인 UDS(Unique Device Secret)와 이제 실행할 코드의 해시를 섞어 새 비밀 CDI(Compound Device Identifier)를 만듭니다. 다음 코드는 CDI만 받고 UDS는 보지 못합니다. 코드가 바뀌면 CDI가 바뀌고, 거기서 만든 키도 바뀝니다. 바뀐 펌웨어는 옛 키를 다시 만들 수 없습니다.

DICE가 재는 것은 부팅할 때 실행할 코드입니다. 허용된 펌웨어가 정상으로 부팅한 뒤 실행 중에 취약점으로 장악되면 CDI도 키도 그대로라서, 공격자의 코드가 맞는 키로 서명할 수 있습니다. 이 위험은 취약한 버전을 허용 목록에서 빼고, 리셋한 뒤 다시 확인하는 일로 줄입니다.

[Open Profile for DICE 2.6](https://github.com/google/open-dice/blob/03e19ce5d8557d10f06cb1319bc6043685dfd22c/docs/specification.md)은 CDI를 두 개로 나눕니다. KDF는 비밀에서 새 키를 뽑는 함수, H는 해시입니다.

```text
CDI_Attest = KDF(32, UDS, H(code + config + authority + mode + hidden), "CDI_Attest")
CDI_Seal   = KDF(32, UDS, H(authority + mode + hidden), "CDI_Seal")
```

`CDI_Attest`에는 코드가 들어 있어 업데이트할 때마다 바뀝니다. 신원을 증명할 때 씁니다. `CDI_Seal`에는 코드가 없어 같은 서명자의 업데이트 뒤에도 그대로입니다. 저장한 데이터를 잠글 때 씁니다. 잠그는 키를 `CDI_Attest`로 만들면 펌웨어를 올린 뒤 데이터를 열지 못합니다.

SPDM은 인증서의 키가 DICE로 만들어졌는지 요구하지 않습니다. 카드를 고를 때 "키를 펌웨어가 읽을 수 있는가, 펌웨어가 바뀌면 키도 바뀌는가"를 제조사에 묻습니다.

## 카드를 받아들이기 전에 확인할 것

앞의 내용을 실제 카드에 적용할 순서로 모았습니다. 하나라도 통과하지 못하면 다음으로 넘어가지 않습니다.

| 순서 | 질문 | 아니라면 |
|---|---|---|
| 1 | 정한 버전과 알고리즘이 내 최저 기준 이상인가 | 거절. 낮은 방식으로 다시 시도하지 않음 |
| 2 | 인증서가 내가 믿는 제조사까지 이어지고, 이 제품의 것인가 | 거절 |
| 3 | 내가 준 nonce에 그 인증서의 키로 서명했는가 | 거절 |
| 4 | 측정값에 서명이 있고, 새로 잰 값인가 | 리셋 뒤 다시 요청 |
| 5 | 펌웨어, 설정, 디버그 상태가 허용 목록에 맞는가 | 격리하고 업데이트 |
| 6 | 세션을 연 키가 3번의 키와 같은가 | 데이터를 보내지 않음 |
| 7 | 그 세션으로 넣은 키로 IDE가 실제로 켜졌는가 | [Ch 11의 순서](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide#내-서버에서-확인하는-순서)로 확인 |

답이 늦거나 오류가 오는 경우도 정해 둡니다. 몇 번까지 다시 묻고, 그래도 안 되면 쓰지 않습니다. 인증이 안 됐으니 그냥 연결한다는 예외를 두면 공격자는 답을 막기만 하면 됩니다.

세션이 지키는 것은 SPDM과 그 안에 실은 메시지입니다. 카드로 오가는 보통의 데이터는 IDE가 지킵니다. 세션 키가 IDE 키로 쓰이는 것도 아닙니다. 세션은 IDE 키를 나르는 통로입니다.

## 전체 코드로 재현하기

앞의 `measurement-policy-demo.mjs`와 아래 파일을 한 디렉터리에 두고 `node attest.mjs`로 실행합니다. Node 24면 다른 패키지는 필요 없습니다. 키는 실행할 때마다 새로 만들지만 표는 같습니다. 카드 한 장을 더 만들어 넣거나 `GOOD`을 바꿔 보면 정책이 결과를 어떻게 바꾸는지 보입니다.

<details>
<summary>attest.mjs</summary>

```js title="attest.mjs"
// attest.mjs - eight cards in one slot, five ways for the host to decide (a model, not SPDM)
import {createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes,
        sign, verify} from 'node:crypto';
import {acceptDemo} from './measurement-policy-demo.mjs';

const ec = () => generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const hash = s => createHash('sha256').update(s).digest();
const der = key => key.export({type: 'spki', format: 'der'});
const report = (version, debug) => hash(`firmware ${version}, debug ${debug}`);
const measured = (nonce, digest) =>
  Buffer.concat([Buffer.from('MEASUREMENT-DEMO-v1\0'), nonce, digest]);

const maker = ec(), stranger = ec();                   // two certificate authorities
const GOOD = report('2.1', 'off');                     // what the host's policy allows

function makeCard(version, {debug = 'off', ca = maker} = {}) {
  const key = ec(), own = generateKeyPairSync('x25519');
  const cert = {name: 'acme-ssd', key: der(key.publicKey)};
  cert.sig = sign('sha256', cert.key, ca.privateKey);
  return {cert,
    measure: nonce => {
      const digest = report(version, debug);
      return {digest, sig: sign('sha256', measured(nonce, digest), key.privateKey)};
    },
    // signs its half of the key exchange together with the host's half
    exchange: hostHalf => ({half: der(own.publicKey),
      sig: sign('sha256', Buffer.concat([hostHalf, der(own.publicKey)]), key.privateKey)}),
    secret: hostHalf => diffieHellman({privateKey: own.privateKey,
      publicKey: createPublicKey({key: hostHalf, type: 'spki', format: 'der'})})};
}

const real = makeCard('2.1'), old = makeCard('1.0'), attacker = makeCard('9.9', {ca: stranger});
const recorded = real.measure(randomBytes(32));        // a good answer from last week
const cards = {
  'genuine, current': real,
  'copied name': attacker,
  'copied certificate': {...attacker, cert: real.cert},
  'other maker': makeCard('2.1', {ca: stranger}),
  'old firmware': old,
  'old, replays good answer': {...old, cert: real.cert, measure: () => recorded},
  'debug port open': makeCard('2.1', {debug: 'on'}),
  'relay to a genuine card': {...real, secret: attacker.secret},   // forwards every question
};

// Each check includes the ones before it. True when the card in the slot ends up reading the data.
function reads(card, level) {
  if (card.cert.name !== 'acme-ssd') return false;
  if (level === 'name') return true;
  if (!verify('sha256', card.cert.key, maker.publicKey, card.cert.sig)) return false;
  if (level === 'cert') return true;
  const key = createPublicKey({key: card.cert.key, type: 'spki', format: 'der'});
  const nonce = randomBytes(32), m = card.measure(nonce);
  if (!verify('sha256', measured(nonce, m.digest), key, m.sig)) return false;
  if (level === 'nonce') return true;
  if (!acceptDemo(key, nonce, GOOD, nonce, m.digest, m.sig)) return false;
  if (level === 'policy') return true;
  const mine = generateKeyPairSync('x25519'), half = der(mine.publicKey);
  const r = card.exchange(half);
  if (!verify('sha256', Buffer.concat([half, r.half]), key, r.sig)) return false;
  const shared = diffieHellman({privateKey: mine.privateKey,
    publicKey: createPublicKey({key: r.half, type: 'spki', format: 'der'})});
  return shared.equals(card.secret(half));             // can the card in the slot read it?
}

const levels = ['name', 'cert', 'nonce', 'policy', 'session'];
console.log(' '.repeat(26) + levels.map(l => l.padEnd(9)).join('').trimEnd());
for (const [name, card] of Object.entries(cards))
  console.log(name.padEnd(26) +
    levels.map(l => (reads(card, l) ? 'reads' : '-').padEnd(9)).join('').trimEnd());
```

</details>

실제 SPDM에는 모델에 없는 것이 많습니다. 주고받은 메시지 전체를 서명에 넣어 버전 낮추기를 막고, 인증서의 유효 기간과 용도를 보고, 세션을 끝낼 때와 키를 바꿀 때의 규칙도 있습니다. 실제 메시지를 보고 싶다면 DMTF의 [libspdm](https://github.com/DMTF/libspdm/tree/4.0.0)과 이를 쓰는 [spdm-emu](https://github.com/DMTF/spdm-emu)에서 시작합니다.

## 정리

- 인증서는 베낄 수 있고 개인키는 베낄 수 없습니다. nonce에 서명을 받아야 신원 확인입니다.
- 서명은 누가 말했는지를, 허용 목록은 그 말이 괜찮은지를 답합니다. SPDM은 앞의 것만 줍니다.
- 측정값은 서명이 새것이어도 측정이 오래됐을 수 있습니다. `MEAS_FRESH_CAP`과 디버그 이력을 함께 봅니다.
- 확인한 키와 세션을 연 키가 같아야 중계 공격이 데이터를 읽지 못합니다.
- Linux의 `authenticated`는 연결의 이름이고, 내 정책의 판정이 아닙니다.

다음 [Ch 13: CXL TEE 확장](/blog/embedded/embedded-security/chapter13-cxl-tee)에서는 인증한 장치를 가상 머신에 붙일 때 Linux에서 무엇을 관측할 수 있는지 봅니다.

## 근거 자료

- [DMTF DSP0274 1.2.3](https://www.dmtf.org/sites/default/files/standards/documents/DSP0274_1.2.3.pdf): 정책의 범위(3절), nonce의 역할(297항), 측정값 요청과 서명(410항, 표 38~43), 정해진 번호(표 40), 장치 상태(10.11.1.2절), 세션 정책(표 57), 키 교환의 서명(522~527항), PSK의 경고(563항)
- [PCI-SIG, IDE 발표 자료](https://pcisig.com/sites/default/files/files/PCIe%20Security%20Webinar_Aug%202020_PDF.pdf)(2020년 8월) 6~7쪽: SPDM, CMA, DOE의 관계
- [CXL 컨소시엄, CXL IDE 웨비나](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_CXL-IDE-Webinar_FINAL.pdf)(2021년 9월) 4~5쪽, 9쪽: CXL 장치의 인증과 SPDM 세션으로 넣는 키
- Linux 7.4 [`sysfs-bus-pci`](https://github.com/torvalds/linux/blob/v7.4/Documentation/ABI/testing/sysfs-bus-pci), [`tsm.c`](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/tsm.c), [`sev-dev-tio.c`](https://github.com/torvalds/linux/blob/v7.4/drivers/crypto/ccp/sev-dev-tio.c), [`psp-sev.h` 147~152행](https://github.com/torvalds/linux/blob/v7.4/include/linux/psp-sev.h#L147-L152)

## 관련 항목

- [Ch 11: PCIe·CXL IDE 분석](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — 여기서 확인한 카드와 나눈 키로 링크를 지키는 법입니다.
- [Ch 2: Secure Boot 분석](/blog/embedded/embedded-security/chapter02-secure-boot) — 카드 안에서 측정값을 만드는 부팅 과정과, 막는 부팅과 기록하는 부팅의 차이를 봅니다.
- [CXL Ch 14: 보안](/blog/embedded/hardware/cxl/chapter14-security) — CXL에서 SPDM, IDE, TSP가 각각 맡는 자리를 봅니다.
