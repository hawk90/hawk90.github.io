---
title: "MCU 크립토 — AES·SHA API와 하드웨어 가속 검증"
slug: "embedded/embedded-security/chapter03-mcu-crypto"
date: 2026-05-21T09:03:00
description: "AES 엔진을 켰는데 AES-GCM이 그대로인 이유를 Mbed TLS의 호출 횟수를 세어 찾습니다. 내 호출이 엔진으로 가는지 보드에서 가려내는 순서와, 엔진이 있어도 남는 실수인 반환값·nonce·마지막 조각까지 다룹니다."
tags: [Crypto, AES, ECC, MCU]
series: "Embedded Security"
seriesOrder: 3
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **AES-GCM에는 AES가 아닌 계산이 하나 더 있고, 엔진을 켜도 라이브러리가 그 계산까지 엔진에 맡긴다는 보장은 없습니다.** 이 글은 1,024바이트 패킷 하나를 암호화하면서 엔진과 CPU가 각각 몇 번 일하는지 세어 봅니다. 그다음 내 보드에서 같은 것을 가려내는 순서를 정하고, 엔진이 대신해 주지 않는 반환값, nonce, 마지막 조각의 처리를 실제로 틀려 가며 확인합니다.

## 엔진을 켰는데 그대로입니다

센서 값을 암호화해 보내는 제품을 만듭니다. 칩에 AES 엔진이 있어서 라이브러리 설정에서 켰습니다. 그런데 패킷 하나를 처리하는 시간이 거의 줄지 않습니다. 이런 일은 실제로 있습니다. 암호 라이브러리 wolfSSL이 [공개한 측정표](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/IDE/STM32Cube/STM32_Benchmarks.md#stm32wb55)에서 STM32WB55(Cortex-M4, 64 MHz)의 값을 옮겼습니다. 1,024바이트씩 처리한 속도이고, 1 MB는 1,024 KB입니다.

| AES-128 | 엔진 끔 | AES 엔진 켬 | 몇 배 |
|---|---:|---:|---:|
| CBC 암호화 | 585.9 KB/s | 3.882 MB/s | 약 7배 |
| GCM 암호화 | 27.5 KB/s | 27.8 KB/s | 1.01배 |

같은 칩, 같은 엔진, 같은 AES인데 CBC만 빨라졌습니다. 엔진이 고장 난 것이 아닙니다. 이 칩의 엔진은 GCM도 할 줄 압니다. ST의 [HAL 헤더](https://github.com/STMicroelectronics/stm32wbxx-hal-driver/blob/6d4bac1990af2325c2158cb87d3a639d3b7c4c07/Inc/stm32wbxx_hal_cryp.h#L286)에 GCM 모드(`CRYP_AES_GCM_GMAC`)가 있습니다. 그런데 wolfSSL 5.8.2는 STM32WB를 [AES만 맡기는 칩으로 분류해](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/wolfssl/wolfcrypt/port/st/stm32.h#L141-L153) 이 모드를 쓰지 않습니다.

이 표는 wolfSSL의 속도이고, 아래에서 횟수를 세는 라이브러리는 Mbed TLS입니다. 속도를 서로 옮겨 쓸 수는 없지만, AES만 엔진에 연결하면 GCM의 나머지 계산이 CPU에 남는다는 점은 같습니다. 이 글은 두 가지 질문에 답합니다.

- **내 AES-GCM 호출은 정말 엔진으로 갈까요? 간다면 왜 빨라지지 않을까요?**
- 엔진이 제대로 돌아도 여전히 내가 책임져야 하는 것은 무엇일까요?

실험에는 [Mbed TLS 3.6.4](https://github.com/Mbed-TLS/mbedtls/tree/c765c831e5c2a0971410692f92f7a81d6ec65ec2)를 썼습니다. 앞 장의 [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)가 서명 검증에 쓴 것과 같은 계열입니다. 3.6 계열은 [2027년 3월에 지원이 끝나므로](https://github.com/Mbed-TLS/mbedtls/blob/development/BRANCHES.md), 제품에서는 그 전에 4.1로 옮길 계획을 세웁니다.

## GCM은 두 가지 계산입니다

AES는 16바이트 블록 하나를 다른 16바이트로 바꾸는 부품입니다. 긴 메시지에 쓰려면 블록을 엮는 방법이 필요하고, 이것을 모드라고 부릅니다. CBC(Cipher Block Chaining)와 CTR(Counter)은 내용을 숨기기만 합니다. 누군가 암호문을 바꿔도 받는 쪽은 모릅니다.

GCM(Galois/Counter Mode)은 숨기는 일에 위변조 검사를 더한 모드입니다. 암호문과 함께 16바이트짜리 **tag**를 만들고, 받는 쪽은 tag를 다시 계산해 비교합니다. 이런 방식을 AEAD(Authenticated Encryption with Associated Data)라고 합니다. 암호화하지 않지만 바뀌면 안 되는 머리글은 AAD(Additional Authenticated Data)로 넣습니다.

숨기는 일과 검사하는 일은 계산이 서로 다릅니다.

![AES 엔진만 연결했을 때 AES-GCM의 두 계산. 위쪽은 nonce와 블록 번호를 AES로 바꾸고 평문과 XOR해 암호문을 만드는 길로 엔진이 맡는다. 아래쪽은 AAD와 암호문을 GHASH로 곱해 tag를 만드는 길로 CPU가 맡는다. 1,024바이트 패킷에서 AES와 GHASH는 각각 66번이다](/images/blog/embedded-security/diagrams/ch03-gcm-split.svg)

위쪽의 AES는 블록마다 키스트림을 만들고, 평문과 XOR하면 암호문이 됩니다. 아래쪽의 **GHASH**는 그 암호문을 블록마다 128비트 곱셈으로 접어 tag를 만듭니다. 이 곱셈은 AES가 아닙니다. 그래서 엔진에 GCM 모드가 있고, 라이브러리도 그 모드를 써야 엔진으로 갑니다. 둘 중 하나라도 빠지면 CPU가 계산합니다.

## 엔진과 CPU가 일한 횟수를 셉니다

말로는 그럴듯하니 세어 봅니다. Mbed TLS에서 칩의 엔진을 연결하는 오래된 방법은 `MBEDTLS_AES_ALT`입니다. 켜면 라이브러리의 AES 모듈이 빠지고, 칩 제조사가 만든 `aes_alt.c`가 그 자리에 들어갑니다([`mbedtls_config.h` 356~397행](https://github.com/Mbed-TLS/mbedtls/blob/c765c831e5c2a0971410692f92f7a81d6ec65ec2/include/mbedtls/mbedtls_config.h#L356-L397)).

여기서는 PC에서 셀 수 있도록 `aes_alt.c`에 가짜 엔진을 넣었습니다. 결과는 진짜 AES와 같고, 처리한 블록 수를 셉니다. 나머지는 고치지 않은 Mbed TLS입니다. 라이브러리 쪽 함수가 몇 번 실행됐는지는 컴파일러의 실행 횟수 기록 기능(`--coverage`)으로 셉니다. 보내는 함수는 이렇습니다.

```c title="packet.c (일부)"
int encrypt_packet(const unsigned char key[16],
                   const unsigned char nonce[12],
                   const unsigned char *aad, size_t aad_len,
                   const unsigned char *plain, size_t length,
                   unsigned char *cipher, unsigned char tag[16])
{
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    int rc = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
    if (rc == 0)
        rc = mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, length,
                                       nonce, 12, aad, aad_len, plain, cipher, 16, tag);
    mbedtls_gcm_free(&ctx);
    return rc;
}
```

AAD 16바이트와 평문 1,024바이트를 넣습니다. `soft`는 라이브러리만, `engine`은 가짜 엔진을 연결한 것입니다. 파일은 모두 [글 끝](#전체-코드)에 있습니다.

```bash
./build.sh
./count.sh soft
./count.sh engine
```

```text
rc=0 tag=a194e0ecbb55f8599ac51a5c4a1a9d7e
software mbedtls_internal_aes_encrypt: 66 calls
software gcm_mult: 66 calls
rc=0 tag=a194e0ecbb55f8599ac51a5c4a1a9d7e
engine blocks=66
software mbedtls_internal_aes_encrypt: not in this program
software gcm_mult: 66 calls
```

tag가 같으니 두 프로그램은 같은 일을 했습니다. 엔진을 연결하자 소프트웨어 AES는 프로그램에서 사라졌고 66블록이 모두 엔진으로 갔습니다. 그런데 GHASH 곱셈인 `gcm_mult`는 여전히 CPU에서 66번 돕니다. 첫 질문의 앞부분은 이것으로 답이 났습니다. **호출은 엔진으로 갑니다. 다만 AES 부분만 갑니다.**

66이라는 수는 두 쪽이 우연히 같습니다.

| | 데이터 | 나머지 |
|---|---|---|
| AES | 64블록 | GHASH에 쓸 비밀값 1번, tag를 가릴 값 1번 |
| GHASH | 64블록 | AAD 1번, 길이 1번 |

`gcm_mult`가 CPU에 남는 이유는 [`gcm.c`](https://github.com/Mbed-TLS/mbedtls/blob/c765c831e5c2a0971410692f92f7a81d6ec65ec2/library/gcm.c#L347-L375)에 있습니다. 이 함수에는 PC용 x86의 AES-NI와 Armv8-A의 암호 확장(AESCE)을 쓰는 갈래만 있고, 나머지는 표를 찾아 곱하는 C 코드로 갑니다. 둘 다 Cortex-M에는 없는 기능입니다.

### 빨라질 수 있는 한계를 먼저 계산합니다

엔진이 일부만 맡을 때 전체가 얼마나 빨라질지는 엔진을 켜기 전에 계산할 수 있습니다. 첫 표에서 엔진을 끈 CBC는 1 KB에 1.7 ms가 걸립니다. CBC도 블록마다 AES를 한 번 하고 나머지는 XOR뿐이므로 이것을 AES의 몫으로 봅니다. GCM은 1 KB에 36.3 ms입니다. AES의 몫은 4.7%뿐입니다. 그러면 엔진이 아무리 빨라도 GCM은 1 ÷ (1 − 0.047), 약 1.05배까지만 빨라집니다. 측정된 1.01배는 이 한계 안에 있습니다.

GHASH를 더 빠르게 만든 경우도 있습니다. 같은 문서의 [STM32WBA52](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/IDE/STM32Cube/STM32_Benchmarks.md#stm32wba52)(Cortex-M33, 96 MHz)는 AES 엔진을 켜고 GHASH를 4비트 표로 계산한 결과입니다.

| STM32WBA52 | 속도 |
|---|---:|
| AES-128-CBC 암호화(엔진) | 4.395 MB/s |
| GHASH만(CPU, 4비트 표. 문서의 `GMAC Table 4-bit`) | 1.266 MB/s |
| AES-128-GCM 암호화 | 557.7 KB/s |

이 빌드의 GHASH를 쓰는 한 GCM은 1.266 MB/s를 넘지 못합니다. 칩의 한계가 아니라 이 구현과 컴파일 옵션(`-Os`)의 한계입니다. 같은 문서의 STM32H7S3에서는 똑같이 4비트 표를 쓰고도 어셈블리 구현이냐에 따라 1.690 MB/s와 8.525 MB/s로 갈렸습니다. 실제 GCM의 값은 그 절반도 안 됩니다. 두 계산의 시간만 더하면 약 0.98 MB/s가 나와야 하므로(계산값), 나머지는 다른 데서 쓰입니다. 블록마다 엔진을 준비하고 기다리는 시간을 의심할 수 있지만, 이 표만으로는 가려낼 수 없습니다.

## 칩마다 엔진이 맡는 곳이 다릅니다

그렇다면 `MBEDTLS_GCM_ALT`까지 켜면 GHASH도 엔진으로 갈까요? 이름은 그렇게 보이지만 제조사가 그 안에 무엇을 썼는지 봐야 압니다. 공개된 코드 네 가지를 열어 봤습니다. 표의 TF-M(Trusted Firmware-M)은 Cortex-M의 보안 영역에서 도는 공개 펌웨어이고, 제조사별 가속기 코드가 함께 들어 있습니다.

| 칩과 코드 | 켜는 설정 | AES | GHASH |
|---|---|---|---|
| STM32L552, TF-M 2.1.0 | [SHA만](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/nucleo_l552ze_q/accelerator/mbedtls_accelerator_config.h) | CPU | CPU |
| STM32L562, TF-M 2.1.0 | [`AES_ALT`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/stm32l562e_dk/accelerator/crypto_accelerator_config.h#L54-L56). `GCM_ALT`는 없음 | 엔진 | CPU |
| STM32U585, TF-M 2.1.0 | [`AES_ALT`와 `GCM_ALT`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/b_u585i_iot02a/accelerator/crypto_accelerator_config.h#L57-L63) | 엔진, 한 블록씩 | **CPU** |
| ESP32-S2·P4, ESP-IDF 5.4.2 | [`MBEDTLS_HARDWARE_GCM`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/Kconfig#L455-L465) | 엔진 | 한 번에 처리하는 함수면 엔진, 나눠 넣으면 CPU |

셋째 줄과 넷째 줄은 이름이나 설명만 봐서는 틀리기 쉽습니다. 셋째 줄에서는 `GCM_ALT`가 켜져 있는데도 ST의 [`gcm_alt.c`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/common/hal/accelerator/gcm_alt.c#L225)는 엔진을 AES만 하는 모드(`CRYP_AES_ECB`)로 설정하고, 블록마다 소프트웨어 [`gcm_mult`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/common/hal/accelerator/gcm_alt.c#L466-L484)를 부릅니다.

넷째 줄은 반대입니다. ESP-IDF의 설정 설명에는 "GHASH calculation is still done in software"라고 적혀 있습니다. 그런데 코드를 열면 [`esp_aes_gcm_crypt_and_tag()`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/port/aes/esp_aes_gcm.c#L652-L750)는 데이터를 DMA(Direct Memory Access)로 엔진에 통째로 넘기고 tag도 엔진에서 읽습니다. 설명대로 CPU가 GHASH를 계산하는 것은 다음 경우입니다.

- 데이터가 0바이트이거나 AAD가 4,080바이트보다 길 때
- AAD, 입력, 출력 버퍼 가운데 하나라도 DMA가 닿지 않는 메모리에 있을 때
- `starts`, `update`, `finish`로 나눠 넣을 때

그래서 같은 설정으로도 버퍼를 어디에 두고 어느 함수를 부르느냐에 따라 속도가 달라집니다. 설정의 이름과 설명을 믿지 말고 코드를 엽니다. 다른 버전에서는 바뀔 수 있으니 쓰는 버전의 파일을 엽니다.

GCM 전체를 엔진이 맡으면 결과가 다릅니다. wolfSSL은 아래 칩에서 엔진의 GCM 모드를 씁니다. 같은 문서에서 AES-128-GCM 암호화 속도를 옮겼습니다.

| 칩 | 엔진 끔 | GCM까지 엔진 | 몇 배 |
|---|---:|---:|---:|
| [STM32U585](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/IDE/STM32Cube/STM32_Benchmarks.md#stm32u585)(Cortex-M33, 160 MHz) | 48.3 KB/s | 5.640 MB/s | 약 120배 |
| [STM32H753](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/IDE/STM32Cube/STM32_Benchmarks.md#stm32h753zi)(Cortex-M7, 480 MHz) | 66.7 KB/s | 8.789 MB/s | 약 135배 |

STM32U585는 위의 표에서 TF-M이 GHASH를 CPU에 남긴 바로 그 칩입니다. **같은 엔진이라도 라이브러리가 어떻게 쓰느냐에 따라 결과가 갈립니다.**

다만 "엔진 없음"의 속도도 하나로 정해져 있지 않습니다. STM32H753에서 엔진 없이 캐시와 어셈블리 구현을 켠 결과는 8.374 MB/s입니다. 버전과 최적화 옵션이 달라 그대로 비교할 수는 없지만, 소프트웨어 설정을 먼저 손볼 이유로는 충분합니다.

반대로 엔진이 소프트웨어보다 빠르지 않은 칩도 있습니다. ESP-IDF는 ESP32의 CPU가 240 MHz로 돌 때 하드웨어 AES가 소프트웨어 AES보다 빠르지 않다고 [설정 설명에 적었습니다](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/Kconfig#L388-L396).

새 방식인 PSA(Platform Security Architecture) Crypto API도 확인할 곳이 다를 뿐 같습니다. `psa_aead_encrypt()`는 연결된 드라이버를 먼저 찾고, 없거나 드라이버가 지원하지 않는다고 답하면 [소프트웨어 구현을 부릅니다](https://github.com/Mbed-TLS/mbedtls/blob/c765c831e5c2a0971410692f92f7a81d6ec65ec2/library/psa_crypto_driver_wrappers.h#L1725-L1753). 결과는 맞고 오류도 없으므로 느리다는 것 말고는 표시가 나지 않습니다.

## 내 보드에서 가려내는 순서

### 1. 실행 파일에 무엇이 남았는지 봅니다

보드가 없어도 됩니다. 링크가 끝난 파일에서 소프트웨어 구현의 이름을 찾습니다. 같은 코드를 Cortex-M4용으로 링크했습니다. `table`은 잠시 뒤에 설명할 세 번째 빌드입니다.

```bash
./target.sh
```

```text
== soft
0000cd6c 00000180 B gcm_context_size
00008e50 00000148 t gcm_mult
00008518 00000378 T mbedtls_internal_aes_encrypt
== engine
0000a178 00000180 B gcm_context_size
0000825c 00000148 t gcm_mult
== table
0000a31c 00001080 B gcm_context_size
0000825c 000000ac t gcm_mult
```

둘째 칸은 16진수 크기입니다. `engine`에는 소프트웨어 AES가 없으므로 AES가 몰래 소프트웨어로 돌아갈 길도 없습니다. `gcm_mult`는 남아 있으니 GHASH는 CPU입니다. 읽을 때 주의할 점이 있습니다.

- **이름이 있으면 쓰일 수 있다는 뜻이고, 실제로 불렸는지는 2단계에서 봅니다.** CBC 때문에 남은 소프트웨어 AES일 수도 있습니다.
- **이름이 없다고 코드가 없는 것은 아닙니다.** 링크 시점 최적화(`-flto`)를 켜니 `soft`에서도 `mbedtls_internal_aes_encrypt`가 사라졌습니다. 다른 함수 안으로 합쳐진 것입니다. 이 검사는 `-flto`를 끄고 합니다. `-O2`에서는 `gcm_mult`가 `gcm_mult_smalltable`로 보입니다.
- **제조사의 `*_alt.c` 안에 든 소프트웨어는 다른 이름일 수 있습니다.** 그 파일은 직접 읽습니다.

### 2. 정말 불리는지 멈춰 봅니다

디버거로 `gcm_mult`(또는 `gcm_mult_smalltable`)와 엔진 쪽 함수, 예를 들어 `HAL_CRYP_Encrypt`에 중단점을 걸고 패킷 하나를 보냅니다. 소프트웨어 함수에서 멈추면 그 계산은 CPU가 합니다. 엔진 함수에서 한 번만 멈추는지, 블록마다 멈추는지도 봅니다. 1,024바이트에 60번 넘게 멈춘다면 엔진을 한 블록씩 쓰고 있는 것입니다.

### 3. 길이를 바꿔 가며 잽니다

16, 64, 256, 1,024, 4,096바이트에서 cycle 수를 잽니다. 재는 방법은 [성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement#bare-metal--dwt_cyccnt)에 있습니다. 첫 호출은 버립니다. 기본 설정의 소프트웨어 AES는 처음 키를 넣을 때 표를 만들기 때문입니다. 길이를 가로축에 놓고 그으면 직선에 가깝고, 두 가지를 읽을 수 있습니다.

| 모양 | 뜻 | 손댈 곳 |
|---|---|---|
| 짧은 패킷도 오래 걸림 | 키 설정, 엔진 준비, DMA 설정 같은 고정 비용 | 키를 패킷마다 다시 넣지 않기, 짧은 것은 CPU로 |
| 길이에 따라 가파르게 늘어남 | 블록마다 드는 비용. GHASH나 한 블록씩 부르는 엔진 | 아래 표의 방법 |

`encrypt_packet()`도 부를 때마다 키를 새로 넣습니다. 같은 키로 계속 보낸다면 context를 남겨 두고 `mbedtls_gcm_crypt_and_tag()`만 부르는 편이 낫습니다. 짧은 데이터를 엔진과 DMA에 맡기는 것이 이득인 지점을 계산하는 법은 [DMA vs CPU Copy](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu#break-even--식으로-보기)와 같습니다.

### 4. 고칠 곳을 고릅니다

| 확인한 것 | 할 수 있는 일 | 조건 |
|---|---|---|
| 소프트웨어 AES가 불림 | ALT나 드라이버 연결을 고침 | 엔진이 그 키 길이를 지원해야 함 |
| GHASH만 CPU, 엔진에 GCM 기능이 있음 | GCM 전체를 엔진에 맡기는 코드로 바꿈 | 데이터시트와 제조사 예제로 확인. tag를 소프트웨어 결과와 비교 |
| GHASH만 CPU, 엔진은 AES만 함 | `MBEDTLS_GCM_LARGE_TABLE`로 큰 표를 씀 | RAM 3,840바이트 |
| 상대편까지 내가 정할 수 있음 | CCM(Counter with CBC-MAC)으로 바꿈 | 통신 규격이 허용할 때 |
| 시간이 이미 충분함 | 그대로 둠 | — |

큰 표를 쓴 것이 앞의 `table`입니다. 곱셈 함수는 328바이트에서 172바이트로 줄었지만 `mbedtls_gcm_context`가 384바이트에서 4,224바이트로 커졌습니다. `encrypt_packet()`은 이 context를 지역 변수로 두므로 **스택이 4 KB 넘게 필요합니다**. 작은 태스크 스택은 그대로 넘칩니다. context를 정적 변수로 옮기고, 여러 태스크가 쓴다면 잠급니다. 얼마나 빨라지는지는 이 글에서 재지 않았으므로 3단계로 직접 비교합니다.

CCM은 숨기는 일과 검사를 모두 AES로만 합니다([SP 800-38C](https://csrc.nist.gov/pubs/sp/800/38/c/upd1/final)). 블록마다 AES를 두 번 하지만 AES만 하는 엔진으로도 전부 맡길 수 있습니다. 위의 STM32L562 설정이 `GCM_ALT` 없이 `CCM_ALT`는 켠 것도 엔진의 CCM 기능을 쓰기 때문입니다.

## AES-GCM — 반환값과 인증 실패

이제 두 번째 질문입니다. 엔진이 제대로 연결돼도 아래의 것은 호출하는 코드가 지켜야 합니다.

### 보낼 때: 반환값을 버리면 평문이 나갑니다

메모리를 아끼려고 평문이 든 버퍼를 그 자리에서 암호화하는 일이 많습니다. 이때 엔진이 도중에 실패하면 어떻게 될까요? 가짜 엔진이 다섯 번째 블록에서 시간 초과를 내게 했습니다. `careless`는 반환값을 보지 않고 보내고, `careful`은 0이 아니면 버퍼를 지우고 보내지 않습니다.

```bash
engine/run timeout
```

```text
careless rc=-112 sent 1024 bytes, readable from byte 32: ;temp=23.5C;temp=23.5C...
careful  rc=-112 sent 0 bytes
```

앞의 두 블록만 암호화되고 32번째 바이트부터는 **평문이 그대로 무선으로 나갑니다**. `-112`는 `MBEDTLS_ERR_PLATFORM_HW_ACCEL_FAILED`(-0x0070)이고, 앞에서 본 ST의 코드도 엔진이 응답하지 않으면 이 값을 돌려줍니다. 소프트웨어만 쓸 때도 키를 넣다가 메모리를 얻지 못하면 실패할 수 있지만, 엔진을 연결하면 실패할 자리가 블록마다 생깁니다. 받는 쪽은 tag가 맞지 않아 버리겠지만 그때는 이미 나간 뒤입니다.

### 받을 때: 인증이 끝나기 전에는 쓰지 않습니다

받는 쪽은 `mbedtls_gcm_auth_decrypt()`를 쓰고, 0을 돌려준 뒤에만 평문을 씁니다. `mbedtls_gcm_crypt_and_tag()`의 복호화 모드는 tag를 계산해 줄 뿐 비교하지 않으므로 받는 쪽에 쓰면 검사가 빠집니다. 다섯 군데를 1비트씩 바꿔 넣었습니다.

```bash
engine/run tamper
```

```text
unchanged: rc=0 same=1
cipher: rc=-18
aad: rc=-18
tag: rc=-18
nonce: rc=-18
key: rc=-18
ct_memcmp: same=0 different=1
```

`-18`은 `MBEDTLS_ERR_GCM_AUTH_FAILED`(-0x0012)입니다. 어디를 바꿔도 같은 값이므로, 이 오류만 보고 공격인지 키가 잘못됐는지 알 수는 없습니다. 개발 중에 늘 `-18`이 난다면 양쪽의 AAD와 nonce, 바이트 순서부터 맞춰 봅니다.

마지막 줄은 tag를 직접 비교할 때 쓰는 `mbedtls_ct_memcmp()`의 결과로, 같으면 0입니다. `memcmp`는 다른 바이트를 만나는 순간 끝날 수 있어서 걸린 시간이 어디까지 맞았는지를 알려 줍니다. 여기서는 값이 맞는지만 봤고, 시간이 일정한지는 재지 않았습니다. 시간과 전력으로 비밀이 새는 이야기는 [Ch 7](/blog/embedded/embedded-security/chapter07-side-channel)에 있습니다. AES 엔진도 전력을 쓰므로 엔진이라는 이유만으로 전력 분석에 안전하지는 않습니다.

### nonce: 같은 키로 두 번 쓰지 않습니다

nonce는 패킷마다 바꾸는 12바이트 값입니다. 비밀일 필요는 없지만 **같은 키로는 한 번만** 써야 합니다. 두 번 쓰면 키스트림이 같아져 두 암호문의 XOR이 두 평문의 XOR이 됩니다. [Ch 11](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)에서 이 방법으로 평문을 꺼내는 과정을 볼 수 있습니다. 더 나쁜 것은 검사까지 무너진다는 점입니다. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) 부록 A에 따르면 nonce가 겹쳤을 때 공격자는 GHASH의 비밀값을 알아낼 수 있고, 그러면 자기가 만든 암호문에 맞는 tag를 붙일 수 있습니다. 문서는 nonce를 IV(Initialization Vector)라고 부릅니다.

엔진도 라이브러리도 nonce가 겹쳤는지 알려 주지 않습니다. 방법은 두 가지입니다.

| 방법 | 지킬 것 | 흔한 사고 |
|---|---|---|
| 번호를 하나씩 올림 | 재부팅해도 되돌아가지 않게 저장. 장치마다 다른 값을 앞에 붙임 | 전원이 꺼져 저장 못 한 번호를 다시 씀 |
| 난수로 만듦 | 한 키로 2의 32제곱 번까지(8.3절). 키를 나눠 쓰는 장치 전체의 합 | 부팅 직후 난수가 매번 같음 |

번호를 플래시에 매번 쓰기 부담스러우면 한 번에 1,000개씩 예약합니다. 저장된 값이 5,000이면 부팅할 때 6,000을 먼저 저장하고 5,000번부터 씁니다. 전원이 꺼지면 남은 번호를 버릴 뿐 겹치지 않습니다. 6,000번에 닿기 전에 다음 1,000개를 같은 방법으로 예약합니다. 저장이 성공했는지 확인한 뒤에 써야 하고, 옛 플래시 내용을 되돌려 쓸 수 있는 공격자는 이 방법으로 막지 못합니다.

이 규칙은 GCM의 것입니다. CBC의 IV는 겹치지 않는 것으로 부족하고, 공격자가 미리 맞힐 수 없어야 합니다([SP 800-38A](https://csrc.nist.gov/pubs/sp/800/38/a/final) 부록 C). CBC에 번호를 그대로 넣으면 안 됩니다.

## SHA-256 — 마지막 조각의 길이

SHA-256은 데이터를 32바이트 지문으로 줄입니다. 펌웨어 이미지처럼 큰 데이터는 조각으로 나눠 넣는데, 실수는 대개 마지막 조각에서 납니다. 아래에서 `FIXED_CHUNK`가 틀린 코드입니다.

```c title="hash.c (일부)"
    while (rc == 0 && offset < length) {
#ifdef FIXED_CHUNK
        size_t n = chunk;                    /* wrong: the last piece may be shorter */
#else
        size_t n = length - offset;
        if (n > chunk) n = chunk;
#endif
        rc = mbedtls_sha256_update(&ctx, data + offset, n);
        offset += n;
    }
```

1,000바이트와 1,024바이트 이미지를 256바이트씩 나눠 넣습니다. 이미지 뒤는 지워진 플래시처럼 `0xFF`로 채웠습니다.

```bash
head -c 1000 /dev/zero | tr '\0' A > img1000
head -c 1024 /dev/zero | tr '\0' A > img1024
for f in img1000 img1024; do
    shasum -a 256 $f; soft/run sha $f 256; soft/run_fixed sha $f 256
done
```

```text
c2e686823489ced2017f6059b8b239318b6364f6dcd835d0a519105a1eadd6e4  img1000
rc=0 sha256=c2e686823489ced2017f6059b8b239318b6364f6dcd835d0a519105a1eadd6e4
rc=0 sha256=96cc693e134e8498cc7734dfabe00ff6d60ce87f9cf72b0b2398367716f15d8d
6ab72eeb9e77b07540897e0c8d6d23ec8eef0f8c3a47e1b3f4e93443d9536bed  img1024
rc=0 sha256=6ab72eeb9e77b07540897e0c8d6d23ec8eef0f8c3a47e1b3f4e93443d9536bed
rc=0 sha256=6ab72eeb9e77b07540897e0c8d6d23ec8eef0f8c3a47e1b3f4e93443d9536bed
```

틀린 코드도 오류를 내지 않고, 1,024바이트에서는 답까지 맞습니다. 그래서 시험 이미지의 길이가 조각의 배수면 이 버그를 놓칩니다. 시험에는 **조각보다 1 큰 길이와 1 작은 길이**를 넣습니다. 플래시 읽기 자체가 실패하는 경우는 이 함수 밖에서 처리합니다.

지문이 맞는다고 우리가 만든 파일이라는 뜻은 아닙니다. 공격자가 파일과 지문을 함께 바꾸면 맞기 때문입니다. 누가 만들었는지는 HMAC(공유한 비밀키로 만든 지문)이나 서명으로 확인하고, 이 차이는 [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot#rom1-해시는-고장만-찾는다)에서 부팅해 보며 다뤘습니다.

## 키와 난수, 서명 알고리즘

엔진이 있느냐와 별개로 정해야 하는 것이 세 가지 남습니다.

**키를 어디에 두는가.** API에 키 대신 번호를 넘긴다고 키가 안전한 곳에 있는 것은 아닙니다. 그 번호가 RAM의 키를 가리킬 수도, 엔진 안의 슬롯을 가리킬 수도 있습니다. 라이브러리의 context를 지우는 것과 엔진에 남은 키를 지우는 것도 다른 일입니다. 어디에 두고 누가 쓰게 할지는 다음 장에서 이어집니다.

**난수가 어디서 오는가.** 칩의 난수 발생기는 물리 잡음을 모으는 장치이고, 고장 날 수 있습니다. 그래서 [SP 800-90B](https://csrc.nist.gov/pubs/sp/800/90/b/final)는 잡음이 멈추지 않았는지 계속 검사하게 합니다. 라이브러리의 난수 함수는 그 값을 씨앗으로 받아 긴 난수를 만들어 내는 DRBG(Deterministic Random Bit Generator)입니다([SP 800-90A](https://csrc.nist.gov/pubs/sp/800/90/a/r1/final)). 씨앗이 나쁘면 뒤가 모두 나쁩니다. 난수 발생기의 오류 표시와 씨앗을 넣는 함수의 반환값을 버리지 않습니다.

**서명은 같은 강도끼리 비교합니다.** P-256과 강도가 같은 RSA는 2048이 아니라 3072비트입니다([SP 800-57 Part 1](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf) 표 2). 서명 크기는 [Ch 2의 표](/blog/embedded/embedded-security/chapter02-secure-boot#서명이-차지하는-자리)에, 코드 크기는 [Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)에 있습니다. ECDSA는 서명마다 쓰는 난수가 겹치면 개인키가 드러나므로 난수의 품질이 특히 중요합니다. 메시지와 개인키에서 그 값을 계산하는 결정적 방식([RFC 6979](https://www.rfc-editor.org/rfc/rfc6979))은 난수 발생기에 기대지 않습니다. 대개는 부트 ROM이나 통신 상대가 받아 주는 목록이 선택을 먼저 좁힙니다.

## 맡긴 것과 끝난 것은 다릅니다

지금까지의 함수는 계산이 끝나야 돌아옵니다. 제조사 HAL에는 인터럽트나 DMA로 엔진에 일을 맡기고 바로 돌아오는 함수도 있습니다. 이때 반환값 0은 **일을 받았다**는 뜻이지 끝났다는 뜻이 아닙니다. 완료 신호가 올 때까지 세 가지를 지킵니다.

- 입력, 출력, 키가 든 버퍼를 고치거나 지우지 않습니다. 지역 변수에 두었다면 함수를 끝내지 않습니다.
- tag를 확인하지 않은 평문을 쓰지 않습니다.
- 완료 신호와 오류 신호를 둘 다 처리합니다. 오류 때 신호가 오지 않으면 영원히 기다리므로 시간 한도도 둡니다.

## 증상에서 원인으로

앞에서 본 순서를 증상 쪽에서 거꾸로 찾을 수 있게 모았습니다.

| 증상 | 먼저 의심할 것 | 확인 방법 |
|---|---|---|
| 엔진을 켜도 GCM 속도가 그대로 | GHASH가 CPU에 남음 | 1단계의 `gcm_mult`, 2단계의 중단점 |
| CBC까지 그대로 | 엔진이 연결되지 않음 | 소프트웨어 AES에 중단점 |
| 짧은 패킷이 더 느려짐 | 엔진과 DMA를 준비하는 고정 비용 | 3단계의 길이별 측정 |
| 256비트나 192비트 키만 느리거나 실패 | 엔진이 그 길이를 지원하지 않음 | 제조사 코드의 키 길이 분기 |
| 늘 `-18` | 양쪽의 AAD, nonce, 키가 다름 | 고정된 입력으로 PC 결과와 비교 |
| 가끔 `-18` | 여러 태스크가 엔진이나 context를 함께 씀, 캐시와 DMA의 불일치 | 한 태스크만 남기고 재현, 캐시를 끄고 재현 |
| 인터럽트나 DMA 방식으로 바꾼 뒤부터 가끔 틀림 | 맡긴 것을 끝난 것으로 알고 버퍼나 키를 먼저 고치거나 지움 | 완료 신호가 온 뒤에만 버퍼와 키를 다시 쓰는지 코드에서 확인 |
| 가끔 `-112` | 엔진의 시간 초과, 클록이 꺼짐 | 반환값을 기록하고 엔진의 상태 레지스터를 읽음 |

## 이 실험이 보여 주지 않는 것

- **가짜 엔진은 횟수와 실패만 흉내 냅니다.** 시간, DMA, 인터럽트, 캐시는 없습니다. 맡기고 바로 돌아오는 방식도 시험하지 않았습니다. 이 글의 속도는 모두 wolfSSL의 공개 측정이고, Mbed TLS의 속도는 아닙니다. 두 라이브러리의 GHASH 구현이 다르므로 AES의 몫도 다릅니다.
- **Cortex-M4용 파일은 링크만 했고 실행하지 않았습니다.** 크기와 남은 이름만 봤습니다.
- **칩별 표는 공개 소스를 읽은 결과입니다.** 그 보드에서 돌려 본 것이 아니며, 표의 버전에만 해당합니다.

## 정리

- AES-GCM은 AES와 GHASH 두 계산입니다. GHASH까지 엔진이 맡으려면 엔진에 GCM 모드가 있고 라이브러리가 그것을 써야 합니다. Cortex-M의 Mbed TLS 3.6.4에서 `MBEDTLS_AES_ALT`만 켜면 GHASH는 CPU에 남습니다.
- `MBEDTLS_GCM_ALT`가 켜져 있어도 GHASH가 엔진으로 간다는 보장은 없습니다. STM32U585용 TF-M 코드가 그 예입니다. 설명과 코드가 다른 경우도 있으니 코드를 엽니다.
- 엔진을 켜기 전에 AES의 몫을 재면 빨라질 한계를 계산할 수 있습니다. 몫이 4.7%면 1.05배입니다.
- 실행 파일에 남은 이름, 중단점, 길이별 시간의 순서로 확인하고, 이름 검사는 `-flto`를 끄고 합니다.
- 엔진은 실패할 수 있습니다. 제자리 암호화에서 반환값을 버리면 평문이 나갑니다.
- nonce의 유일성과 마지막 조각의 길이는 틀려도 오류가 나지 않습니다. 시험으로 잡아야 합니다.

다음은 [Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone)입니다. 이 글의 키는 평범한 RAM에 있었습니다. 같은 칩에서 도는 다른 코드가 그 키를 읽지 못하게 나누는 방법을 봅니다.

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model): 암호를 고르기 전에 무엇을 지킬지 정하는 단계
- [Ch 7: Side-channel 공격](/blog/embedded/embedded-security/chapter07-side-channel): 계산이 맞아도 시간과 전력으로 키가 새는 경우
- [Modern Recipes 12-12: TF-M](/blog/embedded/modern-recipes/part12-12-tfm-trustzone): PSA Crypto를 보안 영역의 서비스로 부르는 구성

## 근거 자료

- [Mbed TLS 3.6.4 `gcm.c`](https://github.com/Mbed-TLS/mbedtls/blob/c765c831e5c2a0971410692f92f7a81d6ec65ec2/library/gcm.c)와 [`psa_crypto_driver_wrappers.h`](https://github.com/Mbed-TLS/mbedtls/blob/c765c831e5c2a0971410692f92f7a81d6ec65ec2/library/psa_crypto_driver_wrappers.h): GHASH의 갈래와 드라이버가 없을 때의 경로
- [wolfSSL 5.8.2 `STM32_Benchmarks.md`](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/IDE/STM32Cube/STM32_Benchmarks.md): 칩별 속도. STM32WB55와 엔진을 켜고 끈 STM32H753은 wolfSSL 4.4.1, STM32U585는 5.3.1, STM32WBA52와 STM32H7S3은 5.7.6으로 잰 값. 새 버전의 출력은 같은 단위를 MiB라고 적음
- [TF-M 2.1.0의 ST 가속기 코드](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/common/hal/accelerator/gcm_alt.c), [ESP-IDF 5.4.2 mbedtls `Kconfig`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/Kconfig): 칩별 표
- [ESP-IDF 5.4.2 `esp_aes_gcm.c`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/port/aes/esp_aes_gcm.c), [wolfSSL 5.8.2 `stm32.h`](https://github.com/wolfSSL/wolfssl/blob/v5.8.2-stable/wolfssl/wolfcrypt/port/st/stm32.h), [STM32WB HAL의 `CRYP` 헤더](https://github.com/STMicroelectronics/stm32wbxx-hal-driver/blob/6d4bac1990af2325c2158cb87d3a639d3b7c4c07/Inc/stm32wbxx_hal_cryp.h): 엔진의 기능과 코드가 실제로 쓰는 기능
- NIST [SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) 8절과 부록 A, [SP 800-38A](https://csrc.nist.gov/pubs/sp/800/38/a/final) 부록 C: nonce와 IV의 조건

## 전체 코드

C 컴파일러와 `gcov`가 있으면 되고, `target.sh`에만 Arm GNU 툴체인이 필요합니다. 본문의 출력은 Apple Silicon macOS의 Apple clang 21과 Arm GNU 툴체인 14.2.Rel1에서 얻었습니다. GCC 16으로 빌드해도 `count.sh`의 횟수는 같았습니다. 암호문과 tag는 Python `cryptography` 51.0.1의 AES-GCM 결과와도 같았습니다. `aes_alt.c`는 횟수를 세려고 만든 것이라 느리고 시간도 일정하지 않으니 제품에 쓰지 않습니다. 키와 nonce가 고정된 것도 시험용입니다.

아래 파일을 한 폴더에 두고 라이브러리를 받습니다. Linux에서는 `shasum -a 256` 대신 `sha256sum`을 씁니다.

```bash
curl -LO https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-3.6.4/mbedtls-3.6.4.tar.bz2
shasum -a 256 mbedtls-3.6.4.tar.bz2    # ec35b18a6c593cf98c3e30db8b98ff93e8940a8c4e690e66b41dfc011d678110
tar xjf mbedtls-3.6.4.tar.bz2
chmod +x *.sh && ./build.sh
```

<details>
<summary>config.h, aes_alt.h, aes_alt.c — 라이브러리 설정과 가짜 엔진</summary>

```c title="config.h"
/* the smallest Mbed TLS 3.6 configuration this article needs; no CPU crypto extensions */
#define MBEDTLS_AES_C
#define MBEDTLS_CIPHER_C
#define MBEDTLS_GCM_C
#define MBEDTLS_SHA256_C
#ifdef ENGINE
#define MBEDTLS_AES_ALT              /* what a chip vendor's port turns on */
#endif
```

```c title="aes_alt.h"
/* stands in for a vendor's aes_alt.h: the context only keeps the key */
#include <stddef.h>
typedef struct { unsigned char key[16]; } mbedtls_aes_context;
extern unsigned long engine_blocks;     /* blocks the engine has processed */
extern unsigned long engine_fail_at;    /* 0 = never; n = the n-th block times out */
```

```c title="aes_alt.c"
/* A pretend AES engine: AES-128, one block at a time. It counts and can be told to fail. */
#include "common.h"
#include "mbedtls/aes.h"
#include "mbedtls/platform_util.h"
#include "mbedtls/error.h"
#include <string.h>
#ifdef ENGINE
unsigned long engine_blocks, engine_fail_at;

static unsigned char twice(unsigned char a) { return (unsigned char)(a << 1 ^ (a >> 7) * 0x1b); }

static unsigned char sbox(unsigned char a)
{
    unsigned char inv = 0, r = 0x63;
    for (int b = 1; a && b < 256 && !inv; b++) {        /* find b with a * b = 1 */
        unsigned char p = 0, x = a;
        for (int y = b; y; y >>= 1, x = twice(x))
            if (y & 1) p ^= x;
        if (p == 1) inv = (unsigned char)b;
    }
    for (int i = 0; i < 5; i++)
        r ^= (unsigned char)(inv << i | inv >> (8 - i));
    return r;
}

static void engine_run(const unsigned char key[16], const unsigned char in[16], unsigned char out[16])
{
    unsigned char s[16], t[16], k[16], rc = 1;
    memcpy(k, key, 16);
    for (int i = 0; i < 16; i++) s[i] = in[i] ^ k[i];
    for (int round = 1; round <= 10; round++) {
        for (int i = 0; i < 16; i++) t[i] = sbox(s[(i * 5) % 16]);   /* SubBytes + ShiftRows */
        for (int c = 0; c < 16; c += 4) {
            unsigned char *a = t + c, all = a[0] ^ a[1] ^ a[2] ^ a[3];
            for (int i = 0; i < 4; i++)
                s[c + i] = round == 10 ? a[i] : a[i] ^ all ^ twice(a[i] ^ a[(i + 1) % 4]);
        }
        for (int i = 0; i < 4; i++) k[i] ^= sbox(k[12 + (i + 1) % 4]);
        k[0] ^= rc; rc = twice(rc);
        for (int i = 4; i < 16; i++) k[i] ^= k[i - 4];
        for (int i = 0; i < 16; i++) s[i] ^= k[i];
    }
    memcpy(out, s, 16);
}

void mbedtls_aes_init(mbedtls_aes_context *ctx) { memset(ctx, 0, sizeof *ctx); }
void mbedtls_aes_free(mbedtls_aes_context *ctx) { if (ctx) mbedtls_platform_zeroize(ctx, sizeof *ctx); }
int mbedtls_aes_setkey_enc(mbedtls_aes_context *ctx, const unsigned char *key, unsigned int bits)
{
    if (bits != 128) return MBEDTLS_ERR_PLATFORM_FEATURE_UNSUPPORTED;
    memcpy(ctx->key, key, 16);
    return 0;
}
int mbedtls_aes_setkey_dec(mbedtls_aes_context *ctx, const unsigned char *key, unsigned int bits)
{
    (void)ctx; (void)key; (void)bits;
    return MBEDTLS_ERR_PLATFORM_FEATURE_UNSUPPORTED;       /* GCM never decrypts a block */
}
int mbedtls_aes_crypt_ecb(mbedtls_aes_context *ctx, int mode,
                          const unsigned char input[16], unsigned char output[16])
{
    if (mode != MBEDTLS_AES_ENCRYPT) return MBEDTLS_ERR_PLATFORM_FEATURE_UNSUPPORTED;
    if (++engine_blocks == engine_fail_at) return MBEDTLS_ERR_PLATFORM_HW_ACCEL_FAILED;
    engine_run(ctx->key, input, output);
    return 0;
}
#endif
```

</details>

<details>
<summary>packet.c, hash.c, main.c — 패킷과 해시, 시험 프로그램</summary>

```c title="packet.c"
#include <stddef.h>
#include "mbedtls/gcm.h"

int encrypt_packet(const unsigned char key[16],
                   const unsigned char nonce[12],
                   const unsigned char *aad, size_t aad_len,
                   const unsigned char *plain, size_t length,
                   unsigned char *cipher, unsigned char tag[16])
{
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    int rc = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
    if (rc == 0)
        rc = mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, length,
                                       nonce, 12, aad, aad_len, plain, cipher, 16, tag);
    mbedtls_gcm_free(&ctx);
    return rc;
}

int decrypt_packet(const unsigned char key[16],
                   const unsigned char nonce[12],
                   const unsigned char *aad, size_t aad_len,
                   const unsigned char *cipher, size_t length,
                   const unsigned char tag[16], unsigned char *plain)
{
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    int rc = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
    if (rc == 0)
        rc = mbedtls_gcm_auth_decrypt(&ctx, length, nonce, 12, aad, aad_len,
                                      tag, 16, cipher, plain);
    mbedtls_gcm_free(&ctx);
    return rc;
}
```

```c title="hash.c"
#include <stddef.h>
#include "mbedtls/sha256.h"

int hash_chunks(const unsigned char *data, size_t length,
                size_t chunk, unsigned char digest[32])
{
    if (chunk == 0)
        return MBEDTLS_ERR_SHA256_BAD_INPUT_DATA;
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    int rc = mbedtls_sha256_starts(&ctx, 0);
    size_t offset = 0;
    while (rc == 0 && offset < length) {
#ifdef FIXED_CHUNK
        size_t n = chunk;                    /* wrong: the last piece may be shorter */
#else
        size_t n = length - offset;
        if (n > chunk) n = chunk;
#endif
        rc = mbedtls_sha256_update(&ctx, data + offset, n);
        offset += n;
    }
    if (rc == 0) rc = mbedtls_sha256_finish(&ctx, digest);
    mbedtls_sha256_free(&ctx);
    return rc;
}
```

```c title="main.c"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "mbedtls/aes.h"
#include "mbedtls/constant_time.h"

int encrypt_packet(const unsigned char *, const unsigned char *, const unsigned char *, size_t,
                   const unsigned char *, size_t, unsigned char *, unsigned char *);
int decrypt_packet(const unsigned char *, const unsigned char *, const unsigned char *, size_t,
                   const unsigned char *, size_t, const unsigned char *, unsigned char *);
int hash_chunks(const unsigned char *, size_t, size_t, unsigned char *);

static unsigned char key[16], nonce[12], aad[16], plain[1024], cipher[1024], back[1024], tag[16];

static void print_hex(const char *name, const unsigned char *p, int n)
{
    printf("%s=", name);
    while (n--) printf("%02x", *p++);
    puts("");
}

static void change(const char *name, unsigned char *p)
{
    *p ^= 1;
    printf("%s: rc=%d\n", name, decrypt_packet(key, nonce, aad, 16, cipher, 1024, tag, back));
    *p ^= 1;
}

#ifdef ENGINE
/* encrypt in place, then hand the buffer to the radio (here: look at what would go out) */
static void send_packet(const char *who, int check)
{
    static unsigned char packet[1024];
    memcpy(packet, plain, 1024);
    int rc = encrypt_packet(key, nonce, aad, 16, packet, 1024, packet, tag);
    if (check && rc != 0) {
        memset(packet, 0, 1024);
        printf("%s rc=%d sent 0 bytes\n", who, rc);
        return;
    }
    int from = 0;
    while (from < 1024 && memcmp(packet + from, plain + from, 1024 - from)) from++;
    printf("%s rc=%d sent 1024 bytes, readable from byte %d: %.22s...\n",
           who, rc, from, (char *)packet + from);
}
#endif

int main(int argc, char **argv)
{
    const char *what = argc > 1 ? argv[1] : "packet";
    for (int i = 0; i < 16; i++) key[i] = (unsigned char)i;
    for (int i = 0; i < 1024; i++) plain[i] = (unsigned char)("temp=23.5C;"[i % 11]);

    if (!strcmp(what, "packet")) {                       /* one 1,024-byte packet, 16-byte header */
        printf("rc=%d ", encrypt_packet(key, nonce, aad, 16, plain, 1024, cipher, tag));
        print_hex("tag", tag, 16);
#ifdef ENGINE
        printf("engine blocks=%lu\n", engine_blocks);
#endif
    } else if (!strcmp(what, "tamper")) {
        encrypt_packet(key, nonce, aad, 16, plain, 1024, cipher, tag);
        int rc = decrypt_packet(key, nonce, aad, 16, cipher, 1024, tag, back);
        printf("unchanged: rc=%d same=%d\n", rc, !memcmp(plain, back, 1024));
        change("cipher", cipher + 1023);
        change("aad", aad);
        change("tag", tag + 15);
        change("nonce", nonce);
        change("key", key);
        unsigned char a[16] = {0}, b[16] = {0};
        printf("ct_memcmp: same=%d", mbedtls_ct_memcmp(a, b, 16) != 0);
        b[15] = 1;
        printf(" different=%d\n", mbedtls_ct_memcmp(a, b, 16) != 0);
#ifdef ENGINE
    } else if (!strcmp(what, "timeout")) {               /* the engine times out on its 5th block */
        engine_fail_at = 5;
        send_packet("careless", 0);
        engine_blocks = 0;
        send_packet("careful ", 1);
#endif
    } else if (!strcmp(what, "sha")) {                   /* hash a file: sha FILE CHUNK */
        static unsigned char flash[65536];
        memset(flash, 0xff, sizeof flash);               /* erased flash after the image */
        FILE *f = argc == 4 ? fopen(argv[2], "rb") : NULL;
        if (!f) return 2;
        size_t n = fread(flash, 1, sizeof flash, f);
        fclose(f);
        unsigned char d[32];
        int rc = hash_chunks(flash, n, (size_t)atoi(argv[3]), d);
        printf("rc=%d ", rc);
        if (rc == 0) print_hex("sha256", d, 32); else puts("");
    }
    return 0;
}
```

</details>

<details>
<summary>build.sh, count.sh — PC에서 빌드하고 횟수 세기</summary>

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh          build soft/run (library only) and engine/run (AES engine connected)
set -eu
here=$PWD; M=$here/mbedtls-3.6.4
S="aes cipher cipher_wrap gcm sha256 platform_util constant_time"
for v in soft engine; do
    rm -rf $v && mkdir $v && cd $v
    def=; [ $v = engine ] && def=-DENGINE
    for f in $S; do cp $M/library/$f.c .; done
    cc -g -O0 --coverage $def -DMBEDTLS_CONFIG_FILE='"config.h"' \
       -I$here -I$M/include -I$M/library \
       *.c $here/aes_alt.c $here/packet.c $here/hash.c $here/main.c -o run
    cd $here
done
cc -DFIXED_CHUNK -DMBEDTLS_CONFIG_FILE='"config.h"' -I$here -I$M/include -I$M/library \
   soft/*.c aes_alt.c packet.c hash.c main.c -o soft/run_fixed
```

```bash title="count.sh"
#!/bin/bash
# usage: ./count.sh soft|engine     run one packet and count how often the library's own C code ran
set -eu
cd "$1"
rm -f *.gcda *.gcov; ./run packet
count() {                            # FILE FUNCTION
    if ! nm run | grep -q "[Tt] _*$2\$"; then echo "software $2: not in this program"; return; fi
    gcov ./*"${1%.c}.gcda" > /dev/null
    echo "software $2: $(grep " $2(.*,\$" "$1.gcov" | head -1 | cut -d: -f1 | tr -d ' ') calls"
}
count aes.c mbedtls_internal_aes_encrypt
count gcm.c gcm_mult
```

</details>

<details>
<summary>firmware.c, target.sh — Cortex-M4용으로 링크해 남은 이름 보기</summary>

```c title="firmware.c"
/* the smallest firmware that sends one packet: linked for a Cortex-M4 but never run */
#include "mbedtls/gcm.h"
int encrypt_packet(const unsigned char *, const unsigned char *, const unsigned char *, size_t,
                   const unsigned char *, size_t, unsigned char *, unsigned char *);
unsigned char key[16], nonce[12], aad[16], packet[1024], tag[16];
unsigned char gcm_context_size[sizeof(mbedtls_gcm_context)] __attribute__((used));
int main(void) { return encrypt_packet(key, nonce, aad, 16, packet, 1024, packet, tag); }
```

```bash title="target.sh"
#!/bin/bash
# usage: ./target.sh        link the packet code for a Cortex-M4; which software parts are left?
set -eu
here=$PWD; M=$here/mbedtls-3.6.4
for v in soft engine table; do
    def=; [ $v = engine ] && def=-DENGINE; [ $v = table ] && def="-DENGINE -DMBEDTLS_GCM_LARGE_TABLE"
    arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections \
        $def -DMBEDTLS_CONFIG_FILE='"config.h"' -I$here -I$M/include -I$M/library \
        $M/library/{aes,cipher,cipher_wrap,gcm,platform_util,constant_time}.c \
        aes_alt.c packet.c firmware.c --specs=nano.specs --specs=nosys.specs \
        -nostartfiles -Wl,--gc-sections,-e,main,-u,gcm_context_size -o $v.elf
    echo "== $v"
    arm-none-eabi-nm -S $v.elf | grep -E " (mbedtls_internal_aes_encrypt|gcm_mult[a-z_]*|gcm_context_size)$"
done
```

</details>
