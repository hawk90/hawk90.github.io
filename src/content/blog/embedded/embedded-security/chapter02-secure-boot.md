---
title: "Secure Boot 분석 — 부트 체인 서명 검증과 RoT 구축"
slug: "embedded/embedded-security/chapter02-secure-boot"
date: 2026-05-21T09:02:00
description: "공격자가 플래시를 마음대로 다시 쓸 수 있을 때 해시·서명·키 고정·카운터가 각각 무엇을 막는지, QEMU의 Cortex-M3에서 도는 작은 부트 ROM으로 여덟 가지 이미지를 부팅해 비교합니다. 실제 칩의 퓨즈와 굽기 전 점검까지 이어집니다."
tags: [secure-boot, root-of-trust, Cryptography]
series: "Embedded Security"
seriesOrder: 2
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> 공격자가 플래시를 마음대로 다시 쓸 수 있다면, 보드는 자기가 켜는 코드가 우리 것이라는 사실을 무엇을 근거로 알까요? 답은 **플래시 밖에 있는 작은 값**입니다. 공개키의 해시와 최소 버전을 공격자가 바꿀 수 없는 곳에 두고, 부트 ROM이 그 값으로 플래시의 모든 것을 판정합니다. 이 글은 검사를 하나씩 더해 가며 빠졌을 때 무엇이 뚫리는지 직접 부팅해 봅니다.

## 플래시를 믿을 수 없다면

[Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)에서 출고 전에 막기로 고른 위협 셋 가운데 둘은 펌웨어 이미지를 바꾸는 것과 신뢰의 기준인 공개키를 바꾸는 것이었습니다. 둘 다 공격자가 부팅에 끼어드는 일입니다. 부트로더가 남의 것이면 그 부트로더가 켜 주는 TrustZone도, 보안 저장소도 남의 손에 들어갑니다. 그래서 부팅 검증은 다른 모든 방어보다 먼저 섭니다.

이 글의 공격자는 플래시에 원하는 내용을 쓸 수 있습니다. 외부 플래시 칩을 떼어 다시 붙이거나, 업데이트 경로의 버그로 쓰기 권한을 얻은 사람입니다. 대신 칩 안의 부트 ROM과 퓨즈는 바꾸지 못합니다. 부트 ROM은 칩을 만들 때 새겨지는 코드이고, 퓨즈는 한 번 구우면 지울 수 없는 비트입니다. 이렇게 바꿀 수 없어서 검증 없이 믿는 출발점을 **RoT**(Root of Trust)라고 부릅니다.

플래시 쪽에는 믿을 것이 하나도 없습니다. 이미지에는 코드 말고도 검사에 쓰는 값이 함께 들어 있습니다. 해시는 데이터를 짧은 값으로 줄인 지문입니다. 서명은 회사만 가진 개인키로 찍는 도장이고, 공개키는 그 도장이 맞는지 확인하는 데 쓰는 짝입니다. 공격자는 코드뿐 아니라 해시, 서명, 공개키, 길이까지 고를 수 있습니다.

아래 그림에서 왼쪽의 값이 저마다 오른쪽의 무엇과 만나야 믿을 수 있게 되는지를 보세요. 오른쪽 짝이 없는 값은 검사하는 시늉만 하는 셈입니다.

![왼쪽은 공격자가 바꿀 수 있는 플래시, 오른쪽은 바꿀 수 없는 칩 안. 공개키는 퓨즈의 key_hash와, 서명은 부트 ROM의 검증 코드와, version은 퓨즈의 min_version과 짝을 이룬다. length는 ROM 코드에 적힌 자리 크기와 비교한다. 코드는 한 번만 읽어 RAM에 복사한 것을 검증하고 실행한다. 서명은 length, version, 코드를 덮는다](/images/blog/embedded-security/diagrams/ch02-trust-inputs.svg)

## 시험대: 작은 부트 ROM

QEMU의 `mps2-an385` 보드(Cortex-M3)에 작은 부트 ROM을 올립니다. 이 ROM은 플래시의 이미지를 검사하고, 통과하면 RAM으로 옮겨 실행합니다. 메모리는 이렇게 나눕니다.

| 주소 | 맡은 역할 | 공격자 |
|------|------|------|
| `0x00000000` | 부트 ROM (`rom1.elf`~`rom6.elf`) | 바꿀 수 없음 |
| `0x00300000` | 퓨즈 (`fuses.bin`): 공개키 해시, 최소 버전, 강제 비트 | 바꿀 수 없음 |
| `0x20000000` | RAM. 앞 16 KB는 다음 단계가 실행될 자리, 그 뒤 32 KB는 ROM이 쓰는 데이터와 스택 | ROM이 넘겨줄 때까지 직접 쓸 수 없음 |
| `0x21000000` | 플래시 (`*.img`) | 마음대로 바꿈 |

QEMU에서 이 영역들은 모두 평범한 메모리입니다. 바꿀 수 없다는 성질은 시험하는 사람이 지키는 약속이고, 실제 칩에서는 하드웨어가 지킵니다.

