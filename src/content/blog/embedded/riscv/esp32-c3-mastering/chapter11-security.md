---
title: "ESP32-C3 보안 분석 — Secure Boot·Flash Encryption·eFuse"
slug: "embedded/riscv/esp32-c3-mastering/chapter11-security"
date: 2026-05-20T09:11:00
description: "ESP32-C3 제품에 Secure Boot와 Flash Encryption을 켜기 전에 확인할 것을 정리합니다. 첫 부팅에서 무엇이 되돌릴 수 없게 바뀌는지, 예비 키와 NVS와 OTA를 왜 먼저 준비해야 하는지 봅니다. 가상 eFuse와 QEMU로 연습합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 11
tags: [security, secure-boot, flash-encryption, efuse, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **Secure Boot와 Flash Encryption은 첫 부팅 한 번에 켜지고, 되돌릴 수 없습니다.** 그래서 켜는 방법보다 켜기 전에 준비할 것이 더 많습니다. 예비 서명 키, NVS용 partition, 무선으로 펌웨어를 바꾸는 OTA(Over-The-Air) 세 가지가 없으면 나중에 넣을 수 없거나 장치를 회수해야 합니다.

## 어떤 문제를 푸는가

Wi-Fi 온도 센서를 100대 만들어 팔려고 합니다. 지금 상태의 센서는 케이스를 열고 USB만 꽂으면 flash 전체를 읽을 수 있습니다. 그 안에는 고객의 Wi-Fi 비밀번호와 우리 서버의 접속 정보가 있습니다. 읽는 것뿐 아니라 다른 펌웨어를 써넣을 수도 있습니다.

막는 기능은 셋입니다. 하나가 다른 것을 대신하지 않습니다.

| 공격 | 막는 기능 | 혼자서는 못 막는 것 |
|------|------|------|
| 직접 만든 펌웨어를 써넣음 | Secure Boot | flash를 읽는 것 |
| flash를 읽어 비밀번호를 꺼냄 | Flash Encryption | 펌웨어를 누가 만들었는지 확인 |
| 취약점이 있는 옛 정식 펌웨어를 설치 | anti-rollback | 앞의 둘 |

셋 다 칩 안의 eFuse라는 비트에 설정을 남깁니다. eFuse는 0에서 1로만 바뀌고 지울 수 없습니다. 이 작업을 **굽는다**고 합니다. 설정을 하나 빼먹은 채 100대를 구우면 100대를 고칠 수 없습니다. 이 장은 굽기 전날 확인할 것을 다룹니다.

기준은 ESP-IDF v5.4.2의 [Secure Boot V2](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/secure-boot-v2.html), [Flash Encryption](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/flash-encryption.html) 문서와 bootloader 소스입니다. 실제 칩의 eFuse는 굽지 않았습니다. 아래 결과는 `espefuse.py`의 가상 eFuse와 Espressif QEMU에서 얻은 것입니다.

## 첫 부팅에서 일어나는 일

menuconfig에서 두 기능을 켜면 굽는 일은 bootloader가 합니다. 새 bootloader와 app을 써넣고 전원을 켠 첫 부팅에서 다음 순서로 진행합니다. 사용자에게 묻지 않습니다.

![첫 부팅의 여섯 단계. 서명 확인, 공개키 digest를 굽고 빈 자리 폐기, JTAG과 다운로드 모드 제한, flash 암호화 키 굽기, bootloader와 app 암호화, 암호화를 켜고 다시 시작. 오른쪽은 각 단계 뒤에 할 수 없는 일](/images/blog/esp32-c3/diagrams/ch11-first-boot.svg)

위 그림은 두 기능을 함께 켜고 Flash Encryption을 Release 모드로 한 경우입니다. 1단계에서 bootloader와 app의 서명이 서로 맞지 않으면 아무것도 굽지 않고 멈춥니다. 2단계부터는 되돌릴 수 없습니다.

**5단계 도중에는 전원을 끊지 않습니다.** 로그에 `Resetting with flash encryption enabled...`가 나올 때까지 기다립니다. 도중에 끊기면 flash가 반만 암호화되어 부팅되지 않습니다. 그때는 암호화하지 않은 파일을 다시 써서 처음부터 진행합니다.

1. `idf.py -p <PORT> flash`로 partition table과 app을 다시 씁니다. 이 명령은 bootloader를 쓰지 않습니다.
2. NVS 키를 담는 `nvs_keys` 구역을 `0xFF`로 채웁니다. bootloader는 이 구역이 이미 암호화됐는지 보지 않고 다시 암호화하므로([`flash_encrypt.c`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/bootloader_support/src/flash_encryption/flash_encrypt.c#L418-L422)), 그대로 두면 두 번 암호화된 값이 남습니다. 구역의 주소는 `idf.py partition-table` 출력에 있습니다.
3. 두 번 서명한 bootloader의 서명을 다시 확인하고 0x0에 씁니다. Secure Boot는 이미 켜져 있어 `esptool.py`가 0x8000 아래에 쓰는 것을 거절할 수 있습니다. 서명이 맞다면 `--force`를 붙입니다.
4. 다시 시작하면 굽기와 암호화가 이어집니다.

이 순서는 ESP-IDF의 문서와 소스에서 정리한 것이고 실행해 보지는 않았습니다. 버려도 되는 보드에서 한 번 연습합니다.

각 기능이 부팅할 때 하는 일은 단순합니다. Secure Boot V2는 칩의 ROM이 bootloader의 서명을 확인하고, bootloader가 app의 서명을 확인합니다. eFuse에는 공개키가 아니라 공개키의 digest(SHA-256으로 줄인 32바이트 값)가 들어갑니다. Flash Encryption은 flash에 암호문만 두고, CPU가 읽을 때 하드웨어가 풀어 줍니다. 키는 eFuse에 있고 소프트웨어가 읽지 못하게 잠깁니다.

## 켜기 전에 준비할 것 넷

### 1. 예비 서명 키를 지금 등록합니다

서명 키를 잃어버리거나 유출하면 새 키로 바꿔야 합니다. 그런데 새 키는 나중에 등록할 수 없습니다. 자리는 셋이고, 위 2단계에서 bootloader가 쓰지 않은 자리를 모두 폐기하기 때문입니다. 키 하나로 켠 장치는 그 키를 잃는 순간 펌웨어를 영영 바꿀 수 없습니다.

그래서 처음부터 bootloader를 두 키로 서명합니다. bootloader에 붙은 서명마다 digest가 하나씩 등록됩니다. 빌드는 키 하나로만 서명하므로 두 번째는 직접 붙입니다.

```bash
head -c 40000 /dev/urandom > boot.bin
espsecure.py generate_signing_key --version 2 --scheme rsa3072 key0.pem
espsecure.py generate_signing_key --version 2 --scheme rsa3072 key1.pem
espsecure.py sign_data --version 2 --keyfile key0.pem --output boot-1.bin boot.bin
espsecure.py sign_data --version 2 --keyfile key1.pem --append_signatures --output boot-2.bin boot-1.bin
espsecure.py signature_info_v2 boot-2.bin
```

연습용 파일 `boot.bin`으로 실행한 마지막 명령의 결과입니다. 실제로는 빌드가 만든 `build/bootloader/bootloader.bin`에 이미 첫 서명이 있으므로, 두 번째 `sign_data`부터 합니다.

```text
Signature block 0 is valid (RSA).
Public key digest for block 0: b7 a3 a5 5c 92 b8 5e 29 e8 07 68 25 23 bd be 37 1e d8 9c 64 d8 f7 6a 00 78 55 29 43 3b 98 3e 04
Signature block 1 is valid (RSA).
Public key digest for block 1: 51 1d 92 f4 c8 0d 1a 9d c7 ad 3a da 84 a8 59 c5 14 e8 d1 25 86 74 ff c1 4a 19 bc 01 06 a9 7d 4a
Signature block 2 absent/invalid. Skipping checking next blocks.
```

**block 1이 보이지 않는 bootloader를 양산에 쓰면 안 됩니다.** 검사한 파일과 보드에 쓰는 파일이 같은지도 봅니다. Secure Boot를 켜면 `idf.py flash`는 bootloader를 쓰지 않고, `idf.py bootloader-flash`는 서명이 하나뿐인 `build/bootloader/bootloader.bin`을 씁니다. 그 파일로 첫 부팅을 하면 예비 키의 자리가 폐기됩니다. 두 번 서명한 파일은 직접 씁니다. 연습용 `boot-2.bin`과 섞이지 않게 이름을 다르게 만들고 다시 검사합니다.

```bash
espsecure.py sign_data --version 2 --keyfile key1.pem --append_signatures --output bootloader-2sig.bin build/bootloader/bootloader.bin
espsecure.py signature_info_v2 bootloader-2sig.bin
```

> ⚠️ 아래 명령은 실제 보드에 씁니다. 이 bootloader와 유효한 partition table, app이 flash에 모두 모이면, 그다음 칩이 시작할 때 묻지 않고 eFuse를 굽습니다. 무엇을 마지막에 쓰든 같습니다. bootloader를 먼저 써 두었다면 뒤에 실행한 `idf.py flash`가 굽기를 시작시킵니다. 그래서 `idf.py -p <PORT> flash`로 partition table과 app을 먼저 쓰고, 아래 명령을 마지막에 실행합니다. 준비 2~4를 마치고 끝의 양산 전 순서에서 5번에 왔을 때만 실행합니다.

```bash
# replace the port; without -p esptool picks one of the connected boards
esptool.py -p /dev/ttyUSB0 --chip esp32c3 write_flash 0x0 bootloader-2sig.bin
```

다시 빌드했다면 두 번째 서명도 다시 붙입니다.

app은 평소에 `key0` 하나로만 서명하고, `key1`은 다른 장소에 오프라인으로 보관합니다. `key0`이 유출되면 `key1`로 서명한 app을 OTA로 보냅니다. 새 app이 정상으로 뜨면 `esp_ota_mark_app_valid_cancel_rollback()`을 부르고, 그다음 `esp_ota_revoke_secure_boot_public_key()`로 0번 키를 폐기합니다. `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`을 켠 빌드에서는 순서를 바꾸면 폐기 함수가 `ESP_FAIL`을 돌려줍니다. 끈 빌드에는 이 보호가 없습니다. 폐기한 뒤에는 `key0`으로만 서명한 옛 app이 부팅되지 않습니다. 폐기도 되돌릴 수 없으니 새 app이 확실히 동작하는지 먼저 확인합니다.

### 2. 다른 비밀 키는 먼저 굽습니다

C3에는 키를 넣는 칸이 여섯 개(`BLOCK_KEY0`~`BLOCK_KEY5`) 있습니다. 예비 서명 키까지 두 칸, flash 암호화에 한 칸을 쓰면 셋이 남습니다. 서버 인증용 HMAC(Hash-based Message Authentication Code) 키처럼 소프트웨어가 읽으면 안 되는 키를 여기에 둡니다. 이때 **`BLOCK_KEY5`부터 거꾸로** 채웁니다. 칩의 결함 때문에 flash 암호화 키는 `BLOCK_KEY5`에 넣을 수 없고, bootloader는 `BLOCK_KEY0`부터 빈 칸을 찾아 씁니다. 앞에서부터 세 칸을 채우면 Secure Boot는 구워졌는데 flash 암호화 키를 넣을 자리가 없는 장치가 됩니다.

이런 키는 Secure Boot보다 **먼저** 구워야 합니다. Secure Boot를 켜면 읽기 보호를 새로 거는 기능이 잠깁니다. 공격자가 서명 키의 digest를 읽기 보호해서 장치를 못 쓰게 만드는 것을 막기 위해서입니다. 가상 eFuse에서 순서를 거꾸로 해 봤습니다.

```bash
espsecure.py generate_flash_encryption_key fe.bin
practice() { espefuse.py --chip esp32c3 --virt --path-efuse-file practice.bin "$@"; }
practice burn_key_digest BLOCK_KEY0 key0.pem SECURE_BOOT_DIGEST0 BLOCK_KEY1 key1.pem SECURE_BOOT_DIGEST1
practice write_protect_efuse RD_DIS
practice burn_key BLOCK_KEY2 fe.bin XTS_AES_128_KEY
```

`--virt`는 칩에 연결하지 않고 파일에만 굽습니다. 연습할 때 이 옵션을 빼면 연결된 실제 보드에 구워집니다. 명령마다 `BURN`을 입력하라고 묻는데, 실제 보드에서도 똑같이 물으므로 입력하기 전에 `--virt`가 있는지 봅니다. `RD_DIS`의 쓰기를 막는 `write_protect_efuse`가 Secure Boot가 하는 일입니다. 그 뒤의 마지막 명령은 실패합니다.

```text
	Disabling read to key block

A fatal error occurred: This efuse cannot be read-disabled due the to RD_DIS field is already write-disabled
```

두 기능을 bootloader에서 함께 켜면 bootloader가 이 순서를 맞춥니다. Secure Boot만 먼저 켜고 Flash Encryption은 다음 버전에서 켜는 계획은 여기서 막힙니다. 함께 켭니다.

### 3. NVS의 비밀번호까지 암호화되게 합니다

Wi-Fi 비밀번호는 app이 아니라 NVS(Non-Volatile Storage) 영역에 있습니다. Flash Encryption은 app과 bootloader를 암호화하지만 NVS는 직접 암호화하지 않습니다. 따로 NVS 암호화가 필요하고, Flash Encryption을 켜면 기본으로 함께 켜집니다. 문제는 그 키를 담을 partition입니다. 기본 partition table로 QEMU에서 켜 보면 app이 시작하지 못합니다.

```text
I (854) nvs_sec_provider: NVS Encryption - Registering Flash encryption-based scheme...
E (856) nvs_sec_provider: partition with subtype "nvs_keys" not found
E (857) cpu_start: init function 0x42009ea8 has failed (0xffffffff), aborting
```

partition table에 다음 줄을 넣습니다. ESP-IDF의 `partitions_two_ota_encr_nvs.csv`를 시작점으로 써도 됩니다. partition 대신 eFuse의 HMAC 키로 NVS를 암호화하는 방식(`CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC`)도 있습니다. 이때는 키를 구운 칸의 번호를 `CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID`에 적습니다. `BLOCK_KEY5`라면 5입니다. 기본값 6은 없는 칸이라 빌드가 멈춥니다. 그 키도 Secure Boot보다 먼저 굽습니다. 가상 eFuse에서는 앞에서 `RD_DIS`를 잠근 `practice.bin`을 지우고 다음처럼 연습합니다.

```bash
rm practice.bin
head -c 32 /dev/urandom > hmac.bin
practice burn_key BLOCK_KEY5 hmac.bin HMAC_UP
practice summary
```

```text title="partitions.csv"
nvs_key,  data, nvs_keys,,        0x1000, encrypted
```

OTA는 보통 app만 바꾸므로 partition table은 출하 전에 확정해야 합니다. 서명하면 bootloader도 커집니다. hello 예제의 bootloader는 서명 구역까지 0xB000이었고, partition table의 기본 위치인 0x8000을 넘습니다. 그래서 위치를 0xC000으로 옮깁니다. 두 기능을 함께 켜는 설정은 다음과 같습니다.

> ⚠️ 이 설정으로 만든 bootloader를 실제 보드에 쓰고 전원을 켜면 묻지 않고 eFuse를 굽습니다. `CONFIG_SECURE_FLASH_ENC_ENABLED`를 빼고 Secure Boot만 구우면 그 보드에서는 나중에 Flash Encryption을 켤 수 없습니다.

```ini title="sdkconfig.defaults"
CONFIG_SECURE_BOOT=y
CONFIG_SECURE_BOOT_V2_ENABLED=y
CONFIG_SECURE_BOOT_SIGNING_KEY="key0.pem"
CONFIG_SECURE_FLASH_ENC_ENABLED=y
CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT=y
CONFIG_PARTITION_TABLE_CUSTOM=y
CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="partitions.csv"
CONFIG_PARTITION_TABLE_OFFSET=0xC000
CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y
```

마지막 줄은 새 app이 실패했을 때 이전 app으로 돌아가게 하는 설정입니다. bootloader가 읽는 설정이라 출하한 뒤에는 app OTA로 넣을 수 없습니다. 이 설정을 켜면 OTA로 받은 app은 정상임을 확인한 뒤 `esp_ota_mark_app_valid_cancel_rollback()`을 불러야 합니다. 옛 펌웨어를 막는 anti-rollback을 쓸지도 지금 정합니다.

제품용 빌드에서는 `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT` 대신 `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE=y`를 씁니다. 이미 빌드한 프로젝트에서 이 파일만 고치면 `sdkconfig`에 남은 옛 모드로 빌드됩니다([Ch 9](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build)). 연습용과 제품용은 build 디렉터리와 `sdkconfig`를 따로 두고, 보드에 쓰기 전에 그 빌드의 `sdkconfig`에서 `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_`로 시작하는 줄을 직접 확인합니다. 이 조합은 v5.4.2의 Kconfig를 읽고 정한 것이고 빌드해 보지는 않았습니다. 버릴 보드에 쓰기 전에 QEMU에서 먼저 부팅합니다. Secure Boot를 켠 이미지를 QEMU에 넣으려면 QEMU용 `sdkconfig`에만 `CONFIG_SECURE_BOOT_FLASH_BOOTLOADER_DEFAULT=y`를 더합니다([QEMU 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/tools/qemu.html)). **실제 보드용 빌드에는 넣지 않습니다.** 넣으면 `idf.py flash`가 서명이 하나뿐인 bootloader까지 써서 예비 키 자리가 폐기됩니다.

### 4. OTA가 되는지 먼저 확인합니다

Release 모드로 구운 뒤에는 USB나 UART로 새 펌웨어를 넣을 수 없습니다. 써넣을 수는 있어도 암호화되지 않은 펌웨어라 부팅되지 않습니다. 남는 길은 OTA뿐입니다. OTA는 app이 받아 암호화하면서 씁니다. OTA 코드에 버그가 있는 채로 구우면 고칠 방법이 없습니다.

그래서 굽기 전에 다음을 시험합니다.

- 서명한 새 app을 OTA로 받아 부팅되는지
- 한 바이트를 바꾼 app을 거부하는지. 서명 없는 app을 거부하는지는 Secure Boot를 켠 보드에서만 확인할 수 있으므로 아래 순서의 6번에서 봅니다
- 새 app이 Wi-Fi에 연결하지 못한 채 다시 시작하면 이전 app으로 돌아가는지

세 번째에는 `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`이 필요하고, 새 app은 정상임을 확인한 뒤에 `esp_ota_mark_app_valid_cancel_rollback()`을 부릅니다. app OTA는 **bootloader를 바꾸지 않으므로**, bootloader가 읽는 이런 설정은 첫 출하 때 켜져 있어야 합니다. 옛 버전 설치를 막는 anti-rollback도 마찬가지입니다.

## 옛 펌웨어를 막는 anti-rollback

작년에 배포한 펌웨어에서 취약점을 찾아 고쳤습니다. 작년 펌웨어에도 우리 서명이 있으므로 Secure Boot는 통과시킵니다. `CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK`을 켜면 bootloader가 app의 `secure_version`을 eFuse의 값과 비교해 낮은 것을 거부합니다.

공장에서 처음 쓴 app의 버전은 첫 부팅에서 bootloader가 바로 굽습니다. 그 뒤 OTA로 받은 app의 버전은 `esp_ota_mark_app_valid_cancel_rollback()`을 부를 때 올라갑니다. 새 app이 정상인지 확인한 뒤에 불러야 합니다. 먼저 부르면 문제가 생겨도 옛 버전으로 돌아갈 수 없습니다.

두 가지 제약이 있습니다. C3에서는 16번까지만 올릴 수 있으니 모든 배포가 아니라 취약점을 고친 배포에서만 올립니다. partition table에 `factory`나 `test` app 구역이 있으면 쓸 수 없습니다. 앞의 `partitions_two_ota_encr_nvs.csv`에는 `factory`가 있으므로 그 줄을 지웁니다.

## Development 모드로 연습합니다

Flash Encryption에는 두 모드가 있습니다.

| | Development | Release |
|------|------|------|
| USB나 UART로 새 펌웨어 | `idf.py encrypted-flash`로 가능 | 불가 |
| 암호화를 다시 끄기 | 한 번 가능 | 불가 |
| 쓰는 곳 | 개발용 보드 | 판매할 제품 |

Development 모드는 안전하지 않습니다. 케이스를 연 사람도 같은 방법으로 펌웨어를 써넣을 수 있기 때문입니다. 동작을 익힐 때만 씁니다. 이 모드도 JTAG을 막는 eFuse를 굽습니다. 디버거를 계속 쓸 보드에는 켜지 않습니다.

실물 보드보다 먼저 QEMU를 씁니다. 설치와 `idf.py qemu` 실행은 [Ch 1](/blog/embedded/riscv/esp32-c3-mastering/chapter01-overview#qemu에서-실행한-부팅-로그)에 있습니다. QEMU의 eFuse는 `build/qemu_efuse.bin` 파일이라 지우고 다시 할 수 있습니다. Secure Boot는 켜지 않고 Flash Encryption만 Development 모드로 켠 hello 예제의 첫 부팅 로그입니다. 그래서 앞 그림의 1, 2단계는 나오지 않습니다.

```text
I (51) boot: Loaded app from partition at offset 0x20000
I (52) boot: Checking flash encryption...
I (56) efuse: Batch mode of writing fields is enabled
I (57) flash_encrypt: Generating new flash encryption key...
I (58) efuse: Writing EFUSE_BLK_KEY0 with purpose 4
W (59) flash_encrypt: Not disabling UART bootloader encryption
I (60) flash_encrypt: Disable UART bootloader cache...
I (60) flash_encrypt: Disable JTAG...
...
I (186) flash_encrypt: bootloader encrypted successfully
I (196) flash_encrypt: partition table encrypted and loaded successfully
...
I (232) flash_encrypt: Encrypting partition 2 at offset 0x20000 (length 0x2d8f0)...
I (675) flash_encrypt: Done encrypting
...
I (708) flash_encrypt: Flash encryption completed
I (709) boot: Resetting with flash encryption enabled...
```

앞 그림의 4, 5, 6단계가 차례로 보입니다. `purpose 4`는 flash 암호화 키라는 뜻입니다. `Not disabling UART bootloader encryption`이 Development 모드라는 표시이고, Release에서는 `Disable UART bootloader encryption...`이 나옵니다. 부팅 앞뒤의 flash 내용은 이렇게 바뀝니다.

```text
plaintext app (c3_hello.bin) first 16 bytes:
00000000: e906 021f ea02 3840 ee00 0000 0500 0303  ......8@........
qemu_flash.bin @0x20000 after first boot:
00020000: 863b 0776 9a1e 8d73 8142 488d 96e9 2516  .;.v...s.BH...%.
```

암호문은 쓰인 주소에 따라 달라집니다. 0x20000용으로 암호화한 파일을 다른 주소에 쓰면 부팅되지 않습니다.

### 암호화 횟수를 세는 비트

켜졌는지는 eFuse의 `SPI_BOOT_CRYPT_CNT` 세 비트로 압니다. 숫자가 아니라 **1인 비트의 개수**가 홀수면 켜진 것입니다. 가상 eFuse에 굽고 `espefuse.py summary`로 읽은 결과입니다.

| 값 | 1의 개수 | 상태 |
|------|------|------|
| `0b000` | 0 | 꺼짐 |
| `0b001` | 1 | 켜짐. Development의 첫 부팅 |
| `0b011` | 2 | 꺼짐. 평문을 다시 쓸 수 있음 |
| `0b111` | 3 | 켜짐. 더 바꿀 수 없음. Release의 첫 부팅 |

Development에서 한 번 끄고 다시 켜면 세 비트를 다 씁니다. 그 뒤로는 끌 수 없습니다.

## 굽고 난 뒤 확인하기

두 기능을 Release로 켜면 다운로드 모드도 Secure Download 모드로 바뀌는 것이 기본값입니다. 이 뒤로는 `espefuse.py`를 쓸 수 없습니다. 굽기 전의 `espefuse.py summary` 결과는 미리 저장해 두고, 구운 뒤의 확인은 app이 합니다. ESP-IDF에 검사 함수가 있습니다.

```c title="c3-release-check.c"
#include <stdbool.h>
#include "esp_flash_encrypt.h"
#include "esp_secure_boot.h"

/* Call from the factory test. Both checks run, so the log shows every gap. */
bool c3_is_locked(void) {
    bool flash = esp_flash_encryption_cfg_verify_release_mode();
    bool boot = esp_secure_boot_cfg_verify_release_mode();
    return flash && boot;
}
```

`false`면 빠진 eFuse를 로그에 하나씩 적습니다. 예를 들어 `Not disabled UART bootloader encryption`은 Development 모드로 구웠다는 뜻입니다. 이 장치는 출하하지 않습니다. 빠진 설정은 app에서 `esp_flash_encryption_set_release_mode()`로 채울 수도 있지만, 이것도 되돌릴 수 없으니 왜 빠졌는지부터 찾습니다.

## 장치마다 다른 비밀: HMAC

서버가 진짜 우리 장치인지 확인하려면 장치마다 다른 비밀이 필요합니다. 비밀을 flash에 두는 대신 eFuse의 키 칸에 넣고 읽기 보호하면, app도 키를 읽지 못하고 계산만 시킬 수 있습니다.

```c title="c3-hmac.c"
#include <stddef.h>
#include <stdint.h>
#include "esp_hmac.h"

esp_err_t c3_hmac(hmac_key_id_t key, const void *message, size_t length,
                   uint8_t output[32]) {
    if (key < HMAC_KEY0 || key >= HMAC_KEY_MAX || !message || !output || length > 4096)
        return ESP_ERR_INVALID_ARG;
    return esp_hmac_calculate(key, message, length, output);
}
```

키의 용도는 `HMAC_UP`이어야 합니다. QEMU의 가상 eFuse에 0x00~0x1F를 넣고 `"hello c3"`을 계산한 값은 컴퓨터의 Python `hmac` 결과와 같았습니다.

```text
c3_hmac -> ESP_OK: 13c290e5d64c743569f03cc356e0838e8661160c5e8d1efaa05055b49282dc4c
host HMAC-SHA256: 13c290e5d64c743569f03cc356e0838e8661160c5e8d1efaa05055b49282dc4c
```

RSA 키가 든 인증서로 서버에 접속한다면 같은 방식으로 개인 키를 감추는 Digital Signature 장치를 씁니다. 방법은 [Digital Signature 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/ds.html)에 있습니다.

## 양산 전 순서

아래로 내려갈수록 되돌리기 어렵습니다. 한 줄이 통과해야 다음으로 갑니다.

| 순서 | 할 일 | 통과 기준 |
|------|------|------|
| 1 | 칩 revision 확인 | `esptool.py -p <PORT> --chip esp32c3 chip_id`의 `revision`이 v0.3 이상. 그 아래는 Secure Boot V2가 없음 |
| 2 | QEMU에서 제품의 partition table로 부팅 | `nvs_keys` 오류가 없고 app이 시작함 |
| 3 | bootloader 서명 확인 | **보드에 쓸 파일**의 `signature_info_v2`에 키가 둘 이상 |
| 4 | 보안을 켜지 않은 보드에서 OTA와 되돌리기 | 새 app으로 바뀌고, 실패하면 돌아옴 |
| 5 | **버려도 되는 보드** 한 대에 쓸 비밀 키(HMAC 등)를 먼저 굽고, 이어서 Release로 굽기 | `espefuse.py -p <PORT> --chip esp32c3 burn_key BLOCK_KEY5 hmac.bin HMAC_UP`으로 굽고, 같은 포트의 `summary`에서 `KEY_PURPOSE_5`가 `HMAC_UP`이고 키가 읽히지 않는지 확인한 뒤 진행. `hmac.bin`은 장치마다 새로 만듦. 구운 뒤 `c3_is_locked()`가 `true` |
| 6 | 그 보드에서 OTA, 서명 없는 app 거부 | 둘 다 통과. 실패하면 양산하지 않음 |
| 7 | `key1`로 서명한 app을 OTA로 | 부팅됨. 예비 키가 정말 등록됐다는 증거 |
| 8 | 양산 | 한 대씩 5단계와 같은 순서로 굽고 확인. 장치마다 칩 revision, 굽기 전 `summary`, ESP-IDF 버전과 `sdkconfig`, bootloader의 공개키 digest를 기록 |

6번과 7번의 app은 빌드가 남긴 서명 전 파일로 만듭니다. `build/<프로젝트>-unsigned.bin`을 그대로 보내면 서명 없는 app이고, `espsecure.py sign_data --version 2 --keyfile key1.pem --output app-key1.bin build/<프로젝트>-unsigned.bin`으로 만든 파일이 `key1`로만 서명한 app입니다.

7번을 건너뛰는 일이 많습니다. 예비 키는 필요한 날에야 처음 써 보게 되는데, 그때 등록되지 않은 것을 알면 늦습니다.

막혔을 때는 다음을 봅니다.

| 증상 | 원인 | 되돌릴 수 있나 |
|------|------|------|
| `No application key digest matches the bootloader key digest.` | app과 bootloader를 다른 키로 서명함 | 예. 굽기 전에 멈춤 |
| `partition with subtype "nvs_keys" not found` | partition table에 키 구역이 없음 | Development면 table을 고쳐 `idf.py encrypted-flash`로 다시 씀. Release면 불가. app이 시작하지 못해 OTA도 받지 못함 |
| `invalid header: 0x...`가 반복됨 | 암호화가 켜진 장치에 평문을 씀 | Development면 `idf.py encrypted-flash`. Release면 불가 |
| `Flash encryption mode is DEVELOPMENT (not secure)` | 개발용 설정으로 빌드함 | 출하 전이면 Release로 바꿈 |

## 정리

- Secure Boot는 누가 만든 펌웨어인지를, Flash Encryption은 읽어도 알 수 없음을, anti-rollback은 옛 버전이 아님을 지킵니다.
- 굽는 일은 첫 부팅에서 bootloader가 합니다. 쓰지 않은 서명 키 자리는 이때 폐기됩니다.
- 예비 서명 키, `nvs_keys` partition, 되돌리기 설정은 첫 출하 전에 들어가야 합니다. HMAC 같은 비밀 키는 Secure Boot보다 먼저 굽습니다.
- Release로 구운 장치를 고치는 길은 OTA뿐입니다. OTA를 먼저 시험합니다.
- 가상 eFuse, QEMU, 버려도 되는 보드 한 대 순으로 연습하고 양산합니다.

## 다음 편

[Ch 12: 전력 관리 — Modem·Light·Deep Sleep와 Wake 소스](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management)는 이 시리즈의 마지막 장입니다. 배터리로 도는 문 센서를 예로 sleep 모드를 고르고, 1년을 가는지 계산하고, 움직인 문을 놓치지 않는 코드를 만듭니다.

## 관련 항목

- [Ch 3: 메모리 맵과 플래시](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash) — partition table과 NVS가 flash의 어디에 있는지
- [Ch 7: WiFi 4 스택](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack) — 지키려는 Wi-Fi 비밀번호가 저장되는 과정
- [Embedded Security: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 어떤 공격까지 막을지 정하는 법
- [Security Features Enablement Workflows](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/security-features-enablement-workflows.html) — 첫 부팅에 맡기지 않고 컴퓨터에서 하나씩 굽는 공식 절차
- [ESP32-C3 TRM v1.4](https://www.espressif.com/sites/default/files/documentation/esp32-c3_technical_reference_manual_en.pdf) — 4장, eFuse 칸과 비트의 전체 목록
