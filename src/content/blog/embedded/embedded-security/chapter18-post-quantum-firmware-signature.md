---
title: "양자 내성 펌웨어 서명 — 2040년까지 쓸 장치라면 지금 정할 것"
slug: "embedded/embedded-security/chapter18-post-quantum-firmware-signature"
date: 2026-12-31T20:40:00
description: "오래 쓰는 장치의 펌웨어 서명을 ML-DSA나 LMS로 바꿔야 하는지 정합니다. 네 알고리즘의 크기를 OpenSSL로 재고, 서명 두 개를 어떻게 검사해야 의미가 있는지와 백업에서 되살린 LMS 키가 왜 위험한지 실행해 봅니다. 부트 ROM이 바꿀 수 없는 것과 지원 현황도 정리합니다."
series: "Embedded Security"
seriesOrder: 18
tags: [embedded, security, post-quantum, ml-dsa, secure-boot]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **서명을 확인하는 코드를 나중에 바꿀 수 있는지가 답을 정합니다.** 바꿀 수 있으면 지금은 자리만 비워 두면 됩니다. 바꿀 수 없는 장치를 2035년 넘어서까지 쓴다면 처음부터 양자 내성 서명을 확인하게 만들어야 합니다.

공장 설비에 들어가는 제어기를 만듭니다. 한 번 달면 15년은 씁니다. [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)처럼 ECDSA 서명을 확인해 우리 펌웨어만 부팅합니다. 충분히 큰 양자 컴퓨터가 나오면 공개키만 보고 개인키를 계산할 수 있고, 그러면 누구나 우리 이름으로 서명할 수 있습니다. ECDSA도 RSA도 마찬가지입니다. **이 장치가 2040년에도 우리 펌웨어만 받게 하려면 지금 무엇을 해야 할까요?**

이 글의 서명은 PC에서 OpenSSL 4.1.1과 TF-PSA-Crypto 1.1.2로 만들고 확인했습니다. 보드에서는 실행하지 않았습니다.

## 언제까지 바꿔야 하나

양자 컴퓨터가 언제 나올지는 아무도 모릅니다. 기준으로 삼을 만한 것은 미국 표준 기관 NIST(National Institute of Standards and Technology)의 일정입니다. 2026년 10월에 확정된 [NIST IR 8547](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf)의 표 2는 ECDSA, EdDSA, RSA 서명을 **2030년 뒤에는 권장하지 않고, 2035년 뒤에는 허용하지 않는다**고 정했습니다. 미국 연방 기관의 중요한 시스템은 2031년 12월 31일까지로 더 빠릅니다.

이 일정은 NIST 표준을 따르는 곳의 것이고 모든 제품의 법은 아닙니다. 그래도 고객이나 인증이 이 표를 요구할 수 있습니다. 국내 규격의 일정은 이 글에서 확인하지 않았습니다.

암호화와 서명은 급한 정도가 다릅니다. 암호문은 지금 모아 두었다가 나중에 풀 수 있습니다. 서명은 **확인하는 순간에만 안전하면** 됩니다. 2045년에 ECDSA가 깨져도 2030년에 이미 끝난 부팅이 위험해지지는 않습니다. 그러니 그 전에 확인하는 코드를 바꿀 수 있으면 됩니다.

문제는 바꿀 수 없는 경우입니다. 같은 문서의 3.1.1절이 바로 이 상황을 적었습니다. 제조한 뒤 서명 확인 코드를 바꿀 수 없고, 양자 컴퓨터가 나온 뒤에도 쓰일 위험이 있는 장치라면 **양자 내성 서명을 요구하도록 설계하는 것이 중요하다**는 것입니다.

## 후보는 둘이다

