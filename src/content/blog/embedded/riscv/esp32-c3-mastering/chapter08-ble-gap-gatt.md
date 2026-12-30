---
title: "ESP32-C3 BLE 5.0 분석 — GAP·GATT·Coded PHY"
slug: "embedded/riscv/esp32-c3-mastering/chapter08-ble-gap-gatt"
date: 2026-05-20T09:08:00
description: "ESP32-C3의 값을 휴대폰에 계속 보내는 BLE 코드를 만듭니다. 연결은 되는데 값이 오지 않거나 끊긴 뒤 보이지 않을 때 어느 단계에서 멈췄는지, 기본 설정 중 무엇을 바꿔야 하는지 봅니다."
series: "ESP32-C3 Mastering"
seriesOrder: 8
tags: [ble, bluetooth, gap, gatt, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **BLE는 연결됐다고 값이 가지 않습니다.** 휴대폰이 notify를 구독해야 가고, 끊기면 장치가 advertising을 다시 시작하고 휴대폰이 다시 구독해야 합니다. 이 세 가지는 저절로 되지 않습니다.

## 어떤 문제를 푸는가

ESP32-C3가 배터리 잔량을 휴대폰에 보냅니다. 책상 위에서는 잘 됩니다. 휴대폰을 들고 나갔다 돌아오니 앱에 장치가 보이지 않습니다. 이 문제를 고쳤더니 이번에는 연결은 되는데 숫자가 처음 값에서 바뀌지 않습니다.

두 증상 모두 라디오나 거리의 문제가 아닙니다. 끊긴 뒤에 해야 할 일이 빠진 것입니다. 이 장은 값이 끊기지 않는 코드를 만들면서 각 단계가 빠졌을 때의 증상을 봅니다. 그다음 MTU, 저장되지 않는 pairing, Coded PHY처럼 기본 설정 때문에 자주 막히는 곳을 다룹니다.

기준은 [ESP-IDF v5.4.2](https://github.com/espressif/esp-idf/tree/v5.4.2)에 들어 있는 NimBLE입니다. 코드는 실제 NimBLE 헤더로 컴파일했고, event 순서는 NimBLE 함수를 흉내 낸 프로그램으로 컴퓨터에서 확인했습니다. 보드와 휴대폰으로는 실행하지 않았습니다.

## 값이 휴대폰에 닿기까지

BLE는 하는 일이 둘로 나뉩니다. GAP(Generic Access Profile)는 서로 찾아 연결하는 일을, GATT(Generic Attribute Profile)는 연결된 뒤 값을 주고받는 일을 맡습니다. 센서처럼 먼저 자기를 알리는 쪽이 peripheral, 찾아서 연결하는 휴대폰이 central입니다.

![휴대폰과 C3 사이의 순서. C3가 advertising, 휴대폰이 연결, notify 구독, C3가 값 전송. 끊긴 뒤에는 C3가 advertising을 다시 시작하고 휴대폰이 다시 연결해 다시 구독한다](/images/blog/esp32-c3/diagrams/ch08-notify-path.svg)

위 그림에서 빨간 화살표 둘이 앞의 두 증상입니다.

- **advertising은 연결되면 멈춥니다.** 끊긴 뒤에 다시 시작하는 것은 우리 코드의 몫입니다. 빠지면 휴대폰에 장치가 보이지 않습니다.
- **구독은 연결마다 새로 합니다.** 휴대폰 앱이 다시 연결한 뒤 구독하지 않으면 값이 오지 않습니다. 이것은 앱의 몫입니다. 뒤에서 볼 bonding을 한 휴대폰이라면 저장된 구독이 되살아납니다.

## 전체 코드

GATT에서 값은 characteristic이라는 칸에 들어 있고, 관련된 칸을 묶은 것이 service입니다. 여기서는 표준으로 정해진 Battery Service(`0x180F`)와 그 안의 Battery Level(`0x2A19`)을 씁니다. 이 숫자가 종류를 나타내는 UUID입니다. 표준 UUID를 쓰면 nRF Connect 같은 범용 앱에서 바로 이름을 알아보고 시험할 수 있습니다. 표준에 없는 값이라면 128비트 UUID를 새로 만들고 `BLE_UUID128_DECLARE`로 적습니다. 비어 보인다고 16비트 번호를 골라 쓰면 안 됩니다. 16비트 번호는 표준 단체가 나눠 줍니다.

C3의 Bluetooth는 기본으로 꺼져 있습니다. `sdkconfig.defaults`에 두 줄을 넣습니다.

```text title="sdkconfig.defaults"
CONFIG_BT_ENABLED=y
CONFIG_BT_NIMBLE_ENABLED=y
```

다음은 5초마다 잔량을 보내는 전체 코드입니다. 잔량은 실제로 재지 않고 1씩 줄입니다.

```c title="c3-battery.c"
#include <assert.h>
#include <stdint.h>
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

static const char *TAG = "battery";
static uint8_t own_addr_type;
static uint8_t level = 87;
static uint16_t level_handle;                 /* filled in when the host starts */
static volatile uint16_t subscriber = BLE_HS_CONN_HANDLE_NONE;

static int level_read(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg) {
    if (ctxt->op != BLE_GATT_ACCESS_OP_READ_CHR) return BLE_ATT_ERR_UNLIKELY;
    return os_mbuf_append(ctxt->om, &level, 1) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

static const struct ble_gatt_svc_def services[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = BLE_UUID16_DECLARE(0x180F),   /* Battery Service */
        .characteristics = (struct ble_gatt_chr_def[]) {
            {
                .uuid = BLE_UUID16_DECLARE(0x2A19),   /* Battery Level */
                .access_cb = level_read,
                .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY,
                .val_handle = &level_handle,
            },
            {0},
        },
    },
    {0},
};

static int on_gap_event(struct ble_gap_event *event, void *arg);

static void advertise(void) {
    static const uint8_t name[] = "C3-Sensor";
    struct ble_hs_adv_fields fields = {
        .flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP,
        .name = name,
        .name_len = sizeof(name) - 1,
        .name_is_complete = 1,
    };
    struct ble_gap_adv_params params = {
        .conn_mode = BLE_GAP_CONN_MODE_UND,
        .disc_mode = BLE_GAP_DISC_MODE_GEN,
    };
    int rc = ble_gap_adv_set_fields(&fields);
    if (rc == 0) rc = ble_gap_adv_start(own_addr_type, NULL, BLE_HS_FOREVER, &params, on_gap_event, NULL);
    if (rc != 0) ESP_LOGE(TAG, "advertise failed: %d", rc);
}

static int on_gap_event(struct ble_gap_event *event, void *arg) {
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        ESP_LOGI(TAG, "connect: status 0x%x", event->connect.status);
        if (event->connect.status != 0) advertise();
        break;
    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(TAG, "disconnect: reason 0x%x", event->disconnect.reason);
        subscriber = BLE_HS_CONN_HANDLE_NONE;
        advertise();                          /* advertising stopped when the phone connected */
        break;
    case BLE_GAP_EVENT_SUBSCRIBE:
        if (event->subscribe.attr_handle != level_handle) break;
        ESP_LOGI(TAG, "subscribe: notify %d", event->subscribe.cur_notify);
        subscriber = event->subscribe.cur_notify ? event->subscribe.conn_handle
                                                 : BLE_HS_CONN_HANDLE_NONE;
        break;
    case BLE_GAP_EVENT_MTU:
        ESP_LOGI(TAG, "mtu %d", event->mtu.value);
        break;
    }
    return 0;
}

int battery_send(uint8_t percent) {
    uint16_t conn = subscriber;
    level = percent;                          /* a later read sees it even without a subscriber */
    if (conn == BLE_HS_CONN_HANDLE_NONE) return 0;
    struct os_mbuf *om = ble_hs_mbuf_from_flat(&percent, 1);
    if (om == NULL) return BLE_HS_ENOMEM;
    return ble_gatts_notify_custom(conn, level_handle, om);   /* always takes om */
}

static void on_sync(void) {
    int rc = ble_hs_util_ensure_addr(0);
    if (rc == 0) rc = ble_hs_id_infer_auto(0, &own_addr_type);
    if (rc != 0) { ESP_LOGE(TAG, "no address: %d", rc); return; }
    advertise();
}

static void host_task(void *arg) {
    nimble_port_run();                        /* returns only after nimble_port_stop() */
    nimble_port_freertos_deinit();
}

void app_main(void) {
    ESP_ERROR_CHECK(nvs_flash_init());        /* the radio keeps calibration data in NVS */
    ESP_ERROR_CHECK(nimble_port_init());
    ble_hs_cfg.sync_cb = on_sync;
    ble_svc_gap_init();
    ble_svc_gatt_init();
    int rc = ble_gatts_count_cfg(services);
    if (rc == 0) rc = ble_gatts_add_svcs(services);
    if (rc == 0) rc = ble_svc_gap_device_name_set("C3-Sensor");
    assert(rc == 0);
    nimble_port_freertos_init(host_task);

    for (uint8_t percent = 87;; percent = percent ? percent - 1 : 100) {
        rc = battery_send(percent);
        if (rc != 0) ESP_LOGW(TAG, "notify failed: %d", rc);
        vTaskDelay(pdMS_TO_TICKS(5000));
    }
}
```

### 동작을 확인하는 순서

휴대폰의 nRF Connect로 확인합니다. `C3-Sensor`에 연결하면 장치 로그에 `connect: status 0x0`이 나와야 합니다. Battery Level의 notify를 켜면 `subscribe: notify 1`이 나오고, 앱의 값이 5초마다 1씩 줄어듭니다. 앱에서 연결을 끊으면 `disconnect:` 줄이 나온 뒤 목록에 `C3-Sensor`가 다시 보여야 합니다. 다시 연결하고 구독해 값이 이어지는지까지 봅니다. 다른 모습이면 끝의 증상표로 갑니다.

### 순서가 중요한 곳

**service는 host를 시작하기 전에 등록합니다.** NimBLE은 무선을 직접 다루는 controller와 그 위의 host로 나뉘고, host는 `nimble_port_freertos_init()`이 만든 태스크에서 돕니다. host가 시작할 때 등록된 service로 표를 만들고 `level_handle`을 채웁니다. advertising이나 연결 중에 `ble_gatts_add_svcs()`를 부르면 `BLE_HS_EBUSY`(15)가 돌아옵니다.

**advertising은 `on_sync`에서 시작합니다.** host와 controller가 맞물린 뒤에 불리는 함수입니다. `app_main()`에서 바로 시작하면 아직 준비되지 않아 실패합니다. 간격은 `params`의 `itvl_min`과 `itvl_max`로 정합니다. 위 코드처럼 비워 두면 NimBLE의 기본값인 30~60 ms입니다. 휴대폰이 빨리 찾는 대신 전류를 더 쓰므로, 배터리로 오래 가야 하는 장치는 간격을 늘리고 찾는 데 걸리는 시간을 다시 봅니다.

**보낼지는 `subscriber` 하나로 정합니다.** 휴대폰이 구독하면 `BLE_GAP_EVENT_SUBSCRIBE`가 오고, 그때의 연결 번호를 기억합니다. 연결됐다는 `CONNECT` event를 기준으로 삼으면 안 됩니다. NimBLE의 `ble_gatts_notify_custom()`은 상대가 구독했는지 확인하지 않고 보내며 0을 돌려줍니다. 장치의 로그는 정상인데 앱에는 값이 없는 상태가 됩니다.

### 돌려받은 값이 뜻하는 것

`battery_send()`가 0을 돌려줘도 휴대폰이 받았다는 뜻은 아닙니다. 구독한 휴대폰이 없어 아무것도 보내지 않았거나, 보낼 준비가 끝났다는 뜻입니다. 둘을 구분하려면 `subscribe: notify 1` 로그가 있었는지 봅니다. 도착을 확인해야 하는 값이라면 휴대폰이 응답을 돌려주는 indication을 씁니다. 이 응답은 휴대폰의 Bluetooth가 보내므로, 앱이 처리했는지까지 알려면 앱이 직접 답을 써 보내야 합니다.

실패하면 두 값이 자주 나옵니다. 7(`BLE_HS_ENOTCONN`)은 구독을 확인한 직후 연결이 끊긴 경우로, 다음 연결을 기다리면 됩니다. 6(`BLE_HS_ENOMEM`)은 버퍼가 모자란 것입니다. 휴대폰이 가져가는 속도보다 빨리 보내고 있으니 간격을 늘리거나 여러 값을 하나로 묶습니다.

`ble_gatts_notify_custom()`은 성공해도 실패해도 버퍼 `om`을 가져갑니다. 실패했다고 직접 해제하면 두 번 해제하게 됩니다.

## 값이 길어지면: 조용히 잘리는 notify

1바이트는 문제가 없습니다. 여러 센서 값을 24바이트 구조체로 묶어 보내면 휴대폰에는 20바이트만 도착할 수 있습니다. 함수는 이때도 0을 돌려줍니다.

한 번에 보낼 수 있는 크기는 양쪽이 정한 MTU(Maximum Transmission Unit)를 따릅니다. notify는 그중 3바이트를 머리말로 씁니다.

| MTU | 보낼 수 있는 값 |
|------|------|
| 23(교환하지 않았을 때) | 20바이트 |
| 247 | 244바이트 |
| 256(NimBLE이 제안하는 기본값) | 253바이트 |

256은 C3의 희망일 뿐입니다. 휴대폰이 MTU 교환을 하지 않으면 23이 남습니다. NimBLE은 넘치는 뒷부분을 잘라 내고 보냅니다. 그래서 보내기 전에 직접 비교합니다.

```c title="c3-notify-fits.c"
#include <stdbool.h>
#include "host/ble_hs.h"

bool c3_notify_fits(uint16_t conn, size_t length) {
    uint16_t mtu = ble_att_mtu(conn);         /* 0 when the connection is gone */
    return mtu > 3 && length <= (size_t)(mtu - 3);
}
```

맞지 않으면 휴대폰 앱에서 MTU 교환을 요청하게 합니다. 앱을 고칠 수 없다면 번호를 붙여 나눠 보냅니다. `BLE_GAP_EVENT_MTU`의 로그로 실제 값을 확인할 수 있습니다.

advertising에도 한도가 있습니다. 기본 방식의 데이터는 31바이트이고, 이름이 길면 `ble_gap_adv_set_fields()`가 4(`BLE_HS_EMSGSIZE`)를 돌려줍니다. 이때는 advertising이 시작되지 않아 장치가 보이지 않습니다.

## 아무나 읽지 못하게: pairing과 bonding

pairing은 두 기기가 연결을 암호화할 키를 함께 만드는 과정입니다. 위 코드에는 이 과정이 없어 주변의 누구나 연결해 값을 읽을 수 있습니다. 배터리 잔량이라면 괜찮지만 문을 여는 명령이라면 안 됩니다. 두 가지를 합니다.

먼저 characteristic에 조건을 답니다. `BLE_GATT_CHR_F_READ_ENC`나 `BLE_GATT_CHR_F_WRITE_ENC`를 넣으면 암호화된 연결에서만 접근할 수 있습니다. `ble_hs_cfg`의 `sm_*` 값만 켜고 이 조건을 빼면 pairing하지 않은 휴대폰도 그대로 읽습니다.

**이 조건은 읽기와 쓰기에만 걸립니다.** v5.4.2의 NimBLE은 characteristic에 단 조건을 구독에는 적용하지 않고(`ble_gatts.c`의 `ble_gatts_register_clt_cfg_dsc()`) notify도 막지 않으므로, pairing하지 않은 휴대폰도 구독하면 값을 받습니다. 보호할 값을 notify로 보낸다면 보내기 전에 `ble_gap_conn_find()`로 연결 정보를 읽어 `sec_state.encrypted`가 1인지 확인합니다.

그다음 pairing 방식을 정합니다. 화면도 버튼도 없는 장치는 Just Works로만 pairing됩니다. 암호화는 되지만, 누군가 중간에서 양쪽을 속이는 공격(MITM, Man-In-The-Middle)은 막지 못합니다. `sm_mitm = 1`을 써도 마찬가지입니다. 중간자를 막아야 하는 제품이라면 여섯 자리 숫자를 보여 주거나 확인할 화면과 버튼, 또는 NFC처럼 키를 따로 전달할 통로가 필요합니다. 그래서 하드웨어를 정하기 전에 결정해야 합니다.

pairing에서 만든 키를 저장해 두는 것이 bonding입니다. `ble_hs_cfg`에서 켜고, 저장소를 연결합니다. `app_main()`에서 `nimble_port_freertos_init()` 전에 부릅니다.

```c title="c3-bonding.c"
#include "host/ble_hs.h"

void ble_store_config_init(void);             /* not declared in a public header */

void c3_enable_bonding(void) {
    ble_hs_cfg.sm_io_cap = BLE_SM_IO_CAP_NO_IO;   /* no display, no buttons: Just Works */
    ble_hs_cfg.sm_bonding = 1;
    ble_hs_cfg.sm_sc = 1;
    ble_hs_cfg.sm_our_key_dist |= BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
    ble_hs_cfg.sm_their_key_dist |= BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;   /* full: drop the oldest */
    ble_store_config_init();
}
```

이것만으로는 키가 RAM에만 있습니다. ESP-IDF의 기본값이 그렇습니다. 장치를 껐다 켜면 휴대폰만 옛 키를 갖고 있어 암호화가 실패하고, 사용자가 휴대폰의 Bluetooth 설정에서 장치를 지워야 합니다. 제품에는 다음을 켭니다. 이미 빌드한 프로젝트라면 `sdkconfig`에 꺼진 값이 남아 있어 `sdkconfig.defaults`에 적어도 바뀌지 않습니다. `idf.py menuconfig`에서 켜고 `sdkconfig`에 이 줄이 있는지 봅니다([Ch 9](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build)).

```text
CONFIG_BT_NIMBLE_NVS_PERSIST=y
```

반대로 휴대폰에서만 장치를 지우면 이번에는 장치에 옛 키가 남습니다. 다시 pairing하려고 하면 `BLE_GAP_EVENT_REPEAT_PAIRING`이 옵니다. `bleprph` 예제는 여기서 옛 bond를 지우고 `BLE_GAP_REPEAT_PAIRING_RETRY`를 돌려줘 다시 pairing합니다. 편하지만 가까이 있는 다른 기기도 새로 pairing할 기회를 얻습니다. 문을 여는 장치라면 버튼을 누른 동안에만 허용하는 식으로 제한합니다.

키는 [Ch 3](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash)의 NVS 영역에 저장됩니다. 공장 초기화로 NVS를 지우면 bond도 함께 지워지므로, 사용자에게 휴대폰에서도 지우라고 알려 줍니다. NVS에 저장한 키를 flash에서 읽지 못하게 하려면 [Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)의 암호화가 필요합니다.

## 더 멀리 보내기: Coded PHY

PHY(Physical Layer)는 비트를 전파로 보내는 방식입니다. C3는 1 Mbps와 2 Mbps 외에 Coded PHY 500 Kbps와 125 Kbps를 지원합니다. 같은 비트를 여러 번 부호화해 보내므로 느린 대신 약한 신호도 받습니다. C3 데이터시트의 수신 감도 -105 dBm은 125 Kbps의 값입니다.

연결된 뒤에는 이렇게 요청합니다. `S8`이 125 Kbps입니다.

```c title="c3-ble-phy.c"
#include "host/ble_hs.h"

int c3_request_coded_phy(uint16_t connection) {
    return ble_gap_set_prefered_le_phy(connection,
        BLE_GAP_LE_PHY_CODED_MASK, BLE_GAP_LE_PHY_CODED_MASK,
        BLE_GAP_LE_PHY_CODED_S8);
}
```

0이 돌아와도 요청을 넘겼다는 뜻입니다. 결과는 `BLE_GAP_EVENT_PHY_UPDATE_COMPLETE`의 `status`와 PHY 값으로 확인합니다. 휴대폰이 Coded PHY를 지원하지 않으면 바뀌지 않습니다.

이것만으로는 더 먼 곳에서 **찾을** 수 없습니다. 위 코드의 advertising은 Coded PHY를 쓰지 않으므로, 연결하려면 여전히 원래 거리 안에 들어와야 합니다. 처음부터 멀리서 찾게 하려면 Extended Advertising을 켜고 그 PHY로 Coded를 고릅니다.

```text
CONFIG_BT_NIMBLE_EXT_ADV=y
```

이 옵션을 켜면 위 코드의 `ble_gap_adv_start()`는 8(`BLE_HS_ENOTSUP`)만 돌려줍니다. `ble_gap_ext_adv_configure()`와 `ble_gap_ext_adv_start()`로 바꿔야 합니다. 받는 휴대폰도 Coded PHY scan을 지원해야 합니다. 지원하지 않는 휴대폰에는 장치가 아예 보이지 않으니, 상대 기기를 고를 수 있는 제품에만 씁니다. 예제는 ESP-IDF의 [`ble_phy`](https://github.com/espressif/esp-idf/tree/v5.4.2/examples/bluetooth/nimble/ble_phy)에 있습니다.

## NimBLE과 Bluedroid 중에서

ESP-IDF에는 BLE host가 둘 있습니다. C3는 BLE만 지원하므로 특별한 이유가 없으면 NimBLE을 씁니다. Classic Bluetooth까지 다루는 Bluedroid를 골라도 C3에 그 기능이 생기지는 않습니다. 비슷한 예제를 기본 설정으로 빌드한 크기입니다.

| 항목 | NimBLE `bleprph` | Bluedroid `gatt_server` |
|------|------|------|
| app `.bin` | 615344바이트 | 775440바이트 |
| 1 MB partition에서 남는 비율 | 41% | 26% |
| 정적 DRAM | 103682바이트 | 99286바이트 |

두 예제의 service와 로그가 같지 않아 host만의 차이는 아닙니다. 실행 중 heap은 재지 않았습니다. 이미 Bluedroid로 만든 코드가 있고 flash가 남는다면 이 표만 보고 옮길 이유는 없습니다.

NimBLE이 동시에 유지하는 연결은 C3에서 기본 3개, 최대 9개입니다. 위 코드는 연결되면 advertising을 멈추므로 한 대만 받습니다. 여러 대를 받으려면 `CONNECT`에서도 advertising을 다시 시작하고 `subscriber`를 연결마다 하나씩 둡니다. controller에도 한도(`CONFIG_BT_CTRL_BLE_MAX_ACT`)가 있습니다. 연결, scan, advertising을 합쳐 기본 6개입니다.

## 증상별로 먼저 볼 곳

| 증상 | 로그 | 원인과 할 일 |
|------|------|------|
| 처음부터 보이지 않음 | `advertise failed: 4` | advertising 데이터가 31바이트를 넘음. 이름을 줄임 |
| 처음부터 보이지 않음 | `advertise failed: 8` | Extended Advertising을 켠 채 옛 함수를 씀 |
| 처음부터 보이지 않음 | 아무것도 없음 | `on_sync`가 불리지 않음. `ble_hs_cfg.sync_cb`와 `nimble_port_run()` 확인 |
| 끊긴 뒤 보이지 않음 | `disconnect` 뒤에 끝 | `DISCONNECT`에서 `advertise()`를 부르는지 |
| 연결되지만 값이 안 옴 | `subscribe: notify 1`이 없음 | 앱이 구독하지 않음. nRF Connect로 구독해 보고, 되면 앱을 고침 |
| 값이 잘림 | `mtu` 줄이 없거나 23 | MTU 교환을 요청하거나 나눠 보냄 |
| 장치를 껐다 켠 뒤 암호화된 값을 못 읽음 | 끄기 전에는 정상 | bond가 사라짐. `NVS_PERSIST`를 켜고 휴대폰의 옛 bond를 지움 |
| 휴대폰에서 장치를 지운 뒤 pairing 실패 | 장치에는 옛 bond가 있음 | `REPEAT_PAIRING`을 처리하는지 |
| 자주 끊김 | `reason 0x208` | 상대의 신호가 정해진 시간 동안 없음. 거리와 안테나, 전원을 확인 |
| 휴대폰이 끊음 | `reason 0x213` | 상대가 정상으로 끊음. 앱이나 휴대폰 설정 확인 |

`0x200`대의 값은 Bluetooth 표준 오류 번호에 `0x200`을 더한 것입니다. `0x208`은 표준 번호 `0x08`입니다. 10진수로 찍은 로그라면 520이 같은 값입니다.

Wi-Fi를 함께 쓰면 두 무선이 안테나 하나를 나눠 쓰므로 간격이 불규칙해질 수 있습니다. 끊김이 Wi-Fi 전송과 겹치는지 먼저 봅니다. [Ch 7](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack)의 전송을 잠시 멈춰 비교하면 됩니다.

## 정리

- 값을 보내는 조건은 연결이 아니라 구독입니다. `SUBSCRIBE` event로 판단합니다.
- 끊기면 advertising을 다시 시작합니다. 휴대폰 앱은 다시 구독해야 합니다.
- notify가 0을 돌려줘도 잘렸을 수 있습니다. 긴 값은 `ble_att_mtu()`와 비교합니다.
- 제품이라면 bond 저장을 켜고, 보호할 characteristic에 암호화 조건을 답니다. notify는 보내기 전에 암호화를 직접 확인합니다.
- Coded PHY로 연결 거리를 늘려도 찾는 거리는 그대로입니다. Extended Advertising이 함께 필요합니다.

## 다음 편

[Ch 9: ESP-IDF — 빌드 시스템과 컴포넌트 구조](/blog/embedded/riscv/esp32-c3-mastering/chapter09-esp-idf-build)에서는 이 장에서 쓴 `sdkconfig.defaults`가 빌드에서 어떻게 처리되는지 봅니다.

## 관련 항목

- [Ch 7: WiFi 4 스택](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack) — 끊긴 연결을 다시 잇는 같은 문제를 Wi-Fi에서 푸는 법
- [Ch 12: 전력 관리](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management) — 무선을 켜 둔 채 전류를 줄일 때 고르는 sleep
- [ESP-IDF v5.4.2 `bleprph` 예제](https://github.com/espressif/esp-idf/tree/v5.4.2/examples/bluetooth/nimble/bleprph) — pairing까지 들어 있는 peripheral
- [Apache NimBLE Tutorials](https://mynewt.apache.org/latest/tutorials/ble/ble.html)
- [ESP32-C3 데이터시트](https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf) — 지원하는 PHY와 수신 감도
