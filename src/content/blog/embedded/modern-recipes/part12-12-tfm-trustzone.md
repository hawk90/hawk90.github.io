---
title: "Cortex-M33 TF-M·TrustZone — Secure Firmware·PSA·MCUboot"
slug: "embedded/modern-recipes/part12-12-tfm-trustzone"
date: 2026-04-21T09:10:00
description: "장치마다 다른 개인키를 애플리케이션이 읽지 못하게 TF-M에 맡깁니다. 키를 만들고 서명하는 코드, 정책이 막는 것과 못 막는 것, QEMU에서 돌린 TF-M, 그리고 출하 전에 반드시 바꿔야 하는 공개된 기본 키와 난수의 씨앗을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 148
tags: [recipes, security, tf-m, trustzone, psa, cortex-m33, mcuboot]
topics: ["embedded"]
---

## 한 줄 요약

> **"TF-M은 개인키를 애플리케이션이 닿지 못하는 쪽에 두고, 키 번호로 부탁만 받습니다. 단, 저장소에 든 기본 키를 그대로 출하하면 그 경계는 없는 것과 같습니다."**

## 어떤 상황에서 쓰나

Cortex-M33 보드로 온도계를 만들어 서버에 연결합니다. 서버는 접속할 때마다 임의의 값을 보내고, 장치는 자기 개인키로 서명해 진짜임을 증명합니다. 키는 장치마다 다르고 플래시에 있습니다.

걱정은 이것입니다. 네트워크 코드에 버그가 있어 공격자가 애플리케이션을 차지하면 그 플래시를 읽을 수 있습니다. 키가 한 번 나가면 공격자는 다른 곳에서 이 장치인 척할 수 있고, 펌웨어를 고쳐도 되돌릴 수 없습니다. 그래서 **애플리케이션이 통째로 넘어가도 키는 남도록** 만들려고 합니다.

TF-M(Trusted Firmware-M)은 이 일을 하는 오픈 소스 펌웨어입니다. 이 글에서는 키를 만들고 쓰는 코드부터 QEMU 실행, 출하 전에 바꿀 것까지 따라갑니다. TrustZone이 메모리를 둘로 나누는 원리는 [2-09](/blog/embedded/modern-recipes/part2-09-trustzone-m)에 있습니다.

## 핵심 개념

TrustZone이 있는 Cortex-M33은 Secure와 Non-secure의 두 상태로 돕니다. TF-M은 Secure 쪽을 SPE(Secure Processing Environment), Non-secure 쪽을 NSPE(Non-secure Processing Environment)라고 부릅니다. RTOS와 애플리케이션은 NSPE에 있습니다.

![NSPE의 애플리케이션이 키 번호와 메시지를 SPE의 Crypto에 보내고 서명을 받는다. 개인키는 SPE의 저장소에 있으며, NSPE가 직접 읽으면 SecureFault가 난다](/images/blog/modern-recipes/diagrams/part12-12-key-path.svg)

둘 사이를 오가는 함수가 PSA(Platform Security Architecture) API입니다. 필요한 서비스를 골라 켭니다.

| 서비스 | 맡기는 것 |
|---|---|
| Crypto | 키를 만들고 보관하며 암호 연산을 함 |
| Internal Trusted Storage(ITS) | 칩 안 플래시에 작은 값을 저장 |
| Protected Storage(PS) | 암호화하고 인증해 저장. 옛 값으로 되돌리는 것도 찾아냄 |
| Initial Attestation | 장치의 상태를 담은 서명된 증명서를 만듦 |

이 글의 온도계는 Crypto만 직접 부릅니다. Crypto가 키를 저장할 때 ITS를 씁니다.

### profile부터 확인합니다

아무것도 고르지 않으면 이 네 서비스는 모두 꺼져 있습니다. `TFM_PROFILE`로 묶음을 고릅니다. TF-M v2.3.1의 설정입니다.

| | Small | Medium |
|---|---|---|
| 켜지는 서비스 | Crypto, ITS, Attestation | 네 가지 모두 |
| P-256 ECDSA(개인키로 서명하고 공개키로 확인) | **없음** | 있음 |
| 격리 단계 | 1: SPE와 NSPE 사이 | 2: SPE 안의 두 무리 사이도 |

2단계는 SPE 안을 PSA RoT(Root of Trust, 가장 먼저 믿는 핵심 부분)와 Application RoT(그 위에 얹는 서비스)로 나눕니다. TF-M의 핵심과 Crypto, ITS, Attestation은 모두 PSA RoT이고 PS는 Application RoT입니다. 따라서 PS나 Application RoT로 추가한 서비스에 버그가 있어도 Crypto의 키까지 번지지 않게 하는 것이 2단계의 몫입니다. 애플리케이션이 넘어간 경우만 보면 두 단계는 같습니다. NSPE는 1단계에서도 SPE를 읽지 못하고, 2단계에서도 똑같이 부탁할 수 있습니다.

