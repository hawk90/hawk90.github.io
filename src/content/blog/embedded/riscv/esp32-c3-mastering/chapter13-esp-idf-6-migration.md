---
title: "ESP-IDF 5.4에서 6.1로 옮기기 — 무엇이 깨지고 어떤 순서로 고치나"
slug: "embedded/riscv/esp32-c3-mastering/chapter13-esp-idf-6-migration"
date: 2026-12-31T20:00:00
description: "ESP-IDF 5.4.2로 만든 ESP32-C3 프로젝트를 6.1.1로 빌드해 나오는 오류를 차례로 고칩니다. 5.4에서 먼저 고쳐 두면 같은 소스가 두 버전에서 빌드되는 것, 크기가 어떻게 바뀌는지, 문제가 생겼을 때 돌아가는 법까지 확인합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 13
tags: [esp-idf, migration, mbedtls, psa-crypto, esp32-c3]
draft: true
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **버전을 바꾸기 전에 5.4에서 먼저 고칩니다.** 6.1이 요구하는 새 API는 대부분 5.4에도 있습니다. 5.4에서 고친 소스는 두 버전에서 모두 빌드되므로, 문제가 생기면 소스를 되돌리지 않고 ESP-IDF만 되돌리면 됩니다.

## 어떤 문제를 푸는가

