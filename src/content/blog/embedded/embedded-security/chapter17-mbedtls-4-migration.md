---
title: "Mbed TLS 3.6에서 4.1로 — 암호 코드를 PSA API로 옮기기"
slug: "embedded/embedded-security/chapter17-mbedtls-4-migration"
date: 2026-12-31T20:20:00
description: "2027년 3월에 지원이 끝나는 Mbed TLS 3.6의 코드를 4.1로 옮깁니다. 해시·AES-GCM·ECDSA 검증 프로그램이 4.1.2에서 어디서 멈추는지 보고 PSA API로 바꿔 두 버전에서 실행합니다. 서명 형식과 키 용도에서 틀리기 쉬운 곳, Cortex-M33의 크기도 비교합니다."
series: "Embedded Security"
seriesOrder: 17
tags: [embedded, security, mbedtls, psa-crypto, migration]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **라이브러리보다 코드를 먼저 옮깁니다.** PSA Crypto API는 Mbed TLS 3.6에도 있습니다. 3.6에 있을 때 `mbedtls_sha256()` 같은 호출을 PSA로 바꾸고 시험을 마치면, 4.1로 올리는 일은 링크할 라이브러리 이름과 설정 파일을 바꾸는 일로 줄어듭니다.

펌웨어의 서명을 확인하고 센서 값을 암호화하는 코드가 있습니다. [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)와 [Ch 3](/blog/embedded/embedded-security/chapter03-mcu-crypto)이 쓴 것과 같은 `mbedtls_*` 함수를 씁니다. 저장소의 [`BRANCHES.md`](https://github.com/Mbed-TLS/mbedtls/blob/development/BRANCHES.md)에는 이렇게 적혀 있습니다(2026년 12월 31일에 읽음).

| 가지 | 지원 끝 |
|---|---|
| `mbedtls-3.6` (LTS, 장기 지원) | **2027년 3월** |
| `mbedtls-4.1` (LTS) | 2029년 3월 |

석 달 뒤에는 3.6에서 취약점이 나와도 고친 판이 나오지 않습니다. **무엇을 어떤 순서로 바꿔야 할까요?** 4.2와 4.3도 나왔지만 LTS가 아니므로, 오래 유지할 제품이라면 4.1을 고릅니다. 이 글은 3.6.8과 4.1.2를 씁니다.

## 옮길 프로그램

`old.c`는 두 가지 일을 합니다. OpenSSL이 만든 ECDSA P-256 서명으로 이미지를 확인하고, 보고서를 AES-128-GCM으로 암호화합니다. 파일은 [글 끝](#전체-코드)에 있습니다.

```bash
git clone --depth 1 --recurse-submodules -b mbedtls-3.6.8 https://github.com/Mbed-TLS/mbedtls.git m36
git clone --depth 1 --recurse-submodules -b mbedtls-4.1.2 https://github.com/Mbed-TLS/mbedtls.git m41
python3 -m venv venv && . venv/bin/activate
pip install -r m41/scripts/basic.requirements.txt
for v in m36 m41; do
    cmake -S $v -B build-$v -DENABLE_PROGRAMS=OFF -DENABLE_TESTING=OFF -DCMAKE_BUILD_TYPE=MinSizeRel
    cmake --build build-$v && cmake --install build-$v --prefix "$PWD/$v-install"
done
bash make-vectors.sh
```

`pip install`을 빼면 4.1.2의 빌드가 `No module named 'jsonschema'`로 멈춥니다. 소스 일부를 빌드할 때 Python으로 만들기 때문입니다.

```bash
cc -Os -Wall -Im36-install/include old.c m36-install/lib/libmbedcrypto.a -o old36 && ./old36
```

```text
good image: 0
changed image: -19968
encrypt: 0, cipher a74b.., tag 3d87..
```

-19968은 `MBEDTLS_ERR_ECP_VERIFY_FAILED`(-0x4E00)입니다. 같은 파일을 4.1.2로 빌드합니다.

```text
$ cc -Os -Wall -Im41-install/include old.c m41-install/lib/libtfpsacrypto.a -o old41
old.c:3:10: fatal error: 'mbedtls/sha256.h' file not found
```

`sha256.h`만의 일이 아닙니다. `aes.h`, `gcm.h`, `ecdsa.h`, `rsa.h`, `bignum.h`, `ctr_drbg.h`까지 알고리즘별 헤더가 공개 API에서 모두 빠졌습니다. 전체 목록은 [이전 안내](https://github.com/Mbed-TLS/TF-PSA-Crypto/blob/tf-psa-crypto-1.1.2/docs/1.0-migration-guide.md#no-direct-access-to-specific-algorithms)에 있습니다.

### 빌드만 되게 하는 길은 있지만

헤더는 `mbedtls/private/`로 옮겨져 남아 있습니다. 경로를 고치고 맨 위에 `MBEDTLS_DECLARE_PRIVATE_IDENTIFIERS`를 정의하니 `old.c`가 4.1.2에서도 빌드되고 돌았습니다.

이 길은 권하지 않습니다. 이전 안내는 이 선언들이 **예고 없이 없어지거나 뜻이 바뀔 수 있다**고 적습니다. 보안 수정을 받으려고 올리는데, 다음 수정판에서 깨질 수 있는 코드가 됩니다. 게다가 이렇게 해도 결과가 똑같지는 않았습니다. 바뀐 이미지에 돌려주는 값이 -19968에서 -149로 달라졌습니다. 오류 번호를 비교하는 코드가 있으면 조용히 어긋납니다.

## 무엇이 어디로 갔나

4.0부터 저장소가 둘로 나뉘었습니다. 암호는 TF-PSA-Crypto가, TLS와 인증서(X.509)는 Mbed TLS가 맡습니다. Mbed TLS를 받으면 TF-PSA-Crypto가 submodule로 따라옵니다.

| 하던 일 | 3.6 | 4.1 |
|---|---|---|
| 암호 라이브러리 | `libmbedcrypto.a` | `libtfpsacrypto.a` |
| 암호 설정 | `mbedtls_config.h`의 `MBEDTLS_GCM_C` 등 | `psa/crypto_config.h`의 `PSA_WANT_ALG_GCM` 등 |
| 빌드 | Make 또는 CMake | CMake만 |
| 난수 | entropy와 DRBG를 직접 만들어 넘김 | 라이브러리가 관리. `psa_crypto_init()`만 부름 |
| 칩의 엔진 연결 | `MBEDTLS_AES_ALT` 등 | PSA 드라이버만. `_ALT`는 없어짐 |
| DES, 224 bit 이하 타원 곡선 | 있음 | 없어짐 |

다섯째 줄이 MCU에서는 가장 큰 일입니다. Ch 3에서 본 `AES_ALT`로 엔진을 연결했다면 내 코드만 고쳐서는 안 됩니다. 칩 제조사의 SDK가 PSA 드라이버를 주는지부터 확인합니다. 없으면 엔진 없이 소프트웨어로 돌거나, SDK가 준비될 때까지 기다려야 합니다.

## PSA로 옮긴 코드

가장 큰 차이는 **키를 등록하고 번호로 부른다**는 점입니다. 예전에는 키가 든 context를 함수마다 넘겼습니다. PSA에서는 키를 넣으면서 종류, 알고리즘, 용도를 적고, 돌려받은 번호(`psa_key_id_t`)만 씁니다.

```c title="new.c (일부)"
psa_set_key_type(&a, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
psa_set_key_algorithm(&a, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
psa_set_key_usage_flags(&a, PSA_KEY_USAGE_VERIFY_MESSAGE);
s = psa_import_key(&a, pub, sizeof pub, &verify_key);
```

함수는 이렇게 짝을 이룹니다.

| 예전 | PSA |
|---|---|
| `mbedtls_sha256()` | `psa_hash_compute()` |
| `mbedtls_gcm_setkey()` + `mbedtls_gcm_crypt_and_tag()` | `psa_import_key()` + `psa_aead_encrypt()` |
| `mbedtls_gcm_auth_decrypt()` | `psa_aead_decrypt()` |
| 해시한 뒤 `mbedtls_ecdsa_read_signature()` | `psa_verify_message()`, 해시가 이미 있으면 `psa_verify_hash()` |
| `..._init()`, `..._free()` | `psa_import_key()`, `psa_destroy_key()` |

같은 `new.c`를 두 버전으로 빌드했습니다. 출력이 서로 같았습니다.

```bash
cc -Os -Wall -Im36-install/include new.c m36-install/lib/libmbedcrypto.a  -o new36 && ./new36
cc -Os -Wall -Im41-install/include new.c m41-install/lib/libtfpsacrypto.a -o new41 && ./new41
```

```text
load keys: 0
good image: 0
changed image: -149
encrypt: 0, cipher a74b.., tag 3d87..
DER signature as it is: -149
decrypt with the encrypt key: -133
encrypt after destroy: -136
```

암호문과 tag가 `old.c`와 같습니다. 상대편은 아무것도 바꾸지 않아도 됩니다. 아래 세 줄은 일부러 넣은 실수입니다.

### 서명 형식이 다르다

다섯째 줄은 **정상 이미지에 정상 서명**인데 거절됐습니다. OpenSSL과 예전 함수는 DER 형식을 씁니다. 두 수 r과 s에 길이를 붙여 포장한 것이고, 여기서는 70 byte입니다. PSA는 r과 s를 32 byte씩 이어 붙인 64 byte만 받습니다.

위험한 것은 -149(`PSA_ERROR_INVALID_SIGNATURE`)가 **진짜 위조와 같은 값**이라는 점입니다. 옮긴 뒤 모든 업데이트가 거절된다면 키를 의심하기 전에 서명의 길이부터 봅니다. `new.c`는 `mbedtls_ecdsa_der_to_raw()`로 바꿔서 넘깁니다. 이 함수는 3.6.8과 4.1.2에 모두 있습니다. 서명 도구를 고칠 수 있다면 만들 때부터 64 byte로 저장하는 편이 장치의 코드가 줄어듭니다.

AES-GCM에도 비슷한 차이가 있습니다. 예전에는 tag를 다른 버퍼에 받았지만 PSA는 암호문 바로 뒤에 붙입니다. 출력 버퍼가 16 byte 더 커야 하고, 전송 형식에서 tag의 자리가 다르면 옮겨 담아야 합니다.

### 적어 두지 않은 용도는 거절한다

여섯째 줄은 암호화 용도(`PSA_KEY_USAGE_ENCRYPT`)만 준 키로 복호화한 것입니다. -133은 `PSA_ERROR_NOT_PERMITTED`입니다. 귀찮다고 용도를 모두 켜지 않습니다. 보고서를 보내기만 하는 장치라면 암호화만, 이미지를 확인만 한다면 `VERIFY`만 줍니다. 특히 `PSA_KEY_USAGE_EXPORT`를 켜면 키를 다시 읽어 낼 수 있습니다.

### 번호는 내가 지울 때까지 남는다

마지막 줄은 지운 키를 쓴 경우입니다. -136은 `PSA_ERROR_INVALID_HANDLE`입니다. 더 흔한 실수는 반대쪽입니다. 예전 코드의 모양을 그대로 따라 **함수를 부를 때마다 `psa_import_key()`를 하고 지우지 않으면** 키가 쌓여 언젠가 등록이 실패합니다. 오래 쓰는 키는 부팅할 때 한 번만 넣고, 잠깐 쓰는 키는 모든 return 경로에서 `psa_destroy_key()`를 부릅니다.

`psa_crypto_init()`을 빼 보면 `load keys: -137`(`PSA_ERROR_BAD_STATE`)로 끝났습니다. 공개키로 확인만 하는 프로그램도 먼저 불러야 합니다.

## Cortex-M33에서의 크기

필요한 기능만 켜고 Arm GNU 툴체인 14.2.Rel1로 링크했습니다. 옵션은 `-Os -mcpu=cortex-m33`이고 쓰지 않는 함수는 `--gc-sections`로 뺐습니다. 실수를 보여 주는 세 줄은 뺐습니다. **보드에서 실행하지는 않았고** 크기만 봤습니다.

| 코드 | 라이브러리 | text | bss |
|---|---|---:|---:|
| `old.c` | 3.6.8 | 24,132 byte | 9,116 byte |
| `new.c` | 3.6.8 | 30,400 byte | 10,420 byte |
| `new.c` | 4.1.2 | 30,072 byte | 10,420 byte |

늘어난 6 KB는 대부분 라이브러리가 아니라 PSA API로 바꾼 값입니다. 키를 등록하고 용도를 검사하는 코드가 들어갑니다. 3.6에서 먼저 옮기면 이 증가도 미리 봅니다. bss의 8 KB는 실행할 때 만드는 AES 표이고 `MBEDTLS_AES_ROM_TABLES`로 플래시에 옮길 수 있습니다.

이 표는 난수를 쓰지 않는 구성입니다. 외부 난수 자리에 늘 실패하는 빈 함수를 넣었습니다. 키를 만들거나 서명하는 제품은 진짜 난수가 필요합니다. 4.1에서는 OS가 없는 MCU라면 `MBEDTLS_PSA_BUILTIN_GET_ENTROPY`를 끄고, `MBEDTLS_PSA_DRIVER_GET_ENTROPY`를 켠 뒤 칩의 난수 발생기를 읽는 `mbedtls_platform_get_entropy()`를 만듭니다. 난수 발생기를 읽지 못했는데 0을 돌려주는 빈 함수를 남겨 두지 않습니다.

## 옮기는 순서

1. **쓰는 곳을 셉니다.** `grep -rnE 'mbedtls/(aes|gcm|ccm|sha|md5|ecdsa|ecdh|ecp|rsa|bignum|cipher|hkdf|ctr_drbg|entropy)' src`로 바뀔 파일이 나옵니다. 나오지 않으면 TLS만 쓰는 것이므로 훨씬 쉽습니다.
2. **SDK를 확인합니다.** 칩 제조사나 RTOS가 준 Mbed TLS라면 그쪽이 4.x로 언제 가는지가 일정을 정합니다. ESP-IDF는 6.0부터 4.x입니다.
3. **3.6에 남아서 PSA로 바꿉니다.** 한 기능씩 바꾸고, 옛 함수와 새 함수에 같은 입력을 넣어 결과를 비교합니다. 이 글처럼 고정된 입력을 시험으로 남깁니다.
4. **오류 번호를 비교하는 곳을 고칩니다.** `== MBEDTLS_ERR_...`를 찾습니다. 성공인지(`== PSA_SUCCESS`)만 보고, 그 밖은 모두 거절하는 모양이 안전합니다.
5. **4.1로 올립니다.** CMake의 대상 이름, 설정 파일, 난수, 엔진 드라이버를 바꿉니다.
6. **실제 상대와 연결해 봅니다.** TLS 1.2에서 RSA 키 교환과 DHE가 빠졌으므로 오래된 서버와는 연결되지 않을 수 있습니다.

2027년 3월까지 5번을 끝내기 어렵다면 3번이라도 먼저 합니다. 부트로더는 따로 판단합니다. 현장에서 바꿀 수 없는 부트로더에 든 3.6은 이미 바뀌지 않으므로, 급한 것은 네트워크에서 온 데이터를 받는 앱입니다. 새로 만드는 제품은 처음부터 4.1로 시작합니다.

## 정리

- 3.6의 지원은 2027년 3월에, 4.1은 2029년 3월에 끝납니다.
- 알고리즘별 `mbedtls_*` 함수는 공개 API에서 빠졌습니다. PSA로 옮긴 코드는 3.6과 4.1에서 똑같이 돌았습니다.
- ECDSA 서명은 DER에서 64 byte로 바꿔 넘깁니다. 틀려도 위조와 같은 오류가 나옵니다.
- 키에는 필요한 용도만 주고, 다 쓰면 지웁니다.
- `_ALT`로 연결한 엔진은 PSA 드라이버가 있어야 다시 연결됩니다.

## 전체 코드

키와 nonce는 연습용으로 고정한 값입니다. 제품에서 같은 키에 nonce를 되풀이하면 안 됩니다. `make-vectors.sh`는 실행할 때마다 새 키로 서명합니다.

<details>
<summary>make-vectors.sh</summary>

```bash title="make-vectors.sh"
#!/bin/bash
# make-vectors.sh: a test key, one signed image, and both as a C header
set -e
printf 'firmware 1.4.0' > image.bin
openssl ecparam -name prime256v1 -genkey -noout -out key.pem
openssl dgst -sha256 -sign key.pem -out sig.bin image.bin
openssl ec -in key.pem -pubout -outform DER 2>/dev/null | tail -c 65 > pub.bin
{
    echo '#include <stdint.h>'
    for name in image pub sig; do
        echo "static const uint8_t ${name}[] = {"; xxd -i < "$name.bin"; echo '};'
    done
} > vectors.h
```

</details>

<details>
<summary>old.c (3.6 전용)</summary>

```c title="old.c"
/* old.c: check the ECDSA signature of an image, encrypt a report. Mbed TLS 3.6 only. */
#include <stdio.h>
#include "mbedtls/sha256.h"
#include "mbedtls/gcm.h"
#include "mbedtls/ecdsa.h"
#include "vectors.h"

static const uint8_t key[16] = {1, 2, 3}, nonce[12] = {9};     /* demo values */

static int check(const uint8_t *data, size_t length)
{
    uint8_t hash[32];
    mbedtls_ecdsa_context ctx;
    mbedtls_ecdsa_init(&ctx);
    int rc = mbedtls_sha256(data, length, hash, 0);
    if (rc == 0) rc = mbedtls_ecp_group_load(&ctx.MBEDTLS_PRIVATE(grp), MBEDTLS_ECP_DP_SECP256R1);
    if (rc == 0) rc = mbedtls_ecp_point_read_binary(&ctx.MBEDTLS_PRIVATE(grp),
                                                    &ctx.MBEDTLS_PRIVATE(Q), pub, sizeof pub);
    if (rc == 0) rc = mbedtls_ecdsa_read_signature(&ctx, hash, sizeof hash, sig, sizeof sig);
    mbedtls_ecdsa_free(&ctx);
    return rc;
}

static int encrypt(const uint8_t *in, size_t length, uint8_t *out, uint8_t tag[16])
{
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    int rc = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
    if (rc == 0) rc = mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, length, nonce, 12,
                                                NULL, 0, in, out, 16, tag);
    mbedtls_gcm_free(&ctx);
    return rc;
}

int main(void)
{
    uint8_t bad[sizeof image], out[8], tag[16];
    for (size_t i = 0; i < sizeof image; i++) bad[i] = image[i];
    bad[0] ^= 1;
    printf("good image: %d\n", check(image, sizeof image));
    printf("changed image: %d\n", check(bad, sizeof bad));
    int rc = encrypt((const uint8_t *)"temp=215", 8, out, tag);
    printf("encrypt: %d, cipher %02x%02x.., tag %02x%02x..\n", rc, out[0], out[1], tag[0], tag[1]);
    return 0;
}
```

</details>

<details>
<summary>new.c (3.6과 4.1 모두)</summary>

```c title="new.c"
/* new.c: the same work on the PSA API. Builds with Mbed TLS 3.6 and 4.1. */
#include <stdio.h>
#include "psa/crypto.h"
#include "mbedtls/psa_util.h"          /* mbedtls_ecdsa_der_to_raw() */
#include "vectors.h"

static const uint8_t key[16] = {1, 2, 3}, nonce[12] = {9};     /* demo values */
static psa_key_id_t verify_key, report_key;

static psa_status_t load_keys(void)
{
    psa_key_attributes_t a = PSA_KEY_ATTRIBUTES_INIT;
    psa_status_t s = psa_crypto_init();
    if (s != PSA_SUCCESS) return s;

    psa_set_key_type(&a, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_algorithm(&a, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
    psa_set_key_usage_flags(&a, PSA_KEY_USAGE_VERIFY_MESSAGE);
    s = psa_import_key(&a, pub, sizeof pub, &verify_key);
    if (s != PSA_SUCCESS) return s;

    a = psa_key_attributes_init();
    psa_set_key_type(&a, PSA_KEY_TYPE_AES);
    psa_set_key_algorithm(&a, PSA_ALG_GCM);
    psa_set_key_usage_flags(&a, PSA_KEY_USAGE_ENCRYPT);
    return psa_import_key(&a, key, sizeof key, &report_key);
}

static psa_status_t check(const uint8_t *data, size_t length)
{
    uint8_t raw[64];                   /* r || s, 32 bytes each */
    size_t made;
    if (mbedtls_ecdsa_der_to_raw(256, sig, sizeof sig, raw, sizeof raw, &made) != 0)
        return PSA_ERROR_INVALID_SIGNATURE;
    return psa_verify_message(verify_key, PSA_ALG_ECDSA(PSA_ALG_SHA_256),
                              data, length, raw, made);
}

/* out holds length + 16 bytes: the tag follows the ciphertext */
static psa_status_t encrypt(const uint8_t *in, size_t length, uint8_t *out)
{
    size_t made;
    return psa_aead_encrypt(report_key, PSA_ALG_GCM, nonce, sizeof nonce, NULL, 0,
                            in, length, out, length + 16, &made);
}

int main(void)
{
    uint8_t bad[sizeof image], out[8 + 16], back[8];
    size_t made;
    for (size_t i = 0; i < sizeof image; i++) bad[i] = image[i];
    bad[0] ^= 1;
    psa_status_t s = load_keys();
    printf("load keys: %d\n", (int)s);
    if (s != PSA_SUCCESS) return 1;
    printf("good image: %d\n", (int)check(image, sizeof image));
    printf("changed image: %d\n", (int)check(bad, sizeof bad));
    s = encrypt((const uint8_t *)"temp=215", 8, out);
    printf("encrypt: %d, cipher %02x%02x.., tag %02x%02x..\n", (int)s, out[0], out[1], out[8], out[9]);

    /* three easy mistakes */
    printf("DER signature as it is: %d\n", (int)psa_verify_message(verify_key,
           PSA_ALG_ECDSA(PSA_ALG_SHA_256), image, sizeof image, sig, sizeof sig));
    printf("decrypt with the encrypt key: %d\n", (int)psa_aead_decrypt(report_key, PSA_ALG_GCM,
           nonce, sizeof nonce, NULL, 0, out, sizeof out, back, sizeof back, &made));
    psa_destroy_key(report_key);
    printf("encrypt after destroy: %d\n", (int)encrypt((const uint8_t *)"temp=215", 8, out));
    return 0;
}
```

</details>

크기를 잴 때 켠 설정은 `PSA_WANT_ALG_SHA_256`, `PSA_WANT_ALG_GCM`, `PSA_WANT_ALG_ECDSA`, `PSA_WANT_ECC_SECP_R1_256`, `PSA_WANT_KEY_TYPE_AES`, `PSA_WANT_KEY_TYPE_ECC_PUBLIC_KEY`와 `MBEDTLS_PSA_CRYPTO_C`, `MBEDTLS_PSA_CRYPTO_EXTERNAL_RNG`, `MBEDTLS_ASN1_PARSE_C`, `MBEDTLS_ASN1_WRITE_C`입니다. `old.c`에는 같은 일을 하는 `MBEDTLS_*_C` 설정을 켰습니다.

## 관련 항목

- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — Mbed TLS 3.6.8로 부팅 이미지의 서명을 확인하는 부트 ROM
- [Ch 3: MCU 크립토](/blog/embedded/embedded-security/chapter03-mcu-crypto) — `_ALT`로 연결한 엔진이 실제로 하는 일
- [12-12: TF-M과 TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) — 같은 PSA API로 키를 보안 영역에 두는 방법
- [Mbed TLS 4.0 이전 안내](https://github.com/Mbed-TLS/mbedtls/blob/mbedtls-4.1.2/docs/4.0-migration-guide.md), [PSA 이전 안내](https://github.com/Mbed-TLS/TF-PSA-Crypto/blob/tf-psa-crypto-1.1.2/docs/psa-transition.md) — TLS와 X.509의 함수 변화, 알고리즘별 바꾸는 법
