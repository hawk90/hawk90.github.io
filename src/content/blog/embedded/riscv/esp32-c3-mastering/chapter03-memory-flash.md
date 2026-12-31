---
title: "ESP32-C3 메모리 맵과 플래시 — SPIFFS·LittleFS 파일시스템 선택"
slug: "embedded/riscv/esp32-c3-mastering/chapter03-memory-flash"
date: 2026-05-20T09:03:00
description: "설정을 저장하는 순간 플러그가 뽑히면 무엇이 남을까요? ESP-IDF v5.4.2의 NVS, SPIFFS와 LittleFS를 PC에서 돌리며 쓰는 도중 수만 번 전원을 끊어 비교하고, 저장 방법을 고른 뒤 ESP32-C3의 flash와 RAM을 나눕니다."
series: "ESP32-C3 Mastering"
seriesOrder: 3
tags: [memory, flash, mmu, spiffs, littlefs, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **작은 설정은 NVS에 정수나 문자열로, 파일이 필요하면 LittleFS에 둡니다.** SPIFFS에서 파일을 그냥 덮어쓰면 저장하는 도중 전원이 끊겼을 때 옛 설정까지 잃습니다. flash를 나누는 표는 제품이 나간 뒤에 바꾸기 어려우므로 처음에 OTA 자리까지 잡습니다.

## 어떤 문제를 푸는가

ESP32-C3로 만든 스마트 플러그가 있습니다. 사용자가 휴대폰에서 설정을 바꾸면 1,000바이트짜리 설정 파일을 flash에 저장합니다. 그런데 이 제품은 콘센트에서 뽑는 물건입니다. 저장하는 순간에 뽑으면 어떻게 될까요?

바라는 답은 둘 중 하나입니다. 옛 설정이 남거나, 새 설정이 들어가 있어야 합니다. 둘 다 없으면 Wi-Fi 이름까지 사라져 공장 초기화한 장치가 됩니다. ESP-IDF에서 고를 수 있는 저장 방법은 세 가지입니다.

- **NVS**(Non-Volatile Storage): 이름과 값의 쌍. ESP-IDF에 들어 있음
- **SPIFFS**: 폴더가 없는 단순한 파일시스템. ESP-IDF에 들어 있음
- **LittleFS**: 파일과 폴더. `joltwallet/littlefs`를 component로 받아서 씀

이 장은 세 가지를 직접 끊어 보고 고릅니다. 그다음 flash를 나누고, 마지막으로 RAM을 봅니다. ESP-IDF v5.4.2 기준입니다.

## flash는 덮어쓸 수 없습니다

flash에 쓰는 일은 bit를 1에서 0으로 바꾸는 것뿐입니다. 0을 1로 되돌리려면 4 KB 단위로 지워야 합니다. 그래서 "파일을 덮어쓴다"는 동작은 flash에 없습니다. 어떤 방법이든 새 내용을 빈 곳에 쓰고, 옛 내용을 버리고, 어느 것이 진짜인지 표시합니다. **이 셋의 순서가 전원이 끊겼을 때의 운명을 정합니다.**

- 새것을 다 쓰고 → 표시를 바꾸고 → 옛것을 버리면, 언제 끊겨도 하나는 남습니다.
- 옛것을 버리고 → 새것을 쓰면, 그 사이에 끊겼을 때 아무것도 없습니다.

## 쓰는 도중에 끊어 봤습니다

보드에서 플러그를 수천 번 뽑는 대신, RAM에 flash를 흉내 내고 그 위에서 실제 코드를 돌렸습니다. NVS와 SPIFFS는 ESP-IDF v5.4.2의 소스이고, LittleFS는 `joltwallet/littlefs` 1.14.8이 쓰는 v2.9.3입니다. 설정값도 각각의 기본값입니다.

1,000바이트 설정을 새것으로 바꾸면서 **16바이트를 쓸 때마다, 그리고 4 KB를 지울 때마다** 전원을 끊습니다. 지우다가 끊기면 반만 지워진 것으로 합니다. 다시 켜서 설정을 읽고 세 가지로 나눕니다. 이것을 100번의 저장에 대해 반복했습니다. 영역의 크기는 256 KB입니다.

| 방법 | 끊은 횟수 | 옛 설정 | 새 설정 | **둘 다 잃음** |
|---|---:|---:|---:|---:|
| NVS, 문자열 | 7,470 | 96.0% | 4.0% | **0%** |
| NVS, blob | 7,898 | 93.8% | 5.1% | **1.1%** |
| LittleFS, 덮어쓰기 | 7,306 | 92.1% | 7.9% | **0%** |
| LittleFS, 새 파일을 쓰고 이름 바꾸기 | 8,917 | 95.4% | 4.6% | **0%** |
| SPIFFS, 덮어쓰기 | 11,612 | 1.7% | 10.3% | **87.9%** |
| SPIFFS, 새 파일을 쓰고 이름 바꾸기 | 12,433 | 75.9% | 1.6% | **22.5%** |

비율은 끊은 **위치**의 비율이지 고장 날 확률이 아닙니다. 저장하는 시간은 하루 가운데 아주 짧으니 실제로는 훨씬 드뭅니다. 하지만 0%와 87.9%의 차이는 장치가 많아지면 드러납니다. 실제 flash는 전원이 약해질 때 값이 애매하게 써지는 등 이 모형보다 거칠 수 있습니다. 0%는 "이 모형에서 잃은 적이 없다"는 뜻입니다.

256 KB에서는 NVS가 거의 지울 일이 없습니다. 뒤에서 나눌 크기인 24 KB로 줄이면 계속 지우며 쓰는데, 그때도 문자열은 0%, blob은 1.1%였습니다(`flash.h`의 `SIZE`를 `6 * SECTOR`로 바꿔 잼).

### SPIFFS는 왜 잃나

파일을 `"w"`로 열면 길이를 0으로 만들고 시작합니다. SPIFFS는 이때 옛 내용을 정말로 버립니다. 새것을 다 쓸 때까지는 아무것도 없는 상태입니다. `esp_spiffs_check()`를 켜는 대로 돌려도 85.4%였습니다. 구조를 고칠 수는 있어도 버린 내용을 되살리지는 못합니다.

흔한 대책은 새 이름으로 쓰고 이름을 바꾸는 것입니다. 이것도 22.5%를 잃었습니다. SPIFFS는 이미 있는 이름으로 바꿀 수 없어서, 옛 파일을 먼저 지우고 이름을 바꿔야 합니다. 그 사이에 끊기면 `settings`가 없습니다. 다만 이때 `settings.new`는 온전합니다. `settings`가 없으면 `settings.new`를 읽게 하자, 한 번 끊었을 때는 0%가 됐습니다.

**읽기만 해서는 부족합니다.** 그 상태에서 다음 저장을 시작하면 하나뿐인 `settings.new`를 비우고 새로 쓰기 때문입니다. `settings.new`만 남은 채로 다음 저장도 끊어 보니 3,673번 가운데 86.4%가 둘 다 잃었습니다. 부팅할 때 `settings`가 없고 `settings.new`가 있으면 **먼저 이름을 `settings`로 바꾸고** 나서 저장하게 하자, 두 번째도 4,032번 모두 하나는 남았습니다. 이미 SPIFFS로 나간 제품이라면 이렇게 고칩니다. 파일시스템을 연 바로 뒤, 첫 저장보다 먼저 부릅니다.

```c
void finish_rename(void) {                  /* paths depend on your base_path */
    struct stat s;                          /* sys/stat.h */
    if (stat("/spiffs/settings", &s) != 0 && stat("/spiffs/settings.new", &s) == 0)
        rename("/spiffs/settings.new", "/spiffs/settings");
}
```

순서는 뒤의 시험 코드로 확인했고, 이 함수 자체는 ESP-IDF에서 빌드하지 않았습니다.

공간도 넉넉해야 합니다. 24 KB로 줄이면 한 번만 끊어도 새 파일까지 읽는 방법이 17.6%를 잃었습니다.

LittleFS는 새 내용을 빈 곳에 쓰고, 파일을 닫을 때 표시를 한 번에 바꿉니다. 그래서 그냥 덮어써도 됩니다. 반대로 말하면 **`fclose()`나 `fsync()`까지 끝나야 저장된 것입니다.** 열어 둔 채로 계속 쓰는 로그 파일은 끊기면 마지막으로 닫은 상태로 돌아갑니다.

### NVS의 blob은 한 군데가 비어 있습니다

NVS 문서는 전원이 언제 끊겨도 쓰고 있던 값만 잃는다고 [설명합니다](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/storage/nvs_flash.html). 문자열은 그대로였지만 blob은 저장할 때마다 한 군데쯤에서 옛 값까지 사라졌습니다.

blob은 데이터를 먼저 쓰고 색인을 나중에 씁니다. 데이터를 다 쓰고 색인을 쓰기 직전에 끊기면, 다음 부팅의 [중복 검사](https://github.com/espressif/esp-idf/blob/v5.4.2/components/nvs_flash/src/nvs_page.cpp#L697-L702)가 몇 번째 판인지 보지 않고 같은 이름의 첫 데이터를 지웁니다. 그것이 옛 데이터입니다. 짝을 잃은 색인도 함께 지워져 `ESP_ERR_NVS_NOT_FOUND`가 됩니다. 보드가 아니라 PC에서 같은 소스를 돌려 확인한 결과입니다.

창은 매우 좁지만 피하기도 쉽습니다. 잃으면 안 되는 값은 문자열로 저장합니다. 숫자 하나라면 정수로 저장합니다. 정수는 이 시험에 넣지 않았고, 쓰고 있던 값만 잃는다는 NVS 문서의 설명을 따른 것입니다. JSON이라면 `nvs_set_str()`로 4,000바이트까지 넣을 수 있습니다. blob을 꼭 써야 하면 두 이름에 번갈아 저장하고, 순번이 큰 쪽을 읽습니다.

## 그래서 무엇을 고르나

| 저장할 것 | 고를 것 | 이유 |
|---|---|---|
| Wi-Fi 정보, 보정값, 스위치 상태 | NVS의 정수와 문자열 | 값 하나가 통째로 바뀜. 가장 간단함 |
| 웹 페이지, 인증서 묶음, 여러 파일 | LittleFS | 폴더가 있고 덮어써도 안전함 |
| 계속 쌓이는 로그 | LittleFS | 주기적으로 닫아야 남음 |
| PC에서 SD 카드를 읽어야 함 | FAT | 전원이 끊기는 것에 약함. [Modern Recipes 5-13](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs) |
| 이미 SPIFFS로 나간 제품 | 그대로 두고 저장 순서를 고침 | 파일시스템을 바꾸려면 자료를 옮겨야 함 |

NVS는 기본으로 암호화되지 않습니다. flash를 읽을 수 있는 사람은 Wi-Fi 비밀번호도 읽습니다. 암호화하는 방법은 [Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security#3-nvs의-비밀번호까지-암호화되게-합니다)에 있습니다.

새 제품에서 SPIFFS를 고를 이유는 "외부 component를 쓸 수 없다" 정도입니다. SPIFFS는 [폴더를 지원하지 않고, 공간의 75%쯤만 안정적으로 쓸 수 있습니다](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/storage/spiffs.html).

### NVS에 저장하는 코드

부르기 전에 `nvs_flash_init()`이 성공해야 합니다.

```c title="c3-nvs.c"
#include <stddef.h>
#include "nvs.h"
#include "esp_err.h"

esp_err_t save_ssid(const char *ssid) {
    if (!ssid) return ESP_ERR_INVALID_ARG;
    nvs_handle_t handle;
    esp_err_t error = nvs_open("storage", NVS_READWRITE, &handle);
    if (error != ESP_OK) return error;
    error = nvs_set_str(handle, "ssid", ssid);
    if (error == ESP_OK) error = nvs_commit(handle);
    nvs_close(handle);
    return error;
}

esp_err_t load_ssid(char *out, size_t *capacity) {
    if (!out || !capacity || !*capacity) return ESP_ERR_INVALID_ARG;
    nvs_handle_t handle;
    esp_err_t error = nvs_open("storage", NVS_READONLY, &handle);
    if (error != ESP_OK) return error;
    error = nvs_get_str(handle, "ssid", out, capacity);
    nvs_close(handle);
    return error;
}
```

새 flash에서 차례로 부른 QEMU 결과입니다.

```text
nvs_flash_init: ESP_OK
load before save: ESP_ERR_NVS_NOT_FOUND
save: ESP_OK
load after save: ESP_OK value=my-ap len=6
load into 3-byte buffer: ESP_ERR_NVS_INVALID_LENGTH required=6
```

첫 부팅에는 저장한 적이 없으니 `NOT_FOUND`가 정상입니다. 오류가 아니라 기본값을 쓰라는 신호로 다룹니다. 이름은 15글자까지입니다.

> ⚠️ 예제에서 베낀 초기화 코드를 확인합니다. `nvs_flash_init()`이 `ESP_ERR_NVS_NO_FREE_PAGES`나 `ESP_ERR_NVS_NEW_VERSION_FOUND`를 돌려주면 `nvs_flash_erase()`를 부르는 코드가 많습니다. [ESP-IDF 예제](https://github.com/espressif/esp-idf/blob/v5.4.2/examples/storage/nvs_rw_value/main/nvs_value_example_main.c)가 그렇습니다. 예제에서는 괜찮지만 제품에서는 **사용자의 설정을 모두 지웁니다.** 제품에서는 자동으로 지우지 않습니다. 기본값으로 켜고 오류를 알린 뒤, 사용자가 공장 초기화를 골랐을 때만 지웁니다. NVS partition을 줄이는 업데이트도 하지 않습니다.

### LittleFS를 여는 코드

`idf.py add-dependency "joltwallet/littlefs==1.14.8"`로 받고, 다음 절의 표에 있는 `storage` 구역을 엽니다.

```c
#include "esp_littlefs.h"

esp_err_t storage_open(void) {
    esp_vfs_littlefs_conf_t conf = {
        .base_path = "/data",
        .partition_label = "storage",
        .format_if_mount_failed = false,
    };
    return esp_vfs_littlefs_register(&conf);        /* then use fopen("/data/settings", "w") */
}
```

`format_if_mount_failed`를 `true`로 두면 열지 못했을 때 **파일을 모두 지웁니다.** 공장에서 처음 켤 때만 포맷하게 합니다. 저장할 때는 `fwrite()`와 `fclose()`의 반환값까지 확인해야 성공입니다. 이 조각은 component 1.14.8의 헤더에 맞춰 적은 것이고 따로 빌드하지는 않았습니다.

## flash를 나눕니다

flash의 어디에 무엇을 둘지는 partition table이 정합니다. 4 MB flash에 앱 두 벌, 설정, 파일 영역을 넣은 예입니다.

```csv title="partitions.csv"
# Name,   Type, SubType,  Offset,   Size
nvs,      data, nvs,      0x9000,   0x6000
otadata,  data, ota,      0xf000,   0x2000
ota_0,    app,  ota_0,    0x20000,  0x180000
ota_1,    app,  ota_1,    0x1a0000, 0x180000
storage,  data, littlefs, 0x320000, 0xe0000
```

- `nvs`는 24 KB입니다. NVS는 4 KB 하나를 정리용으로 비워 둡니다.
- `ota_0`과 `ota_1`은 업데이트용 앱 자리 두 개입니다. 한쪽이 도는 동안 다른 쪽에 새 앱을 받습니다. 앱의 시작 주소는 64 KB의 배수여야 합니다.
- `storage`를 맨 뒤에 둡니다. 앞의 것들을 먼저 정하고 남은 공간을 모두 줍니다. `0x320000 + 0xe0000`이 정확히 4 MB입니다.

빌드가 이 표를 검사합니다. 같은 검사기를 직접 돌린 결과입니다. 셋 다 일부러 틀리게 했습니다.

```text
$ python3 gen_esp32part.py --flash-size 2MB partitions.csv p.bin
Partitions tables occupies 4.0MB of flash (4194304 bytes) which does not fit in configured flash size 2MB. ...
# ota_1 starts at 0x190000
CSV Error at line 5: Partitions overlap. Partition sets offset 0x190000. Previous partition ends 0x1a0000
# ota_0 starts at 0x11000
Partition ota_0 invalid: Offset 0x11000 is not aligned to 0x10000
```

첫째는 `sdkconfig`의 flash 크기가 실제보다 작게 되어 있을 때 자주 봅니다. `idf.py menuconfig`의 `Serial Flasher Config`에서 고칩니다. 이 표를 쓰려면 `Partition Table`에서 `Custom partition table CSV`를 고릅니다.

**이 표는 나중에 바꾸기 어렵습니다.** OTA는 앱 자리만 바꾸고 표는 그대로 둡니다. 현장의 장치에서 표를 고쳐 쓰다가 전원이 끊기면 부팅할 앱을 찾지 못합니다. 그래서 처음에 이렇게 정합니다.

1. 지금 앱 크기를 재고, 앞으로 커질 것을 넣어 앱 자리를 정합니다. 예에서는 1.5 MB입니다. `idf.py build`가 끝에 남은 공간을 보여 줍니다.
2. OTA를 당장 하지 않아도 자리 두 개를 잡습니다. 이미 나간 장치에 원격으로 만들어 넣기는 위험합니다.
3. 설정과 파일은 앱과 다른 partition에 둡니다. 그래야 OTA를 해도 남습니다.
4. Secure Boot나 Flash Encryption을 켤 계획이면 지금 정합니다. NVS 키를 담을 `nvs_keys` 구역이 더 필요합니다. 서명한 bootloader가 커지면 표의 위치도 뒤로 옮겨야 해서, `0x9000`에서 시작하는 위의 `nvs`부터 주소를 다시 잡습니다([Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)).

### OTA로 새 앱을 받습니다

`esp_https_ota()`가 받기, 쓰기, 부팅할 자리 바꾸기를 한 번에 합니다. 끝날 때까지 돌아오지 않으므로 전용 task에서 부릅니다.

```c title="c3-ota.c"
#include "esp_https_ota.h"

extern const char server_cert_pem_start[] asm("_binary_server_cert_pem_start");

esp_err_t do_ota(const char *url) {
    esp_http_client_config_t http = { .url = url, .cert_pem = server_cert_pem_start };
    esp_https_ota_config_t ota = { .http_config = &http };
    return esp_https_ota(&ota);
}
```

- 서버 인증서는 component의 `CMakeLists.txt`에 `EMBED_TXTFILES "server_cert.pem"`을 적으면 위의 이름으로 앱에 들어갑니다.
- `ESP_OK`가 와도 아직 옛 앱이 돌고 있습니다. `esp_restart()`를 불러야 새 앱으로 켜집니다.
- 실패하면 부팅할 자리를 바꾸지 않으므로 지금 앱이 그대로 남습니다.

### OTA는 새 앱이 스스로 확인해야 끝납니다

새 앱이 부팅은 되는데 Wi-Fi에 붙지 못하면, 다시 업데이트할 수도 없습니다. `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`(기본값은 꺼짐)을 켜면 bootloader가 되돌려 줍니다. OTA는 bootloader를 바꾸지 않으므로 **첫 출하 이미지부터** 켜야 합니다. 나중에 앱에서만 켜면 되돌려 줄 bootloader가 없습니다.

1. 새 앱을 처음 부팅할 때 bootloader가 `PENDING_VERIFY`라고 적습니다.
2. 앱이 점검을 마치면 `esp_ota_mark_app_valid_cancel_rollback()`을 부릅니다. 여기까지 와야 업데이트가 끝납니다.
3. 부르기 전에 다시 켜지면 bootloader가 [`ABORTED`로 바꾸고](https://github.com/espressif/esp-idf/blob/v5.4.2/components/bootloader_support/src/bootloader_utility.c#L363-L365) 이전 앱으로 돌아갑니다. **기회는 한 번**이고, 시간 제한은 없습니다.

```c title="c3-ota-confirm.c"
#include <stdbool.h>
#include "esp_ota_ops.h"

void confirm_if_pending(bool self_test_ok) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    if (esp_ota_get_state_partition(running, &state) != ESP_OK) return;
    if (state != ESP_OTA_IMG_PENDING_VERIFY) return;
    if (self_test_ok)
        ESP_ERROR_CHECK(esp_ota_mark_app_valid_cancel_rollback());
    else
        esp_ota_mark_app_invalid_rollback_and_reboot();
}
```

`self_test_ok`에는 "부팅했다"가 아니라 **"다음 업데이트를 받을 수 있다"** 를 넣습니다. 서버에 연결되는 것까지 확인하는 것이 좋습니다. 점검이 영영 끝나지 않는 경우에 대비해 시간을 정하고 실패로 처리합니다. 사용자가 점검 중에 플러그를 뽑아도 되돌아가므로 점검은 짧게 합니다.

새 앱이 설정 형식을 바꿨다면 되돌아간 옛 앱이 그 설정을 읽게 됩니다. 확인이 끝난 뒤에 형식을 바꾸거나, 옛 앱이 모르는 값을 무시하게 만듭니다. 서명과 버전 되돌리기 방지는 [Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)에서 다룹니다.

## RAM은 400 KB이지만 주소는 둘입니다

![SRAM 1 384 KB는 데이터 버스 0x3FC80000과 명령 버스 0x40380000 두 주소로 보인다. flash는 cache를 거쳐 0x3C000000과 0x42000000의 8 MB 창으로, RTC 메모리 8 KB는 0x50000000으로 보인다](/images/blog/esp32-c3/diagrams/ch03-memory-map.svg)

주소는 [`soc.h`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/soc/esp32c3/include/soc/soc.h#L152-L177)의 값입니다. 세 가지만 알면 로그의 주소를 읽을 수 있습니다.

- **SRAM 1은 같은 메모리에 주소가 둘입니다.** 코드를 실행할 때는 `0x4038…`, 데이터를 읽을 때는 `0x3FC8…`로 접근합니다. 두 크기를 더하면 안 됩니다. SRAM은 384 KB에 cache로 쓰는 16 KB를 더한 400 KB입니다.
- **앱의 코드는 대부분 flash에 있습니다.** `0x42…`는 flash의 코드이고, `0x3C…`는 flash의 상수입니다. cache를 거쳐 읽습니다. 창의 크기 8 MB는 달린 flash의 크기와 관계없습니다.
- **`0x50000000`은 RTC 메모리입니다.** deep sleep에서도 전원이 유지됩니다. 쓰는 법은 [Ch 12](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management)에 있습니다.

flash에 쓰거나 지우는 동안에는 cache가 꺼져서 flash의 코드를 실행할 수 없습니다. 그동안에도 돌아야 하는 인터럽트 함수에는 `IRAM_ATTR`을 붙여 SRAM에 둡니다. 그 함수가 부르는 함수와 읽는 상수까지 모두 SRAM에 있어야 합니다. 인터럽트를 등록할 때 `ESP_INTR_FLAG_IRAM`도 줍니다. 이 표시가 없으면 cache가 다시 켜질 때까지 [인터럽트가 미뤄집니다](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/spi_flash/spi_flash_concurrency.html). 설정을 저장할 때만 멈추거나 패닉이 난다면 이것부터 의심합니다.

| 둔 곳 | 재부팅 | deep sleep | 전원 차단 | OTA |
|---|---|---|---|---|
| 일반 변수, heap | 사라짐 | 사라짐 | 사라짐 | 사라짐 |
| `RTC_DATA_ATTR` 변수 | 다시 초기화됨 | **남음** | 사라짐 | 다시 초기화됨 |
| NVS, 파일 | 남음 | 남음 | 남음 | **남음** |
| 앱에 넣은 상수 | 남음 | 남음 | 남음 | 새 앱의 것으로 바뀜 |

### 남은 heap과 가장 큰 덩어리는 다릅니다

Wi-Fi를 켜지 않은 앱의 시작 직후를 QEMU에서 쟀습니다.

```c title="c3-heap-report.c"
#include <stdio.h>
#include "esp_heap_caps.h"

void heap_report(void) {
    printf("Free DRAM: %zu\n", heap_caps_get_free_size(MALLOC_CAP_8BIT));
    printf("32-bit-capable free: %zu\n", heap_caps_get_free_size(MALLOC_CAP_32BIT));
    printf("DMA-capable free: %zu\n", heap_caps_get_free_size(MALLOC_CAP_DMA));
    printf("EXEC-capable free: %zu\n", heap_caps_get_free_size(MALLOC_CAP_EXEC));
    printf("RTCRAM free: %zu\n", heap_caps_get_free_size(MALLOC_CAP_RTCRAM));
    printf("Largest block: %zu\n", heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
}
```

```text
Free DRAM: 327216
32-bit-capable free: 327216
DMA-capable free: 319460
EXEC-capable free: 0
RTCRAM free: 7756
Largest block: 188416
```

- 남은 것은 327,216바이트인데 한 번에 받을 수 있는 최대는 188,416바이트입니다. 할당 실패를 조사할 때는 둘 다 찍습니다. 오래 돌수록 최대 덩어리만 줄어드는 경우가 있습니다. 4 KB씩 heap을 가득 채운 뒤 하나 건너 하나씩 돌려주자, 167,316바이트가 남았는데도 최대 덩어리는 5,632바이트여서 `malloc(8192)`가 `NULL`을 돌려줬습니다.
- DMA에 쓸 수 있는 양이 7,756바이트 적습니다. RTC 메모리가 일반 heap에 섞여 있기 때문입니다. SPI나 I2S로 보낼 버퍼는 `heap_caps_malloc( n, MALLOC_CAP_DMA )`로 받습니다.
- 실행할 수 있는 heap은 0입니다. 기본 설정의 [메모리 보호](https://github.com/espressif/esp-idf/blob/v5.4.2/components/esp_system/Kconfig#L144-L154)가 데이터 영역에서 코드가 도는 것을 막습니다.

## 정리

- 저장 방법은 "옛것을 언제 버리는가"로 고릅니다. NVS의 문자열과 LittleFS는 새것이 끝난 뒤에 버립니다.
- SPIFFS는 덮어쓰지 말고 새 이름으로 씁니다. 부팅할 때 새 파일만 남아 있으면 이름부터 바꾸고 나서 다음 저장을 합니다.
- partition table은 바꾸기 어렵습니다. 앱 자리 두 개와 설정 영역을 처음부터 나눕니다.
- OTA는 새 앱이 다음 업데이트를 받을 수 있는지 스스로 확인한 뒤에 확정합니다.

## 직접 끊어 보기

macOS에서 확인했고, 다른 PC에서도 clang이 있으면 됩니다. `flash.h`가 전원이 끊기는 flash이고, 저장 방법마다 파일이 하나씩 있습니다.

<details>
<summary>코드와 실행 방법</summary>

```c title="flash.h"
/* A small NOR flash in RAM that can lose power in the middle of any write or erase. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SECTOR = 4096, SIZE = 64 * SECTOR, CHUNK = 16 };
static uint8_t flash[SIZE];
static int steps, cut_at;                 /* one step: 16 bytes written or one sector erased */

static int power_is_off(void) { return cut_at && steps >= cut_at; }
static void flash_write(uint32_t at, const void *data, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        if (i % CHUNK == 0) steps++;
        if (power_is_off()) return;                           /* from here on nothing reaches the flash */
        flash[at + i] &= ((const uint8_t *)data)[i];          /* writing only turns 1 into 0 */
    }
}
static void flash_erase(uint32_t at, uint32_t n) {
    for (uint32_t s = 0; s < n; s += SECTOR) {
        steps++;
        if (power_is_off() && steps > cut_at) return;
        memset(flash + at + s, 0xFF, power_is_off() ? SECTOR / 2 : SECTOR);     /* cut: half erased */
    }
}

/* The settings file: 1000 bytes, all of them '1' (old) or '2' (new). */
enum { LENGTH = 1000, SAVES = 100, OLD, NEW, LOST, KINDS };
static char text[LENGTH];
static int classify(int length) {
    for (int i = 0; i < LENGTH; i++) if (length != LENGTH || text[i] != text[0]) return LOST;
    return text[0] == '1' ? OLD : text[0] == '2' ? NEW : LOST;
}

/* What each file system has to provide. */
static void format(void);
static int  mount(void);                                      /* 0 if it worked */
static void save(char value, int safely);
static int  load(void);                                       /* bytes read into text, or negative */

static void try_every_cut(const char *name, int safely) {
    static uint8_t before[SIZE];
    static int result[KINDS];
    memset(result, 0, sizeof result);
    cut_at = 0;
    format(); mount(); save('2', safely);
    for (int i = 0; i < SAVES; i++) {                         /* the flash fills up and is cleaned meanwhile */
        cut_at = 0; mount(); save('1', safely);
        memcpy(before, flash, SIZE);
        mount(); steps = 0; save('2', safely);
        int total = steps;
        if (mount() || classify(load()) != NEW) { puts("save failed without a power cut"); exit(1); }
        static uint8_t after[SIZE];
        memcpy(after, flash, SIZE);
        for (int k = 1; k <= total; k++) {
            memcpy(flash, before, SIZE);
            cut_at = 0; mount();
            steps = 0; cut_at = k;
            save('2', safely);
            cut_at = 0;                                       /* power is back: start again */
            result[mount() ? LOST : classify(load())]++;
        }
        memcpy(flash, after, SIZE);
    }
    int all = result[OLD] + result[NEW] + result[LOST];
    printf("%-32s %6d cuts: old %5.1f%%  new %5.1f%%  lost %5.1f%%\n", name, all,
           100.0 * result[OLD] / all, 100.0 * result[NEW] / all, 100.0 * result[LOST] / all);
}
```

```c title="cut-littlefs.c"
#include "flash.h"
#include "lfs.h"

static int rd(const struct lfs_config *c, lfs_block_t b, lfs_off_t o, void *p, lfs_size_t n) {
    (void)c; memcpy(p, flash + b * SECTOR + o, n); return 0;
}
static int wr(const struct lfs_config *c, lfs_block_t b, lfs_off_t o, const void *p, lfs_size_t n) {
    (void)c; flash_write(b * SECTOR + o, p, n); return 0;
}
static int er(const struct lfs_config *c, lfs_block_t b) { (void)c; flash_erase(b * SECTOR, SECTOR); return 0; }
static int sy(const struct lfs_config *c) { (void)c; return 0; }

/* The defaults of joltwallet/littlefs 1.14.8. */
static const struct lfs_config config = {
    .read = rd, .prog = wr, .erase = er, .sync = sy,
    .read_size = 128, .prog_size = 128, .block_size = SECTOR, .block_count = SIZE / SECTOR,
    .cache_size = 512, .lookahead_size = 128, .block_cycles = 512,
};
static lfs_t fs;

static void format(void) { lfs_format(&fs, &config); }
static int mount(void) { memset(&fs, 0, sizeof fs); return lfs_mount(&fs, &config); }
static void write_file(const char *name, char value) {
    lfs_file_t f;
    memset(text, value, LENGTH);
    if (lfs_file_open(&fs, &f, name, LFS_O_WRONLY | LFS_O_CREAT | LFS_O_TRUNC)) return;
    lfs_file_write(&fs, &f, text, LENGTH);
    lfs_file_close(&fs, &f);
}
static void save(char value, int safely) {
    write_file(safely ? "settings.new" : "settings", value);
    if (safely) lfs_rename(&fs, "settings.new", "settings");
}
static int load(void) {
    lfs_file_t f;
    memset(text, 0, LENGTH);
    if (lfs_file_open(&fs, &f, "settings", LFS_O_RDONLY)) return -1;
    int n = lfs_file_read(&fs, &f, text, LENGTH);
    lfs_file_close(&fs, &f);
    return n;
}
int main(void) {
    try_every_cut("LittleFS, overwrite", 0);
    try_every_cut("LittleFS, new file and rename", 1);
}
```

```c title="cut-spiffs.c"
#include "flash.h"
#include "spiffs.h"
#include "spiffs_nucleus.h"

void spiffs_api_lock(struct spiffs_t *fs) { (void)fs; }
void spiffs_api_unlock(struct spiffs_t *fs) { (void)fs; }
static s32_t rd(spiffs *fs, u32_t a, u32_t n, u8_t *p) { (void)fs; memcpy(p, flash + a, n); return 0; }
static s32_t wr(spiffs *fs, u32_t a, u32_t n, u8_t *p) { (void)fs; flash_write(a, p, n); return 0; }
static s32_t er(spiffs *fs, u32_t a, u32_t n) { (void)fs; flash_erase(a, n); return 0; }

static spiffs fs;
static u8_t work[2 * 256], fds[1024], cache[4096];
static int check_after_mount, use_leftover;

static int mount(void) {
    spiffs_config c = {
        .hal_read_f = rd, .hal_write_f = wr, .hal_erase_f = er,
        .phys_size = SIZE, .phys_addr = 0, .phys_erase_block = SECTOR,
        .log_block_size = SECTOR, .log_page_size = 256,
    };
    memset(&fs, 0, sizeof fs);
    s32_t r = SPIFFS_mount(&fs, &c, work, fds, sizeof fds, cache, sizeof cache, NULL);
    if (r == SPIFFS_OK && check_after_mount) SPIFFS_check(&fs);
    return r;
}
static void format(void) { mount(); SPIFFS_unmount(&fs); SPIFFS_format(&fs); }
static void write_file(const char *name, char value) {
    memset(text, value, LENGTH);
    spiffs_file f = SPIFFS_open(&fs, name, SPIFFS_CREAT | SPIFFS_TRUNC | SPIFFS_WRONLY, 0);
    SPIFFS_write(&fs, f, text, LENGTH);
    SPIFFS_close(&fs, f);
}
static void save(char value, int safely) {
    write_file(safely ? "/settings.new" : "/settings", value);
    if (safely) {
        SPIFFS_remove(&fs, "/settings");                      /* rename does not replace a file */
        SPIFFS_rename(&fs, "/settings.new", "/settings");
    }
}
static int load_file(const char *name) {
    memset(text, 0, LENGTH);
    spiffs_file f = SPIFFS_open(&fs, name, SPIFFS_RDONLY, 0);
    if (f < 0) return -1;
    int n = SPIFFS_read(&fs, f, text, LENGTH);
    SPIFFS_close(&fs, f);
    return n;
}
static int load(void) {
    int n = load_file("/settings");
    if (n < 0 && use_leftover) n = load_file("/settings.new");
    return n;
}
static void finish_rename(void) {                             /* call this right after mounting */
    spiffs_stat s;
    if (SPIFFS_stat(&fs, "/settings", &s) != SPIFFS_OK && SPIFFS_stat(&fs, "/settings.new", &s) == SPIFFS_OK)
        SPIFFS_rename(&fs, "/settings.new", "/settings");
}
/* The first cut left only settings.new. Now cut the next save as well. */
static void cut_twice(const char *name, int finish_first) {
    static uint8_t before[SIZE], middle[SIZE];
    int all = 0, lost = 0;
    cut_at = 0; format(); mount(); save('2', 1); mount(); save('1', 1);
    memcpy(before, flash, SIZE);
    mount(); steps = 0; save('2', 1);
    for (int k = 1, total = steps; k <= total; k++) {
        memcpy(flash, before, SIZE);
        cut_at = 0; mount(); steps = 0; cut_at = k; save('2', 1);
        cut_at = 0; mount();
        if (load_file("/settings") >= 0) continue;
        memcpy(middle, flash, SIZE);
        steps = 0; if (finish_first) finish_rename(); save('1', 1);
        for (int j = 1, next = steps; j <= next; j++, all++) {
            memcpy(flash, middle, SIZE);
            cut_at = 0; mount(); steps = 0; cut_at = j;
            if (finish_first) finish_rename();
            save('1', 1);
            cut_at = 0;
            lost += (mount() ? LOST : classify(load())) == LOST;
        }
    }
    printf("%-32s %6d cuts: lost %5.1f%%\n", name, all, all ? 100.0 * lost / all : 0);
}
int main(void) {
    try_every_cut("SPIFFS, overwrite", 0);
    try_every_cut("SPIFFS, new file and rename", 1);
    use_leftover = 1;
    try_every_cut("  and read the new file if alone", 1);
    cut_twice("  cut the next save too", 0);
    cut_twice("  rename at boot, then save", 1);
    use_leftover = 0; check_after_mount = 1;
    try_every_cut("SPIFFS, overwrite, then check", 0);
}
```

```c title="cut-nvs.c"
#include "flash.h"
#include "esp_partition.h"
#include "esp_rom_crc.h"
#include "nvs.h"
#include "nvs_flash.h"

static const esp_partition_t part = {.address = 0, .size = SIZE, .label = "nvs"};
const esp_partition_t *esp_partition_find_first(esp_partition_type_t t, esp_partition_subtype_t s, const char *l) {
    (void)t; (void)s; (void)l; return &part;
}
uint32_t esp_partition_get_main_flash_sector_size(void) { return SECTOR; }
esp_err_t esp_partition_read(const esp_partition_t *p, size_t at, void *to, size_t n) {
    (void)p; memcpy(to, flash + at, n); return ESP_OK;
}
esp_err_t esp_partition_write(const esp_partition_t *p, size_t at, const void *from, size_t n) {
    (void)p; flash_write(at, from, n); return ESP_OK;
}
esp_err_t esp_partition_read_raw(const esp_partition_t *p, size_t at, void *to, size_t n) { return esp_partition_read(p, at, to, n); }
esp_err_t esp_partition_write_raw(const esp_partition_t *p, size_t at, const void *from, size_t n) { return esp_partition_write(p, at, from, n); }
esp_err_t esp_partition_erase_range(const esp_partition_t *p, size_t at, size_t n) { (void)p; flash_erase(at, n); return ESP_OK; }
uint32_t esp_rom_crc32_le(uint32_t crc, const uint8_t *d, uint32_t n) {
    crc = ~crc;
    while (n--) { crc ^= *d++; for (int i = 0; i < 8; i++) crc = crc >> 1 ^ (crc & 1 ? 0xEDB88320u : 0); }
    return ~crc;
}

static void format(void) { memset(flash, 0xFF, SIZE); }
static int mount(void) { nvs_flash_deinit(); return nvs_flash_init(); }
static int as_string;
static void save(char value, int safely) {
    (void)safely;
    nvs_handle_t h;
    memset(text, value, LENGTH);
    if (nvs_open("app", NVS_READWRITE, &h)) return;
    esp_err_t e;
    if (as_string) {
        char s[LENGTH + 1];
        memcpy(s, text, LENGTH); s[LENGTH] = 0;
        e = nvs_set_str(h, "settings", s);
    } else {
        e = nvs_set_blob(h, "settings", text, LENGTH);
    }
    if (e == ESP_OK) nvs_commit(h);
    nvs_close(h);
}
static int load(void) {
    nvs_handle_t h;
    char s[LENGTH + 1] = {0};
    size_t n = as_string ? LENGTH + 1 : LENGTH;
    if (nvs_open("app", NVS_READONLY, &h)) return -1;
    esp_err_t e = as_string ? nvs_get_str(h, "settings", s, &n) : nvs_get_blob(h, "settings", s, &n);
    nvs_close(h);
    memcpy(text, s, LENGTH);
    return e ? -1 : (int)n - as_string;
}
int main(void) {
    try_every_cut("NVS, blob", 0);
    as_string = 1;
    try_every_cut("NVS, string", 0);
}
```

ESP-IDF의 소스를 PC에서 컴파일하려면 헤더 몇 개를 흉내 내야 합니다. 이 스크립트가 만듭니다.

```bash title="shim.sh"
mkdir -p shim/bsd
cat > shim/sdkconfig.h <<'E'
/* esp-idf v5.4.2 defaults for SPIFFS */
#define CONFIG_SPIFFS_CACHE 1
#define CONFIG_SPIFFS_CACHE_WR 1
#define CONFIG_SPIFFS_PAGE_CHECK 1
#define CONFIG_SPIFFS_GC_MAX_RUNS 10
#define CONFIG_SPIFFS_OBJ_NAME_LEN 32
#define CONFIG_SPIFFS_META_LENGTH 4
#define CONFIG_SPIFFS_USE_MAGIC 1
#define CONFIG_SPIFFS_USE_MAGIC_LENGTH 1
#define CONFIG_SPIFFS_PAGE_SIZE 256
E
cat > shim/esp_log.h <<'E'
#define ESP_LOGD(...) ((void)0)
#define ESP_LOGW(...) ((void)0)
#define ESP_LOGE(...) ((void)0)
#define ESP_LOGI(...) ((void)0)
#define ESP_LOGV(...) ((void)0)
E
cat > shim/esp_assert.h <<'E'
#define ESP_STATIC_ASSERT _Static_assert
E
cat > shim/bsd/string.h <<'E'
#include <string.h>
E
cat > shim/esp_attr.h <<'E'
#define IDF_DEPRECATED(x)
E
: > shim/esp_heap_caps.h
: > shim/spi_flash_mmap.h
cat > shim/esp_rom_crc.h <<'E'
#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C"
#endif
uint32_t esp_rom_crc32_le(uint32_t crc, const uint8_t *data, uint32_t n);
E
cat > shim/esp_err.h <<'E'
#pragma once
#include <stdint.h>
typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_INVALID_ARG 0x102
#define ESP_ERR_INVALID_STATE 0x103
#define ESP_ERR_INVALID_SIZE 0x104
#define ESP_ERR_NOT_FOUND 0x105
#define ESP_ERR_NOT_SUPPORTED 0x106
#define ESP_ERR_NOT_ALLOWED 0x10D
#define ESP_ERR_FLASH_OP_FAIL 0x6001
E
cat > shim/esp_partition.h <<'E'
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"
typedef struct { uint32_t address, size; char label[17]; bool encrypted, readonly; } esp_partition_t;
typedef enum { ESP_PARTITION_TYPE_DATA = 1 } esp_partition_type_t;
typedef enum { ESP_PARTITION_SUBTYPE_DATA_NVS = 2, ESP_PARTITION_SUBTYPE_DATA_NVS_KEYS = 4 } esp_partition_subtype_t;
#ifdef __cplusplus
extern "C" {
#endif
const esp_partition_t *esp_partition_find_first(esp_partition_type_t t, esp_partition_subtype_t s, const char *label);
uint32_t esp_partition_get_main_flash_sector_size(void);
esp_err_t esp_partition_read(const esp_partition_t *p, size_t at, void *to, size_t n);
esp_err_t esp_partition_read_raw(const esp_partition_t *p, size_t at, void *to, size_t n);
esp_err_t esp_partition_write(const esp_partition_t *p, size_t at, const void *from, size_t n);
esp_err_t esp_partition_write_raw(const esp_partition_t *p, size_t at, const void *from, size_t n);
esp_err_t esp_partition_erase_range(const esp_partition_t *p, size_t at, size_t n);
#ifdef __cplusplus
}
#endif
E
```

```bash title="run.sh"
IDF=esp-idf/components
clang -O2 -w -Ilittlefs -DLFS_NO_DEBUG -DLFS_NO_WARN -DLFS_NO_ERROR cut-littlefs.c littlefs/lfs.c littlefs/lfs_util.c -o cut-littlefs
clang -O2 -w -Ishim -I$IDF/spiffs/include -I$IDF/spiffs/spiffs/src cut-spiffs.c $IDF/spiffs/spiffs/src/spiffs_*.c -o cut-spiffs
N="nvs_api nvs_item_hash_list nvs_page nvs_pagemanager nvs_storage nvs_handle_simple nvs_handle_locked nvs_partition nvs_partition_lookup nvs_partition_manager nvs_types nvs_platform"
FLAGS="-O2 -w -DLINUX_TARGET -DESP_PLATFORM -Ishim -I$IDF/nvs_flash/include -I$IDF/nvs_flash/private_include -I$IDF/nvs_flash/src"
clang $FLAGS -c cut-nvs.c -o cut-nvs.o
for f in $N; do clang++ -std=gnu++20 -fno-exceptions $FLAGS -c $IDF/nvs_flash/src/$f.cpp -o $f.o || exit 1; done
clang++ -Wl,-dead_strip cut-nvs.o $(for f in $N; do echo $f.o; done) -Wl,-undefined,dynamic_lookup -o cut-nvs
./cut-nvs; ./cut-littlefs; ./cut-spiffs
```

```bash
git clone --depth 1 -b v5.4.2 https://github.com/espressif/esp-idf.git
git -C esp-idf submodule update --init --depth 1 components/spiffs/spiffs
git clone --depth 1 -b v2.9.3 https://github.com/littlefs-project/littlefs.git
sh shim.sh
bash run.sh
```

</details>

## 근거 자료

- ESP-IDF v5.4.2: [NVS](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/storage/nvs_flash.html), [SPIFFS](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/storage/spiffs.html), [partition table](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/partition-tables.html), [OTA](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/system/ota.html)
- [LittleFS v2.9.3 README](https://github.com/littlefs-project/littlefs/blob/v2.9.3/README.md), [`joltwallet/littlefs` 1.14.8](https://github.com/joltwallet/esp_littlefs/tree/v1.14.8)
- [ESP32-C3 TRM](https://www.espressif.com/sites/default/files/documentation/esp32-c3_technical_reference_manual_en.pdf) 3장: 메모리 맵

QEMU 결과는 Espressif QEMU(`esp_develop_9.0.0_20240606`, `-M esp32c3`)에서 얻었습니다. 실제 보드에서 전원을 끊는 시험은 하지 않았습니다.

## 관련 항목

- [Ch 2: RISC-V 코어](/blog/embedded/riscv/esp32-c3-mastering/chapter02-riscv-core) — `IRAM_ATTR` 인터럽트와 메모리 보호가 칩에서 동작하는 방식
- [Ch 9: ESP-IDF 빌드 시스템](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build) — partition table 설정이 `sdkconfig`에 반영되지 않을 때
- [Embedded Security Ch 6](/blog/embedded/embedded-security/chapter06-ota-update) — 서명과 버전 되돌리기 방지까지 넣은 OTA

## 다음 장

[Ch 4](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm)에서는 쓸 수 있는 핀을 고르고 LEDC로 PWM을 만듭니다.