ESP-IDF 5.4로 만든 제품이 잘 돌고 있습니다. 지금 옮겨야 할까요? Espressif의 [지원 정책](https://github.com/espressif/esp-idf/blob/master/SUPPORT_POLICY.md)은 버전마다 첫 안정판부터 30개월을 지원합니다. 앞의 12개월은 Service, 뒤의 18개월은 심각한 버그와 보안만 고치는 Maintenance입니다. 저장소 README의 [지원 일정표](https://dl.espressif.com/dl/esp-idf/support-periods.svg?v=1)에서 옮겼습니다(2026년 12월 31일에 읽음).

| 버전 | 첫 안정판 | Maintenance 시작 | 지원 끝 |
|---|---|---|---|
| v5.4 | 2025-01-05 | 2026-01-05 | **2027-07-05** |
| v5.5 | 2025-07-21 | 2026-07-21 | 2028-01-21 |
| v6.0 | 2026-03-20 | 2027-03-20 | 2028-09-20 |
| v6.1 | 2026-08-25 | 2027-08-25 | **2029-02-25** |

5.4는 이미 Maintenance이고 반년쯤 남았습니다. 이 글은 5.4.2의 작은 프로젝트를 6.1.1로 옮기며 **무엇이 깨지고, 어떤 순서로 고치고, 어떻게 돌아가는지** 봅니다.

두 버전 모두 macOS(Apple Silicon)에서 빌드하고 Espressif의 QEMU에서 실행했습니다. 보드에는 올리지 않았습니다. Wi-Fi와 BLE를 쓰는 코드도 빌드하지 않았습니다.

## 옮길 프로젝트

1초마다 측정값을 JSON으로 만들고, 서버가 확인할 수 있게 HMAC-SHA256으로 서명하는 프로그램입니다. 타이머는 `driver/timer.h`, JSON은 내장 `json` component, 서명은 Mbed TLS의 `mbedtls_md_hmac()`을 씁니다. 전체 코드는 [글 끝](#전체-코드)에 있습니다.

```bash
idf.py set-target esp32c3
idf.py build
idf.py qemu          # Ctrl+A, X to quit
```

QEMU는 `python $IDF_PATH/tools/idf_tools.py install qemu-riscv32`로 따로 설치합니다. 5.4.2의 결과입니다.

```text
report on ESP-IDF v5.4.2
{"seq":1,"temp":21.5} err=0 mac=1667211a
{"seq":2,"temp":21.5} err=0 mac=e1bc363e
{"seq":3,"temp":21.5} err=0 mac=910f6c5d
done
```

이 출력이 옮긴 뒤에도 같아야 하는 기준입니다. `mac` 값까지 같아야 서버가 계속 받아 줍니다.

빌드 로그에는 경고가 둘 있었습니다. 첫째는 반년 뒤가 아니라 지금 읽어야 할 경고입니다.

```text
.../driver/deprecated/driver/timer.h:16:2: warning: #warning "legacy timer group driver is deprecated, please migrate to driver/gptimer.h" [-Wcpp]
.../main/report.c:37:9: warning: unused variable 'retries' [-Wunused-variable]
```

## 6.1.1로 빌드하면 나오는 오류

소스를 복사하고 `sdkconfig`와 `build/`는 두고 왔습니다. 남은 `sdkconfig`가 새 기본값을 가리기 때문입니다([Ch 9](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build)). 오류는 한꺼번에 나오지 않습니다. 하나를 고쳐야 다음이 보입니다. 긴 경로는 `...`로 줄였습니다.

### 1. 내장 component가 없어졌다

```text
CMake Error at .../tools/cmake/build.cmake:380 (message):
  Failed to resolve component 'json' required by component 'main': unknown
  name.
```

`json`은 ESP-IDF에서 빠져 외부 component가 됐습니다. `CMakeLists.txt`에서 `json`을 지우고 의존성을 적습니다. 헤더와 함수는 그대로입니다.

```yaml title="main/idf_component.yml"
dependencies:
  espressif/cjson: "^1.7.19"
```

`mqtt`는 `espressif/mqtt`로, `wifi_provisioning`은 `espressif/network_provisioning`으로 같은 길을 갔습니다. 뒤엣것은 함수 이름도 바뀝니다. 이제 빌드가 인터넷에서 코드를 받으므로 `dependencies.lock`을 커밋합니다.

### 2. 오래된 driver가 없어졌다

```text
.../main/report.c:7:10: fatal error: driver/timer.h: No such file or directory
```

5.0부터 경고만 나오던 driver들이 지워졌습니다. C3에서 만나기 쉬운 것은 `driver/timer.h`, `driver/adc.h`, `driver/i2s.h`입니다. `driver/i2c.h`는 아직 있지만 [7.0에서 지울 예정](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/migration-guides/release-6.x/6.0/peripherals.html)입니다. 타이머는 GPTimer로 옮깁니다. 분주비 대신 1초에 몇 번 셀지를 적습니다.

```c
const gptimer_config_t cfg = {
    .clk_src = GPTIMER_CLK_SRC_DEFAULT,
    .direction = GPTIMER_COUNT_UP,
    .resolution_hz = 1000000,           /* 1 tick = 1 us; no divider to compute */
};
```

6.0부터 `driver`는 다른 driver component를 대신 끌어오지 않습니다. `PRIV_REQUIRES`의 `driver`도 실제로 쓰는 `esp_driver_gptimer`로 바꿉니다.

### 3. 암호 함수와 경고가 함께 터진다

```text
.../main/report.c:12:38: error: initializer-string for array of 'unsigned char' truncates NUL terminator but destination lacks 'nonstring' attribute (33 chars into 32 available) [-Werror=unterminated-string-initialization]
.../main/report.c:44:12: error: implicit declaration of function 'mbedtls_md_hmac'; did you mean 'mbedtls_md_free'? [-Wimplicit-function-declaration]
.../main/report.c:43:9: warning: unused variable 'retries' [-Wunused-variable]
cc1: all warnings being treated as errors
```

첫째는 GCC가 14.2에서 15.2로 바뀌며 생긴 경고입니다. 32 byte 배열에 글자 32개를 넣어 끝의 NUL이 들어갈 자리가 없다는 말입니다. 문자열이 아니라 키이므로 버그는 아닙니다. 배열에 `__attribute__((nonstring))`을 붙여 그 뜻을 적습니다. 문자열로 쓰는 배열이었다면 진짜 버그이니 크기를 늘립니다.

**경고가 오류가 된 까닭**은 `CONFIG_COMPILER_DISABLE_DEFAULT_ERRORS`의 기본값이 꺼짐으로 바뀌었기 때문입니다. 이 설정을 켜면 잠시 미룰 수 있습니다. 다만 도움말 스스로 업그레이드하는 동안만 쓰는 임시 설정이라고 적고 있습니다. 셋째 줄의 쓰지 않는 변수는 여전히 경고입니다. 변수와 함수의 미사용, deprecated 경고는 [`build.cmake`](https://github.com/espressif/esp-idf/blob/v6.1.1/tools/cmake/build.cmake#L179-L188)가 오류에서 뺐습니다.

둘째가 가장 큰 변화입니다. 6.x에는 Mbed TLS 4가 들어 있고, `mbedtls_md_hmac()`, `mbedtls_sha256()` 같은 암호 함수가 공개 API에서 빠졌습니다. 남은 길은 PSA(Platform Security Architecture) Crypto API입니다. 키를 먼저 등록하고, 받은 번호로 계산을 시킵니다.

```c
psa_set_key_type(&attr, PSA_KEY_TYPE_HMAC);
psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);
psa_set_key_algorithm(&attr, PSA_ALG_HMAC(PSA_ALG_SHA_256));
```

키에 용도와 알고리즘을 적어 두고 그 밖의 사용은 거절하는 방식입니다. AES-GCM과 ECDSA까지 옮기는 이야기는 Embedded Security 시리즈의 Mbed TLS 글에서 다룹니다.

고친 뒤 6.1.1의 결과입니다. `mac`이 5.4.2와 같습니다.

```text
report on ESP-IDF v6.1.1
{"seq":1,"temp":21.5} err=0 mac=1667211a
{"seq":2,"temp":21.5} err=0 mac=e1bc363e
{"seq":3,"temp":21.5} err=0 mac=910f6c5d
done
```

## 고친 소스를 5.4.2로 다시 빌드하면

그대로 빌드되고, 출력도 버전 줄만 빼고 같았습니다. GPTimer, PSA API, `espressif/cjson`은 모두 5.4.2에서도 쓸 수 있습니다. 그러니 이 변경은 5.4에 있을 때 하나씩 커밋하고 시험할 수 있습니다. 크기는 이렇게 바뀌었습니다.

| 소스 | ESP-IDF | `report.bin` |
|---|---|---:|
| 처음 | 5.4.2 | 245,504 byte |
| 고친 것 | 5.4.2 | 317,952 byte |
| 고친 것 | 6.1.1 | 269,536 byte |

5.4에서 먼저 고치면 이 프로젝트에서는 **약 72 KB가 늘어납니다.** 6.1.1로 넘어가면 줄지만 처음보다는 24 KB 큽니다. 6.0부터 기본 C 라이브러리가 더 작은 Picolibc로 바뀐 것도 섞인 값이라, 암호 부분만의 차이는 아닙니다. TLS를 이미 쓰는 앱은 다릅니다. Espressif의 [이전 안내](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/migration-guides/release-6.x/6.0/security.html)는 `esp_http_client` 예제에서 약 37 KB가 늘었다고 적습니다. OTA partition이 거의 찼다면 이것부터 재야 합니다.

## 빌드는 되는데 동작이 바뀌는 것

컴파일러가 알려 주지 않는 변화가 더 위험합니다. 이 절은 실행하지 않았고 6.1.1의 이전 안내와 소스에서 찾았습니다.

| 이 시리즈의 주제 | 바뀐 것 | 할 일 |
|---|---|---|
| NVS 암호화(Ch 11) | 키를 지키는 방식의 [기본값](https://github.com/espressif/esp-idf/blob/v6.1.1/components/nvs_sec_provider/Kconfig)이 C3에서는 Flash Encryption에서 HMAC으로 바뀜 | 이미 출하했다면 `CONFIG_NVS_SEC_KEY_PROTECT_USING_FLASH_ENC=y`를 적음 |
| I2C(Ch 5) | 장치가 응답하지 않으면(NACK) `ESP_ERR_INVALID_STATE` 대신 `ESP_ERR_INVALID_RESPONSE` | 오류 값을 비교하는 재시도 코드를 고침 |
| TLS(Transport Layer Security)로 서버에 접속 | TLS 1.2의 DHE와 RSA 키 교환, 250 bit보다 작은 곡선이 없어짐 | 실제 서버에 접속해 봄 |
| 정적 생성자(C++) | 우선순위가 없는 생성자의 실행 순서가 반대가 됨 | 순서에 기대는 코드에 우선순위를 적음 |

첫 줄이 가장 조심할 곳입니다. 현장의 장치는 옛 방식의 키로 NVS를 암호화해 두었습니다. 새 펌웨어가 다른 방식으로 키를 찾으면 저장한 Wi-Fi 정보를 읽지 못합니다. `sdkconfig.defaults`에 지금 쓰는 방식을 **명시해 두면** 기본값이 바뀌어도 영향이 없습니다.

컴파일 오류로 알려 주는 것도 하나 더 적습니다. [Ch 12](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management)의 문 센서가 쓰는 `esp_deep_sleep_enable_gpio_wakeup()`은 없어졌고, `esp_sleep_enable_gpio_wakeup_on_hp_periph_powerdown()`으로 바꿉니다.

## 옮기는 순서

1. **5.4의 마지막 수정판으로 올립니다.** 2026년 12월 31일 기준 v5.4.5입니다. 이 글의 5.4 쪽은 시리즈와 맞춰 v5.4.2로 빌드했습니다.
2. **5.4에서 deprecated 경고를 없앱니다.** driver, `cjson`, PSA를 하나씩 바꾸고 커밋할 때마다 시험합니다.
3. **기본값에 기대던 설정을 `sdkconfig.defaults`에 적습니다.** NVS 암호화 방식이 그 예입니다.
4. **6.1을 다른 폴더에 설치합니다.** 5.4를 지우지 않습니다. 6.0부터 Python 3.10 이상, CMake 3.22 이상이 필요합니다.
5. **새 폴더에서 빌드하고 같은 시험을 돌립니다.** 출력, 크기, 서버 접속을 5.4의 결과와 비교합니다.
6. **현장과 같은 부트로더로 OTA를 시험합니다.** 이유는 다음 절에 있습니다.

지금 새 제품을 시작한다면 6.1로 시작합니다. 2027년 7월 전에 단종되거나 더는 업데이트하지 않을 제품이라면 5.4에 남는 것도 방법입니다. 네트워크에 붙은 채 그 뒤에도 쓰일 제품은 지금부터 2번을 시작합니다.

## 문제가 생기면 돌아가는 법

**소스**는 되돌릴 것이 없습니다. ESP-IDF의 경로만 5.4로 바꾸고 `build/`와 `sdkconfig`를 새로 만듭니다. `dependencies.lock`은 파일 형식이 달라 5.4.2의 도구가 옛 형식으로 다시 썼습니다. 버전마다 브랜치를 나눠 따로 커밋하는 편이 깔끔합니다.

**장치**는 부트로더를 봐야 합니다. OTA는 앱만 바꾸므로 현장의 장치는 5.4의 부트로더로 6.1의 앱을 부팅합니다. QEMU에서 그 조합을 만들어 보니 부팅했습니다.

```text
I (0) boot: ESP-IDF v5.4.2 2nd stage bootloader
I (89) app_init: ESP-IDF:          v6.1.1
report on ESP-IDF v6.1.1
```

반대는 다릅니다. [부트로더 문서](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/api-guides/bootloader.html#bootloader-compatibility)는 **새 부트로더로 옛 앱을 부팅하는 것을 지원하지 않는다**고 적고, 앱을 옛 버전으로 내릴 수도 있는 제품이라면 옛 부트로더를 계속 쓰라고 합니다. 이 글의 작은 앱은 QEMU에서 그 조합으로도 부팅했지만, 그것이 지원한다는 뜻은 아닙니다.

그래서 돌아갈 가능성이 남아 있는 동안에는 공장에서 굽는 이미지에도 5.4의 부트로더를 씁니다. 버전을 낮춘 앱을 막는 anti-rollback을 켰다면([Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)) 6.1 앱의 보안 버전도 확신이 설 때까지 올리지 않습니다.

## 정리

- 5.4의 지원은 2027년 7월 5일에 끝납니다. 6.1은 2029년 2월 25일까지입니다.
- 없어진 것은 내장 `json`, 5.0부터 경고하던 driver, `mbedtls_*` 암호 함수입니다. 대신 쓸 것은 5.4에도 있습니다.
- PSA로 옮기면 앱이 커집니다. partition의 남은 자리를 먼저 봅니다.
- 컴파일 오류보다 NVS 암호화 방식처럼 조용히 바뀐 기본값을 조심합니다.
- 돌아갈 수 있으려면 옛 부트로더를 그대로 둡니다.

## 전체 코드

`CMakeLists.txt`는 [Ch 9](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build)의 세 줄에서 프로젝트 이름만 `report`로 바꾼 것입니다. `sdkconfig.defaults`에는 `CONFIG_IDF_TARGET="esp32c3"` 한 줄만 있습니다. 코드에 적은 키는 연습용입니다. 제품에서는 소스에 키를 넣지 않습니다.

<details>
<summary>처음 코드 (5.4.2 전용)</summary>

```cmake title="main/CMakeLists.txt"
idf_component_register(SRCS "report.c"
                       PRIV_REQUIRES driver json mbedtls)
```

```c title="main/report.c"
/* report.c: once per second, build a JSON report and sign it with HMAC-SHA256. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/timer.h"
#include "cJSON.h"
#include "mbedtls/md.h"
#include "esp_idf_version.h"

static const unsigned char key[32] = "demo key, never ship one like it";
static TaskHandle_t reporter;

static bool on_tick(void *arg)
{
    BaseType_t woken = pdFALSE;
    vTaskNotifyGiveFromISR(reporter, &woken);
    return woken == pdTRUE;
}

static void start_timer(void)
{
    const timer_config_t cfg = {
        .divider = 80, .counter_dir = TIMER_COUNT_UP, .counter_en = TIMER_PAUSE,
        .alarm_en = TIMER_ALARM_EN, .auto_reload = TIMER_AUTORELOAD_EN,
    };
    ESP_ERROR_CHECK(timer_init(TIMER_GROUP_0, TIMER_0, &cfg));
    ESP_ERROR_CHECK(timer_set_counter_value(TIMER_GROUP_0, TIMER_0, 0));
    ESP_ERROR_CHECK(timer_set_alarm_value(TIMER_GROUP_0, TIMER_0, 1000000));
    ESP_ERROR_CHECK(timer_isr_callback_add(TIMER_GROUP_0, TIMER_0, on_tick, NULL, 0));
    ESP_ERROR_CHECK(timer_start(TIMER_GROUP_0, TIMER_0));
}

static int sign(const char *text, unsigned char mac[32])
{
    int retries = 0;
    return mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
                           key, sizeof(key),
                           (const unsigned char *)text, strlen(text), mac);
}

void app_main(void)
{
    printf("report on ESP-IDF %s\n", esp_get_idf_version());
    reporter = xTaskGetCurrentTaskHandle();
    start_timer();

    for (int seq = 1; seq <= 3; seq++) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);

        cJSON *root = cJSON_CreateObject();
        cJSON_AddNumberToObject(root, "seq", seq);
        cJSON_AddNumberToObject(root, "temp", 21.5);
        char *text = cJSON_PrintUnformatted(root);
        cJSON_Delete(root);

        unsigned char mac[32];
        int err = text ? sign(text, mac) : -1;
        printf("%s err=%d mac=%02x%02x%02x%02x\n", text ? text : "?", err,
               mac[0], mac[1], mac[2], mac[3]);
        free(text);
    }
    printf("done\n");
}
```

</details>

<details>
<summary>고친 코드 (5.4.2와 6.1.1 모두)</summary>

```cmake title="main/CMakeLists.txt"
idf_component_register(SRCS "report.c"
                       PRIV_REQUIRES esp_driver_gptimer mbedtls)
```

```c title="main/report.c"
/* report.c: once per second, build a JSON report and sign it with HMAC-SHA256. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gptimer.h"
#include "cJSON.h"
#include "psa/crypto.h"
#include "esp_idf_version.h"

static const unsigned char key[32] __attribute__((nonstring)) = "demo key, never ship one like it";
static TaskHandle_t reporter;

static bool on_tick(gptimer_handle_t timer, const gptimer_alarm_event_data_t *event, void *arg)
{
    BaseType_t woken = pdFALSE;
    vTaskNotifyGiveFromISR(reporter, &woken);
    return woken == pdTRUE;
}

static void start_timer(void)
{
    gptimer_handle_t timer;
    const gptimer_config_t cfg = {
        .clk_src = GPTIMER_CLK_SRC_DEFAULT,
        .direction = GPTIMER_COUNT_UP,
        .resolution_hz = 1000000,           /* 1 tick = 1 us; no divider to compute */
    };
    const gptimer_event_callbacks_t callbacks = { .on_alarm = on_tick };
    const gptimer_alarm_config_t alarm = {
        .alarm_count = 1000000, .reload_count = 0, .flags.auto_reload_on_alarm = true,
    };
    ESP_ERROR_CHECK(gptimer_new_timer(&cfg, &timer));
    ESP_ERROR_CHECK(gptimer_register_event_callbacks(timer, &callbacks, NULL));
    ESP_ERROR_CHECK(gptimer_set_alarm_action(timer, &alarm));
    ESP_ERROR_CHECK(gptimer_enable(timer));
    ESP_ERROR_CHECK(gptimer_start(timer));
}

static psa_key_id_t import_key(void)
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_key_id_t id;
    psa_set_key_type(&attr, PSA_KEY_TYPE_HMAC);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_SIGN_MESSAGE);
    psa_set_key_algorithm(&attr, PSA_ALG_HMAC(PSA_ALG_SHA_256));
    ESP_ERROR_CHECK(psa_crypto_init());     /* harmless when IDF 6 already did it */
    ESP_ERROR_CHECK(psa_import_key(&attr, key, sizeof(key), &id));
    return id;
}

static int sign(psa_key_id_t id, const char *text, unsigned char mac[32])
{
    size_t length;
    return psa_mac_compute(id, PSA_ALG_HMAC(PSA_ALG_SHA_256),
                           (const unsigned char *)text, strlen(text), mac, 32, &length);
}

void app_main(void)
{
    printf("report on ESP-IDF %s\n", esp_get_idf_version());
    reporter = xTaskGetCurrentTaskHandle();
    psa_key_id_t id = import_key();
    start_timer();

    for (int seq = 1; seq <= 3; seq++) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);

        cJSON *root = cJSON_CreateObject();
        cJSON_AddNumberToObject(root, "seq", seq);
        cJSON_AddNumberToObject(root, "temp", 21.5);
        char *text = cJSON_PrintUnformatted(root);
        cJSON_Delete(root);

        unsigned char mac[32];
        int err = text ? sign(id, text, mac) : -1;
        printf("%s err=%d mac=%02x%02x%02x%02x\n", text ? text : "?", err,
               mac[0], mac[1], mac[2], mac[3]);
        free(text);
    }
    printf("done\n");
}
```

</details>

## 관련 항목

- [Ch 9: ESP-IDF 빌드 시스템](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build) — `sdkconfig`와 `dependencies.lock`이 빌드 결과를 정하는 방식
- [Ch 11: 보안](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security) — NVS 암호화와 OTA 되돌리기
- [ESP-IDF v6.1.1 Migration Guides](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/migration-guides/index.html) — 이 글에서 다루지 않은 component의 목록