암호 계산은 직접 만들지 않고 [Mbed TLS v3.6.8](https://github.com/Mbed-TLS/mbedtls/tree/82e69999f91126589a28b70dd75b69fbcabe2711)을 씁니다. Apache-2.0과 GPL-2.0-or-later 가운데 골라 쓸 수 있는 라이브러리입니다. 3.6은 [2027년 3월까지만 지원](https://github.com/Mbed-TLS/mbedtls/blob/development/BRANCHES.md)하고 다음 장기 지원판 4.1은 2029년 3월까지입니다. 새로 시작하는 제품은 4.1을 먼저 검토하되, 4.x는 암호 함수의 API가 달라 이 글의 코드를 그대로 쓸 수 없습니다. 서명은 타원 곡선 P-256을 쓰는 **ECDSA**(Elliptic Curve Digital Signature Algorithm)이고, PC의 OpenSSL로 만듭니다. [글 끝](#전체-코드)의 파일을 한 폴더에 저장하고 다음을 실행합니다. `arm-none-eabi-gcc`가 `PATH`에 있어야 하고, C 라이브러리 newlib가 함께 든 [Arm GNU 툴체인](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)을 씁니다. Homebrew의 `arm-none-eabi-gcc` 패키지처럼 컴파일러만 있으면 `stdint.h`가 없다는 오류로 멈춥니다.

```bash
git clone --depth 1 --branch v3.6.8 https://github.com/Mbed-TLS/mbedtls.git mbedtls-3.6.8
bash build.sh                     # seven ROMs and three small apps
for k in ours attacker; do        # lab keys: never use them in a product
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out $k.pem
done
python3 image.py                  # flash images and fuse files
bash boot.sh rom6.elf good.img
```

```text
app: ours, version 2
```

`ours.pem`은 회사의 개인키, `attacker.pem`은 공격자가 스스로 만든 개인키 역할입니다. 보드에 들어가는 것은 공개키뿐입니다.

부트 ROM의 판단은 함수 하나에 모여 있습니다. `LEVEL`이 1씩 오를 때마다 검사가 하나 늘어납니다. 순서대로 읽으면서 각 줄이 플래시의 값과 무엇을 비교하는지 보세요.

```c title="check.c"
/* returns 0, or the reason to refuse the image */
static const char *check(const struct header *h)
{
    uint8_t digest[32];
    if (h->magic != MAGIC) return "no image";
#if LEVEL >= 6 || LEVEL == 0
    if (h->length > SLOT_SIZE) return "length";     /* before anything uses it */
#endif
#if LEVEL >= 5 || LEVEL == 0
    flash_read(BODY, slot, h->length);              /* read once, then check the copy */
#endif
    image_digest(h, digest);
#if LEVEL == 0
    record(digest);                                 /* measured boot: note it, judge nothing */
#endif
#if LEVEL == 1
    if (memcmp(digest, h->digest, 32)) return "hash";
#endif
#if LEVEL >= 3
    uint8_t key_hash[32];
    mbedtls_sha256(h->pubkey, sizeof h->pubkey, key_hash, 0);
    if (memcmp(key_hash, FUSES->key_hash, 32)) return "public key";
#endif
#if LEVEL >= 2
    if (!signature_ok(h, digest)) return "signature";
#endif
#if LEVEL >= 4
    if (h->version < FUSES->min_version) return "old version";
#endif
    return 0;
}
```

`digest`는 ROM이 직접 계산한 **SHA-256** 값입니다. SHA-256은 어떤 길이의 데이터든 32바이트로 줄이며, 입력이 한 비트만 달라도 다른 값이 나옵니다. 헤더의 `magic`, `length`, `version`과 코드 전체가 계산에 들어갑니다. `LEVEL` 0은 뒤에서 다룰 기록 전용 ROM입니다.

## 같은 공격을 여섯 ROM에

공격은 일곱 가지입니다. 비밀이 필요한 공격은 하나도 없습니다. 공격자는 회사의 개인키를 모릅니다.

| 이미지 | 공격자가 한 일 |
|------|------|
| `good` | 없음. 우리가 서명한 버전 2 |
| `bit` | 코드의 한 비트를 뒤집음 |
| `rehash` | 코드를 자기 것으로 바꾸고 해시를 다시 계산 |
| `rekey` | 코드를 바꾸고, 자기 키로 서명하고, 공개키까지 자기 것으로 교체 |
| `old` | 예전에 우리가 서명해 배포한 버전 1을 다시 넣음 |
| `bump` | `old`의 버전 숫자만 2로 고침 |
| `long` | 길이 칸을 16 KB 자리보다 큰 48 KB로 고치고 뒤를 `A`로 채움 |
| `swap` | 첫 번째로 읽을 때는 `good`, 두 번째로 읽을 때는 `rekey`를 내줌 |

```bash
bash matrix.sh
```

```text
image     rom1            rom2            rom3            rom4            rom5            rom6            
good      ours, version 2 ours, version 2 ours, version 2 ours, version 2 ours, version 2 ours, version 2 
bit       bad hash        bad signature   bad signature   bad signature   bad signature   bad signature   
rehash    NOT OURS        bad signature   bad signature   bad signature   bad signature   bad signature   
rekey     NOT OURS        NOT OURS        bad public key  bad public key  bad public key  bad public key  
old       ours, version 1 ours, version 1 ours, version 1 bad old version bad old version bad old version 
bump      ours, version 1 bad signature   bad signature   bad signature   bad signature   bad signature   
long      ours, version 2 bad signature   bad signature   bad signature   fault           bad length      
swap      NOT OURS        NOT OURS        NOT OURS        NOT OURS        ours, version 2 ours, version 2 
```

`NOT OURS`는 공격자의 코드가 실행됐다는 뜻이고, `bad …`는 그 이유로 ROM이 거부했다는 뜻입니다. 왼쪽에서 오른쪽으로 가며 한 칸씩 막히는 과정을 따라가 봅니다.

### rom1: 해시는 고장만 찾는다

해시만 비교하는 ROM은 뒤집힌 비트를 잡습니다. 하지만 `rehash`는 그대로 실행합니다. 해시를 계산하는 데는 비밀이 필요 없으므로, 코드를 바꾼 사람이 해시도 다시 계산해 옆에 써 두면 그만입니다. 해시가 쓸모없는 것은 아닙니다. 기준이 되는 해시가 공격자의 손이 닿지 않는 곳에 있으면 훌륭한 검증이 됩니다. 문제는 해시라는 방법이 아니라 기준값을 플래시에 둔 것입니다.

RP2350 데이터시트도 플래시에 함께 저장하는 해시는 [손상을 찾을 뿐 보안을 보장하지 않는다](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf)고 적습니다(§5.1.8).

### rom2: 서명은 누구의 것인지 묻지 않으면 소용없다

**서명**은 개인키가 있어야 만들 수 있고 공개키만 있으면 확인할 수 있는 값입니다. `rehash`는 이제 막힙니다. 공격자는 바꾼 코드에 맞는 서명을 만들지 못합니다.

그런데 `rekey`가 통과합니다. 공격자가 자기 키로 서명하고 그 짝이 되는 공개키를 이미지에 함께 넣었기 때문입니다. ROM이 확인한 것은 "이 서명은 이 공개키의 짝이 만들었다"는 사실뿐이고, 그 공개키가 우리 것인지는 아무도 묻지 않았습니다. 서명 검증을 넣었는데도 결과는 해시만 있을 때와 같습니다.

### rom3: 공개키의 해시를 퓨즈에 고정한다

그래서 기준을 플래시 밖으로 옮깁니다. ROM은 이미지의 공개키를 해시해서 퓨즈의 `key_hash`와 비교하고, 같을 때만 그 공개키로 서명을 확인합니다. 공개키를 바꾸면 해시가 달라지므로 `rekey`는 `bad public key`로 막힙니다.

공개키 전체가 아니라 해시를 넣는 이유는 자리입니다. P-256 공개키는 65바이트, RSA-3072라면 계수만 384바이트인데 해시는 알고리즘과 상관없이 32바이트입니다. 공개키는 비밀이 아니므로 이미지에 실어도 됩니다.

### rom4: 카운터는 진짜였던 이미지를 막는다

`old`는 위조가 아닙니다. 회사가 진짜로 서명한 버전 1이고, 그 뒤에 취약점이 알려졌을 뿐입니다. 서명은 만든 사람만 말해 줄 뿐 지금도 써도 되는지는 말해 주지 않습니다. ROM이 이미지의 `version`을 퓨즈의 `min_version`과 비교해야 비로소 거부됩니다.

`bump`는 버전 숫자를 고쳐서 이 비교를 피하려는 시도입니다. `rom2`부터 이미 막힌 까닭은 **서명이 `version`까지 덮기 때문**입니다. 코드만 서명하고 버전은 헤더에 그냥 두었다면 이 카운터는 숫자 하나로 무너집니다.

시험대의 ROM은 카운터를 비교만 하고 올리지 않습니다. `old`가 막힌 것은 `fuses.bin`에 처음부터 2를 넣었기 때문입니다. 값이 1이면 버전 2를 켠 뒤에도 `old`가 다시 실행되므로, 실제 제품에는 올리는 절차가 있어야 합니다. `version`은 사람이 보는 버전 번호와 따로 두고 보안 수정이 들어간 릴리스에서만 올립니다. 언제 올려야 고장 난 업데이트에서 되돌아갈 길을 막지 않는지는 [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)에서 실패를 만들어 가며 다룹니다.

### rom5: 검증한 바이트를 실행한다

`rom4`까지는 플래시를 두 번 읽습니다. 한 번은 검증하려고, 한 번은 RAM으로 옮겨 실행하려고 읽습니다. 두 번 읽은 내용이 같으리라는 보장은 없습니다. `swap`은 검증할 때 진짜를 보여 주고 실행할 때 가짜를 내줍니다. 모든 검사가 제대로 통과했는데 공격자의 코드가 돕니다. 확인한 때와 쓰는 때가 달라서 생기는 이런 틈을 **TOCTOU**(Time-Of-Check to Time-Of-Use)라고 합니다.

`rom5`는 먼저 RAM으로 옮기고, 그 복사본을 검증한 뒤, 바로 그 복사본을 실행합니다. 이제 플래시가 두 번째에 무엇을 내주든 상관없습니다. RP2350 데이터시트도 서명한 이미지를 플래시에서 부팅할 때는 검사와 실행 사이에 플래시 칩이 바뀔 수 있으니 [먼저 RAM에 올리라고](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf) 권합니다(§5.1.9). 코드를 플래시에서 바로 실행하는 제품이라면 이 틈이 구조에 들어 있다는 뜻이므로, 플래시가 칩 안에 있는지 밖에 있는지부터 위협 모델에 적습니다.

### rom6: 길이도 공격자가 쓴 값이다

`rom4`까지는 서명에서 거부되던 `long`이 `rom5`에서 새로 문제를 일으킵니다.

```bash
bash boot.sh rom5.elf long.img
```

```text
ROM: fault, pc = 0x000033c4
```

검증하기 전에 복사하려면 길이를 알아야 하고, 그 길이는 아직 검증하지 않은 헤더에서 왔습니다. ROM은 16 KB 자리에 48 KB를 복사하면서 뒤에 있던 자기 스택까지 `A`로 덮었습니다. 디버거로 멈춰 보면 스택에 있던 헤더의 사본도 바뀌어, 다음 해시 계산이 길이를 `0x41414141`로 읽고 메모리 끝을 넘어가다 죽습니다(`0x41`은 `A`입니다). 여기서는 죽는 데 그쳤지만, 서명을 확인하기도 전에 검증기의 메모리가 공격자가 고른 바이트로 바뀐 것입니다. 이 상태에서는 뒤에 어떤 검사가 있어도 믿을 수 없습니다.

`rom6`의 답은 한 줄입니다. 길이를 쓰기 전에 자리의 크기와 비교합니다. 서명 길이 `sig_len`도 같은 이유로 `signature_ok()` 첫 줄에서 비교합니다. `rom1`이 `long`을 실행한 것도 괜찮은 결과가 아닙니다. 해시를 다시 계산한 이미지라 통과했고, 똑같이 ROM의 RAM을 덮은 채 운 좋게 앱까지 갔을 뿐입니다.

`rom6`도 끝은 아닙니다. 같은 키로 서명한 다른 제품의 이미지를 구별하지 못합니다. 헤더에 제품을 적고 서명으로 덮는 방법은 [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update#다른-제품용-이미지)에 있습니다.

### 무엇을 빼면 무엇이 뚫리나

| 검사 | 막는 것 | 빼면 통과하는 것 | 근거가 있는 곳 |
|------|------|------|------|
| 해시 계산 | 손상, 바뀐 코드 | 모든 변조. 서명도 이 해시에 하므로 뺄 수 없음 | 서명 |
| 서명 | 개인키 없이 만든 이미지 | `rehash`, `bump` | 이미지 안의 공개키 |
| 공개키 고정 | 다른 키로 서명한 이미지 | `rekey` | 퓨즈의 해시 |
| 카운터 | 취약한 옛 이미지 | `old` | 퓨즈의 최소 버전 |
| 복사한 뒤 검증 | 읽는 사이에 바뀐 플래시 | `swap` | 칩 안의 RAM |
| 길이 확인 | 검증 전의 메모리 덮어쓰기 | 통과하지는 않지만 `long`이 ROM의 메모리를 덮음 | ROM 코드의 상수 |

표의 마지막 열을 거슬러 올라가면 모두 칩 안에서 끝납니다. 근거를 따라갔는데 플래시에서 끝나는 검사가 있다면 그것이 구멍입니다.

이 검사들도 결국 `if` 하나로 판정합니다. 전압이나 클록을 흔들어 그 분기를 건너뛰게 하는 공격과 방어는 [Ch 7](/blog/embedded/embedded-security/chapter07-side-channel)에서 다룹니다.

## 서명이 차지하는 자리

서명 검증은 공짜가 아닙니다. `build.sh`가 마지막에 찍는 크기에서 해시만 보는 `rom1`은 3,736바이트이고, 서명을 보는 `rom2`는 초기값 데이터까지 23,292바이트입니다. P-256 검증에 필요한 것만 켜고 `-Os`로 빌드해도 약 19 KB가 늘었습니다. 이미지에는 서명과 공개키 자리도 필요합니다. 크기는 `sizes.sh`로 쟀습니다(OpenSSL 4.1.1, 1 KB 파일). DER 길이는 1,000번 서명해서 나온 범위입니다.

| 알고리즘 | 서명 | 공개키(DER) | 공개키 본체 |
|---|---:|---:|---:|
| RSA-2048 PSS | 256 B | 294 B | 계수 256 B |
| RSA-3072 PSS | 384 B | 422 B | 계수 384 B |
| ECDSA P-256 | DER 69~72 B, 고정 길이 형식 64 B | 91 B | 65 B |
| ECDSA P-384 | DER 101~104 B, 고정 길이 형식 96 B | 120 B | 97 B |
| Ed25519 | 64 B | 44 B | 32 B |

**DER**(Distinguished Encoding Rules)는 값마다 종류와 길이를 붙여 적는 형식입니다. ECDSA 서명은 숫자 두 개인데, DER는 맨 앞 비트가 1이면 0을 한 바이트 붙이고 앞자리의 0은 지웁니다. 그래서 같은 키로 같은 파일에 1,000번 서명하면 길이가 흔들립니다. P-256에서 69바이트가 1번, 70바이트가 269번, 71바이트가 489번, 72바이트가 241번 나왔습니다.

처음 만든 서명이 71바이트였다고 자리를 71바이트로 잡으면 네 번 가운데 한 번은 넘칩니다. 시험대의 헤더는 최대 길이인 72바이트를 잡고 실제 길이를 `sig_len`에 적습니다. 길이가 늘 같은 64바이트 형식을 쓰면 이 칸이 필요 없습니다.

ECDSA로 서명하는 쪽에서는 난수가 중요합니다. 서명마다 쓰는 난수가 조금만 치우쳐도 개인키를 노리는 [공격으로 이어질 수 있습니다](https://www.rfc-editor.org/rfc/rfc6979#section-1). 난수를 믿기 어려운 장비라면 같은 RFC 6979의 결정적 방식을 씁니다. 검증만 하는 보드에는 난수가 필요 없습니다.

Ed25519를 고른다면 API가 해시가 아니라 메시지 전체를 받는다는 점이 다릅니다. 표준에는 SHA-512로 미리 해시하는 별도 방식인 [Ed25519ph](https://www.rfc-editor.org/rfc/rfc8032#section-5.1)가 있고, MCUboot처럼 이미지의 해시를 메시지로 삼아 [보통 Ed25519로 서명하는](https://github.com/mcu-tools/mcuboot/blob/v2.1.0/scripts/imgtool/keys/ed25519.py#L105-L107) 부트로더도 있습니다. 두 서명은 서로 통하지 않으므로 서명하는 쪽과 검증하는 쪽이 같은 방식을 써야 합니다. 다만 선택지는 대개 부트 ROM이 먼저 정해 놓습니다.

## 다음 단계로 잇기

부트 ROM이 확인한 것은 바로 다음 이미지 하나입니다. 그 이미지가 다시 커널이나 앱을 켠다면 같은 질문이 되풀이됩니다. 규칙은 하나입니다. **다음 단계를 판정할 키나 해시가 앞 단계가 이미 검증한 데이터 안에 있어야 합니다.** 이렇게 이어진 것을 신뢰 사슬(chain of trust)이라고 합니다.

사슬이라는 말 때문에 한 줄로 늘어선 모양을 떠올리기 쉽지만 실제로는 갈라집니다. Cortex-A 보드에서 많이 쓰는 참조 펌웨어인 **TF-A**(Trusted Firmware-A)가 그렇습니다. 아래는 64비트(AArch64) 구성이고, 32비트(AArch32)에는 BL31이 없습니다. 그림의 루트 공개키를 TF-A 문서는 **ROTPK**(Root of Trust Public Key)라고 부릅니다. 그림에서 BL2에서 나가는 화살표가 세 개라는 점을 보세요.

![TF-A의 검증 관계. 바꿀 수 없는 저장소의 루트 공개키 해시가 BL1과 BL2의 기준이 된다. BL1은 BL2를 검증하고, BL2가 BL31, BL32, BL33을 모두 검증한다](/images/blog/embedded-security/diagrams/ch02-tfa-branch.svg)

BL31이 U-Boot(BL33)보다 먼저 실행되지만, U-Boot를 검증하는 것은 BL31이 아니라 [BL2입니다](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/da738d5eae93af342fdc4995dd3c05acb4c9d757/docs/design/trusted-board-boot.rst#L209-L261). 실행 순서와 검증 순서를 같은 것으로 여기면 엉뚱한 단계에서 키를 찾게 됩니다. 어느 단계든 검증에 실패하면 시스템은 멈춥니다. 각 단계가 하는 일은 [BSP Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone#bl-단계-모델)에, 이 사슬을 QEMU에서 켜고 끊어 보는 과정은 [Bootloader Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust)에 있습니다.

`rom2`의 구멍은 실제 사슬에서도 두 가지 모습으로 나타납니다.

- **누구나 아는 키를 고정합니다.** TF-A는 루트 공개키의 해시를 퓨즈 대신 BL1·BL2 이미지에 넣는 방식을 [개발 목적으로만](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/da738d5eae93af342fdc4995dd3c05acb4c9d757/docs/design/trusted-board-boot.rst#L38-L46) 허용합니다. 이때 쓰는 개발용 키는 [개인키까지 소스 트리에 공개되어](https://github.com/TrustedFirmware-A/trusted-firmware-a/tree/da738d5eae93af342fdc4995dd3c05acb4c9d757/plat/arm/board/common/rotpk) 있습니다. 이 키로 출고하면 검증은 매번 성공하지만 누구나 서명할 수 있습니다.
- **키가 검증 범위 밖에 있습니다.** U-Boot가 커널을 확인할 공개키가 검증하지 않은 디바이스 트리에 있으면, 그 파일만 바꿔 공격자의 커널을 켤 수 있습니다. [Bootloader Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust#체인이-끊긴-자리--fit-공개키는-어디-있나)에서 그 장면을 볼 수 있습니다.

사슬은 커널에서 끝나지 않습니다. 커널을 검증했어도 루트 파일시스템을 확인하지 않으면, SD 카드를 꺼내 시작 스크립트 한 줄을 고치는 것으로 충분합니다. Linux에서는 dm-verity가 블록을 읽을 때마다 해시를 확인합니다. 이때도 기준이 되는 루트 해시가 서명된 이미지 안에 있어야 합니다.

## 실제 칩에서는 무엇이 그 자리에 있나

시험대의 부품이 실제 칩에서는 어떤 이름인지 맞춰 봅니다. 세 칩 모두 부트 ROM이 첫 이미지를 검증하고, 공개키의 해시를 퓨즈에 둡니다. 퓨즈를 문서에 따라 eFuse나 **OTP**(One-Time Programmable) 메모리라고 부릅니다.

| 시험대 | i.MX 6·7·8M (HABv4) | ESP32-C3 (Secure Boot V2) | RP2350 (Arm 코어) |
|------|------|------|------|
| 서명 방식 | RSA | RSA-3072 PSS(서명에 난수를 섞는 형식) | ECDSA secp256k1(P-256과 다른 곡선) |
| `key_hash` | `SRK_HASH[255:0]`. 공개키를 4개까지 담은 표의 해시 하나 | eFuse 키 블록. 공개키마다 하나씩 3개까지 | `BOOTKEY0`~`BOOTKEY3`. 쓸 키는 `BOOT_FLAGS1.KEY_VALID`에도 표시 |
| `enforce` | `SEC_CONFIG[1]` | `SECURE_BOOT_EN` | `CRIT1.SECURE_BOOT_ENABLE` |
| `min_version` | 아래 안내에는 없음. 다음 단계에서 따로 구현 | 앱만. 부트로더 옵션을 켜면 eFuse와 비교 | 이미지에 롤백 버전이 있으면 ROM이 OTP의 값과 비교 |
| 새어 나간 키 폐기 | 아래 안내에는 없음 | `KEY_REVOKE0`~`2` | `BOOT_FLAGS1.KEY_INVALID` |
| 디버그 잠금 | `SJC_DISABLE`, `JTAG_SMODE` | 기본 설정이면 첫 부팅 때 부트로더가 JTAG을 끔 | `CRIT1.DEBUG_DISABLE`, `SECURE_DEBUG_DISABLE` |

근거는 U-Boot v2024.04의 [HABv4 소개](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/introduction_habv4.txt#L228-L240)와 [i.MX 6·7 안내](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx6_mx7_secure_boot.txt#L240-L325), ESP-IDF v5.4.2의 [Secure Boot V2](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/secure-boot-v2.html)와 [OTA](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/system/ota.html#anti-rollback) 문서, [RP2350 데이터시트](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf)(2026-11-19판) §5.1.8~5.1.11, §5.10.1, §10.5입니다.

표에서 가장 먼저 볼 줄은 `enforce`입니다. 이 비트를 굽기 전에는 서명, 키, 버전 검사에 걸린 이미지도 그대로 실행됩니다. 시험대에서 강제 비트가 0인 퓨즈로 `rekey`를 부팅해 보면 이렇습니다.

```bash
FUSES=fuses-open.bin bash boot.sh rom6.elf rekey.img
```

```text
ROM: bad public key, but the enforce fuse is not set
app: NOT OURS
```

서명까지 해 놓고 이 비트를 굽지 않은 채 출고하면 정상 이미지는 잘 켜지므로 아무도 눈치채지 못합니다. 디버그 잠금도 마찬가지입니다. 디버거가 열려 있으면 검증이 끝난 RAM을 고쳐 쓸 수 있습니다.

### NXP HABv4 — i.MX의 부트 ROM이 하는 검증

**HAB**(High Assurance Boot)는 i.MX의 부트 ROM에 들어 있는 검증 기능입니다. U-Boot 문서는 4판인 HABv4를 지원하는 칩으로 i.MX 50, 53, 6, 7, 8M, 8MM을 [듭니다](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/introduction_habv4.txt#L14-L15). i.MX 8과 8X는 [AHAB이라는 다른 방식](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/ahab/guides/mx8_mx8x_encrypted_boot.txt#L1-L28)을 쓰므로 절차를 섞지 않습니다.

시험대와 가장 다른 점은 키가 한 단계 더 있다는 것입니다.

| 키 | 서명하는 것 | 두는 곳 |
|----|------|------|
| **SRK**(Super Root Key) | 아래 두 키 | 공개키는 이미지에, 표의 해시는 퓨즈에. 최대 4개 |
| CSF 키 | 검증 명령을 담은 **CSF**(Command Sequence File) | 인증서(SRK가 서명한 공개키)를 CSF에 담음 |
| IMG 키 | 부트 이미지 | 인증서를 CSF에 담음 |

평소에는 CSF 키와 IMG 키로 서명하고, SRK의 개인키는 따로 보관할 수 있습니다. HAB v4.1.2부터는 SRK 하나로 둘 다 인증해 부팅 시간을 줄이는 [구성도](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/introduction_habv4.txt#L191-L200) 있습니다.

서명은 NXP의 **CST**(Code Signing Tool)가 만듭니다. 처음 쓸 때 헷갈리는 곳은 결과물입니다.

```bash
./cst -i csf_uboot.txt -o csf_uboot.bin                     # signature block only
cat u-boot-dtb.imx csf_uboot.bin > u-boot-signed.imx        # this one goes to the boot media
```

`cst`의 출력은 서명 블록이지 부팅할 이미지가 아닙니다. 입력 파일 `csf_uboot.txt`의 `Authenticate Data` 명령에는 서명할 범위와 적재 주소를 적는데, 여기서 빠진 영역은 시험대의 "서명이 덮는 범위" 밖에 남습니다. 두 명령은 [U-Boot 안내 1.4절](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx6_mx7_secure_boot.txt#L108-L129)의 것입니다. 퓨즈의 bank와 word가 칩마다 어떻게 다른지, ROM이 남긴 기록을 어떻게 읽는지는 [Bootloader Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp#hab-secure-boot--srk-해시를-fuse에-굽는다)에서 다룹니다.

### ESP32-C3와 RP2350에서 다른 점

ESP32-C3에서는 ROM이 부트로더를, 부트로더가 앱을 같은 방식으로 검증합니다. 칩 리비전 ECO3부터 지원합니다. 키를 폐기하는 방식 가운데 aggressive는 서명 검증에 실패한 키를 곧바로 폐기합니다. 문서는 이 설정으로 모든 키가 폐기되면 장치가 영구히 못 쓰게 될 수 있다고 경고합니다. 쓰지 않는 해시 자리도 폐기해 두어야 공격자가 자기 키를 나중에 등록하지 못합니다.

`rom5`에서 본 틈은 여기에도 있습니다. 문서는 플래시 암호화 없이 Secure Boot만 켜면 검증이 끝난 뒤 플래시 내용을 바꾸는 공격이 가능하므로 [둘을 함께 쓰라고](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/secure-boot-v2.html#secure-boot-flash-encryption) 권합니다. 양산에서는 빌드 PC에 개인키를 두지 않도록 `CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES`를 끄고, 따로 둔 서명 서버에서 `espsecure.py`로 [서명합니다](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/secure-boot-v2.html#remote-signing-of-images). 예비 키까지 두 번 서명하는 명령과 굽기 전에 확인할 순서는 [ESP32-C3 보안 편](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security#1-예비-서명-키를-지금-등록합니다)에 있습니다.

RP2350의 ROM은 `rom6`과 가장 비슷합니다. 키 해시와 카운터를 모두 ROM이 확인합니다. 다만 카운터는 이미지에 롤백 버전을 넣었을 때만 쓰이고, 데이터시트는 1부터 시작하라고 권합니다(§5.1.11). 더 높은 버전이 부팅에 성공하면 ROM이 카운터를 올립니다. 이것은 앱이 제대로 돈다는 뜻이 아닙니다. 앱을 먼저 시험해 보고 올리려면 시험 부팅(Try before you buy)을 씁니다. 앱이 `explicit_buy()`를 부를 때 카운터가 올라가므로(§5.4.8.4) [Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)의 확정과 같은 자리입니다.

칩 리비전도 확인합니다. A2와 A3에는 플래시 바꿔치기와 전압 흔들기를 정확한 때에 합쳐 서명 검사를 피하는 결함이 있고, A4의 ROM에서 고쳐졌습니다(부록의 RP2350-E24). 카운터는 1로 바뀐 가장 높은 비트의 자리로 셉니다. 퓨즈는 0에서 1로만 바뀌므로 이렇게 세면 값이 내려갈 수 없습니다.

### STM32의 RDP는 서명 검증이 아니다

STM32를 쓰면서 "RDP를 켰으니 Secure Boot가 된다"고 말하는 경우가 있습니다. **RDP**(Read-out Protection)는 디버거가 플래시를 읽고 쓰는 것을 막는 설정입니다. STM32L5라면 Level 0, 0.5, 1, 2에 [`0xAA`, `0x55`, `0xBB`, `0xCC`](https://github.com/STMicroelectronics/stm32l5xx-hal-driver/blob/8a45ae313e26ff92273fbaee75275b191c3bb81e/Inc/stm32l5xx_hal_flash.h#L278-L283)를 쓰고, Level 2로 올리면 1이나 0으로 돌아갈 수 없습니다. Level 1에서도 디버거가 연결된 동안에는 플래시를 [지우거나 쓸 수 없습니다](https://github.com/STMicroelectronics/stm32l5xx-hal-driver/blob/8a45ae313e26ff92273fbaee75275b191c3bb81e/Src/stm32l5xx_hal_flash_ex.c#L846-L849).

RDP는 플래시의 코드가 누구의 것인지 묻지 않습니다. 앱의 업데이트 버그로 플래시가 바뀌었다면 Level 2로 잠근 칩도 그 코드를 그대로 실행합니다. 이미지를 확인하려면 [MCUboot](/blog/embedded/embedded-security/chapter06-ota-update) 같은 검증 부트로더를 플래시 앞쪽에 두어야 합니다. 이때는 그 부트로더가 시험대의 ROM 자리를 맡으므로, 부트로더와 그 안의 공개키가 있는 영역에 쓰지 못하게 막는 것이 전제 조건입니다. RDP는 그 전제를 디버거 쪽에서 지켜 주는 부품인데, Level 2일 때만 그렇습니다. Level 1은 디버거로 Level 0까지 내릴 수 있습니다. 플래시가 모두 지워지므로 우리 코드는 새지 않지만, 빈 칩에 다른 부트로더를 넣을 수 있습니다. 쓰기 보호도 Level 2가 아니면 풀 수 있습니다([AN5156](https://www.st.com/resource/en/application_note/an5156-introduction-to-security-for-stm32-mcus-stmicroelectronics.pdf) Rev 15 §6.2).

> ⚠️ STM32L5의 Level 2는 되돌릴 수 없고, 고장으로 돌아온 보드를 디버거로 조사할 수 없게 됩니다. 업데이트와 복구가 앱과 부트로더만으로 되는지 확인한 뒤에 올립니다.

### 퓨즈를 굽기 전에

> ⚠️ **퓨즈는 되돌릴 수 없습니다.** 키 해시를 한 비트라도 틀리게 굽고 강제 비트까지 구우면, 그 칩은 우리가 서명한 이미지도 영원히 거부합니다. U-Boot 안내도 SRK 해시가 틀린 칩은 [부팅하지 않는다고](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx6_mx7_secure_boot.txt#L137-L144) 경고합니다. 그래서 이 글에는 굽는 명령을 싣지 않습니다.

흔한 실수 하나를 시험대에서 만들어 봅니다. `fuses-swapped.bin`은 맞는 해시를 4바이트마다 거꾸로 적은 것입니다. 도구는 바이트 순서로 보여 주고 퓨즈는 32비트 단위로 굽는 칩에서 나올 만한 실수입니다.

```bash
FUSES=fuses-swapped.bin bash boot.sh rom6.elf good.img
openssl pkey -in ours.pem -pubout -outform DER | tail -c 65 | openssl dgst -sha256
xxd -p -c 32 -l 32 fuses.bin
xxd -p -c 32 -l 32 fuses-swapped.bin
```

```text
ROM: bad public key, stop
SHA2-256(stdin)= 356926a83eb19d0b31fd23d5fc10cf5e815c137562188c9a898cc71de7c6a03b
356926a83eb19d0b31fd23d5fc10cf5e815c137562188c9a898cc71de7c6a03b
a82669350b9db13ed523fd315ecf10fc75135c819a8c18621dc78c893ba0c6e7
```

진짜 서명이 붙은 `good.img`가 거부됐습니다. 시험대에서는 파일을 고치면 되지만 실물이라면 버려야 합니다. 해시 값은 키마다 다르므로 자기 키에서는 다른 숫자가 나옵니다.

굽기 전에 다음 순서로 확인합니다. 키 해시를 굽는 것부터 이미 되돌릴 수 없으므로, 1번부터 4번까지는 아무것도 굽지 않고 끝냅니다.

1. **구울 값을 다른 경로로 다시 계산합니다.** 실제 양산용 공개키에서 출발해 비교합니다. 위의 명령은 시험대의 65바이트 공개키용이므로 그대로 쓰지 않습니다. i.MX는 공개키 하나가 아니라 SRK 표를 해시하고, U-Boot 안내 1.5절은 `srktool`이 만든 `SRK_1_2_3_4_fuse.bin`을 32비트씩 읽어 구울 값을 뽑습니다. ESP32-C3는 공개키와 미리 계산한 값까지 776바이트를 해시합니다.
2. **칩 이름과 퓨즈 위치를 문서에서 다시 찾습니다.** 같은 i.MX라도 6과 7의 위치가 다릅니다.
3. **키가 양산용인지, 개인키를 잃지 않는지 확인합니다.** 개발용 키의 해시를 구우면 개발 PC가 뚫리는 날 제품도 뚫립니다. 개인키를 잃으면 새 이미지를 낼 수 없습니다. 보관 방법은 [BSP Ch 20](/blog/embedded/bsp/chapter20-production#서명-키를-꺼낼-수-없게-둔다)에 있습니다.
4. **빌드가 스스로 굽지 않는지 봅니다.** ESP-IDF에서 Secure Boot를 켜고 빌드한 부트로더는 유효한 파티션 표와 앱까지 올라가 있으면 첫 부팅 때 eFuse를 직접 굽습니다. 설정만 시험해 보려던 보드가 그 자리에서 잠깁니다.
5. **버려도 되는 보드에 키 해시만 굽고, 강제하지 않은 채 통과를 봅니다.** i.MX라면 U-Boot의 `hab_status`가 `No HAB Events Found!`를 내야 합니다. ESP32-C3의 ROM은 Secure Boot를 켜기 전에는 서명을 보지 않으므로 이 단계가 없습니다. PC에서 `idf.py secure-verify-signature`로 서명을 확인하고 7번으로 갑니다.
6. **실패도 봅니다.** 한 비트를 바꾼 이미지와 다른 키로 서명한 이미지에서 실패가 기록되는지 확인합니다. 정상 이미지만 넣어 보면 검증이 아예 돌지 않는 상태와 구별되지 않습니다.
7. **그 보드에서 강제 비트까지 굽고 끝까지 해 봅니다.** 정상 이미지는 켜지고 6번의 이미지는 거부되는지 확인하고 나서 다음 보드로 넘어갑니다.

키 해시 자리가 여럿인 칩이라면 예비 키의 해시도 함께 넣습니다. 자리가 하나뿐이면 개인키가 새어 나갔을 때 이미 판 장치의 기준을 바꿀 방법이 없습니다. ESP32-C3에서는 부트로더도 [예비 키까지 함께 서명해서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/secure-boot-v2.html#multiple-keys) 출고합니다. 첫 키로만 서명했다면 그 키를 폐기한 순간 부트로더가 거부됩니다.

## 자기 보드를 점검하는 순서

부팅 로그와 소스, 칩 문서를 펴 놓고 전원이 들어온 순간부터 따라갑니다. 앞의 답이 "아니오"이면 뒤의 항목은 아직 의미가 없으므로 위에서부터 고칩니다.

> ⚠️ 2, 6, 8번은 일부러 틀린 이미지를 넣는 시험입니다. 디버그 포트와 직렬 부팅이 모두 닫힌 보드라면 원래 이미지를 다시 쓸 길이 없을 수 있습니다. 출고 설정과 똑같이 잠근 시험용 보드에서 하고, 원래 이미지로 돌아가는 방법을 먼저 확인합니다.

| # | 질문 | 확인하는 방법 |
|:---:|------|------|
| 1 | 맨 처음 실행되는 검증 코드는 바꿀 수 없는가 | ROM인지 플래시인지 봅니다. 플래시라면 쓰기 보호가 실제로 걸렸는지 읽어 봅니다 |
| 2 | 검증이 강제되고 있는가 | 출고 상태의 보드에 서명 없는 이미지를 넣어 거부되는지 봅니다 |
| 3 | 단계마다 다음 단계를 판정하는 키는 어디서 왔는가 | 퓨즈 또는 앞 단계가 검증한 이미지 안이어야 합니다. 개발용 키인지도 봅니다 |
| 4 | 검증하기 전에 쓰는 입력은 무엇인가 | 길이, 적재 주소, 서명 길이, 부팅 설정, U-Boot 환경 변수, 디바이스 트리를 적고 범위 확인을 찾습니다 |
| 5 | 검증한 바이트와 실행하는 바이트가 같은가 | 검증 뒤에 플래시를 다시 읽는 코드가 있는지 찾습니다 |
| 6 | 버전도 서명 범위 안에 있는가, 비교할 값은 앱이 못 바꾸는 곳에 있는가 | 버전 숫자만 고친 옛 이미지와 고치지 않은 옛 이미지를 넣어 봅니다 |
| 7 | 디버그 포트와 다른 부팅 경로가 닫혔는가 | JTAG·SWD 접속과 USB·UART 부팅을 시도합니다 |
| 8 | 실패하면 어떻게 되는가 | 한 비트를 바꾼 이미지를 넣고 끝까지 지켜봅니다 |

4번에서 놓치기 쉬운 것이 환경 변수입니다. 서명된 커널을 켜는 U-Boot라도 환경의 [`verify=n`](/blog/embedded/bootloader/chapter16-verified-boot#서명이-막지-못하는-것) 한 줄에 검사를 건너뛰는 버전이 있습니다.

8번은 미리 정해 두지 않으면 현장에서 정해집니다. 선택지는 멈추기, 다른 슬롯의 이미지 확인하기, 복구 모드로 들어가기입니다. TF-A의 기본 순서는 멈추는 것이고, ESP32-C3의 부트로더는 검증되는 다른 앱을 찾습니다. 어느 쪽을 골라도 복구 이미지 역시 같은 검증을 거쳐야 합니다. 복구 경로에 검사가 없으면 공격자는 일부러 실패를 만들고 그 길로 들어옵니다. 재부팅만 되풀이하게 두면 원인을 알 수 없으므로 실패한 이유를 남깁니다.

처음부터 만든다면 순서는 이렇습니다. 공개키 고정과 강제 비트가 먼저입니다. 이 둘이 없으면 서명 검증은 통과 도장을 찍어 주는 코드일 뿐입니다. 다음이 길이 확인과 복사한 뒤 검증이고, 카운터는 업데이트를 내보내기 전까지 갖춥니다.

## 막는 부팅과 기록하는 부팅

여기까지는 모두 틀린 이미지를 막는 이야기였습니다. **측정 부팅**(measured boot)은 다른 질문에 답합니다. "지금 이 장치에서 무엇이 실행됐는가"입니다. 막는 부팅이 문을 지키는 경비원이라면 기록하는 부팅은 출입 기록부입니다. 누구든 들여보내지만 지울 수 없게 적어 둡니다.

`rom0`은 서명과 키를 보지 않고 기록만 하는 ROM입니다. `rom6`처럼 길이를 확인하고 RAM에 복사한 뒤, 그 복사본의 해시를 이전 기록에 이어 붙이고 다시 해시해서 앞 4바이트를 찍습니다. 플래시를 재고 나서 다시 읽어 실행하면 기록에는 진짜가 남고 가짜가 실행되므로, 여기서도 잰 바이트를 그대로 실행해야 합니다.

```bash
bash boot.sh rom0.elf good.img
bash boot.sh rom0.elf rekey.img
```

```text
ROM: record 0x0856f7eb...
app: ours, version 2
ROM: record 0x620b403b...
app: NOT OURS
```

공격자의 코드가 그대로 실행됐습니다. 대신 기록이 다릅니다. 이 값을 받아 보는 서버가 `0x0856f7eb…`를 알고 있다면 이 장치에 비밀을 주지 않을 수 있습니다. 다만 값만 받아서는 안 됩니다. 공격자의 코드도 진짜 이미지의 숫자를 보낼 수 있기 때문입니다.

기록을 앱이 고칠 수 있으면 의미가 없으므로 따로 지켜 주는 부품이 필요합니다. PC와 서버에서는 **TPM**(Trusted Platform Module)의 **PCR**(Platform Configuration Register)이 그 일을 합니다. PCR에는 값을 쓸 수 없고, 방금 `rom0`이 한 것처럼 이전 값에 이어 해시하는 extend만 할 수 있습니다. 서버는 자기가 보낸 난수와 함께 TPM이 서명한 기록(quote)을 받아 확인합니다.

<details>
<summary>소프트웨어 TPM으로 같은 값 확인하기, Linux에서 재는 범위</summary>

소프트웨어 TPM으로 같은 값이 나오는지 확인합니다. Debian 13에서 swtpm 0.7.1과 tpm2-tools 5.7을 썼습니다. `D`는 `xxd -s 16 -l 32 -p -c 32 good.img`로 뽑은 값입니다. 컴파일러가 다르면 앱의 바이트가 달라져 다른 값이 나옵니다.

```bash
sudo apt install swtpm tpm2-tools
mkdir -p /tmp/tpm
swtpm socket --tpm2 --tpmstate dir=/tmp/tpm --server type=tcp,port=2321 \
  --ctrl type=tcp,port=2322 --flags not-need-init,startup-clear --daemon
export TPM2TOOLS_TCTI=swtpm:port=2321
D=833f83ff94ad7cc3692d466d54fe34c2a1fcb7114a675d6120ac40467d4724e1   # digest in good.img
tpm2_pcrextend 16:sha256=$D; tpm2_pcrread sha256:16
tpm2_pcrextend 16:sha256=$D; tpm2_pcrread sha256:16
tpm2_pcrreset 16
tpm2_pcrreset 0
```

```text
  sha256:
    16: 0x0856F7EB9D7DD5F920BEA64B71DC78FD8EAF2F8CA600A2E4253F84CB64EEAEA9
  sha256:
    16: 0xE7F7AC9C54430D69F5479DC29B950FB5714512B6F2AE951ED31C40E1FD812D8F
...
ERROR: Esys_PCR_Reset(0x907) - tpm:warn(2.0): bad locality
ERROR: Could not reset PCR index: 0
...
```

첫 값의 앞부분 `0856F7EB`가 `rom0`의 기록과 같습니다. 같은 해시를 한 번 더 넣으면 값이 또 달라지므로, PCR은 무엇이 어떤 순서로 실행됐는지를 담습니다.

마지막 두 명령은 PCR의 성격 차이를 보여 줍니다. 디버그용인 16번은 지워지지만 0번은 거부됩니다. swtpm이 쓰는 라이브러리는 0~15번을 [명령으로는 지울 수 없게](https://github.com/stefanberger/libtpms/blob/v0.9.2/src/tpm2/PCR.c#L74-L92) 정해 두었고, 0으로 돌아가는 때는 TPM이 다시 시작할 때입니다. 부팅 기록을 운영체제가 지울 수 있다면 공격자도 지울 수 있기 때문입니다.

기록하는 부팅은 재지 않은 것을 말해 주지 않습니다. Linux에서 실행 파일까지 재고, TPM이 있으면 PCR(기본은 10번)에도 기록하는 기능은 **IMA**(Integrity Measurement Architecture)인데, 기본 상태의 Debian 13(커널 6.12.122)에서 `/sys/kernel/security/ima/ascii_runtime_measurements`를 열면 `boot_aggregate` 한 줄뿐입니다. IMA는 켜져 있지만 무엇을 잴지 정한 정책이 없어서입니다. 실행 파일까지 재려면 커널 명령줄에 `ima_policy=tcb` 같은 정책을 줍니다.

</details>

| | 막는 부팅 | 기록하는 부팅 |
|------|------|------|
| 틀린 이미지 | 실행하지 않음 | 실행하고 기록함 |
| 판단하는 곳 | 장치 안의 ROM과 부트로더 | 기록을 받아 보는 서버, 또는 기록이 맞을 때만 비밀을 내주는 TPM |
| 필요한 것 | 퓨즈의 키 해시 | 지울 수 없는 기록 장치, 맞는 값의 목록 |
| 혼자서는 못 하는 일 | 무엇이 실행됐는지 밖에 증명하기 | 공격자의 코드를 멈추기 |

둘은 서로를 대신하지 않습니다. 서버와 말하지 않는 MCU 제품이라면 막는 부팅부터 만듭니다. 기록하는 부팅은 원격에서 장치 상태를 확인해야 할 때 더합니다.

## 이 글이 확인한 범위

부팅 결과는 QEMU 11.2.0, Arm GNU 툴체인 14.2.Rel1, OpenSSL 4.1.1, Python 3.15.3에서 얻었습니다. 시험대가 보여 주는 것은 검사의 순서와 빠졌을 때의 결과입니다. `swap`은 두 번째로 읽을 때 다른 메모리를 내주는 코드로 흉내 냈습니다. 실제 칩의 부트 ROM이 어떻게 구현됐는지, 퓨즈가 정말 바뀌지 않는지, 전압이나 클록을 흔들어도 견디는지는 시험하지 않았습니다. 칩별 표와 CST 명령은 공개 문서에서 옮긴 것이고 보드에서 실행하지 않았습니다. 소프트웨어 TPM도 PCR의 계산만 보여 줄 뿐 실물 TPM의 보호를 보여 주지는 않습니다.

실제 부트 ROM이 하는 일 가운데 카운터 올리기, 키 폐기, 다른 슬롯과 복구 부팅, 디버그 잠금, 넘겨주기 전의 RAM 지우기와 퓨즈 잠금은 시험대에 없습니다. 시험대의 ROM은 배우기 위한 코드이므로 제품에는 칩의 부트 ROM이나 검증된 부트로더를 씁니다.

## 정리

- 보드가 코드를 믿는 근거는 플래시 안에 있을 수 없습니다. 공개키의 해시와 최소 버전처럼 작은 값을 바꿀 수 없는 곳에 두고, 플래시의 모든 것을 거기에 비추어 판정합니다.
- 해시는 손상을, 서명은 개인키 없는 변조를, 키 고정은 다른 사람의 서명을, 카운터는 취약한 옛 진짜를 막습니다. 시험대에서 뒤의 세 검사는 하나만 빠져도 바로 그 공격이 통과했습니다.
- 검사가 모두 있어도 검증한 뒤 플래시를 다시 읽거나 검증 전의 길이를 그대로 쓰면 뚫립니다.
- 퓨즈는 통과와 실패를 모두 본 뒤에 굽습니다. 강제 비트를 굽기 전까지 검사는 기록일 뿐이고, 틀린 해시를 구우면 그 칩은 끝입니다.

다음 편은 [Ch 3: MCU 크립토](/blog/embedded/embedded-security/chapter03-mcu-crypto)입니다. 여기서 라이브러리에 맡긴 SHA-256과 서명, 그리고 데이터를 숨기는 AES를 직접 부를 때 어디서 틀리는지 봅니다.

## 전체 코드

`check.c`는 본문에 있습니다. 나머지 파일은 아래와 같습니다.

<details>
<summary>부트 ROM: image.h, rom.c, semi.h, start.c, rom.ld, rom_crypto_config.h</summary>

```c title="image.h"
#include <stdint.h>

#define BODY      0x100u        /* the code starts here */
#define SLOT_SIZE 0x4000u       /* RAM reserved for the next stage */
#define MAGIC     0x31544253u   /* "SBT1" */

struct header {                 /* first bytes of the flash image */
    uint32_t magic, length, version;    /* these 12 bytes are hashed too */
    uint32_t sig_len;
    uint8_t  digest[32];
    uint8_t  pubkey[65];        /* P-256 point, uncompressed */
    uint8_t  sig[72];           /* ECDSA, DER */
};

struct fuses {                  /* bits only go from 0 to 1 */
    uint8_t  key_hash[32];      /* SHA-256 of the public key */
    uint32_t min_version;       /* anti-rollback counter, raised in the field */
    uint32_t enforce;           /* 1: refuse images that fail a check */
};
```

```c title="rom.c"
#include <string.h>
#include "image.h"
#include "semi.h"
#include "mbedtls/sha256.h"
#include "mbedtls/ecdsa.h"

#define FUSES ((const struct fuses *)0x00300000)
extern uint8_t slot[SLOT_SIZE];             /* RAM the next stage runs from */

/* The flash chip. The attacker owns it, so a second read of the code
   may return other bytes than the first one. */
static void flash_read(uint32_t off, void *dst, uint32_t len)
{
    static unsigned pass;
    if (off == BODY) pass++;
    memcpy(dst, (const uint8_t *)(pass < 2 ? 0x21000000u : 0x21100000u) + off, len);
}

/* SHA-256 over magic, length, version and the code. The software version
   cannot fail; with a hardware engine, check every return value. */
static void image_digest(const struct header *h, uint8_t out[32])
{
    mbedtls_sha256_context c;
    mbedtls_sha256_init(&c);
    mbedtls_sha256_starts(&c, 0);
    mbedtls_sha256_update(&c, (const uint8_t *)h, 12);
#if LEVEL >= 5 || LEVEL == 0
    mbedtls_sha256_update(&c, slot, h->length);     /* the copy that will run */
#else
    uint8_t buf[256];
    for (uint32_t done = 0; done < h->length; done += sizeof buf) {
        uint32_t n = h->length - done;
        if (n > sizeof buf) n = sizeof buf;
        flash_read(BODY + done, buf, n);
        mbedtls_sha256_update(&c, buf, n);
    }
#endif
    mbedtls_sha256_finish(&c, out);
}

#if LEVEL >= 2
static int signature_ok(const struct header *h, const uint8_t digest[32])
{
    if (h->sig_len > sizeof h->sig) return 0;
    mbedtls_ecp_group g;
    mbedtls_ecp_point q;
    mbedtls_ecdsa_context k;
    mbedtls_ecp_group_init(&g);
    mbedtls_ecp_point_init(&q);
    mbedtls_ecdsa_init(&k);
    int rc = mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_SECP256R1);
    if (rc == 0) rc = mbedtls_ecp_point_read_binary(&g, &q, h->pubkey, sizeof h->pubkey);
    if (rc == 0) rc = mbedtls_ecp_check_pubkey(&g, &q);
    if (rc == 0) rc = mbedtls_ecp_set_public_key(MBEDTLS_ECP_DP_SECP256R1, &k, &q);
    if (rc == 0) rc = mbedtls_ecdsa_read_signature(&k, digest, 32, h->sig, h->sig_len);
    mbedtls_ecdsa_free(&k);
    mbedtls_ecp_point_free(&q);
    mbedtls_ecp_group_free(&g);
    return rc == 0;
}
#endif

#if LEVEL == 0
static void record(const uint8_t digest[32])
{
    static uint8_t pcr[64];                 /* old value (zero after reset), new digest */
    memcpy(pcr + 32, digest, 32);
    mbedtls_sha256(pcr, sizeof pcr, pcr, 0);
    say("ROM: record "); say_hex(__builtin_bswap32(*(uint32_t *)pcr)); say("...\n");
}
#endif

#include "check.c"

int main(void)
{
    struct header h;                    /* our own copy: later flash changes do not matter */
    flash_read(0, &h, sizeof h);
    const char *why = check(&h);
    if (why) {
        say("ROM: bad "); say(why);
        if (FUSES->enforce) { say(", stop\n"); stop(); }
        say(", but the enforce fuse is not set\n");
    }
#if LEVEL > 0 && LEVEL < 5
    flash_read(BODY, slot, h.length);               /* the second read */
#endif
    uint32_t *vector = (uint32_t *)slot;
    __asm volatile("msr msp, %0\n bx %1" :: "r"(vector[0]), "r"(vector[1]));
    for (;;) ;
}

void fault(uint32_t *frame)
{
    say("ROM: fault, pc = "); say_hex(frame[6]); say("\n"); stop();
}
```

```c title="semi.h"
/* Arm semihosting: QEMU prints for us */
#include <stdint.h>
static inline int semi(int op, const void *arg)
{
    register int r0 __asm("r0") = op;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}
static inline void say(const char *s) { semi(0x04, s); }        /* SYS_WRITE0 */
static inline void stop(void) { for (;;) semi(0x18, (void *)0x20026); }  /* exit */
static inline void say_hex(uint32_t v)
{
    char s[11] = "0x";
    for (int i = 0; i < 8; i++) s[2 + i] = "0123456789abcdef"[(v >> (28 - 4 * i)) & 15];
    say(s);
}
```

```c title="start.c"
#include <stdint.h>
#include <string.h>
#include <stddef.h>
extern uint32_t _stack, _data, _edata, _data_rom, _bss, _ebss;
int main(void);

void reset(void)
{
    memcpy(&_data, &_data_rom, (char *)&_edata - (char *)&_data);
    memset(&_bss, 0, (char *)&_ebss - (char *)&_bss);
    main();
}

__attribute__((naked)) static void hardfault(void)
{
    __asm("mrs r0, msp\n b fault");
}

__attribute__((section(".vectors"), used))
static const void *const vectors[] = { &_stack, reset, 0, hardfault };

void *_sbrk(ptrdiff_t n)                    /* heap for Mbed TLS big numbers */
{
    static char heap[16384];
    static size_t used;
    if (used + n > sizeof heap) return (void *)-1;
    used += n;
    return heap + used - n;
}
```

```text title="rom.ld"
ENTRY(reset)
MEMORY {
  ROM  (rx)  : ORIGIN = 0x00000000, LENGTH = 64K
  SLOT (rwx) : ORIGIN = 0x20000000, LENGTH = 16K   /* the next stage */
  RAM  (rw)  : ORIGIN = 0x20004000, LENGTH = 32K   /* the ROM's own data */
}
_stack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) *(.ARM.*) . = ALIGN(4); } > ROM
  .slot (NOLOAD) : { slot = .; . += LENGTH(SLOT); } > SLOT
  .data : { _data = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > ROM
  _data_rom = LOADADDR(.data);
  .bss (NOLOAD) : { _bss = .; *(.bss* COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
```

```c title="rom_crypto_config.h"
/* only what a P-256 signature check needs */
#define MBEDTLS_SHA256_C
#define MBEDTLS_BIGNUM_C
#define MBEDTLS_ECP_C
#define MBEDTLS_ECP_DP_SECP256R1_ENABLED
#define MBEDTLS_ECDSA_C
#define MBEDTLS_ASN1_PARSE_C
#define MBEDTLS_ASN1_WRITE_C
```

</details>

<details>
<summary>앱과 빌드: app.c, app.ld, build.sh</summary>

```c title="app.c"
#include "semi.h"
extern uint32_t _stack;
void reset(void) { say(MESSAGE "\n"); stop(); }
__attribute__((section(".vectors"), used))
static const void *const vectors[] = { &_stack, reset };
```

```text title="app.ld"
ENTRY(reset)
_stack = 0x20004000;
SECTIONS { . = 0x20000000; .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } }
```

```bash title="build.sh"
#!/bin/bash
# arm-none-eabi-gcc must be in PATH
set -e
CC="arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -ffunction-sections -fdata-sections -Wall"
M=mbedtls-3.6.8
SRC="bignum bignum_core constant_time ecp ecp_curves ecdsa sha256 asn1parse asn1write platform_util"
mkdir -p out
for f in $SRC; do
  $CC -I$M/include -DMBEDTLS_CONFIG_FILE='"rom_crypto_config.h"' -I. -c $M/library/$f.c -o out/$f.o
done
rom() {     # name, options
  $CC -I$M/include -DMBEDTLS_CONFIG_FILE='"rom_crypto_config.h"' -I. "${@:2}" \
    -nostartfiles -Wl,--gc-sections -T rom.ld rom.c start.c out/*.o -o "$1.elf"
}
for n in 0 1 2 3 4 5 6; do rom rom$n -DLEVEL=$n; done
app() {     # name, message
  $CC -DMESSAGE="\"$2\"" -nostdlib -T app.ld app.c -o "$1.elf"
  arm-none-eabi-objcopy -O binary "$1.elf" "$1.bin"
}
app app-v1  "app: ours, version 1 (known hole)"
app app-v2  "app: ours, version 2"
app app-evil "app: NOT OURS"
arm-none-eabi-size rom?.elf
```

</details>

<details>
<summary>이미지와 시험: image.py, boot.sh, matrix.sh, sizes.sh</summary>

```python title="image.py"
"""Pack, sign and damage flash images. The keys are for this lab only."""
import hashlib, struct, subprocess, sys

BODY, MAGIC = 0x100, 0x31544253

def openssl(*args, data=None):
    return subprocess.run(["openssl", *args], input=data, check=True, capture_output=True).stdout

def public_point(key):                      # last 65 bytes of the DER public key
    return openssl("pkey", "-in", key, "-pubout", "-outform", "DER")[-65:]

def pack(code, version, key, length=None):
    first = struct.pack("<III", MAGIC, len(code) if length is None else length, version)
    covered = first + code
    sig = openssl("dgst", "-sha256", "-sign", key, data=covered)
    head = first + struct.pack("<I", len(sig)) + hashlib.sha256(covered).digest()
    head += public_point(key) + sig
    return head.ljust(BODY, b"\xff") + code

def rehash(img):                            # anyone can do this: no key needed
    img[16:48] = hashlib.sha256(img[:12] + img[BODY:]).digest()
    return img

def save(name, img):
    open(name, "wb").write(img)

v1, v2, evil = (open(f"app-{n}.bin", "rb").read() for n in ("v1", "v2", "evil"))
good = pack(v2, 2, "ours.pem")
save("good.img", good)
save("old.img", pack(v1, 1, "ours.pem"))    # a real release, signed by us long ago

bit = bytearray(good); bit[BODY + 8] ^= 1
save("bit.img", bit)
save("rehash.img", rehash(bytearray(good[:4] + struct.pack("<I", len(evil)) + good[8:BODY] + evil)))
save("rekey.img", pack(evil, 2, "attacker.pem"))
bump = bytearray(open("old.img", "rb").read()); bump[8:12] = struct.pack("<I", 2)
save("bump.img", rehash(bump))
long = bytearray(good) + b"A" * (0xC000 - len(v2)); long[4:8] = struct.pack("<I", 0xC000)
save("long.img", rehash(long))

key_hash = hashlib.sha256(public_point("ours.pem")).digest()
save("fuses.bin", key_hash + struct.pack("<II", 2, 1))          # counter 2, enforce
save("fuses-open.bin", key_hash + struct.pack("<II", 2, 0))     # same, not enforced
swapped = b"".join(key_hash[i:i + 4][::-1] for i in range(0, 32, 4))
save("fuses-swapped.bin", swapped + struct.pack("<II", 2, 1))   # right key, wrong byte order
```

```bash title="boot.sh"
#!/bin/bash
# usage: boot.sh ROM.elf IMAGE [IMAGE seen by the second read]
qemu-system-arm -M mps2-an385 -display none -serial none -monitor none -semihosting \
  -kernel "$1" \
  -device loader,file="${FUSES:-fuses.bin}",addr=0x00300000,force-raw=on \
  -device loader,file="$2",addr=0x21000000,force-raw=on \
  -device loader,file="${3:-$2}",addr=0x21100000,force-raw=on 2>&1
```

```bash title="matrix.sh"
#!/bin/bash
# every attack against every ROM
printf '%-10s' image; for r in rom1 rom2 rom3 rom4 rom5 rom6; do printf '%-16s' $r; done; echo
row() {
  printf '%-10s' "$1"
  for r in rom1 rom2 rom3 rom4 rom5 rom6; do
    printf '%-16s' "$(bash boot.sh $r.elf "${@:2}" | sed -e 's/app: //' -e 's/ROM: //' -e 's/, stop//' -e 's/ (.*//' -e 's/, pc.*//')"
  done; echo
}
row good good.img
for i in bit rehash rekey old bump long; do row $i $i.img; done
row swap good.img rekey.img
```

```bash title="sizes.sh"
#!/bin/bash
# key and signature sizes; every key here is a throw-away
head -c 1024 /dev/urandom > fw.bin
key() { openssl genpkey -out "$1.pem" "${@:2}" 2>/dev/null; }
key rsa2048 -algorithm RSA -pkeyopt rsa_keygen_bits:2048
key rsa3072 -algorithm RSA -pkeyopt rsa_keygen_bits:3072
key p256 -algorithm EC -pkeyopt ec_paramgen_curve:P-256
key p384 -algorithm EC -pkeyopt ec_paramgen_curve:P-384
key ed25519 -algorithm ED25519
sign() { openssl pkeyutl -sign -inkey "$1.pem" -rawin -in fw.bin "${@:2}" | wc -c; }
PSS="-digest sha256 -pkeyopt rsa_padding_mode:pss"
for k in rsa2048 rsa3072 p256 p384 ed25519; do
  case $k in rsa*) o=$PSS;; p*) o="-digest sha256";; *) o=;; esac
  echo "$k: signature $(sign $k $o) B, public key $(openssl pkey -in $k.pem -pubout -outform DER | wc -c) B"
done
for k in p256 p384; do
  echo "$k, 1000 signatures (count, length):"
  for i in $(seq 1000); do sign $k -digest sha256; done | sort -n | uniq -c
done
```

</details>

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 플래시를 바꾸는 공격자를 어디까지 가정할지 정하는 자리
- [Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone) — 부팅이 끝난 뒤 검증된 코드끼리 나누는 경계
- [Ch 6: OTA 업데이트](/blog/embedded/embedded-security/chapter06-ota-update) — 카운터를 언제 올리고, 고장 난 새 이미지에서 어떻게 돌아오는지
- [Ch 9: 펌웨어 분석](/blog/embedded/embedded-security/chapter09-firmware-analysis) — 플래시를 읽은 사람이 이미지에서 무엇을 알아내는지
- [Bootloader Ch 16: Verified Boot](/blog/embedded/bootloader/chapter16-verified-boot) — U-Boot가 커널의 서명을 확인하는 단계
- [Bootloader Ch 23: BootROM·eFuse·OTP](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp) — i.MX의 ROM이 이미지를 찾고 HAB 결과를 남기는 과정
- [Bootloader Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — TF-A에서 커널까지 사슬을 잇고 끊어 보는 실험
- [BSP Ch 20: 양산](/blog/embedded/bsp/chapter20-production) — 서명 키를 꺼낼 수 없게 두고 라인에서 기록하는 방법