- **ML-DSA**(Module-Lattice Digital Signature Algorithm, [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)): 격자 문제에 기대는 새 서명입니다. 쓰는 방법은 ECDSA와 같습니다. 개인키 하나로 몇 번이든 서명합니다.
- **LMS**(Leighton-Micali Signature, [SP 800-208](https://csrc.nist.gov/pubs/sp/800/208/final)): 해시 함수만으로 만든 서명입니다. 확인 코드가 작고 오래 연구됐지만, 서명할 수 있는 횟수가 정해져 있고 몇 번 썼는지를 잃어버리면 안 됩니다.

200 KB짜리 시험 이미지에 서명하고, 1바이트를 바꾼 이미지를 넣어 봤습니다. `sign.sh`는 [글 끝](#전체-코드)에 있고 OpenSSL 3.5 이상이 필요합니다.

```text
$ bash sign.sh
key            public signature  image  changed
ecdsa-p256         91        71     ok  REFUSED
rsa-3072          422       384     ok  REFUSED
ml-dsa-44        1334      2420     ok  REFUSED
ml-dsa-65        1974      3309     ok  REFUSED
```

네 가지 모두 바뀐 이미지를 거절합니다. 다른 것은 크기입니다. `public`은 알고리즘 이름까지 든 DER 파일의 크기라서, 키만 넣으면 ML-DSA-44는 1,312 byte, ML-DSA-65는 1,952 byte입니다. LMS는 뒤에서 만든 구성에서 공개키 56 byte, 서명 1,452 byte였습니다.

서명 하나가 71 byte에서 3,309 byte로 늘면 이런 곳이 깨집니다.

- **이미지 머리글.** 서명 자리를 256 byte로 잡은 형식에는 들어가지 않습니다. wolfBoot의 예제는 ML-DSA-44에 머리글 4,840 byte를 씁니다.
- **퓨즈.** 공개키를 통째로 굽는 칩에는 들어가지 않습니다. 공개키의 해시만 굽는 구조라면 해시 크기는 그대로입니다.
- **RAM.** 확인하는 동안 서명, 공개키, 계산용 메모리가 듭니다. 부트로더의 스택이 4 KB라면 넘칠 수 있습니다. 쓸 라이브러리를 대상 칩에 올려서 잽니다.

속도도 궁금하지만 PC의 값으로 판단하지 않습니다. 이 PC(Apple M2 Pro)의 `openssl speed`에서 ML-DSA-65의 확인은 0.10 ms로 ECDSA P-256의 0.05 ms와 비슷한 수준이었습니다. Cortex-M에서의 비율은 다릅니다. 명령 집합과 구현이 다르기 때문입니다.

## 서명을 두 개 달 때, 하나만 맞아도 될까

새 알고리즘에 허점이 있을지도 모르니 당분간 ECDSA와 ML-DSA 서명을 둘 다 답니다. 이때 부트로더가 **하나만 맞아도 통과**시키면 어떻게 될까요? ECDSA를 깬 공격자를 흉내 냈습니다. 바꾼 이미지에 ECDSA 서명만 새로 달고, ML-DSA 서명은 옛것을 그대로 둡니다.

```text
$ bash two.sh
either is enough, our image:     boots
either is enough, forged ECDSA:  boots
both are needed,  our image:     boots
both are needed,  forged ECDSA:  REFUSED
```

둘째 줄에서 공격자의 이미지가 부팅했습니다. 하나만 맞아도 되는 검사는 **둘 중 약한 쪽만큼만** 안전합니다. ML-DSA를 달아 놓은 의미가 없습니다. 둘 다 맞아야 통과시켜야 합니다. 양쪽 서명은 버전 번호와 길이까지 같은 내용을 덮어야 합니다.

그러면 ECDSA만 아는 옛 장치는 어떻게 할까요? 이미지에는 두 서명을 모두 담고, 장치는 자기가 아는 규칙으로 봅니다. 순서는 이렇습니다.

1. 모든 새 이미지에 서명을 두 개 답니다. 옛 부트로더가 모르는 서명을 무시하고 부팅하는지 먼저 시험합니다.
2. ML-DSA를 아는 부트로더를 배포합니다. 이 부트로더는 **둘 다** 요구합니다.
3. 모든 장치가 넘어왔는지 확인하고, ECDSA를 빼는 일은 그다음에 정합니다.

2번에서 새 부트로더를 배포하는 이미지 자체는 ECDSA로만 확인됩니다. 그러니 ECDSA가 아직 안전할 때 끝내야 합니다.

## LMS는 키를 백업하면 안 된다

LMS의 개인키는 사실 한 번만 쓰는 작은 키의 묶음입니다. 이 글의 구성에서는 1,024개이고, 서명할 때마다 다음 번호를 씁니다. 1,024번 서명하면 끝입니다. **같은 번호로 다른 이미지 두 개에 서명하면** 공격자가 두 서명을 섞어 새 서명을 만들 길이 열립니다.

서명 서버의 디스크가 고장 나 어제의 백업에서 키를 되살린 상황입니다.

```text
$ ./lms
signing server  fw 1.0   sign=0 verify=0 leaf=0
public key 56 bytes, signature 1452 bytes
changed image: verify=-21
signing server  fw 1.1   sign=0 verify=0 leaf=1
restored backup fw 1.2   sign=0 verify=0 leaf=0
```

`leaf`가 쓴 번호이고 0은 성공입니다. 마지막 줄을 보면 되살린 키가 1.0에 쓴 0번을 다시 썼습니다. **서명도 확인도 성공합니다.** 장치도 서버도 알아채지 못합니다. 가상 머신의 snapshot을 되돌리거나, 서명 서버 두 대에 같은 키를 복사해도 똑같습니다.

이미 나간 서명은 거둘 수 없으므로 예방만 가능합니다.

- 키와 번호를 HSM(Hardware Security Module) 안에 두고, HSM이 서명을 내보내기 **전에** 번호를 올리게 합니다.
- 예비 서버가 필요하면 같은 키를 복사하지 않고 **키를 따로 만들어** 공개키 두 개를 장치에 넣습니다.
- 서명한 이미지마다 번호를 기록하고, 새 서명의 번호가 전에 나온 적이 있으면 배포를 멈춥니다. 이 글의 단일 LMS에서는 번호가 서명의 맨 앞 4 byte에 있습니다([RFC 8554 5.4절](https://www.rfc-editor.org/rfc/rfc8554#section-5.4)). 여러 층으로 쌓은 HSS(Hierarchical Signature System)는 형식이 달라 자리도 다릅니다.
- 매일 밤 CI(Continuous Integration)가 만드는 시험용 이미지에는 다른 키를 씁니다. 하루 3번이면 1,024번은 1년이 되지 않아 끝납니다.

이것을 지킬 자신이 없으면 ML-DSA를 씁니다. LMS의 장점은 확인하는 쪽이 작다는 것입니다. TF-PSA-Crypto의 LMS 확인 코드를 Cortex-M33용으로 링크하니 SHA-256과 초기화까지 7,944 byte였습니다(Arm GNU 14.2.Rel1, `-Os`, 실행하지 않음). 서명 횟수가 적고 절대로 바꿀 수 없는 첫 단계의 부트로더라면 어울립니다.

## 부트 ROM은 바꿀 수 없다

[Bootloader Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust)에서 본 것처럼 확인은 사슬입니다. 부트 ROM이 첫 부트로더를, 부트로더가 다음을 확인합니다.

| 고리 | 나중에 바꿀 수 있나 | 할 일 |
|---|---|---|
| 부트 ROM의 알고리즘 | 없음. 칩을 만들 때 정해짐 | 칩을 고를 때 확인 |
| 퓨즈의 키 해시 | 남은 칸이 있을 때만 | 예비 칸을 남김 |
| 첫 부트로더 | 업데이트를 만들어 두었다면 가능 | 두 서명을 확인하는 코드로 교체 |
| 커널과 앱 | OTA로 가능 | 부트로더 다음에 |

ROM이 ECDSA만 안다면 그 위를 모두 ML-DSA로 바꿔도 첫 고리는 ECDSA입니다. ECDSA를 깬 공격자는 앱이 아니라 **첫 부트로더를 자기 것으로 바꿉니다.** 막을 수 있는 것은 그 영역을 쓰지 못하게 잠그는 일뿐입니다. 하드웨어로 잠그면 원격 공격은 막지만, 외부 플래시를 떼어 바꾸는 공격은 막지 못합니다. 잠그면 그 부트로더도 바꿀 수 없으니, 잠그기 전에 새 서명까지 넣어 둬야 합니다.

그래서 새 칩을 고를 때 제조사에 묻습니다. "ROM이 ML-DSA나 LMS를 확인합니까? 어느 revision부터입니까? 퓨즈로 옛 알고리즘을 끌 수 있습니까?"

## 지금 쓸 수 있는 것

2026년 12월 31일에 각 저장소에서 읽은 내용입니다. 이 글에서 빌드하지는 않았습니다.

| 프로젝트 | 상태 |
|---|---|
| wolfBoot v2.10.0 | [ML-DSA, LMS, XMSS를 지원](https://github.com/wolfSSL/wolfBoot/blob/v2.10.0/docs/PQ.md). 두 서명을 차례로 모두 확인하는 hybrid 모드가 있음 |
| MCUboot | 배포판에는 없음. LMS를 넣는 [PR 2707](https://github.com/mcu-tools/mcuboot/pull/2707)이 열려 있고 시뮬레이터에서만 돎. ML-DSA는 [issue 2937](https://github.com/mcu-tools/mcuboot/issues/2937)에 요청만 있음 |
| Linux 커널 모듈 | v7.0부터 [ML-DSA로 서명](https://github.com/torvalds/linux/blob/v7.3/Documentation/admin-guide/module-signing.rst)할 수 있음. OpenSSL 3.5 이상이 필요 |
| Mbed TLS 4.1 | LMS는 확인만. 서명 코드는 [실험용이며 제품에 쓰지 말라고](https://github.com/Mbed-TLS/TF-PSA-Crypto/blob/tf-psa-crypto-1.1.2/include/psa/crypto_config.h#L775-L785) 적혀 있음 |

UEFI를 쓰는 장치의 사정은 [Bootloader Ch 37](/blog/embedded/bootloader/chapter37-secureboot-cert-rollover)에 있습니다.

## 그래서 지금 무엇을 하나

수명과 첫 부트로더를 바꿀 수 있는지, 두 가지로 고릅니다.

| 내 장치 | 지금 할 일 |
|---|---|
| 2035년 전에 수명이 끝남 | ECDSA로 출하. 더 빠른 기한을 요구하는 고객이나 인증이 있는지만 확인 |
| 2035년 넘어서 쓰고, 첫 부트로더까지 현장에서 바꿀 수 있음 | ECDSA로 출하하되 **자리를 비워 둠**. 머리글에 서명 두 개와 8 KB, 알고리즘 번호, 공개키 자리, 부트로더 영역의 여유 |
| 2035년 넘어서 쓰고, 첫 부트로더를 바꿀 수 없음 | 출하할 때부터 ECDSA와 양자 내성 서명을 **둘 다** 요구. 서명 횟수가 적으면 LMS, 아니면 ML-DSA |
| ROM이 ECDSA만 알고 플래시를 떼어 낼 수 있음 | 소프트웨어로는 풀 수 없음. 칩을 바꾸거나 위험을 문서로 남김 |

처음의 제어기는 15년을 쓰므로 둘째나 셋째 줄입니다. 부트로더를 현장에서 바꿀 수 있다고 답했다면 **실제로 바꿔 보고** 답합니다. 전원이 끊겨도 복구되는 부트로더 업데이트가 없다면 셋째 줄입니다. 셋째 줄이라면 2040년의 답은 2026년의 설계에서 정해집니다.

## 정리

- 서명은 확인하는 순간에만 안전하면 되므로, 확인 코드를 바꿀 수 있는지부터 봅니다.
- NIST는 ECDSA와 RSA 서명을 2035년 뒤에 허용하지 않습니다.
- ML-DSA는 서명이 수 KB입니다. 지금 이미지 형식에 자리를 만듭니다.
- 서명 두 개는 둘 다 맞아야 통과시킵니다.
- LMS 키는 백업에서 되살리면 같은 번호를 다시 쓰고, 아무 오류도 나지 않습니다.
- 부트 ROM의 알고리즘은 바꿀 수 없으므로 칩을 고를 때 묻습니다.

## 전체 코드

`two.sh`는 `sign.sh`가 만든 파일을 씁니다. ECDSA의 서명은 실행할 때마다 70~72 byte로 조금 달라집니다.

<details>
<summary>sign.sh</summary>

```bash title="sign.sh"
#!/bin/bash
# sign.sh: sign one image with four algorithms, then try a changed image
set -e
head -c 200000 /dev/zero | openssl enc -aes-128-ctr -K 00 -iv 00 2>/dev/null > image.bin   # 200 KB of fixed test data
cp image.bin changed.bin
printf 'X' | dd of=changed.bin bs=1 seek=100000 conv=notrunc 2>/dev/null

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out ecdsa-p256.pem 2>/dev/null
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out rsa-3072.pem 2>/dev/null
openssl genpkey -algorithm ML-DSA-44 -out ml-dsa-44.pem
openssl genpkey -algorithm ML-DSA-65 -out ml-dsa-65.pem

verify() {   # key image signature
    if openssl pkeyutl -verify -pubin -inkey "$1.pub" -rawin $opt -in "$2" -sigfile "$3" >/dev/null 2>&1
    then echo ok; else echo REFUSED; fi
}
printf '%-11s %9s %9s %6s %8s\n' key public signature image changed
for k in ecdsa-p256 rsa-3072 ml-dsa-44 ml-dsa-65; do
    opt=; case $k in ecdsa*|rsa*) opt="-digest sha256";; esac
    openssl pkey -in $k.pem -pubout -out $k.pub
    openssl pkeyutl -sign -inkey $k.pem -rawin $opt -in image.bin -out $k.sig
    pub=$(openssl pkey -in $k.pem -pubout -outform DER | wc -c)
    printf '%-11s %9d %9d %6s %8s\n' $k $pub $(wc -c < $k.sig) $(verify $k image.bin $k.sig) $(verify $k changed.bin $k.sig)
done
```

</details>

<details>
<summary>two.sh</summary>

```bash title="two.sh"
#!/bin/bash
# two.sh: the attacker can forge ECDSA (here: simply has the key) but not ML-DSA
openssl pkeyutl -sign -inkey ecdsa-p256.pem -rawin -digest sha256 -in changed.bin -out forged.sig
ec()  { openssl pkeyutl -verify -pubin -inkey ecdsa-p256.pub -rawin -digest sha256 -in "$1" -sigfile "$2" >/dev/null 2>&1; }
pq()  { openssl pkeyutl -verify -pubin -inkey ml-dsa-65.pub -rawin -in "$1" -sigfile ml-dsa-65.sig >/dev/null 2>&1; }
say() { if "$@"; then echo boots; else echo REFUSED; fi; }
either() { ec "$1" "$2" || pq "$1"; }
both()   { ec "$1" "$2" && pq "$1"; }
echo "either is enough, our image:     $(say either image.bin ecdsa-p256.sig)"
echo "either is enough, forged ECDSA:  $(say either changed.bin forged.sig)"
echo "both are needed,  our image:     $(say both image.bin ecdsa-p256.sig)"
echo "both are needed,  forged ECDSA:  $(say both changed.bin forged.sig)"
```

</details>

`lms.c`는 제품에 쓰지 말라고 적힌 실험용 서명 코드를 켜서 씁니다. 그 코드에는 키를 저장하는 기능이 없어서, 백업은 메모리에 있는 키를 통째로 복사해 흉내 냈습니다. Python 패키지를 설치하는 방법은 Mbed TLS의 README에 있습니다.

```bash
git clone --depth 1 --recurse-submodules -b mbedtls-4.1.2 https://github.com/Mbed-TLS/mbedtls.git
cmake -S mbedtls -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS=-DMBEDTLS_LMS_PRIVATE \
      -DENABLE_PROGRAMS=OFF -DENABLE_TESTING=OFF
cmake --build build && cmake --install build --prefix "$PWD/install"
cc -O2 -Wall -DMBEDTLS_LMS_PRIVATE -Iinstall/include lms.c install/lib/libtfpsacrypto.a -o lms
./lms
```

<details>
<summary>lms.c</summary>

```c title="lms.c"
/* lms.c: LMS signatures, and what a restored key backup does to them.
 * Uses the experimental signing code of TF-PSA-Crypto: for study only. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "psa/crypto.h"
#include "mbedtls/lms.h"

static const unsigned char seed[32] = "demo seed, a real one is random";

static int make_key(mbedtls_lms_private_t *key)
{
    mbedtls_lms_private_init(key);
    return mbedtls_lms_generate_private_key(key, MBEDTLS_LMS_SHA256_M32_H10,
                                            MBEDTLS_LMOTS_SHA256_N32_W8, seed, sizeof seed);
}

static void *copy(const void *from, size_t size)
{
    void *to = malloc(size);
    if (to == NULL) exit(1);
    return memcpy(to, from, size);
}

/* What a file backup or a VM snapshot does: every byte, the counter included. */
static mbedtls_lms_private_t backup(const mbedtls_lms_private_t *key)
{
    mbedtls_lms_private_t c = *key;
    size_t leaves = 1024;                             /* height 10 */
    c.MBEDTLS_PRIVATE(ots_private_keys) =
        copy(key->MBEDTLS_PRIVATE(ots_private_keys), leaves * sizeof(mbedtls_lmots_private_t));
    c.MBEDTLS_PRIVATE(ots_public_keys) =
        copy(key->MBEDTLS_PRIVATE(ots_public_keys), leaves * sizeof(mbedtls_lmots_public_t));
    return c;
}

static void sign(const char *who, mbedtls_lms_private_t *key, const mbedtls_lms_public_t *pub,
                 const char *image, unsigned char *sig, size_t *length)
{
    int rc = mbedtls_lms_sign(key, (const unsigned char *)image, strlen(image), sig, 2000, length);
    int ok = mbedtls_lms_verify(pub, (const unsigned char *)image, strlen(image), sig, *length);
    /* the first 4 bytes of an LMS signature are the leaf number (RFC 8554) */
    printf("%-15s %-8s sign=%d verify=%d leaf=%d\n", who, image, rc, ok, sig[2] << 8 | sig[3]);
}

int main(void)
{
    static mbedtls_lms_private_t server, saved, restored;
    mbedtls_lms_public_t pub;
    unsigned char sig[2000], raw[100];
    size_t length = 0, pub_length = 0;

    if (psa_crypto_init() != PSA_SUCCESS || make_key(&server) != 0) return 1;
    mbedtls_lms_public_init(&pub);
    if (mbedtls_lms_calculate_public_key(&pub, &server) != 0) return 1;
    mbedtls_lms_export_public_key(&pub, raw, sizeof raw, &pub_length);

    saved = backup(&server);
    sign("signing server", &server, &pub, "fw 1.0", sig, &length);
    printf("public key %zu bytes, signature %zu bytes\n", pub_length, length);
    printf("changed image: verify=%d\n",
           mbedtls_lms_verify(&pub, (const unsigned char *)"fw 1.X", 6, sig, length));
    sign("signing server", &server, &pub, "fw 1.1", sig, &length);

    restored = saved;                                 /* disk died, key came from the backup */
    sign("restored backup", &restored, &pub, "fw 1.2", sig, &length);
    return 0;
}
```

</details>

## 관련 항목

- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — 공개키의 해시와 최소 버전을 퓨즈에 두는 까닭
- [Ch 3: MCU 크립토](/blog/embedded/embedded-security/chapter03-mcu-crypto) — 암호 엔진이 실제로 맡는 일
- [Bootloader Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — 사슬의 고리가 끊기는 자리
- [Bootloader Ch 37: Secure Boot 인증서 만료](/blog/embedded/bootloader/chapter37-secureboot-cert-rollover) — 서명을 두 개 단 이미지로 전환하는 실제 예
