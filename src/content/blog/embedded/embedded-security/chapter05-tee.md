---
title: "OP-TEE — CA·TA 호출과 보안 저장소의 신뢰 경계"
slug: "embedded/embedded-security/chapter05-tee"
date: 2026-05-21T09:05:00
description: "OP-TEE 4.5.0의 보안 저장소에 넣은 값을 Linux 쪽에서 되돌리거나 다른 장치에서 읽을 수 있는지, 실제 저장소 코드를 돌려 확인하고 출고 전에 바꿀 설정을 정합니다."
tags: [TEE, OP-TEE, GlobalPlatform]
series: "Embedded Security"
seriesOrder: 5
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **OP-TEE를 가져다 빌드하기만 해서는 저장한 값을 숨기지도, 되돌리기를 막지도 못합니다.** 암호화와 무결성 검사는 동작하지만, 그 뿌리인 장치 고유 키와 되돌릴 수 없는 카운터는 플랫폼이 채워야 하는 빈 자리입니다. 출고 전에 그 자리가 채워졌는지 확인합니다.

Linux 장치에 OP-TEE를 넣고, 받아들일 정책의 최소 버전을 보안 저장소에 기록했습니다. 지금 값은 8입니다. 공격자가 Linux의 root 권한을 얻었습니다. **이 값을 7로 되돌리거나, 저장된 내용을 다른 장치에서 읽을 수 있을까요?**

[Ch 4](/blog/embedded/embedded-security/chapter04-trustzone)는 secure world로 들어가는 경계를 두드려 봤습니다. 이 장은 경계 안에서 만든 값이 **경계 밖의 파일로 나간 뒤**를 봅니다. OP-TEE OS 4.5.0의 저장소 소스를 개발 PC에서 그대로 컴파일하고, 공격자처럼 파일을 바꿔 가며 결과를 확인합니다.

## 호출은 들어가고, 파일은 나옵니다

OP-TEE는 secure world에서 도는 작은 OS입니다. 그 위의 프로그램을 TA(Trusted Application)라고 하고, TA에 일을 맡기는 Linux 프로그램을 CA(Client Application)라고 합니다.

![CA의 요청은 Linux 드라이버와 EL3 monitor를 거쳐 OP-TEE OS와 TA로 들어간다. TA의 저장 요청은 OP-TEE OS에서 Linux의 tee-supplicant로 나와 /data/tee의 암호화된 파일이 된다](/images/blog/embedded-security/diagrams/ch05-optee-arch.svg)