온도계처럼 PS를 쓰지 않는다면 [`profile_medium_arotless`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/config/profile/profile_medium_arotless.conf)도 후보입니다. Medium과 같은 암호 설정을 쓰면서 PS를 끄고 격리는 1단계로 둡니다.

서명이 필요한 이 제품에서 Small은 후보가 아닙니다. Small은 대칭 키만 씁니다. 크기만 보고 골랐다가 `psa_generate_key()`가 `PSA_ERROR_NOT_SUPPORTED`를 돌려주면 이 표로 돌아옵니다.

## 코드 예제

### 키를 만들고 서명하기

첫 부팅에서 키를 만들고, 그 뒤에는 있는 키를 씁니다. 볼 곳은 `usage_flags`에 **`EXPORT`를 넣지 않은 것**입니다.

```c title="device_key.h"
/* device_key.h: the application never sees the private key */
#pragma once
#include <stddef.h>
#include <stdint.h>
#include "psa/crypto.h"

psa_status_t device_key_ensure(void);                   /* creates the key on first boot */
psa_status_t device_key_public(uint8_t out[65]);        /* 0x04 || X || Y, to register */
psa_status_t device_sign(const uint8_t *msg, size_t n, uint8_t sig[64]);   /* r || s */
```

```c title="device_key.c"
/* device_key.c: runs on the non-secure side and links with api_ns of TF-M */
#include "device_key.h"

#define DEVICE_KEY  ((psa_key_id_t)0x1001)
#define SIGN_ALG    PSA_ALG_ECDSA(PSA_ALG_SHA_256)

psa_status_t device_key_ensure(void)
{
    psa_status_t s = psa_crypto_init();
    if (s != PSA_SUCCESS) return s;

    psa_key_attributes_t a = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&a, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_bits(&a, 256);
    psa_set_key_algorithm(&a, SIGN_ALG);
    psa_set_key_usage_flags(&a, PSA_KEY_USAGE_SIGN_MESSAGE);    /* no EXPORT, no COPY */
    psa_set_key_lifetime(&a, PSA_KEY_LIFETIME_PERSISTENT);
    psa_set_key_id(&a, DEVICE_KEY);

    psa_key_id_t id;
    s = psa_generate_key(&a, &id);
    if (s != PSA_ERROR_ALREADY_EXISTS) return s;

    /* Second boot and later: is the stored key the one we would have made? */
    psa_key_attributes_t old = PSA_KEY_ATTRIBUTES_INIT;
    s = psa_get_key_attributes(DEVICE_KEY, &old);
    if (s == PSA_SUCCESS &&
        (psa_get_key_type(&old) != psa_get_key_type(&a) ||
         psa_get_key_bits(&old) != 256 ||
         psa_get_key_algorithm(&old) != SIGN_ALG ||
         psa_get_key_usage_flags(&old) != psa_get_key_usage_flags(&a)))
        s = PSA_ERROR_NOT_PERMITTED;
    psa_reset_key_attributes(&old);
    return s;
}

psa_status_t device_key_public(uint8_t out[65])
{
    size_t n;
    return psa_export_public_key(DEVICE_KEY, out, 65, &n);
}

psa_status_t device_sign(const uint8_t *msg, size_t n, uint8_t sig[64])
{
    size_t made;
    return psa_sign_message(DEVICE_KEY, SIGN_ALG, msg, n, sig, 64, &made);
}
```

