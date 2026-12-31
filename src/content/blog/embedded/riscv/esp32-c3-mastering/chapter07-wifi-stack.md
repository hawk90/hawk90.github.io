---
title: "ESP32-C3 WiFi 4 스택 — Station·SoftAP·Mesh 구성"
slug: "embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack"
date: 2026-05-20T09:07:00
description: "공유기가 몇 분 꺼졌다 켜져도 ESP32-C3가 스스로 돌아오게 만듭니다. ESP-IDF v5.4.2의 끊김 reason을 읽고 다시 시도할지 설정을 다시 받을지 나누는 코드와, SoftAP·Mesh·provisioning을 고르는 기준을 정리합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 7
tags: [wifi, "802.11", esp-idf, wpa2, wpa3, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **연결됐던 적이 있는 장치는 멈추지 않고 다시 시도하고, 한 번도 연결된 적이 없는 장치는 몇 번 실패하면 설정을 다시 받습니다.** 끊긴 이유(reason)는 사용자에게 무엇을 알릴지 정할 때 씁니다.

## 어떤 문제를 푸는가

거실의 온도 센서가 공유기에 연결돼 있습니다. 어느 날 공유기가 업데이트하느라 3분 동안 꺼졌다 켜집니다. 휴대폰과 노트북은 돌아왔는데 센서만 며칠째 소식이 없습니다. 센서의 전원을 껐다 켜면 바로 연결됩니다.

원인은 재시도 횟수입니다. ESP-IDF의 station 예제(`examples/wifi/getting_started/station`)는 연결이 끊기면 바로 다시 연결하고, 다섯 번 실패하면 멈춥니다. 3분 동안 꺼진 공유기에는 이 다섯 번이 금방 지나갑니다. 예제로는 충분하지만 제품에 그대로 넣으면 이런 고장이 됩니다.

그렇다고 무조건 끝없이 시도할 수도 없습니다. 처음 설정할 때 비밀번호를 잘못 넣은 장치는 아무리 시도해도 연결되지 않고, 사용자는 이유를 알 수 없습니다. 이 장은 두 경우를 나누는 코드를 만듭니다. 그다음 C3가 공유기 역할을 하는 SoftAP, 장치끼리 잇는 Mesh, 처음 Wi-Fi 정보를 받는 provisioning을 언제 고르는지 봅니다.

기준은 [ESP-IDF v5.4.2](https://github.com/espressif/esp-idf/tree/v5.4.2)와 [Wi-Fi Driver 가이드](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/wifi.html)입니다. 코드는 v5.4.2 헤더로 문법을 확인했고, 재시도 순서는 Wi-Fi 함수를 흉내 낸 프로그램으로 컴퓨터에서 확인했습니다. 실제 공유기에 연결해 보지는 않았습니다. Espressif의 QEMU는 Wi-Fi를 흉내 내지 않으므로 연결은 보드에서 확인해야 합니다.

## 연결 결과는 event로 옵니다

C3의 라디오는 2.4 GHz 802.11 b/g/n입니다. 공유기에 연결하는 쪽을 station이라고 부르고, 코드에서는 STA로 줄여 씁니다.

`esp_wifi_connect()`가 `ESP_OK`를 돌려줘도 연결된 것이 아닙니다. 요청을 받았다는 뜻이고, 결과는 나중에 event로 옵니다.

| 순서 | event | 뜻 |
|---|---|---|
| 1 | `WIFI_EVENT_STA_START` | Wi-Fi가 켜짐. 여기서 `esp_wifi_connect()`를 부름 |
| 2 | `WIFI_EVENT_STA_CONNECTED` | 공유기와 연결됨. 아직 IP 주소는 없음 |
| 3 | `IP_EVENT_STA_GOT_IP` | IP 주소를 받음. 이제 통신할 수 있음 |
| 실패하거나 끊기면 | `WIFI_EVENT_STA_DISCONNECTED` | `reason` 값에 이유가 들어 있음 |

`esp_wifi_connect()`는 한 번만 시도합니다. 처음부터 연결하지 못했을 때도, 쓰다가 끊겼을 때도 같은 `WIFI_EVENT_STA_DISCONNECTED`가 오고, 다시 연결하는 것은 application의 몫입니다.

공유기가 꺼진 것은 바로 알 수 없습니다. 공유기는 자기가 있다는 신호인 beacon을 주기적으로 보내는데, station은 이것을 기본 6초 동안 받지 못하면 공유기에 다시 물어본 뒤 연결을 끊습니다. 이때 reason은 200(`WIFI_REASON_BEACON_TIMEOUT`)이고, 다시 시도했는데 공유기가 없으면 201(`WIFI_REASON_NO_AP_FOUND`)이 옵니다.

## reason으로 무엇을 알 수 있는가

자주 만나는 값입니다. 전체 목록은 Wi-Fi Driver 가이드의 "Wi-Fi Reason Code"에 있습니다.

| 값 | 이름 (`WIFI_REASON_` 생략) | 뜻 | 사용자에게 알릴 내용 |
|---:|---|---|---|
| 200 | `BEACON_TIMEOUT` | 연결된 공유기의 신호가 사라짐 | 공유기 전원, 거리 |
| 201 | `NO_AP_FOUND` | 그 이름의 공유기를 찾지 못함 | 이름, 공유기 전원, 2.4 GHz가 켜져 있는지 |
| 15, 204 | `4WAY_HANDSHAKE_TIMEOUT`, `HANDSHAKE_TIMEOUT` | 비밀번호로 암호화 key를 맞추는 과정이 실패 | 비밀번호. 신호가 약해도 204가 나옴 |
| 2 | `AUTH_EXPIRE` | 인증이 시간 안에 끝나지 않음. 공유기가 보낼 때도 있음 | 거리, 공유기 상태 |
| 202 | `AUTH_FAIL` | 공유기가 인증을 거절 | 비밀번호와 보안 방식 |
| 210, 211 | `NO_AP_FOUND_W_COMPATIBLE_SECURITY`, `NO_AP_FOUND_IN_AUTHMODE_THRESHOLD` | 공유기는 있지만 보안 방식이 맞지 않음 | 공유기의 WPA2·WPA3 설정 |
| 8 | `ASSOC_LEAVE` | `esp_wifi_disconnect()` 등으로 스스로 끊음. 아래 코드가 IP를 받지 못해 끊을 때도 이 값. 공유기가 보낼 때도 있음 | 설정 화면까지 왔다면 공유기의 DHCP 설정 |

비밀번호가 틀리면 202가 아니라 204가 올 수 있습니다. 표준의 15번에 해당하는 상황을 ESP-IDF는 204로 바꿔 알린다고 가이드가 설명합니다. 다만 같은 가이드의 "wrong password" 표에는 15, 201, 204가 모두 있으므로 15도 같은 뜻으로 처리합니다. 비밀번호가 필요한 공유기에 비밀번호 없이 연결하려고 하면 201도 나온다고 적혀 있습니다. 반대로 204는 비밀번호가 맞아도 신호가 약할 때 나옵니다.

그래서 reason 하나만 보고 "비밀번호가 틀렸다"고 판단할 수 없습니다. 어제까지 잘 연결되던 장치가 204를 받았다면 비밀번호보다 신호를 먼저 의심합니다. 다시 시도할지는 reason이 아니라 **이 설정으로 연결된 적이 있는지**로 정합니다.

## 다시 시도할지 정하는 규칙

규칙은 두 함수로 끝납니다. 연결된 적이 있으면 계속 시도하고, 없으면 세 번 실패했을 때 멈춥니다. 기다리는 시간은 1초부터 두 배씩 늘려 30초에서 멈춥니다.

```c title="c3-wifi-retry.c"
#include <stdbool.h>
#include <stdint.h>

/* failures: disconnect events since the last IP address, first one is 1 */
bool c3_wifi_should_retry(bool worked_before, unsigned failures) {
    return worked_before || failures < 3;
}

/* 1, 2, 4, 8, 16, then 30 seconds */
uint32_t c3_wifi_retry_delay_ms(unsigned failures) {
    return failures <= 5 ? UINT32_C(500) << (failures ? failures : 1) : 30000;
}
```

30초마다 한 번 시도하는 일은 멈추지 않습니다. 횟수를 정해 두고 멈추는 방식과 비교하면 차이가 보입니다. 공유기가 꺼져 있던 시간마다, 다시 켜진 공유기에 연결을 시도하는 시각을 계산했습니다. 끊김을 아는 데 6초, 공유기를 찾는 데 1.56초(13개 채널 × 120 ms)가 걸린다고 가정했습니다.

| 공유기가 꺼진 시간 | 바로 5번 시도하고 멈춤 | 간격을 늘리며 6번 시도하고 멈춤 | 간격을 늘리며 계속 |
|---:|---:|---:|---:|
| 10초 | 10.7초 | 10.6초 | 10.6초 |
| 1분 | 돌아오지 못함 | 74.8초 | 74.8초 |
| 3분 | 돌아오지 못함 | 돌아오지 못함 | 201.0초 |
| 10분 | 돌아오지 못함 | 돌아오지 못함 | 611.3초 |

간격을 늘려도 횟수에 끝이 있으면 그보다 오래 꺼진 공유기에는 돌아오지 못합니다. 가운데 방식은 약 76초에 포기합니다. 계속 시도하면 공유기가 켜진 뒤 늦어도 30초쯤 안에 다시 시도합니다.

30초는 이 예제에서 고른 값입니다. 배터리 장치에는 이 규칙을 그대로 쓰지 않습니다. 한 번 찾는 데 약 1.56초 동안 데이터시트의 수신 전류인 84 mA([Ch 12](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management))를 쓴다고 하면, 30초를 쉬더라도 평균 4.2 mA입니다. 2000 mAh가 약 20일이면 바닥납니다. 배터리 장치는 몇 번 실패하면 Deep-sleep에 들어갔다가 다음에 깰 때 다시 시도합니다([Ch 12](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management)). 같은 장치가 수십 대 있는 곳에서는 정전 뒤 한꺼번에 몰리지 않도록 기다리는 시간에 무작위 값을 조금 더합니다.

## 전체 코드

초기화와 event 처리를 합친 파일입니다. 부르는 쪽은 바로 뒤에 나옵니다.

```c title="c3-wifi-sta.c"
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include "esp_log.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "nvs_flash.h"

bool c3_wifi_should_retry(bool worked_before, unsigned failures);
uint32_t c3_wifi_retry_delay_ms(unsigned failures);
/* In c3-wifi-main.c. Both run in the event task: do not block. */
void app_wifi_worked(void);
void app_wifi_needs_setup(uint8_t reason);

#define IP_WAIT_US UINT64_C(30000000)   /* 30 s from connected to an address */

static const char *TAG = "wifi";
static esp_timer_handle_t retry_timer, ip_timer;
static esp_netif_t *sta_netif;
static atomic_bool stopping;
static bool worked, connected;  /* only the event task writes these three */
static unsigned failures;

static void retry_connect(void *arg)
{
    (void)arg;
    if (stopping) return;
    esp_err_t error = esp_wifi_connect();
    if (error != ESP_OK) {      /* no event will follow, so arm the timer again */
        ESP_LOGW(TAG, "connect: %s", esp_err_to_name(error));
        esp_timer_start_once(retry_timer, UINT64_C(5000000));
    }
}

/* Connected, but no address came. The disconnect event starts the retry. */
static void no_ip(void *arg)
{
    (void)arg;
    esp_netif_ip_info_t info;
    if (stopping) return;
    /* The same address after a loss raises no GOT_IP event, so look. */
    if (esp_netif_get_ip_info(sta_netif, &info) == ESP_OK && info.ip.addr != 0) return;
    ESP_LOGW(TAG, "no IP, reconnecting");
    esp_wifi_disconnect();
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        retry_connect(NULL);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        connected = true;
        esp_timer_start_once(ip_timer, IP_WAIT_US);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_LOST_IP) {
        /* It can be a late one from before this connection, so wait as usual. */
        if (connected) esp_timer_start_once(ip_timer, IP_WAIT_US);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *event = data;
        connected = false;
        esp_timer_stop(ip_timer);   /* an error only means it was not running */
        if (stopping) return;
        ++failures;
        if (!c3_wifi_should_retry(worked, failures)) {
            ESP_LOGW(TAG, "reason=%u, giving up", event->reason);
            app_wifi_needs_setup(event->reason);
            return;
        }
        uint32_t delay_ms = c3_wifi_retry_delay_ms(failures);
        ESP_LOGW(TAG, "reason=%u, retry %u in %u ms", event->reason,
                 failures, (unsigned)delay_ms);
        esp_timer_start_once(retry_timer, UINT64_C(1000) * delay_ms);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *event = data;
        ESP_LOGI(TAG, "got IP: " IPSTR, IP2STR(&event->ip_info.ip));
        esp_timer_stop(ip_timer);
        failures = 0;
        if (!worked) {
            worked = true;
            app_wifi_worked();
        }
    }
}

/* Call once, after nvs_flash_init(). */
void wifi_init_sta(wifi_config_t *settings, bool worked_before)
{
    worked = worked_before;
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    sta_netif = esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    const esp_timer_create_args_t timer = {
        .callback = retry_connect, .name = "wifi_retry",
    };
    ESP_ERROR_CHECK(esp_timer_create(&timer, &retry_timer));
    const esp_timer_create_args_t wait_ip = {
        .callback = no_ip, .name = "wifi_ip",
    };
    ESP_ERROR_CHECK(esp_timer_create(&wait_ip, &ip_timer));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL, NULL));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        IP_EVENT, ESP_EVENT_ANY_ID, on_event, NULL, NULL));

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, settings));
    ESP_ERROR_CHECK(esp_wifi_start());
}

void wifi_stop_sta(void)
{
    stopping = true;
    esp_timer_stop(retry_timer);
    esp_timer_stop(ip_timer);
    ESP_ERROR_CHECK(esp_wifi_stop());
}
```

코드에서 확인할 곳은 다섯 가지입니다.

- **handler 안에서 기다리지 않습니다.** event는 한 task가 차례로 처리합니다. 여기서 `vTaskDelay()`로 30초를 기다리면 그동안 다른 event도 모두 밀립니다. 그래서 `esp_timer`를 걸고 바로 돌아옵니다.
- **`esp_wifi_connect()`가 오류를 돌려주면 다시 timer를 겁니다.** 요청이 거절되면 `WIFI_EVENT_STA_DISCONNECTED`가 오지 않을 수 있습니다. 이 처리가 없으면 거기서 재시도가 끊깁니다.
- **실패 횟수는 IP를 받았을 때 0으로 되돌립니다.** 공유기와 연결만 되고 IP를 받지 못한 상태는 성공으로 치지 않습니다.
- **연결만 되고 IP가 없으면 스스로 끊습니다.** 공유기에서 IP 주소를 나눠 주는 DHCP가 응답하지 않아도 실패 event는 오지 않습니다. `ip_timer`가 30초를 기다린 뒤에도 주소가 없어 `esp_wifi_disconnect()`를 부르면, 끊김 event가 와서 같은 재시도로 이어집니다. 이때 reason은 8이고 실패로 셉니다.
- **스스로 끊을 때는 `stopping`을 먼저 켭니다.** `esp_wifi_stop()`도 끊김 event를 만들기 때문에, 표시해 두지 않으면 끈 Wi-Fi에 다시 연결하려고 합니다.

### 설정을 새로 받으면 다시 시작합니다

위 파일의 `failures`와 `worked`는 부팅할 때만 처음 값으로 돌아갑니다. 설정 화면에서 새 비밀번호를 받고 그 자리에서 `esp_wifi_connect()`만 부르면 두 가지가 잘못됩니다. `failures`가 3에 머물러 있어 한 번만 실패해도 바로 포기합니다. 예전 공유기에서 `worked`가 켜져 있었다면 틀린 새 비밀번호로 끝없이 시도합니다. 그래서 할 일을 적어 두고 다시 시작합니다.

```c title="c3-wifi-main.c"
#include <stdbool.h>
#include <stdint.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_err.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "nvs.h"
#include "nvs_flash.h"

#define WORKED 0x100u
#define SETUP  0x200u       /* the low 8 bits carry the last reason */

void wifi_init_sta(wifi_config_t *settings, bool worked_before);
/* Provided by the application. */
bool app_load_settings(wifi_config_t *settings);
bool app_run_setup(uint8_t reason);  /* true: stored new settings, false: try again */

static TaskHandle_t main_task;

void app_wifi_worked(void)
{
    xTaskNotify(main_task, WORKED, eSetBits);
}

void app_wifi_needs_setup(uint8_t reason)
{
    xTaskNotify(main_task, SETUP | reason, eSetBits);
}

static void save(nvs_handle_t nvs, const char *key, uint16_t value)
{
    ESP_ERROR_CHECK(nvs_set_u16(nvs, key, value));
    ESP_ERROR_CHECK(nvs_commit(nvs));
}

void app_main(void)
{
    nvs_handle_t nvs;
    uint16_t setup = 0, worked = 0;     /* stay 0 when the key does not exist */
    wifi_config_t settings = {0};
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(nvs_open("wifi_app", NVS_READWRITE, &nvs));
    nvs_get_u16(nvs, "setup", &setup);
    nvs_get_u16(nvs, "worked", &worked);

    if (setup || !app_load_settings(&settings)) {
        if (app_run_setup(setup & 0xff)) save(nvs, "worked", 0);
        save(nvs, "setup", 0);
        esp_restart();
    }

    main_task = xTaskGetCurrentTaskHandle();
    wifi_init_sta(&settings, worked);
    for (;;) {
        uint32_t bits;
        xTaskNotifyWait(0, UINT32_MAX, &bits, portMAX_DELAY);
        if (bits & WORKED) save(nvs, "worked", 1);
        if (bits & SETUP) {
            save(nvs, "setup", bits & (SETUP | 0xff));
            esp_restart();
        }
    }
}
```

값은 NVS(Non-Volatile Storage)에 저장합니다. 전원을 꺼도 남는 flash 저장소이고 [Ch 3](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash)에서 다룹니다. event task에서는 알림만 보내고, flash에 쓰고 다시 시작하는 일은 main task가 합니다.

- 연결에 성공하면 `worked`를 1로 저장합니다.
- 포기하면 이유와 함께 `setup`을 저장하고 다시 시작합니다. 다음 부팅은 `wifi_init_sta()`를 부르지 않고 설정 화면만 엽니다. 그래서 설정하는 동안 뒤에서 재시도가 돌지 않습니다.
- 새 설정을 받았으면 `worked`를 지웁니다. 사용자가 "그대로 다시 시도"를 고르면 지우지 않습니다. 어느 쪽이든 `setup`을 지우고 다시 시작합니다.

Wi-Fi와 NVS를 흉내 낸 프로그램으로 부팅을 이어서 돌려 보면, 세 번 실패한 뒤 다시 시작했을 때 `failures`는 0부터 셉니다. 연결된 적이 있는 장치에 틀린 새 비밀번호를 넣어도 세 번 만에 설정 화면으로 돌아옵니다.

처음 설정에서 포기했다고 비밀번호가 틀린 것은 아닙니다. 공유기가 꺼져 있어도 세 번의 시도는 약 8초 만에 끝납니다. `app_run_setup()`은 넘겨받은 reason이 201이면 "공유기를 찾지 못했습니다"라고 알리고, 이름과 비밀번호를 다시 입력하지 않고 시도할 수 있는 버튼을 함께 보여 줍니다.

`worked`를 저장하지 않으면 정전으로 센서와 공유기가 함께 꺼졌을 때, 공유기보다 먼저 켜진 센서가 세 번 실패하고 설정 화면으로 가 버립니다.

이 규칙에도 남는 문제가 하나 있습니다. 주인이 공유기의 비밀번호를 바꾸면, 연결된 적이 있는 센서는 틀린 비밀번호로 계속 시도합니다. 15·202·204가 오래 이어지면 LED로 알리고, 버튼을 누르면 버튼을 읽는 task가 `app_wifi_needs_setup()`을 불러 설정 화면을 열게 합니다. 재시도는 멈추지 않습니다. 신호가 잠시 나빴던 것일 수도 있기 때문입니다.

### 다시 연결된 뒤에 할 일

연결이 끊기면 ESP-IDF의 네트워크 계층(lwIP)은 기본 설정에서 열려 있던 TCP 연결을 모두 끊습니다([Wi-Fi Driver 가이드](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/wifi.html#wifi-event-sta-disconnected)). 같은 IP를 다시 받아도 옛 socket은 쓸 수 없습니다. `IP_EVENT_STA_GOT_IP`를 받으면 socket을 닫고 새로 만듭니다. Wi-Fi는 연결됐는데 서버로 데이터가 가지 않는다면 이 부분을 먼저 봅니다. 끊긴 채 기본 120초가 지나면 `IP_EVENT_STA_LOST_IP`도 오지만, 이때는 `WIFI_EVENT_STA_DISCONNECTED`에서 이미 재시도하고 있습니다.

연결은 그대로인데 DHCP로 받은 IP만 잃을 때도 같은 event가 옵니다([`esp_netif_lwip.c`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/esp_netif/lwip/esp_netif_lwip.c#L1346)). 이때는 끊김 event가 없습니다. 위 코드는 `connected`로 두 경우를 나누고, 아직 연결되어 있으면 `ip_timer`를 겁니다. 30초 뒤에 주소를 직접 확인해 있으면 그대로 쓰고, 없으면 끊고 다시 연결합니다. 잃었던 것과 같은 주소를 다시 받으면 `IP_EVENT_STA_GOT_IP`가 오지 않으므로, event만 기다리면 멀쩡한 연결을 끊게 됩니다. 이 event도 IP를 잃고 120초 뒤에 오므로, 다시 연결을 시작하기까지 약 150초가 걸립니다.

## 보안 방식이 맞지 않을 때

station은 자기가 정한 최소 수준보다 약한 공유기에는 연결하지 않습니다. 이 수준이 `wifi_config_t.sta.threshold.authmode`입니다. 값을 비워 두고 8자 이상 비밀번호를 넣으면 WPA2가 됩니다. 그래서 WPA만 쓰는 오래된 공유기에는 211이 나옵니다. 공유기 설정을 WPA2로 올리는 것이 먼저이고, threshold를 낮추면 그 장치는 약한 공유기에도 연결합니다.

WPA3로 연결하려면 `CONFIG_ESP_WIFI_ENABLE_WPA3_SAE`가 필요하고, 기본값으로 켜져 있습니다. PMF(Protected Management Frames)는 연결을 끊는 신호 같은 관리용 신호까지 보호하는 기능입니다. v5.4.2에서는 공유기가 지원하면 자동으로 씁니다. `pmf_cfg.required = true`는 PMF가 없는 공유기를 거부하므로, 어떤 공유기를 만날지 모르는 제품에는 넣지 않습니다.

## 처음 설정: 공유기 정보를 어떻게 받는가

`app_wifi_needs_setup()`에서 여는 설정 화면이 provisioning입니다. 사용자의 휴대폰에서 공유기 이름과 비밀번호를 받는 방법은 세 가지입니다.

| 방식 | 휴대폰이 하는 일 | 고르는 경우 |
|---|---|---|
| SoftAP (`wifi_prov_scheme_softap`) | C3가 만든 Wi-Fi에 연결해 전달 | 제품이 Bluetooth를 쓰지 않음 |
| BLE (`wifi_prov_scheme_ble`) | 앱이 Bluetooth로 전달 | 설정 중에도 휴대폰의 인터넷 연결을 유지해야 함 |
| SmartConfig (`esp_smartconfig.h`) | 주변에 뿌린 신호를 C3가 엿들음 | 이미 이 방식을 쓰는 앱이 있음 |

앞의 두 방식은 `wifi_provisioning` component에 있고, 보안 수준을 고를 수 있습니다. `WIFI_PROV_SECURITY_1`은 장치가 가진 문자열(PoP, proof of possession)을 아는 사람만 설정하게 하고, `WIFI_PROV_SECURITY_2`는 사용자 이름과 비밀번호로 확인합니다. 예제의 고정 문자열을 그대로 쓰면 같은 제품을 가진 누구나 그 값을 압니다. 장치마다 다른 값을 만들어 라벨이나 QR 코드로 붙입니다.

> 📌 ESP-IDF 6.0부터 `wifi_provisioning`은 기본 구성에서 빠졌습니다. 이름이 바뀐 [`espressif/network_provisioning`](https://components.espressif.com/component/espressif/network_provisioning) component를 `idf_component.yml`에 추가하고, 함수 이름의 `wifi_prov_`도 대부분 `network_prov_`로 바꿉니다. 단순히 앞부분만 바꾸면 안 되는 함수는 [이전 안내의 표](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/migration-guides/release-6.x/6.0/provisioning.html)에 있습니다.

BLE로 설정한 뒤 Bluetooth를 더 쓰지 않는다면 `WIFI_PROV_SCHEME_BLE_EVENT_HANDLER_FREE_BTDM`으로 메모리를 돌려받습니다.

## C3가 공유기 역할을 할 때

SoftAP은 C3가 직접 Wi-Fi를 만들어 휴대폰을 받는 모드입니다. 설정 화면이나 공유기가 없는 현장에서 씁니다. C3에는 최대 10대까지 연결할 수 있습니다. ESP-NOW를 함께 쓰며 `CONFIG_ESP_WIFI_ESPNOW_MAX_ENCRYPT_NUM`을 7보다 크게 잡으면 17에서 그 값을 뺀 수로 줄어듭니다.

SoftAP과 station을 함께 켜는 모드가 `WIFI_MODE_APSTA`입니다. 앞의 초기화에서 바뀌는 부분만 적었습니다. SoftAP용 netif를 만들지 않으면 연결한 휴대폰이 IP 주소를 받지 못합니다.

```c
esp_netif_create_default_wifi_sta();
esp_netif_create_default_wifi_ap();     /* runs the DHCP server for phones */
/* ... esp_wifi_init() and the handlers as before ... */
ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &sta_config));
ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP,  &ap_config));
```

라디오가 하나라서 두 역할은 같은 채널을 씁니다. SoftAP을 6번 채널로 만들어도 station이 11번 공유기에 연결되면 SoftAP도 11번으로 옮겨 갑니다. 데이터시트는 station이 공유기를 찾는 동안에도 SoftAP의 채널이 함께 바뀐다고 적습니다. 그래서 설정 화면을 띄운 채 뒤에서 계속 연결을 시도하면 휴대폰이 끊길 수 있습니다. 설정 화면을 열 때 station의 재시도를 돌리지 않는 이유가 하나 더 있는 셈입니다.

두 모드를 함께 켰다고 휴대폰이 C3를 거쳐 인터넷에 나가지는 않습니다. 주소를 바꿔 넘겨 주는 NAT이 필요하고, `CONFIG_LWIP_IP_FORWARD`와 `CONFIG_LWIP_IPV4_NAPT`를 켠 뒤 `esp_netif_napt_enable()`을 부릅니다.

Wi-Fi를 끄고 메모리까지 돌려받으려면 `esp_wifi_stop()` 뒤에 `esp_wifi_deinit()`을 부릅니다. `WIFI_MODE_NULL`로 바꾸는 것만으로는 driver가 그대로 남습니다.

## 공유기 신호가 닿지 않는 곳까지: ESP-WIFI-MESH

장치가 여러 방에 흩어져 있고 일부가 공유기에 닿지 않으면, 가까운 장치끼리 이어 전달하는 ESP-WIFI-MESH를 쓸 수 있습니다.

![공유기에는 root 노드 하나만 연결되고, 그 아래로 layer 2 노드 세 개, layer 3 노드 세 개, layer 4 노드 하나가 부모와 자식으로 이어진 나무 모양의 구조](/images/blog/esp32-c3/diagrams/ch07-mesh-tree.svg)

그림에서 공유기와 직접 연결된 장치는 root 하나뿐입니다. 나머지는 위쪽 장치에 station으로 연결되고 아래쪽 장치에는 SoftAP이 됩니다. 예제의 최대 깊이(`CONFIG_MESH_MAX_LAYER`)는 6이고, 나무 모양에서는 25까지 늘릴 수 있습니다. 가장 깊은 layer의 노드는 자식을 받지 않습니다.

중간 장치는 남의 데이터도 전달해야 하므로, 배터리로 도는 장치를 중간에 둘 수 있는지 먼저 따져 봅니다. 모든 장치가 공유기에 닿는다면 mesh를 쓰지 않는 쪽이 단순합니다. root를 정하고 부모를 다시 고르는 과정은 [ESP-WIFI-MESH 가이드](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/esp-wifi-mesh.html)와 `examples/mesh/internal_communication`에 있습니다.

## Wi-Fi를 넣으면 커지는 것

Wi-Fi를 넣기 전에 flash와 RAM도 확인합니다. ESP-IDF의 station 예제와 [Ch 1](/blog/embedded/riscv/esp32-c3-mastering/chapter01-overview)의 hello 예제를 esp32c3로 빌드한 `idf.py size` 결과입니다.

| 항목 | hello | station 예제 |
|---|---:|---:|
| app `.bin` | 180000 byte | 739072 byte |
| flash의 코드 (`.text`) | 91914 byte | 549870 byte |
| DRAM (IRAM 코드 포함) | 55872 byte | 108656 byte |
| 그중 IRAM 코드 | 47304 byte | 80000 byte |

station 예제만으로 1 MB app 파티션의 70%를 씁니다. Ch 3처럼 OTA 자리를 1.5 MB로 나눴다면 47%이고, 자기 코드가 들어갈 자리는 약 810 KB입니다. 위 DRAM은 빌드할 때 정해지는 양이고, Wi-Fi driver가 실행 중에 쓰는 buffer는 heap에서 따로 나갑니다.

## 연결을 유지하며 전류 줄이기

station은 연결된 동안 기본으로 Modem-sleep을 씁니다. 공유기는 station에게 전할 broadcast(모두에게 보내는 데이터)를 모아 두었다가 정해진 간격마다 보내고, 그 시점을 DTIM이라고 합니다. station은 그때만 깨어납니다.

| `esp_wifi_set_ps()` 설정 | 깨어나는 때 | 고르는 경우 |
|---|---|---|
| `WIFI_PS_NONE` | 항상 깨어 있음 | 늦지 않는 응답이 전류보다 중요함 |
| `WIFI_PS_MIN_MODEM` (기본값) | DTIM마다 | 대부분의 장치 |
| `WIFI_PS_MAX_MODEM` | `listen_interval`마다 | 전류가 더 중요하고 broadcast를 놓쳐도 됨 |

`listen_interval`의 단위는 beacon 간격이고, 0으로 두면 3입니다. 깨어나는 간격만큼 받는 데이터가 늦어집니다. ping이 들쭉날쭉하다면 `WIFI_PS_NONE`으로 바꿔 비교합니다. Modem-sleep은 station만 켠 모드에서 동작합니다. 전류 값과 더 깊은 sleep은 [Ch 12](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management)에서 다룹니다.

## 증상별로 먼저 볼 곳

| 증상 | 먼저 볼 곳 |
|---|---|
| 공유기를 껐다 켠 뒤 돌아오지 않음 | 재시도 횟수에 끝이 있는지, `esp_wifi_connect()`의 오류를 버리는지 |
| 처음 설정에서 15·204가 반복 | 비밀번호, 신호 세기 |
| 새 설정을 넣었는데 한 번 만에 포기하거나 끝없이 시도 | 설정을 바꾼 뒤 다시 시작했는지, `worked`를 지웠는지 |
| 201이 반복 | 공유기 이름, 2.4 GHz가 켜져 있는지, 비밀번호를 비워 두지 않았는지 |
| 210·211이 반복 | 공유기의 보안 방식, `threshold.authmode`, `pmf_cfg.required` |
| 연결됐는데 IP가 없음 | 공유기의 DHCP. 정한 시간 뒤 끊고 다시 시도 |
| IP는 있는데 서버와 통신이 안 됨 | 끊기기 전에 만든 socket을 계속 쓰는지, DNS·TLS 오류 |
| 설정 화면에 연결한 휴대폰이 끊김 | station이 뒤에서 계속 공유기를 찾는지 |
| 응답이 느리고 들쭉날쭉함 | `WIFI_PS_NONE`으로 바꿨을 때 달라지는지 |

## 정리

- `esp_wifi_connect()`의 `ESP_OK`는 요청을 받았다는 뜻입니다. 결과는 event로 오고, IP를 받아야 통신할 수 있습니다.
- 연결된 적이 있는 설정이면 간격을 늘려 가며 계속 시도합니다. 없으면 몇 번 실패한 뒤 설정을 다시 받습니다. 설정을 바꾸면 기록을 지우고 다시 시작합니다.
- reason은 원인 후보를 알려 줍니다. 204는 틀린 비밀번호에서도 약한 신호에서도 나옵니다.
- handler에서는 기다리지 않고 timer를 겁니다. 다시 연결되면 socket을 새로 만듭니다.
- SoftAP과 station을 함께 켜면 채널을 나눠 쓰므로, 설정 화면을 띄운 동안에는 재시도를 멈춥니다.

## 다음 장 예고

다음 편은 **[Ch 8: ESP32-C3 BLE 5.0 분석 — GAP·GATT·Coded PHY](/blog/embedded/riscv/esp32-c3-mastering/chapter08-ble-gap-gatt)**입니다. 같은 라디오로 휴대폰과 짧은 데이터를 주고받는 방법을 봅니다.

## 관련 항목

- [Ch 3: ESP32-C3 메모리 맵과 플래시](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash): 연결 기록을 저장하는 NVS와 OTA 파티션 크기
- [Ch 10: ESP32-C3 위 FreeRTOS](/blog/embedded/riscv/esp32-c3-mastering/chapter10-freertos): event task와 timer task가 함께 도는 단일 코어
- [Ch 12: ESP32-C3 전력 관리](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management): Modem-sleep의 전류와 Wi-Fi를 끄고 자는 방법
- [ESP-IDF v5.4.2 Wi-Fi API](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/network/esp_wifi.html): 함수별 반환값
- [ESP-IDF v5.4.2 Wi-Fi Security](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-guides/wifi-security.html): WPA3와 Enterprise 인증 설정