그림의 `SMC`(Secure Monitor Call)는 secure world로 들어가는 명령입니다. EL(Exception Level)은 CPU의 권한 단계로, 숫자가 클수록 권한이 크고 앞에 S가 붙으면 secure world의 단계입니다([Ch 4](/blog/embedded/embedded-security/chapter04-trustzone#cortex-a에서는-답이-어떻게-달라지나)).

실선이 호출입니다. CA가 `TEEC_OpenSession()`으로 TA의 UUID(TA마다 붙은 고유 번호)를 지정하면 OP-TEE가 TA를 올리고, `TEEC_InvokeCommand()`로 명령을 보냅니다. 붉은 점선이 저장입니다. OP-TEE에는 파일시스템이 없어서, 암호화한 데이터를 Linux 쪽 데몬 `tee-supplicant`에 넘겨 `/data/tee`에 쓰게 합니다. 이 파일을 지우고, 복사하고, 옛것으로 바꾸는 일은 Linux의 root가 할 수 있습니다. 따라서 저장소의 안전은 파일 권한이 아니라 암호에 달려 있습니다.

저장 위치는 둘입니다.

| 저장 ID | 실제 위치 | 켜는 법 |
|---|---|---|
| `TEE_STORAGE_PRIVATE_REE` | Linux의 파일 | `CFG_REE_FS`(기본 `y`) |
| `TEE_STORAGE_PRIVATE_RPMB` | eMMC의 RPMB(Replay Protected Memory Block). 키를 아는 쪽만 쓸 수 있고 쓸 때마다 카운터가 오르는 영역 | `CFG_RPMB_FS`(기본 `n`) |
| `TEE_STORAGE_PRIVATE` | 둘 다 켜져 있으면 **Linux의 파일** | |

많은 예제가 쓰는 `TEE_STORAGE_PRIVATE`가 RPMB를 뜻하지 않는다는 점에 주의합니다. REE(Rich Execution Environment)는 secure world 바깥, 여기서는 Linux를 가리키는 말입니다.

## 파일을 바꿔 봅니다

OP-TEE의 `tee_ree_fs.c`, `fs_htree.c`, `fs_dirfile.c`, `tee_fs_key_manager.c`, `huk_subkey.c`를 고치지 않고 컴파일했습니다. 그 바깥, 즉 `tee-supplicant`의 파일 작업과 AES·SHA 계산, 하드웨어가 줄 값은 작은 C 파일로 대신했습니다. `store`는 `policy-version`이라는 객체 하나를 쓰고 읽는 프로그램입니다. 매번 7을 쓴 뒤 폴더를 복사해 두고, 8로 올린 다음 공격합니다.

```text
[ default build: counter stub, HUK stub ]
nothing touched                                 policy-version = 8
data in the object file changed                 0xf0100001 CORRUPT_OBJECT
old object file put back                        0xf0100001 CORRUPT_OBJECT
object file deleted                             0xf0100001 CORRUPT_OBJECT
whole directory put back                        policy-version = 7
whole directory deleted                         0xffff0008 ITEM_NOT_FOUND
read by a TA with another UUID                  0xffff0008 ITEM_NOT_FOUND
[ the platform implements the counter ]
nothing touched                                 policy-version = 8
whole directory put back                        0xffff000f SECURITY
whole directory deleted                         0xffff000f SECURITY
object file deleted, first read                 0xf0100001 CORRUPT_OBJECT
object file deleted, second read                0xffff0008 ITEM_NOT_FOUND
[ CFG_INSECURE=n, counter still a stub ]
first write                                     0xffff0009 NOT_IMPLEMENTED
[ files copied to another board ]
both boards keep the HUK stub                   policy-version = 8
HUK 17 wrote, HUK 34 reads                      0xf0100001 CORRUPT_OBJECT
HUK 34 reads again                              0xf0100001 CORRUPT_OBJECT
```

첫 묶음이 기본 설정에 빈 자리를 그대로 둔 빌드입니다. 데이터를 바꾸거나 옛 객체 파일을 되돌려 놓으면 `CORRUPT_OBJECT`로 들킵니다. 그런데 **폴더를 통째로 되돌리면 오류 없이 7이 나옵니다.** 폴더를 통째로 지우면 처음부터 없던 것처럼 보입니다. 다음 절부터 하나씩 이유를 봅니다.

## 폴더를 통째로 되돌리면 왜 모르나

객체 파일마다 최신 해시가 `dirf.db`에 적혀 있습니다. 그래서 객체 하나만 옛것이면 해시가 맞지 않습니다. 하지만 `dirf.db`도 같은 폴더의 파일입니다. 둘을 함께 옛것으로 바꾸면 서로 잘 맞습니다.

![객체 파일의 최신 해시는 dirf.db가 갖고, dirf.db가 최신인지는 폴더 밖의 되돌릴 수 없는 값이 정한다. 기본 빌드에는 이 값이 없다](/images/blog/embedded-security/diagrams/ch05-storage-chain.svg)

들키게 하려면 폴더 밖에, 되돌릴 수 없는 기준이 하나 있어야 합니다. OP-TEE는 두 가지를 준비해 두었습니다.

- **단조 카운터**(값이 오르기만 하는 카운터). `dirf.db`를 쓸 때마다 1씩 올리고, 열 때 카운터보다 낮은 `dirf.db`를 거부합니다. 플랫폼이 `nv_counter_get_ree_fs()`와 `nv_counter_incr_ree_fs_to()`를 구현해야 합니다. 공개된 4.5.0 소스에는 "구현 안 됨"을 돌려주는 [빈 함수](https://github.com/OP-TEE/optee_os/blob/0919de0f7c79ad35ad3c8ace5f823ad1344b4716/core/kernel/nv_counter.c)만 있고, 이를 구현한 플랫폼은 하나도 없습니다.
- **RPMB**. `CFG_RPMB_FS=y`로 켜면 `CFG_REE_FS_INTEGRITY_RPMB`도 따라 켜져, `dirf.db`의 해시를 RPMB에 둡니다. Linux 파일에 저장한 객체도 함께 보호됩니다. 이 경로는 실험에서 돌리지 않았고 소스로 확인했습니다.

출력의 둘째 묶음이 카운터를 넣은 결과입니다. 폴더 되돌리기와 폴더 삭제가 모두 `SECURITY`로 막혔습니다.

카운터를 직접 구현한다면 횟수를 먼저 셉니다. 객체를 만들거나 쓰거나 지울 때마다 1씩 오르므로, 올릴 수 있는 횟수가 정해진 OTP(한 번만 쓸 수 있는 메모리)로는 금방 바닥납니다. 그래서 eMMC를 쓰는 제품이라면 RPMB가 현실적입니다.

### 빈 자리를 켜 둔 채 출고하지 않으려면

기본값 `CFG_INSECURE=y`는 개발용 설정을 허용한다는 뜻입니다. 카운터가 없어도 경고 한 줄만 찍고 0으로 계속합니다. 출고 빌드에서 `CFG_INSECURE=n`으로 바꾸면 셋째 묶음처럼 첫 쓰기부터 실패합니다. 불편하지만, 보호가 없다는 사실을 개발실에서 알게 됩니다.

다만 이 옵션이 모든 빈 자리를 잡아 주지는 않습니다. 다음에 볼 장치 고유 키는 비어 있어도 그대로 통과합니다. TA가 실행 중에 읽을 수 있는 속성 `gpd.tee.trustedStorage.antiRollback.protectionLevel`도 근거로 쓰기 어렵습니다. 문서는 RPMB가 없으면 0이라고 하지만, 4.5.0 [소스](https://github.com/OP-TEE/optee_os/blob/0919de0f7c79ad35ad3c8ace5f823ad1344b4716/core/tee/tee_svc.c#L85-L93)는 카운터를 구현했는지와 상관없이 100을 돌려줍니다.

## 다른 장치에서 읽히는 이유

파일은 AES로 암호화되어 있습니다. 키는 네 단계로 만들어집니다.

1. HUK(Hardware Unique Key): 칩의 fuse 등에 든 장치 고유 값
2. SSK(Secure Storage Key): HUK와 고정 문자열을 HMAC으로 섞은 값
3. TSK(TA Storage Key): SSK와 TA의 UUID를 섞은 값
4. FEK(File Encryption Key): 파일마다 새로 뽑는 난수. TSK로 암호화해 파일에 함께 둠

비밀은 HUK 하나뿐입니다. 나머지는 공개된 소스와 파일에서 나옵니다. 그런데 HUK를 읽는 함수의 [기본 구현](https://github.com/OP-TEE/optee_os/blob/0919de0f7c79ad35ad3c8ace5f823ad1344b4716/core/kernel/otp_stubs.c#L13-L24)은 0을 채워 돌려줍니다. 플랫폼이 덮어쓰지 않으면 모든 장치의 SSK가 같습니다. 마지막 묶음의 첫 줄이 이 경우입니다. 파일을 옮겨 놓기만 하면 다른 장치에서 읽힙니다. 장치마다 HUK가 다르면(둘째 줄) `CORRUPT_OBJECT`가 됩니다. 이때는 `dirf.db`부터 풀리지 않아 객체를 지울 수도 없으므로, 다시 읽어도 같은 오류입니다(셋째 줄).

HUK가 비어 있으면 읽히는 데서 끝나지 않습니다. 키를 아는 사람은 새 파일을 만들어 넣을 수도 있으므로, 앞의 해시 검사도 의미를 잃습니다. RPMB를 켜도 마찬가지입니다. RPMB 키도 HUK와 eMMC의 식별 번호(CID)에서 만들기 때문에, HUK가 0이면 CID를 읽은 사람이 키를 계산할 수 있습니다. 저장소를 점검할 때 HUK부터 보는 이유입니다.

## TA 서명 키가 저장소의 열쇠입니다

UUID가 다른 TA는 같은 이름의 객체를 볼 수 없습니다(`another UUID` 줄). 저장소를 나누는 기준이 UUID이기 때문입니다. 뒤집어 말하면, **같은 UUID로 TA를 만들어 실행할 수 있는 사람은 그 저장소를 읽습니다.**

OP-TEE는 `/lib/optee_armtz` 같은 Linux 쪽 폴더에서 TA를 읽어 오므로, 파일을 바꿔치기하는 것은 root에게 쉬운 일입니다. 막는 것은 서명뿐입니다. 그런데 기본 서명 키 [`keys/default_ta.pem`](https://github.com/OP-TEE/optee_os/blob/0919de0f7c79ad35ad3c8ace5f823ad1344b4716/keys/default_ta.pem)은 소스에 함께 공개된 개인 키입니다. 기본값으로 빌드한 장치는 이 키로 서명한 TA를 받아들이고, 이 키는 누구나 내려받을 수 있습니다.

자기 이미지에 이 키가 들어갔는지는 공개 키의 값(modulus)을 찾아 확인합니다. `m`은 OP-TEE 소스 폴더에서 구합니다.

```bash
m=$(openssl rsa -in keys/default_ta.pem -noout -modulus | cut -d= -f2)
xxd -p out/arm/core/tee.elf | tr -d '\n' | grep -qi "$m" && echo "default TA key is inside"
```

아무것도 나오지 않아야 합니다. 이미지가 압축되거나 암호화되어 있으면 키가 있어도 찾지 못하므로, 그 처리를 하기 전의 `tee.elf`로 봅니다. 명령은 이 키를 넣은 시험 파일과 다른 키를 넣은 시험 파일로 확인했습니다.

키를 바꿀 때는 빌드에 `TA_SIGN_KEY`를 줍니다. 개인 키를 HSM(키를 밖으로 내보내지 않는 장치)에 둔다면 `TA_PUBLIC_KEY`에 공개 키만 넣고 서명은 따로 합니다.

## TA는 오류를 어떻게 읽어야 하나

저장소를 제대로 만들어도 TA가 오류를 잘못 다루면 같은 구멍이 생깁니다. TA 안에서 객체를 읽는 함수입니다. 열기에 성공했다면 그 뒤에 실패하더라도 반드시 닫습니다.

```c title="ta-read-config.c"
#include <tee_internal_api.h>

TEE_Result read_config(void *buffer, size_t capacity, size_t *actual)
{
    static const char id[] = "policy-version";
    TEE_ObjectHandle object;
    TEE_ObjectInfo info;
    if (!actual || (!buffer && capacity))
        return TEE_ERROR_BAD_PARAMETERS;
    *actual = 0;
    TEE_Result rc = TEE_OpenPersistentObject(
        TEE_STORAGE_PRIVATE, id, sizeof(id) - 1,
        TEE_DATA_FLAG_ACCESS_READ, &object);
    if (rc != TEE_SUCCESS) return rc;
    rc = TEE_GetObjectInfo1(object, &info);
    if (rc == TEE_SUCCESS && info.dataSize > capacity) {
        *actual = info.dataSize;
        rc = TEE_ERROR_SHORT_BUFFER;
    } else if (rc == TEE_SUCCESS) {
        rc = TEE_ReadObjectData(object, buffer, capacity, actual);
    }
    TEE_CloseObject(object);
    return rc;
}
```

옛 GlobalPlatform(GP) 1.1 예제를 옮길 때는 `count`의 형을 확인합니다. `TEE_ReadObjectData()`는 `size_t *`를 받고, 호환용 `__GP11_TEE_ReadObjectData()`는 `uint32_t *`를 받습니다. 64비트 TA에서 섞으면 8바이트와 4바이트로 어긋납니다.

문제는 이 함수를 부른 쪽입니다. 흔한 코드는 `TEE_ERROR_ITEM_NOT_FOUND`를 "첫 부팅"으로 보고 0으로 새로 만듭니다. 출력의 둘째 묶음 마지막 두 줄이 그 결과입니다. **카운터로 보호한 저장소에서도** 객체 파일 하나만 지우면, 첫 읽기는 `CORRUPT_OBJECT`이지만 두 번째는 `ITEM_NOT_FOUND`입니다. OP-TEE가 깨진 객체를 [스스로 지우기](https://github.com/OP-TEE/optee_os/blob/0919de0f7c79ad35ad3c8ace5f823ad1344b4716/core/tee/tee_svc_storage.c#L76-L81) 때문입니다. 정상적으로 지운 것이라 카운터와도 맞습니다. TA가 이때 0으로 다시 만들면 공격자는 파일 하나를 지워 버전을 초기화합니다.

그래서 처음 만드는 일을 읽는 코드에서 떼어 냅니다. 객체는 공장에서 전용 명령으로 한 번 만들고, 출고된 TA는 없으면 거부합니다.

| 결과 | 뜻 | TA가 할 일 |
|---|---|---|
| `TEE_ERROR_ITEM_NOT_FOUND` | 없거나, 깨져서 지워졌거나, 폴더째 사라짐 | 출고 뒤라면 거부. 자동으로 만들지 않음 |
| `TEE_ERROR_CORRUPT_OBJECT` | 바뀌었거나 다른 장치의 파일 | 거부하고 기록. 객체 파일만 깨졌다면 다시 읽을 때 `ITEM_NOT_FOUND`, `dirf.db`가 깨졌거나 다른 장치의 것이면 계속 이 오류 |
| `TEE_ERROR_STORAGE_NOT_AVAILABLE` | 저장소에 접근하지 못함. RPMB에 키를 쓰지 않은 장치에서도 나올 수 있음 | 잠시 뒤 다시 시도. 계속되면 RPMB 키를 확인 |
| `SECURITY`, `NOT_IMPLEMENTED` | 폴더 되돌리기, 카운터 없음 | 받을 수 없음. `TEE_OpenPersistentObject()` 안에서 TA가 panic으로 끝남 |

마지막 줄은 `libutee`가 정한 목록에 없는 오류를 panic으로 바꾸기 때문입니다. CA에는 `TEEC_ERROR_TARGET_DEAD`(`0xFFFF3024`)로 보입니다.

거부하면 장치가 멈출 수 있습니다. root를 얻은 공격자는 어차피 파일을 지워 서비스를 멈출 수 있고, 보안 저장소는 이것을 막지 못합니다. 막는 것은 **틀린 값을 믿는 일**입니다. 복구가 필요하면 서버의 승인을 받은 명령으로만 다시 만들게 합니다.

### CA가 넘긴 값도 믿지 않는다

저장소를 지켜도 "버전을 0으로 써 줘"라는 명령을 아무 CA에게서나 받으면 소용이 없습니다. TA의 입구에서 확인할 것입니다.

| 입력 | 확인할 것 |
|---|---|
| 명령 번호 | 아는 명령인지, 지금 상태에서 허용되는지. 버전은 올리기만 허용 |
| `paramTypes` | 기대한 조합과 정확히 같은지. 다르면 값 하나를 포인터로 잘못 읽을 수 있음 |
| 공유 메모리의 내용 | 검사한 뒤 Linux가 바꿀 수 있음. 먼저 TA 메모리로 복사하고, 복사본만 검사하고 사용 |
| 출력 버퍼 | 길이가 충분한지. 오류일 때 비밀이 남지 않는지 |

공유 메모리가 검사 뒤에 바뀌는 문제는 [Ch 4의 시도 4](/blog/embedded/embedded-security/chapter04-trustzone#시도-4--검사한-뒤에-바뀐다-toctou)에서 직접 봤습니다. TA 헤더에 `TA_FLAG_SINGLE_INSTANCE`와 `TA_FLAG_MULTI_SESSION`을 함께 주면 여러 CA가 TA 하나의 전역 변수를 같이 쓰므로, 로그인 같은 상태는 전역이 아니라 세션마다 둡니다.

## RPMB를 켤 때

> ⚠️ RPMB 키는 eMMC마다 **평생 한 번만** 쓸 수 있습니다. 잘못된 키를 쓰면 되돌릴 수 없고, 그 eMMC의 RPMB는 못 쓰게 됩니다. 시험 보드라도 HUK와 보안 부팅 설정을 확정한 뒤에 씁니다.

키를 HUK에서 만들기 때문에 순서가 중요합니다. OP-TEE [문서](https://optee.readthedocs.io/en/4.5.0/architecture/secure_storage.html)는 보안을 고려한 칩이라면 서명된 이미지만 부팅하도록 설정했는지에 따라 HUK를 다르게 내준다고 적습니다. 자기 칩이 그런지는 칩 문서에서 확인합니다. 그런 칩에서 개발 상태에 키를 써 버리면, 보안 부팅을 켠 뒤에는 RPMB에 접근하지 못합니다.

- `CFG_RPMB_WRITE_KEY=y`는 OP-TEE가 키를 직접 쓰게 합니다. 플랫폼 함수 `plat_rpmb_key_is_ready()`가 허락할 때만 쓰므로, 보안 부팅이 켜졌는지를 여기서 검사합니다. 쓸 때는 키가 암호화되지 않은 채 Linux를 지나갑니다. 공장처럼 통제된 곳에서만 켜고 출고 빌드에서는 끕니다.
- `CFG_RPMB_TESTKEY=y`는 소스에 적힌 고정 키를 씁니다. 출고 빌드에서 켜져 있으면 누구나 RPMB에 쓸 수 있습니다.
- `tee-supplicant`에는 가짜 RPMB를 흉내 내는 시험 모드가 있고, optee_client 4.5.0의 빌드 옵션 `RPMB_EMU`는 기본으로 켜져 있습니다. 출고 빌드에서는 `RPMB_EMU=0`(CMake는 `OFF`)으로 끕니다. 시험이 통과해도 실제 eMMC에 썼다는 증거가 아닙니다.

## 출고 전에 확인하는 순서

앞의 다섯 줄은 빌드 결과를 읽는 일이고, 나머지 세 줄은 장치에서 해 보는 시험입니다.

| 확인 | 방법 | 통과 조건 |
|---|---|---|
| HUK | `nm tee.elf`에서 `tee_otp_get_hw_unique_key` | `T`. `W`이면 0을 돌려주는 기본 함수 |
| 카운터 또는 RPMB | 빌드 설정의 `CFG_RPMB_FS`, 또는 `nm`의 `nv_counter_get_ree_fs` | `y`, 또는 `T` |
| TA 서명 키 | 앞의 modulus 찾기 | 나오지 않음 |
| 개발용 허용 | 빌드 결과 폴더의 `conf.mk`에서 `CFG_INSECURE` | `n`. 부팅 로그의 `might be insecure!` 경고는 로그 단계를 낮추면 켜져 있어도 나오지 않음 |
| RPMB 옵션 | `CFG_RPMB_WRITE_KEY`, `CFG_RPMB_TESTKEY` | 둘 다 `n` |
| 되돌리기 | 값을 올리고, 전에 복사한 `/data/tee`를 되돌린 뒤 TA 호출 | 옛 값이 나오지 않음 |
| 다른 장치 | `/data/tee`를 다른 장치에 복사한 뒤 TA 호출 | 읽히지 않음 |
| 삭제 | 객체 파일을 지우고 두 번 호출 | 두 번 모두 거부 |

`nm`의 `W`는 다른 정의가 없을 때 쓰이는 약한 심벌(weak symbol)이라는 뜻입니다. `T`라고 안심할 수는 없습니다. 플랫폼 함수가 있어도 fuse를 굽지 않아 0을 읽을 수 있습니다. 그래서 아래 세 줄의 실제 시험이 필요합니다. 되돌리기 시험은 자기 장치에서, `tee-supplicant`를 멈추고 폴더를 바꾼 뒤 다시 부팅해서 합니다.

### 다른 격리 기술을 고를 때

보호하려는 단위가 다르면 도구도 다릅니다. TA는 작은 함수 묶음을 Linux에서 떼어 냅니다. Arm CCA(Confidential Compute Architecture)의 Realm은 VM 하나를 hypervisor에게서 떼어 냅니다. 어느 쪽이든 이 장의 질문은 그대로 남습니다. 보호 영역 밖에 저장한 값의 키는 어디서 오고, 옛 상태로 되돌리면 누가 알아채는가입니다. CCA에 PCIe 장치를 연결하는 방법은 [Ch 13](/blog/embedded/embedded-security/chapter13-cxl-tee)에서 다룹니다.

## 정리

- 기본 빌드의 `TEE_STORAGE_PRIVATE`는 Linux의 파일입니다. 일부만 바꾸면 들키지만, 폴더를 통째로 되돌리면 옛 값이 오류 없이 나옵니다.
- 되돌리기를 막으려면 폴더 밖의 기준이 필요합니다. RPMB를 켜거나 플랫폼이 카운터를 구현합니다.
- HUK가 0이면 암호화가 없는 것과 같고 RPMB 키도 계산할 수 있습니다. `CFG_INSECURE=n`도 이것은 잡아 주지 않습니다.
- 같은 UUID의 TA에 서명할 수 있으면 저장소도 읽습니다. 공개된 기본 서명 키부터 바꿉니다.
- `ITEM_NOT_FOUND`를 첫 부팅으로 여기지 않습니다. 카운터가 있어도 객체 파일 하나를 지워 만들 수 있는 상태입니다.

다음 [Ch 6: OTA 업데이트](/blog/embedded/embedded-security/chapter06-ota-update)에서는 옛 펌웨어를 거부하는 데 같은 종류의 카운터를 씁니다.

## 전체 코드로 재현하기

`optee_os` 4.5.0 소스와 C 컴파일러, OpenSSL 3 이상의 개발 파일이 필요합니다. 네 파일을 한 폴더에 두고 실행합니다.

```bash
git clone --depth 1 -b 4.5.0 https://github.com/OP-TEE/optee_os
OPTEE=$PWD/optee_os sh build.sh
sh cases.sh
```

OpenSSL이 시스템 경로에 없으면 `OPENSSL=/opt/homebrew/opt/openssl`처럼 위치를 줍니다. `tee`, `old`, `c`라는 이름의 폴더와 파일을 지우고 다시 만드므로 빈 폴더에서 실행합니다.

<details>
<summary>shim.h: 저장소 소스가 기대하는 나머지 OS</summary>

```c title="shim.h"
/* shim.h: what the OP-TEE storage sources expect from the rest of the secure OS. */
#include <compiler.h>
#include <types_ext.h>
#include <util.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <tee_api_types.h>

#ifndef U
#define U(x) x ## U
#endif
#define COMPILE_TIME_ASSERT(x) _Static_assert(x, #x)
#undef __alias
#define __alias(name)                             /* store.c calls __huk_subkey_derive() itself */
extern int cfg_insecure;                          /* a build option, here a run-time switch */
#define CFG_REE_FS 1
#define CFG_REE_FS_ALLOW_RESET 0
#define CFG_INSECURE cfg_insecure
#define CFG_CORE_HUK_SUBKEY_COMPAT 1
#define CFG_CORE_HUK_SUBKEY_COMPAT_USE_OTP_DIE_ID 0
#define IS_ENABLED(x) (x)

struct mutex { int unused; };
#define MUTEX_INITIALIZER { 0 }
#define mutex_lock(m) ((void)(m))
#define mutex_unlock(m) ((void)(m))
#define THREAD_RPC_MAX_NUM_PARAMS 4
struct thread_param { void *buf; size_t len; long pos; int fd; };
#define copy_from_user(d, s, n) (memcpy((d), (s), (n)), TEE_SUCCESS)
#define copy_to_user(d, s, n) (memcpy((d), (s), (n)), TEE_SUCCESS)
#define mempool_alloc(pool, n) malloc(n)
#define mempool_free(pool, p) free(p)
#define DMSG(...) ((void)0)
#define EMSG(...) ((void)0)
#define IMSG(...) ((void)0)
#define service_init_late(fn) TEE_Result start_##fn(void) { return fn(); }
#define driver_init_late(fn)
static inline void memzero_explicit(void *p, size_t n) { memset(p, 0, n); }
static inline int consttime_memcmp(const void *a, const void *b, size_t n) { return memcmp(a, b, n); }
```

</details>

<details>
<summary>store.c: 플랫폼, tee-supplicant, 암호 계산과 TA 역할</summary>

```c title="store.c"
/* store.c: one TA object, kept by the storage code of OP-TEE 4.5.0, in a directory of this machine.
 * store DIR put VALUE | store DIR get   [huk=N] [counter=FILE] [insecure=0] [ta=N] */
#include <assert.h>
#include <crypto/crypto.h>
#include <errno.h>
#include <fcntl.h>
#include <kernel/huk_subkey.h>
#include <kernel/nv_counter.h>
#include <kernel/tee_common_otp.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>
#include <tee/fs_dirfile.h>
#include <tee/tee_fs.h>
#include <tee/tee_fs_rpc.h>
#include <tee/tee_pobj.h>
#include <unistd.h>

int cfg_insecure = 1;                             /* default of mk/config.mk */
static const char *dir, *counter_file;
static int huk_seed;                              /* 0: the stub in otp_stubs.c */
TEE_Result start_tee_fs_init_key_manager(void);

/* --- what a platform port provides --- */
TEE_Result tee_otp_get_hw_unique_key(struct tee_hw_unique_key *k)
{
    memset(k->data, huk_seed, sizeof(k->data));   /* a made-up fuse value */
    return TEE_SUCCESS;
}
TEE_Result huk_subkey_derive(enum huk_subkey_usage u, const void *d, size_t n, uint8_t *out, size_t on)
{ return __huk_subkey_derive(u, d, n, out, on); }
int tee_otp_get_die_id(uint8_t *b, size_t n) { memset(b, 0, n); return 0; }

TEE_Result nv_counter_get_ree_fs(uint32_t *v)
{
    FILE *f = counter_file ? fopen(counter_file, "r") : NULL;
    if (!counter_file) return TEE_ERROR_NOT_IMPLEMENTED;     /* the stub in nv_counter.c */
    *v = 0;
    if (f) { if (fscanf(f, "%u", v) != 1) *v = 0; fclose(f); }
    return TEE_SUCCESS;
}
TEE_Result nv_counter_incr_ree_fs_to(uint32_t v)
{
    if (!counter_file) return TEE_ERROR_NOT_IMPLEMENTED;
    FILE *f = fopen(counter_file, "w");
    if (!f) return TEE_ERROR_GENERIC;
    fprintf(f, "%u\n", v);
    fclose(f);
    return TEE_SUCCESS;
}

/* --- tee-supplicant: plain file operations --- */
static void path_of(char *p, size_t n, const struct tee_fs_dirfile_fileh *h)
{
    if (h) snprintf(p, n, "%s/%u", dir, h->file_number);
    else snprintf(p, n, "%s/dirf.db", dir);
}
static TEE_Result open_file(const struct tee_fs_dirfile_fileh *h, int flags, int *fd)
{
    char p[512];
    path_of(p, sizeof(p), h);
    *fd = open(p, flags, 0600);
    return *fd >= 0 ? TEE_SUCCESS : errno == ENOENT ? TEE_ERROR_ITEM_NOT_FOUND : TEE_ERROR_GENERIC;
}
TEE_Result tee_fs_rpc_open_dfh(uint32_t id, const struct tee_fs_dirfile_fileh *h, int *fd)
{ return open_file(h, O_RDWR, fd); }
TEE_Result tee_fs_rpc_create_dfh(uint32_t id, const struct tee_fs_dirfile_fileh *h, int *fd)
{ return open_file(h, O_RDWR | O_CREAT | O_TRUNC, fd); }
TEE_Result tee_fs_rpc_close(uint32_t id, int fd) { close(fd); return TEE_SUCCESS; }
TEE_Result tee_fs_rpc_truncate(uint32_t id, int fd, size_t n)
{ return ftruncate(fd, n) ? TEE_ERROR_GENERIC : TEE_SUCCESS; }
TEE_Result tee_fs_rpc_remove_dfh(uint32_t id, const struct tee_fs_dirfile_fileh *h)
{ char p[512]; path_of(p, sizeof(p), h); return unlink(p) ? TEE_ERROR_GENERIC : TEE_SUCCESS; }

static TEE_Result start_io(struct tee_fs_rpc_operation *op, int fd, tee_fs_off_t pos, size_t n, void **data)
{
    op->params[0] = (struct thread_param){ calloc(1, n), n, pos, fd };
    *data = op->params[0].buf;
    return *data ? TEE_SUCCESS : TEE_ERROR_OUT_OF_MEMORY;
}
/* The caller reads the buffer after _final(), so a read buffer is left to the end of the process. */
TEE_Result tee_fs_rpc_read_init(struct tee_fs_rpc_operation *op, uint32_t id, int fd, tee_fs_off_t pos,
                                size_t n, void **data) { return start_io(op, fd, pos, n, data); }
TEE_Result tee_fs_rpc_read_final(struct tee_fs_rpc_operation *op, size_t *n)
{
    ssize_t got = pread(op->params[0].fd, op->params[0].buf, op->params[0].len, op->params[0].pos);
    if (got < 0) return TEE_ERROR_GENERIC;
    *n = got;
    return TEE_SUCCESS;
}
TEE_Result tee_fs_rpc_write_init(struct tee_fs_rpc_operation *op, uint32_t id, int fd, tee_fs_off_t pos,
                                 size_t n, void **data) { return start_io(op, fd, pos, n, data); }
TEE_Result tee_fs_rpc_write_final(struct tee_fs_rpc_operation *op)
{
    struct thread_param *p = &op->params[0];
    bool ok = pwrite(p->fd, p->buf, p->len, p->pos) == (ssize_t)p->len;
    free(p->buf);
    return ok ? TEE_SUCCESS : TEE_ERROR_GENERIC;
}

/* --- crypto by OpenSSL instead of the crypto library of OP-TEE --- */
#define OK(x) ((x) == 1 ? TEE_SUCCESS : TEE_ERROR_GENERIC)
TEE_Result crypto_rng_read(void *b, size_t n) { return OK(RAND_bytes(b, n)); }

TEE_Result crypto_hash_alloc_ctx(void **c, uint32_t alg)
{ assert(alg == TEE_ALG_SHA256); *c = EVP_MD_CTX_new(); return TEE_SUCCESS; }
TEE_Result crypto_hash_init(void *c) { return OK(EVP_DigestInit_ex(c, EVP_sha256(), NULL)); }
TEE_Result crypto_hash_update(void *c, const uint8_t *d, size_t n) { return OK(EVP_DigestUpdate(c, d, n)); }
TEE_Result crypto_hash_final(void *c, uint8_t *out, size_t n)
{ assert(n == 32); return OK(EVP_DigestFinal_ex(c, out, NULL)); }
void crypto_hash_free_ctx(void *c) { EVP_MD_CTX_free(c); }

/* Only the RPMB path calls this one, and it is not built here. */
TEE_Result tee_hash_createdigest(uint32_t alg, const uint8_t *d, size_t n, uint8_t *out, size_t on) { abort(); }

TEE_Result crypto_mac_alloc_ctx(void **c, uint32_t alg)
{ assert(alg == TEE_ALG_HMAC_SHA256); *c = HMAC_CTX_new(); return TEE_SUCCESS; }
TEE_Result crypto_mac_init(void *c, const uint8_t *k, size_t n) { return OK(HMAC_Init_ex(c, k, n, EVP_sha256(), NULL)); }
TEE_Result crypto_mac_update(void *c, const uint8_t *d, size_t n) { return OK(HMAC_Update(c, d, n)); }
TEE_Result crypto_mac_final(void *c, uint8_t *out, size_t n)
{ uint8_t t[32]; TEE_Result r = OK(HMAC_Final(c, t, NULL)); memcpy(out, t, MIN(n, sizeof(t))); return r; }
void crypto_mac_free_ctx(void *c) { HMAC_CTX_free(c); }

TEE_Result crypto_cipher_alloc_ctx(void **c, uint32_t alg)
{ assert(alg == TEE_ALG_AES_ECB_NOPAD); *c = EVP_CIPHER_CTX_new(); return TEE_SUCCESS; }
TEE_Result crypto_cipher_init(void *c, TEE_OperationMode m, const uint8_t *k, size_t kn, const uint8_t *k2,
                              size_t k2n, const uint8_t *iv, size_t ivn)
{
    assert(kn == 32);
    TEE_Result r = OK(EVP_CipherInit_ex(c, EVP_aes_256_ecb(), NULL, k, NULL, m == TEE_MODE_ENCRYPT));
    EVP_CIPHER_CTX_set_padding(c, 0);
    return r;
}
TEE_Result crypto_cipher_update(void *c, TEE_OperationMode m, bool last, const uint8_t *in, size_t n, uint8_t *out)
{ int l; return OK(EVP_CipherUpdate(c, out, &l, in, n)); }
void crypto_cipher_final(void *c) { (void)c; }
void crypto_cipher_free_ctx(void *c) { EVP_CIPHER_CTX_free(c); }

TEE_Result crypto_authenc_alloc_ctx(void **c, uint32_t alg)
{ assert(alg == TEE_ALG_AES_GCM); *c = EVP_CIPHER_CTX_new(); return TEE_SUCCESS; }
TEE_Result crypto_authenc_init(void *c, TEE_OperationMode m, const uint8_t *k, size_t kn, const uint8_t *iv,
                               size_t ivn, size_t tag, size_t aad, size_t payload)
{
    assert(kn == 16);
    int enc = m == TEE_MODE_ENCRYPT;
    if (EVP_CipherInit_ex(c, EVP_aes_128_gcm(), NULL, NULL, NULL, enc) != 1) return TEE_ERROR_GENERIC;
    EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_SET_IVLEN, ivn, NULL);
    return OK(EVP_CipherInit_ex(c, NULL, NULL, k, iv, enc));
}
TEE_Result crypto_authenc_update_aad(void *c, TEE_OperationMode m, const uint8_t *d, size_t n)
{ int l; return OK(EVP_CipherUpdate(c, NULL, &l, d, n)); }
TEE_Result crypto_authenc_enc_final(void *c, const uint8_t *in, size_t n, uint8_t *out, size_t *on,
                                    uint8_t *tag, size_t *tn)
{
    int l, e;
    if (EVP_EncryptUpdate(c, out, &l, in, n) != 1 || EVP_EncryptFinal_ex(c, out + l, &e) != 1) return TEE_ERROR_GENERIC;
    *on = l + e;
    return OK(EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_GET_TAG, *tn, tag));
}
TEE_Result crypto_authenc_dec_final(void *c, const uint8_t *in, size_t n, uint8_t *out, size_t *on,
                                    const uint8_t *tag, size_t tn)
{
    int l, e;
    if (EVP_DecryptUpdate(c, out, &l, in, n) != 1) return TEE_ERROR_GENERIC;
    EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_SET_TAG, tn, (void *)tag);
    if (EVP_DecryptFinal_ex(c, out + l, &e) != 1) return TEE_ERROR_MAC_INVALID;
    *on = l + e;
    return TEE_SUCCESS;
}
void crypto_authenc_final(void *c) { (void)c; }
void crypto_authenc_free_ctx(void *c) { EVP_CIPHER_CTX_free(c); }

/* --- the TA's view: one object named policy-version --- */
int main(int argc, char **argv)
{
    static char id[] = "policy-version";
    struct tee_pobj po = { .uuid = { 0x5ec0de01 }, .obj_id = id, .obj_id_len = sizeof(id) - 1 };
    struct tee_file_handle *fh = NULL;
    uint32_t value = 0;
    size_t n = sizeof(value);
    TEE_Result r;

    if (argc < 3) return 2;
    dir = argv[1];
    bool put = !strcmp(argv[2], "put");
    if (put) value = strtoul(argv[3], NULL, 0);
    for (int i = put ? 4 : 3; i < argc; i++) {
        if (!strncmp(argv[i], "huk=", 4)) huk_seed = atoi(argv[i] + 4);
        else if (!strncmp(argv[i], "counter=", 8)) counter_file = argv[i] + 8;
        else if (!strncmp(argv[i], "insecure=", 9)) cfg_insecure = atoi(argv[i] + 9);
        else if (!strncmp(argv[i], "ta=", 3)) po.uuid.timeLow += atoi(argv[i] + 3);
        else return 2;
    }
    start_tee_fs_init_key_manager();

    if (put) r = ree_fs_ops.create(&po, true, NULL, 0, NULL, 0, &value, NULL, n, &fh);
    else r = ree_fs_ops.open(&po, NULL, &fh);
    if (!r && !put) r = ree_fs_ops.read(fh, 0, &value, NULL, &n);
    if (r == TEE_ERROR_CORRUPT_OBJECT && !put) ree_fs_ops.remove(&po);    /* as tee_svc_storage.c does */
    if (fh) ree_fs_ops.close(&fh);

    if (r) printf("0x%08x %s\n", r, r == TEE_ERROR_ITEM_NOT_FOUND ? "ITEM_NOT_FOUND" :
                  r == TEE_ERROR_CORRUPT_OBJECT ? "CORRUPT_OBJECT" : r == TEE_ERROR_SECURITY ? "SECURITY" :
                  r == TEE_ERROR_NOT_IMPLEMENTED ? "NOT_IMPLEMENTED" : r == TEE_ERROR_MAC_INVALID ? "MAC_INVALID" : "");
    else printf("policy-version = %u%s\n", value, put ? " saved" : "");
    return r != 0;
}
```

</details>

<details>
<summary>build.sh</summary>

```bash title="build.sh"
#!/bin/sh
# usage: OPTEE=optee_os sh build.sh   (OPENSSL: prefix of OpenSSL 3, if it is not in the system path)
set -e
inc=stubs/empty
mkdir -p $inc/kernel $inc/mm
for h in config initcall mempool string_ext trace kernel/mutex kernel/panic kernel/tee_ta_manager \
         kernel/thread kernel/user_access mm/core_memprot mm/tee_pager; do : > $inc/$h.h; done
${CC:-cc} -std=gnu11 -w -g ${SAN:-} -I$inc -I"$OPTEE/core/include" -I"$OPTEE/lib/libutee/include" \
    -I"$OPTEE/lib/libutils/ext/include" ${OPENSSL:+-I"$OPENSSL/include"} -include ./shim.h -o store store.c \
    "$OPTEE"/core/tee/fs_htree.c "$OPTEE"/core/tee/fs_dirfile.c "$OPTEE"/core/tee/tee_ree_fs.c \
    "$OPTEE"/core/tee/tee_fs_key_manager.c "$OPTEE"/core/kernel/huk_subkey.c \
    ${OPENSSL:+-L"$OPENSSL/lib"} -lcrypto
```

</details>

<details>
<summary>cases.sh</summary>

```bash title="cases.sh"
#!/bin/sh
# cases.sh: what the normal world can do to the files under /data/tee
S=./store
new() { rm -rf tee old c; mkdir tee; $S tee put 7 "$@" > /dev/null; rm -rf old; cp -R tee old; $S tee put 8 "$@" > /dev/null; }
say() { printf '%-48s' "$1"; shift; "$@"; }

echo "[ default build: counter stub, HUK stub ]"
new; say "nothing touched" $S tee get
new; f=$(ls tee | grep -v dirf.db)                 # each block has two copies: change both
for at in 8192 12288; do printf 0123456789abcdef | dd of=tee/$f bs=1 seek=$at conv=notrunc 2> /dev/null; done
say "data in the object file changed" $S tee get
new; cp old/[0-9]* tee/$(ls tee | grep -v dirf.db); say "old object file put back" $S tee get
new; rm tee/[0-9]*; say "object file deleted" $S tee get
new; rm -r tee; cp -R old tee; say "whole directory put back" $S tee get
new; rm -r tee; mkdir tee; say "whole directory deleted" $S tee get
new; say "read by a TA with another UUID" $S tee get ta=1

echo "[ the platform implements the counter ]"
new counter=c; say "nothing touched" $S tee get counter=c
new counter=c; rm -r tee; cp -R old tee; say "whole directory put back" $S tee get counter=c
new counter=c; rm -r tee; mkdir tee; say "whole directory deleted" $S tee get counter=c

new counter=c; rm tee/[0-9]*; say "object file deleted, first read" $S tee get counter=c
say "object file deleted, second read" $S tee get counter=c

echo "[ CFG_INSECURE=n, counter still a stub ]"
rm -rf tee; mkdir tee; say "first write" $S tee put 7 insecure=0

echo "[ files copied to another board ]"
new; say "both boards keep the HUK stub" $S tee get
new huk=17; say "HUK 17 wrote, HUK 34 reads" $S tee get huk=34
say "HUK 34 reads again" $S tee get huk=34
exit 0                                          # the last reads are supposed to fail
```

</details>

이 실험이 보여 주는 것은 저장소 형식과 검사 순서입니다. TrustZone, 실제 TA, RPMB, 진짜 fuse는 없습니다. `huk=17`은 만들어 낸 값이고, 카운터는 되돌릴 수 있는 보통 파일로 대신했습니다. 깨진 객체를 지우는 동작은 `tee_svc_storage.c`에서 옮겨 적은 한 줄이고, 그 파일의 나머지와 오류를 panic으로 바꾸는 `libutee`는 거치지 않습니다. 그래서 `SECURITY`와 `NOT_IMPLEMENTED`가 숫자로 보입니다. 이 두 부분은 소스로 확인했습니다.

## 관련 항목

- [Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone) — secure world의 입구에서 막아야 할 공격
- [Ch 6: OTA 업데이트](/blog/embedded/embedded-security/chapter06-ota-update) — 카운터를 언제 올려야 장치를 잃지 않는지
- [Bootloader Ch 25: TF-A와 OP-TEE](/blog/embedded/bootloader/chapter25-tfa-optee) — OP-TEE를 부팅 이미지에 넣는 빌드
- [OP-TEE 4.5.0 secure storage 문서](https://optee.readthedocs.io/en/4.5.0/architecture/secure_storage.html) — 파일 구조, 키 파생, RPMB
- [OP-TEE 4.5.0 porting guidelines](https://optee.readthedocs.io/en/4.5.0/architecture/porting_guidelines.html) — 제품을 만들 때 채워야 하는 빈 자리
- [OP-TEE OS 4.5.0 소스](https://github.com/OP-TEE/optee_os/tree/0919de0f7c79ad35ad3c8ace5f823ad1344b4716)