- 이미 키가 있으면 `psa_generate_key()`는 `PSA_ERROR_ALREADY_EXISTS`를 돌려줍니다. 오류가 아니라 두 번째 부팅이라는 뜻입니다.
- 그때 **있는 키의 정책을 확인합니다.** 개발 중에 `EXPORT`를 넣고 만든 키가 남아 있으면 새 코드를 올려도 그 키는 꺼낼 수 있는 채로 남습니다. 그래서 위험한 권한만 찾지 않고 권한 전체가 같은지 비교합니다. 정책은 키와 함께 저장되고, 코드를 고쳐도 바뀌지 않습니다.
- **키가 장치마다 다르려면 난수가 장치마다 달라야 합니다.** TF-M의 기본 설정은 그렇지 않습니다. [출하 전에 바꿀 것](#출하-전에-바꿀-것)의 첫 줄에서 확인합니다.
- `device_key_public()`의 공개키를 생산할 때 서버에 등록합니다. 개인키는 장치를 떠난 적이 없으므로 생산 장비에도 남지 않습니다.

### 정책이 막는 것과 막지 못하는 것

같은 파일을 시험 프로그램과 함께 실행합니다.

```c title="check.c"
/* check.c: what the policy of the key allows and refuses */
#include <stdio.h>
#include <string.h>
#include "device_key.h"

#define KEY 0x1001

static void show(const char *what, psa_status_t s)
{
    printf("%-34s %4d %s\n", what, (int)s,
           s == PSA_SUCCESS             ? "PSA_SUCCESS" :
           s == PSA_ERROR_NOT_PERMITTED ? "PSA_ERROR_NOT_PERMITTED" :
           s == PSA_ERROR_INVALID_SIGNATURE ? "PSA_ERROR_INVALID_SIGNATURE" : "other");
}

int main(int argc, char **argv)
{
    const uint8_t msg[] = "nonce from the server", other[] = "nonce from the serveR";
    uint8_t pub[65], sig[64], raw[32];
    size_t n;

    show("device_key_ensure()", device_key_ensure());
    show("device_key_public()", device_key_public(pub));
    printf("public key begins with %02x %02x %02x %02x\n", pub[0], pub[1], pub[2], pub[3]);
    show("device_sign()", device_sign(msg, sizeof msg, sig));

    show("export the private key", psa_export_key(KEY, raw, sizeof raw, &n));
    show("sign with SHA-384 instead", psa_sign_message(KEY, PSA_ALG_ECDSA(PSA_ALG_SHA_384),
                                                       msg, sizeof msg, sig, sizeof sig, &n));
    show("sign a ready-made hash", psa_sign_hash(KEY, PSA_ALG_ECDSA(PSA_ALG_SHA_256),
                                                 raw, sizeof raw, sig, sizeof sig, &n));

    /* what the server does with the registered public key */
    psa_key_attributes_t a = PSA_KEY_ATTRIBUTES_INIT;
    psa_key_id_t server;
    psa_set_key_type(&a, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_algorithm(&a, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
    psa_set_key_usage_flags(&a, PSA_KEY_USAGE_VERIFY_MESSAGE);
    psa_import_key(&a, pub, sizeof pub, &server);
    device_sign(msg, sizeof msg, sig);
    show("server verifies the signature", psa_verify_message(server, PSA_ALG_ECDSA(PSA_ALG_SHA_256),
                                                             msg, sizeof msg, sig, sizeof sig));
    show("the same signature, other text", psa_verify_message(server, PSA_ALG_ECDSA(PSA_ALG_SHA_256),
                                                             other, sizeof other, sig, sizeof sig));

    if (argc < 2 || strcmp(argv[1], "attack") != 0) return 0;

    /* what an attacker inside the application can still do */
    show("destroy the device key", psa_destroy_key(KEY));
    for (int i = 0; i < 2; i++) {
        psa_key_usage_t wider = i == 0 ? PSA_KEY_USAGE_SIGN_HASH : 0;
        for (size_t k = 0; k < sizeof raw; k++) raw[k] = (uint8_t)(k + 1);  /* a known key */
        psa_set_key_type(&a, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_SECP_R1));
        psa_set_key_usage_flags(&a, PSA_KEY_USAGE_SIGN_MESSAGE | wider);
        psa_set_key_lifetime(&a, PSA_KEY_LIFETIME_PERSISTENT);
        psa_set_key_id(&a, KEY);
        show(i == 0 ? "import a key with a wider policy" : "import a key with our policy",
             psa_import_key(&a, raw, sizeof raw, &server));
        show("device_key_ensure()", device_key_ensure());
        psa_destroy_key(KEY);
    }
}
```

TF-M v2.3의 Crypto는 TF-PSA-Crypto라는 라이브러리를 씁니다. 그 전까지 쓰던 Mbed TLS도 같은 PSA API를 제공하고 PC에서 `make` 한 번으로 빌드되므로, 여기서는 Mbed TLS 3.6.0에 연결했습니다. PC에서 API를 확인하는 용도이고, 제품에 넣을 버전은 아닙니다. 3.6 계열의 지원은 [2027년 3월에 끝납니다](https://github.com/Mbed-TLS/mbedtls/blob/development/BRANCHES.md). **아래 출력은 API의 규칙을 확인한 것이고, 이 파일을 TF-M에 올려 실행한 결과는 아닙니다.**

```bash
curl -LO https://github.com/Mbed-TLS/mbedtls/releases/download/v3.6.0/mbedtls-3.6.0.tar.bz2
tar xjf mbedtls-3.6.0.tar.bz2
make -C mbedtls-3.6.0/library libmbedcrypto.a
cc -Wall -Wextra -I mbedtls-3.6.0/include device_key.c check.c \
   mbedtls-3.6.0/library/libmbedcrypto.a -o check
./check
./check attack
```

두 번째 실행의 출력입니다. 공개키의 값은 만들 때마다 다릅니다.

```text
device_key_ensure()                   0 PSA_SUCCESS
device_key_public()                   0 PSA_SUCCESS
public key begins with 04 ba 42 7a
device_sign()                         0 PSA_SUCCESS
export the private key             -133 PSA_ERROR_NOT_PERMITTED
sign with SHA-384 instead          -133 PSA_ERROR_NOT_PERMITTED
sign a ready-made hash             -133 PSA_ERROR_NOT_PERMITTED
server verifies the signature         0 PSA_SUCCESS
the same signature, other text     -149 PSA_ERROR_INVALID_SIGNATURE
destroy the device key                0 PSA_SUCCESS
import a key with a wider policy      0 PSA_SUCCESS
device_key_ensure()                -133 PSA_ERROR_NOT_PERMITTED
import a key with our policy          0 PSA_SUCCESS
device_key_ensure()                   0 PSA_SUCCESS
```

꺼내기, 다른 알고리즘, 해시만 주고 서명시키기는 모두 거절됩니다. 첫 실행과 두 번째 실행의 공개키는 같았습니다. 저장된 키를 다시 쓴 것입니다.

이 출력이 말해 주지 않는 것이 더 중요합니다.

- **정책은 격리가 아닙니다.** PC에서 실행한 뒤 폴더를 보면 `0000000000001001.psa_its`라는 파일이 있고, 개인키가 그대로 들어 있습니다. API는 거절했지만 파일은 누구나 읽습니다. 보드에서 이 저장소를 NSPE가 읽지 못하게 하는 것이 TrustZone과 TF-M입니다. 같은 코드가 보호되느냐는 어디에 링크하느냐로 정해집니다.
- **서명은 시킬 수 있습니다.** 애플리케이션을 차지한 공격자는 키를 못 가져가지만 `device_sign()`은 부를 수 있습니다. 장치에 머무는 동안은 장치인 척할 수 있고, 쫓아내면 끝납니다. 이 차이가 TF-M으로 얻는 것입니다.
- **지우고 바꿔 넣을 수도 있습니다.** 출력의 마지막 다섯 줄입니다. 공격자가 자기가 아는 개인키를 같은 번호와 같은 정책으로 넣으면 `device_key_ensure()`는 통과시킵니다. 장치 안에서는 구별할 방법이 없습니다. 구별하는 곳은 서버입니다. **생산할 때 등록한 공개키만 믿고, 공개키가 바뀐 장치를 자동으로 다시 등록하지 않습니다.** 다시 등록해야 한다면 장치를 회수해 펌웨어를 새로 올리고 키를 지운 다음, 생산할 때와 같은 절차로 합니다.
- **TF-M 자신의 버그는 막지 못합니다.** SPE 안에 버그가 있으면 키도 위험하므로 TF-M의 보안 공지를 따라 갱신합니다. 장치를 멈추게 하는 공격도 막지 않습니다. TF-M의 위협 모델은 시스템 전체의 가용성을 범위 밖에 둡니다.

NSPE 안의 태스크끼리도 나뉘지 않습니다. 기본 설정(`TFM_NS_MANAGE_NSID` = OFF)에서는 NSPE 전체가 하나의 사용자로 보여, 네트워크 태스크도 다른 태스크가 만든 키를 쓸 수 있습니다. 서명할 내용까지 제한하려면 메시지를 직접 만들어 서명하는 서비스를 SPE 안에 따로 두어야 합니다. 만드는 순서는 TF-M의 [Adding Secure Partition](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/docs/integration_guide/services/tfm_secure_partition_addition.rst) 문서에 있습니다. PSA API로 되는 일을 옮기려고 서비스를 만들 필요는 없습니다. SPE의 코드가 늘수록 그 안의 버그도 늘어납니다.

## QEMU에서 TF-M 돌리기

보드가 오기 전에 TF-M이 부팅하고 서비스가 답하는지 봅니다. QEMU의 `mps2-an521`은 Cortex-M33이 든 Arm의 개발 보드 모델이고, TF-M이 지원합니다.

- TF-M: `main`의 개발 커밋 `2fa55f413`(v2.3.0에서 461커밋 뒤), tf-m-tests `4484a81`. v2.3.1이 아니므로 시험의 개수와 크기는 릴리스와 다를 수 있습니다
- 빌드: Debian 13 arm64, `arm-none-eabi-gcc` 14.2.1, CMake 3.31.6
- 실행: QEMU 11.1.3

### 빌드는 두 번입니다

SPE를 먼저 빌드하면 NSPE가 쓸 헤더와 라이브러리가 `api_ns`에 나옵니다. NSPE는 그것을 받아 따로 빌드합니다. 아래는 TF-M의 회귀 시험을 NSPE로 쓰는 명령입니다. 시험 저장소의 커밋은 TF-M의 `lib/ext/tf-m-tests/version.txt`에 적힌 것과 맞춥니다.

```bash
git clone https://git.trustedfirmware.org/TF-M/trusted-firmware-m.git
git clone https://git.trustedfirmware.org/TF-M/tf-m-tests.git
git -C trusted-firmware-m checkout 2fa55f413
git -C tf-m-tests checkout 4484a81
TFM=$PWD/trusted-firmware-m
python3 -m venv venv && . venv/bin/activate
(cd $TFM && pip install -e .)       # also provides mcuboot_imagesign_wrapper
cd tf-m-tests/tests_reg
cmake -S spe -B build_spe -DTFM_PLATFORM=arm/mps2/an521 \
      -DCONFIG_TFM_SOURCE_PATH=$TFM \
      -DTEST_S=OFF -DTEST_NS_CRYPTO=ON -DTEST_NS_ITS=ON -DTEST_NS_PS=ON -DTEST_NS_ATTESTATION=ON \
      -DTEST_NS_PLATFORM=OFF -DTEST_NS_FWU=OFF -DTEST_NS_MULTI_CORE=OFF -DTEST_NS_MANAGE_NSID=OFF
cmake --build build_spe -j4 -- install
cmake -S . -B build_test -DCONFIG_SPE_PATH=$PWD/build_spe/api_ns
cmake --build build_test -j4
```

`pip install -e .` 대신 `tools/requirements.txt`만 설치하면 빌드 마지막에 `mcuboot_imagesign_wrapper: not found`로 멈춥니다. 이미지에 서명하는 명령이 TF-M 저장소의 패키지에 들어 있기 때문입니다.

```text
Memory region         Used Size  Region Size  %age Used
           FLASH:      118048 B       446 KB     25.85%
             RAM:       53088 B         1 MB      5.06%
```

SPE의 크기입니다. 시험 코드를 빼고 넣는 것에 따라 달라지므로 제품의 크기로 보지 말고, 자기 profile로 빌드해 같은 표를 봅니다.

### 어디에 올리나

![an521의 플래시. 0x10000000에 BL2, 0x10080000과 0x10100000에 SPE와 NSPE의 primary slot, 0x10180000과 0x10200000에 둘의 secondary slot, 0x10280000에 scratch가 있고 모두 512 KB다. BL2가 서명을 확인한 뒤 SPE로, SPE가 NSPE로 넘어간다](/images/blog/modern-recipes/diagrams/part12-12-an521-flash.svg)

BL2는 두 번째 부트로더로, MCUboot입니다. 서명을 확인한 다음에만 SPE로 넘어갑니다. primary slot은 지금 실행하는 펌웨어의 자리이고 secondary slot은 새로 받은 펌웨어의 자리입니다. scratch는 둘을 맞바꾸는 방식에서만 씁니다.

SPE와 NSPE는 **따로 서명합니다**(`MCUBOOT_IMAGE_NUMBER`의 기본값 2). 그래서 애플리케이션만 고쳐 배포할 수 있습니다. 빌드가 만든 `tfm_s_ns_signed.bin`은 서명한 둘을 이어 붙인 파일이라 첫 slot의 주소에 한 번에 올리면 됩니다. BL2는 `-kernel`로 올립니다. 두 파일은 빌드 폴더에서 찾아 한곳에 둡니다.

```bash
find . -name bl2.axf -o -name tfm_s_ns_signed.bin
qemu-system-arm -M mps2-an521 -kernel bl2.axf \
    -device loader,file=tfm_s_ns_signed.bin,addr=0x10080000 \
    -serial stdio -display none
```

```text
Non-Secure system starting...

#### Execute test suites for the Non-secure area ####
Running Test Suite PSA protected storage NS interface tests (TFM_NS_PS_TEST_1XXX)...
> Executing 'TFM_NS_PS_TEST_1001'
  Description: 'Set interface'
  TEST: TFM_NS_PS_TEST_1001 - PASSED!
...
Test suite 'PSA protected storage NS interface tests (TFM_NS_PS_TEST_1XXX)' has PASSED
Test suite 'PSA internal trusted storage NS interface tests (TFM_NS_ITS_TEST_1XXX)' has PASSED
Test suite 'Crypto non-secure interface test (TFM_NS_CRYPTO_TEST_1XXX)' has PASSED
Test suite 'Initial Attestation Service non-secure interface tests(TFM_NS_ATTEST_TEST_1XXX)' has PASSED

*** End of Non-secure test suites ***
```

시험 86개가 모두 통과했습니다. 첫 줄이 찍혔다면 BL2, SPE, NSPE의 순서로 넘어온 것입니다. 이 설정에서는 BL2와 SPE의 로그가 어느 UART에도 나오지 않았습니다. 아무것도 찍히지 않으면 어디까지 왔는지 거꾸로 좁힙니다. 이미지의 주소와 서명, SPE, NSPE의 순서입니다.

**86개 통과는 기능의 확인이지 보안의 확인이 아닙니다.** 이 이미지는 다음 절의 공개된 키로 서명됐습니다. QEMU는 시간도 흉내 내지 않으므로 서명 한 번에 얼마가 걸리는지는 보드에서 `CYCCNT`로 잽니다.

## 출하 전에 바꿀 것

TF-M은 받자마자 돌아가도록 시험용 키를 넣어 둡니다. 개인키까지 공개 저장소에 있으므로 누구나 그 키로 펌웨어에 서명할 수 있습니다. TF-M v2.3.1의 기본값 가운데 출하 전에 확인할 것들입니다.

| 기본값 | 그대로 두면 | 바꿀 것 |
|---|---|---|
| 난수의 씨앗이 공개된 상수(`CRYPTO_NV_SEED` = 1과 `TFM_DUMMY_PROVISIONING` = ON) | **첫 부팅에서 만든 개인키가 모든 장치에서 같음** | 칩의 난수 발생기를 연결하거나, 씨앗을 장치마다 다르게 넣음 |
| `MCUBOOT_KEY_S`, `MCUBOOT_KEY_NS`가 저장소의 `root-*.pem` | 공격자의 펌웨어도 BL2를 통과 | 새 키를 만들어 저장소 밖에 보관 |
| `TFM_DUMMY_PROVISIONING` = ON | 장치의 뿌리 키(HUK)와 증명용 키(IAK)가 모든 장치에서 같음 | OFF로 하고 생산할 때 장치마다 넣음 |
| `PLATFORM_DEFAULT_OTP` = ON | 한 번만 쓸 수 있는 메모리(OTP)를 일반 플래시로 흉내 냄 | 칩의 OTP를 쓰도록 이식 |
| `MCUBOOT_SECURITY_COUNTER_S` = 1, `MCUBOOT_SECURITY_COUNTER_NS` = 1 | 취약한 옛 펌웨어로 되돌릴 수 있음 | 취약점을 고칠 때마다 고친 쪽을 올림. 네트워크 코드의 버그라면 `_NS` |
| `MCUBOOT_UPGRADE_STRATEGY` = `OVERWRITE_ONLY` | 새 펌웨어가 부팅하지 못해도 옛것이 없음 | 되돌려야 하면 swap 방식 |
| `ITS_ENCRYPTION` = OFF | ITS가 평문. TrustZone 밖의 경로로 읽으면 보임 | 외부 플래시를 쓰거나 물리 공격이 걱정되면 켬. `tfm_hal_its_encryption.h`의 함수를 플랫폼이 구현해야 함 |

첫 줄은 이 글의 온도계에 가장 위험합니다. TF-M은 난수 발생기가 연결되지 않으면 저장된 씨앗에서 난수를 만들고, 시험용 씨앗은 저장소의 `provisioning.c`에 적힌 64바이트입니다. 씨앗이 같고 하는 일이 같으면 만들어지는 키도 같습니다. PC에서 난수의 원천을 그 씨앗 하나로 줄인 Mbed TLS 3.6.0에 `device_key.c`를 연결해, 폴더 두 개를 장치 두 대로 치고 실행했습니다. **두 폴더에 저장된 개인키가 똑같았습니다.** 씨앗을 임의의 값으로 바꾼 폴더에서는 다른 키가 나왔습니다. TF-M에서 직접 확인한 것은 아닙니다.

칩에 따라 이미 해결돼 있기도 합니다. ST의 B-U585I-IOT02A처럼 `config_tfm_target.h`에서 `CRYPTO_NV_SEED`를 0으로 두고 칩의 난수 발생기를 연결한 플랫폼이 있습니다. QEMU의 `an521`은 기본값 그대로입니다. 자기 플랫폼의 파일을 확인하고, **시험용 씨앗으로 만든 키는 지우고 다시 만들어 등록합니다.** 씨앗을 바꿔도 이미 저장된 키는 바뀌지 않습니다.

서명 키와 OTP는 함께 바꿉니다. 기본 설정(`MCUBOOT_HW_KEY` = ON)에서 BL2는 이미지에 든 공개키의 해시를 OTP의 값과 비교합니다. `MCUBOOT_BUILTIN_KEY`를 켜면 해시 대신 공개키 전체를 장치에 넣습니다. 서명 키만 바꾸고 OTP에 시험용 값이 들어 있으면 맞는 펌웨어도 부팅하지 않습니다. OTP가 진짜라면 다시 쓸 수 없으므로 **생산용 값은 시험 보드 한 장에서 먼저** 확인합니다.

이미 만든 장치는 부팅 로그로 일부를 가립니다. 시험용 증명 키(IAK)가 들어 있으면 TF-M은 `This device was provisioned with dummy keys.`를 찍습니다. 다만 이 확인은 IAK만 봅니다. 서명 키, HUK, 난수의 씨앗이 시험용이어도 나오지 않고, 로그를 끈 빌드에서도 나오지 않습니다. 찍히지 않았다는 것은 증거가 되지 않으므로 생산 빌드의 설정도 확인합니다. `build`는 제품용 SPE를 빌드한 폴더로, `<platform>`은 자기 플랫폼으로 바꿉니다.

```bash
grep -E 'MCUBOOT_KEY_|DUMMY_PROVISIONING|DEFAULT_OTP|SECURITY_COUNTER|UPGRADE_STRATEGY|ITS_ENCRYPTION' \
    build/CMakeCache.txt
grep -rn CRYPTO_NV_SEED $TFM/config $TFM/platform/ext/target/<platform>
```

디버그 포트도 남습니다. JTAG나 SWD로 Secure 메모리를 읽을 수 있으면 앞의 모든 것이 소용없습니다. 닫는 방법은 칩마다 다르므로 칩의 문서에서 debug authentication이나 lifecycle을 찾습니다.

## TF-M이 필요한지 정하기

TF-M을 넣으면 빌드가 둘로 나뉘고 부트로더와 키 관리가 따라옵니다. 무엇으로부터 지키려는지에 따라 정합니다.

| 상황 | 고를 것 |
|---|---|
| 키가 새도 그 장치 하나의 가벼운 손해 | PSA API와 Mbed TLS만. 나중에 TF-M으로 옮길 때 애플리케이션 코드가 그대로 |
| 원격 공격에서 키를 지켜야 하고 칩에 TrustZone이 있음 | TF-M |
| TrustZone이 없고 코어가 하나인 칩(Cortex-M4 등) | 키를 안에 두는 별도의 보안 칩 |
| TrustZone은 없지만 코어가 둘인 칩 | 지원하는 칩이면 TF-M. PSoC 64는 Cortex-M0+에서 TF-M을, Cortex-M4에서 애플리케이션을 실행 |
| 장치를 손에 넣은 공격자까지 막아야 함 | 보안 칩, 또는 물리 공격 시험을 거친 MCU. TrustZone만으로는 부족 |

칩끼리 비교할 때는 PSA Certified의 등급을 봅니다. [PSA Certified](https://www.psacertified.org/getting-certified/silicon-vendor/overview/)의 설명을 옮기면 이렇습니다.

| 등급 | 평가하는 방법 | 견디는지 보는 공격 |
|---|---|---|
| Level 1 | 질문지와 면담 | 공격 시험은 없음 |
| Level 2 | 시험소의 침투 시험 | 널리 퍼뜨릴 수 있는 원격 소프트웨어 공격 |
| Level 3 | 시험소의 침투 시험 | 하드웨어 공격도 |
| Level 4 iSE/SE | 보안 회로나 보안 칩을 시험소에서 시험 | 능력이 높은 공격자의 공격 |

장치를 손에 넣은 공격자까지 막아야 한다면 Level 3부터 후보로 봅니다. 등급은 칩에 대한 것이므로, 앞 절의 기본값을 바꾸지 않은 제품까지 지켜 주지는 않습니다.

EU의 사이버복원력법(CRA)이나 영국의 소비자 제품 보안법(PSTI)에 맞춰야 한다면 TF-M을 넣었다는 사실만으로 끝나지 않습니다. 무엇이 언제 적용되고 어떤 증거를 내는지는 [Embedded Security 8장](/blog/embedded/embedded-security/chapter08-iot-standards)에서 다룹니다.

## 자주 보는 함정

> ⚠️ SAU의 끝 주소를 그대로 OR

TF-M은 SAU(메모리의 Secure 여부를 정하는 장치)를 플랫폼 코드에서 설정하므로 직접 쓸 일은 드뭅니다. 새 보드로 이식할 때 이런 줄을 쓰기 쉽습니다.

```c
SAU->RLAR = (END - 1) | SAU_RLAR_ENABLE_Msk;                           /* wrong */
SAU->RLAR = ((END - 1) & SAU_RLAR_LADDR_Msk) | SAU_RLAR_ENABLE_Msk;    /* right */
```

끝 주소 `0x003FFFFF`는 아래 비트가 모두 1입니다. 비트 1은 NSC, 즉 Non-secure가 들어올 수 있는 입구라는 표시입니다. 첫 줄은 Non-secure로 열려던 영역을 Secure의 입구로 만들어 버립니다.

> ⚠️ 비밀을 `psa_import_key()`로 넣고 원본을 남김

밖에서 만든 키를 넣으면 원본이 NSPE의 RAM이나 펌웨어 이미지에 남습니다. 장치 안에서 `psa_generate_key()`로 만들면 이 문제가 없습니다.

> ⚠️ 서명한 값이 서버의 값인지 확인하지 않음

서버가 보낸 임의의 값이 서명에 들어가지 않으면 예전 서명을 다시 보내도 통합니다. 매번 새 값을 받아 함께 서명합니다.

## 정리

- 개인키는 SPE에서 만들고 `EXPORT` 권한을 주지 않습니다. 애플리케이션은 키 번호만 압니다.
- 정책은 API의 규칙이고, 격리는 TrustZone과 TF-M이 합니다. 둘 다 있어야 합니다.
- 애플리케이션이 넘어가면 키는 남지만 서명을 시키거나 키를 바꿔치기할 수는 있습니다. 서버는 생산할 때 등록한 공개키만 믿습니다.
- ECDSA가 필요하면 profile은 Medium부터입니다. PS가 필요 없으면 `profile_medium_arotless`도 됩니다.
- 회귀 시험을 통과한 이미지도 공개된 키로 서명된 시험용입니다. 난수의 씨앗, 서명 키, 장치 키, OTP, security counter를 바꾸고 디버그 포트를 닫은 뒤 출하합니다.

다음 편 [Matter·Thread](/blog/embedded/modern-recipes/part12-13-matter-thread)에서는 배터리로 도는 도어록이 스마트홈에 등록되고 명령을 받기까지를 따라가며, 응답이 늦는 이유와 등록이 멈춘 단계를 찾습니다.

## 참고 자료

- TF-M v2.3.1 [`config_base.cmake`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/config/config_base.cmake), [`profile_small.cmake`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/config/profile/profile_small.cmake), [`profile_medium.cmake`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/config/profile/profile_medium.cmake) — 서비스, 격리 단계, 기본값
- TF-M v2.3.1 [`mcuboot_default_config.cmake`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/bl2/ext/mcuboot/mcuboot_default_config.cmake), [Secure boot 문서](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/docs/design_docs/booting/tfm_secure_boot.rst) — 서명 키, counter, 업데이트 방식
- TF-M v2.3.1 [Platform Provisioning](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/docs/integration_guide/platform_provisioning.rst) — 시험용 값과 생산할 때 넣는 순서
- TF-M v2.3.1 [`config_base.h`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/config/config_base.h), [`provisioning.c`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/platform/ext/common/provisioning.c), [`crypto_nv_seed.c`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/platform/ext/common/template/crypto_nv_seed.c) — 난수의 씨앗
- TF-M v2.3.1 [Generic Threat Model](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/docs/security/threat_models/generic_threat_model.rst) — 막는 것과 범위 밖에 둔 것
- TF-M v2.3.1 [an521 `flash_layout.h`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/platform/ext/target/arm/mps2/an521/partition/flash_layout.h) — 플래시의 배치

## 관련 항목

- [2-09: TrustZone-M](/blog/embedded/modern-recipes/part2-09-trustzone-m) — Secure 함수를 직접 만들고 QEMU에서 부르기
- [RTOS 4-11: TrustZone과 TF-M](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) — 태스크마다 두는 Secure 스택과 격리 단계
- [Embedded Security 4장: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone) — 직접 만든 Secure 서비스를 속여 키를 빼내는 과정과 막는 법
- [Embedded Security 6장: OTA](/blog/embedded/embedded-security/chapter06-ota-update) — 서명된 업데이트와 되돌리기 방지
