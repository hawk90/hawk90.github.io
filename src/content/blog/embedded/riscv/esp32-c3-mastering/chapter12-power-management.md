---
title: "ESP32-C3 전력 관리 — Modem·Light·Deep Sleep와 Wake 소스"
slug: "embedded/riscv/esp32-c3-mastering/chapter12-power-management"
date: 2026-05-20T09:12:00
description: "2000 mAh 배터리로 도는 ESP32-C3 문 센서를 설계하며 Modem·Light·Deep-sleep을 고르고, 1년을 가는지 자가 방전까지 넣어 계산합니다. 자는 사이와 전송하는 사이에 움직인 문을 놓치지 않는 코드와 GPIO wake 설정을 ESP-IDF v5.4.2로 확인합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 12
tags: [power, sleep, low-power, rtc, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **배터리 수명은 자는 전류보다 Wi-Fi를 켜는 횟수가 먼저 정합니다.** 그 횟수를 줄이고 나면 분압기와 pull-up 저항처럼 자는 동안에도 흐르는 작은 전류와 배터리의 자가 방전이 남습니다.

## 어떤 문제를 푸는가

문에 붙이는 센서를 만든다고 하겠습니다. 10분마다 온도를 재고, 문이 열리거나 닫히면 바로 알립니다. 전원은 2000 mAh 배터리이고 1년 넘게 가야 합니다.

ESP32-C3의 Deep-sleep 전류는 5 µA입니다. 2000 mAh를 5 µA로 나누면 45년이니 여유로워 보입니다. 그런데 10분마다 깨어나 3초 동안 Wi-Fi로 전송하면 약 206일입니다. 한 시간에 한 번만 전송하도록 바꾸면 1002일이 되고, 여기에 배터리 분압기와 문 스위치를 달면 다시 471일로 줄어듭니다. 여기에는 배터리가 스스로 잃는 양도 아직 빠져 있습니다. 1년을 가는지는 이것까지 넣어야 답할 수 있습니다.

이 장은 이 숫자들이 어디서 나오는지 따라가며 sleep 모드, 깨우는 방법, 회로를 정합니다. 전류는 [ESP32-C3 Datasheet v2.5](https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf)의 5.6절에서, 동작은 [ESP-IDF v5.4.2 Sleep Modes](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/system/sleep_modes.html)와 소스에서 확인했습니다. 전류를 직접 재지는 않았고, 수명은 모두 계산값입니다. C 코드는 v5.4.2 헤더로 문법을 확인하고, 문이 움직이는 순서는 핀과 sleep을 흉내 낸 프로그램으로 컴퓨터에서 확인했습니다. 보드에서 돌리지는 않았습니다.

## 세 가지 sleep은 무엇이 다른가

| 모드 | CPU와 RAM | Wi-Fi 연결 | 칩 전류 (데이터시트) | 깨어나면 |
|---|---|---|---:|---|
| Modem-sleep | 켜져 있음 | 유지 | 13~28 mA | 잠든 적이 없음 |
| Light-sleep | CPU는 멈추고 RAM은 유지 | 직접 부르면 끊김. 자동 방식은 유지 가능 | 130 µA | 멈춘 다음 줄부터 이어서 |
| Deep-sleep | 꺼짐. RTC 메모리 8 KB만 남음 | 끊김 | 5 µA | 부팅부터 다시 |

Modem-sleep의 13 mA는 CPU가 80 MHz에서 쉴 때, 28 mA는 160 MHz에서 돌고 주변장치 클록이 모두 켜졌을 때입니다. 뒤의 계산에 쓰는 23 mA는 160 MHz에서 돌고 주변장치 클록이 꺼진 값입니다. 이 값들은 Wi-Fi 회로의 클록이 꺼진 동안의 전류입니다.

Light-sleep의 130 µA도 Wi-Fi와 flash 전원을 끈 값입니다. 자동 Light-sleep으로 연결을 유지하면 공유기의 신호를 받으러 주기적으로 깨므로 평균이 훨씬 큽니다. ESP-IDF 문서의 C3 표에는 DTIM 1, 3, 10에서 1.4, 0.62, 0.31 mA로 나옵니다.

깨어서 통신할 때는 이보다 훨씬 큽니다. Wi-Fi를 받을 때 84 mA, 보낼 때는 순간적으로 276~335 mA입니다. Espressif의 저전력 가이드도 C3의 Deep-sleep을 약 4.8 µA로 적어 데이터시트와 비슷합니다.

이 값은 칩 하나의 전류입니다. 개발 보드에는 USB 변환 칩, 전원 LED, 전압 regulator가 있어 훨씬 크게 나옵니다. 보드에서 5 µA가 나오지 않는다고 코드부터 의심하지 않습니다.

### 어느 것을 고르는가

- **계속 연결돼 있어야 하면** Modem-sleep이나 자동 Light-sleep을 씁니다. 명령을 바로 받아야 하는 조명이 이런 장치입니다. Modem-sleep은 [Ch 7](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack)에서 다뤘습니다.
- **1분 안에 자주 깨고 Wi-Fi를 쓰지 않으면** Light-sleep이 나을 수 있습니다. Deep-sleep은 깰 때마다 부팅하는 전하를 씁니다. 부팅에 0.3초 동안 23 mA가 든다고 가정하면 6.9 mA·s이고, 두 모드의 차이 125 µA로 나누면 약 55초입니다. 이보다 짧게 자면 Light-sleep이 적게 씁니다. 다만 flash 전원을 끄는 설정(`CONFIG_ESP_SLEEP_POWER_DOWN_FLASH`)은 기본값이 꺼짐이라 실제 Light-sleep 전류는 130 µA보다 크고, 경계도 55초보다 짧아집니다. 부팅 시간은 앱마다 다르므로 자기 보드에서 재어 다시 계산합니다.
- **오래 자고 가끔 깨면** Deep-sleep을 씁니다. 문 센서는 10분을 자므로 여기에 해당합니다.

자동 Light-sleep은 할 일이 없을 때 FreeRTOS가 알아서 잠드는 방식입니다. `CONFIG_PM_ENABLE`과 `CONFIG_FREERTOS_USE_TICKLESS_IDLE`을 켜고 `esp_pm_configure()`에 `light_sleep_enable = true`를 줍니다. driver나 앱이 "지금은 잠들지 말라"고 표시하는 PM lock을 잡고 있으면 잠들지 않습니다. 전류가 줄지 않으면 `esp_pm_dump_locks(stdout)`으로 누가 잡고 있는지 봅니다.

## 한 시간에 전하를 얼마나 쓰는가

평균 전류는 한 시간 동안 쓴 전하를 한 시간으로 나눈 값입니다. 문 센서의 한 시간을 이렇게 가정합니다.

- 온도를 잴 때: 23 mA로 0.3초. Wi-Fi를 켜지 않습니다.
- 전송할 때: 80 mA로 3초. 연결하고 보내는 시간을 합친 가정값이며, 자기 장치에서 재어 바꿔야 할 첫 번째 값입니다.
- 나머지: Deep-sleep 5 µA.

![한 시간 동안의 전류. 23 mA로 0.3초씩 측정 여섯 번이 41.4 mA·s, 80 mA로 3초 전송 한 번이 240 mA·s, 나머지 시간의 Deep-sleep 5 µA가 18 mA·s를 쓴다. 가로와 세로는 실제 비율이 아니다](/images/blog/esp32-c3/diagrams/ch12-charge-per-hour.svg)

막대의 넓이가 전하입니다. 그림의 가로와 세로는 실제 비율이 아닙니다. 한 시간에 한 번만 전송해도 전송 3초가 전체의 80%를 씁니다. 자는 전류를 5 µA에서 더 줄여도 달라지는 것이 거의 없습니다.

아래 계산기로 설계를 하나씩 바꿔 비교합니다.

```js title="c3-power-budget.mjs"
export function powerBudget({capacityMah, periodSeconds, activeSeconds,
                              activeMilliamp, sleepMilliamp}) {
    const values = [capacityMah, periodSeconds, activeSeconds, activeMilliamp, sleepMilliamp];
    if (!values.every(Number.isFinite) || capacityMah <= 0 || periodSeconds <= 0 ||
        activeSeconds < 0 || activeSeconds > periodSeconds || activeMilliamp < 0 || sleepMilliamp < 0)
        throw new RangeError('invalid power budget');
    const chargeMas = activeSeconds * activeMilliamp +
        (periodSeconds - activeSeconds) * sleepMilliamp;
    const averageMilliamp = chargeMas / periodSeconds;
    const hours = capacityMah / averageMilliamp;
    const days = hours / 24;
    if (![chargeMas, averageMilliamp, hours, days].every(Number.isFinite) || averageMilliamp <= 0)
        throw new RangeError('zero/overflow budget');
    return {chargeMas, averageMilliamp, hours, days};
}
```

한 시간에 몇 번 전송하는지와, 쉬지 않고 흐르는 전류를 넣습니다. 자가 방전도 쉬지 않고 흐르는 전류로 바꿔 더합니다. 2000 mAh가 한 달에 2% 줄면 40 mAh이고, 730시간으로 나누면 0.055 mA입니다.

```js title="run.mjs"
import {powerBudget} from './c3-power-budget.mjs';

const capacityMah = 2000;
const measure = 6 * 0.3 * 23;   // mA·s: 6 measurements an hour
const send = 3 * 80;            // mA·s: one transmission
const doors = 20 / 24;          // transmissions an hour for 20 door events a day
const best = 0.005 + 0.0033;    // mA: Deep-sleep + 1 Mohm pull-up
const selfDischarge = percent => capacityMah * percent / 100 / 730;   // 730 h a month

// one hour: [number of transmissions, current that never stops in mA]
const cases = {
    'send every 10 min':         [6,           0.005],
    'measure 6x, send once':     [1,           0.005],
    '+ divider and pull-up':     [1,           0.005 + 0.021 + 0.073],
    '+ divider off, 1M pull-up': [1,           best],
    '+ 20 door events a day':    [1 + doors,   best],
    '+ self-discharge 2 %':      [1 + doors,   best + selfDischarge(2)],
    '+ self-discharge 5 %':      [1 + doors,   best + selfDischarge(5)],
    '5 %, send every 5 hours':   [0.2 + doors, best + selfDischarge(5)],
};
for (const [name, [sends, sleepMilliamp]] of Object.entries(cases)) {
    // the first case measures while it transmits
    const activeSeconds = sends * 3 + (sends === 6 ? 0 : 1.8);
    const charge = sends * send + (sends === 6 ? 0 : measure);
    const b = powerBudget({capacityMah, periodSeconds: 3600, activeSeconds,
                           activeMilliamp: charge / activeSeconds, sleepMilliamp});
    console.log(name.padEnd(26), b.averageMilliamp.toFixed(4), 'mA', Math.round(b.days), 'days');
}
```

`node run.mjs`의 결과입니다.

```text
send every 10 min          0.4050 mA 206 days
measure 6x, send once      0.0832 mA 1002 days
+ divider and pull-up      0.1770 mA 471 days
+ divider off, 1M pull-up  0.0865 mA 964 days
+ 20 door events a day     0.1420 mA 587 days
+ self-discharge 2 %       0.1967 mA 424 days
+ self-discharge 5 %       0.2787 mA 299 days
5 %, send every 5 hours    0.2255 mA 370 days
```

- **둘째 줄**은 10분마다 재기만 하고, 여섯 개를 모아 한 시간에 한 번 보낸 경우입니다. 가장 큰 막대의 수를 여섯에서 하나로 줄였습니다.
- **셋째 줄**은 [Ch 6](/blog/embedded/riscv/esp32-c3-mastering/chapter06-adc-touch)의 배터리 분압기 21 µA와, 닫힌 문 스위치에 내부 pull-up으로 흐르는 73 µA를 더한 경우입니다. 73 µA는 뒤에서 볼 자동 저항 설정을 끄고 앱이 내부 pull-up을 직접 켰을 때의 값입니다. 둘을 합치면 칩이 자는 전류의 거의 19배입니다.
- **넷째 줄**은 분압기를 잴 때만 켜고 pull-up을 1 MΩ으로 바꾼 경우입니다.
- **다섯째 줄**은 문이 하루 20번 여닫혀 그때마다 전송하는 경우입니다.
- **여섯째와 일곱째 줄**은 자가 방전을 더한 경우입니다. 리튬 이온 배터리는 한 달에 1~2%를 스스로 잃고, 보호 회로가 3%를 더 쓴다고 [Battery University BU-802b](https://batteryuniversity.com/article/bu-802b-what-does-elevated-self-discharge-do)는 적습니다. 보호 회로가 있는 배터리라면 5% 쪽입니다.

처음 질문의 답은 배터리에 달렸습니다. 한 달에 2%를 잃으면 424일로 1년을 넘기고, 5%를 잃으면 299일로 넘기지 못합니다. 5%이면 자가 방전 0.137 mA가 장치 전체의 0.142 mA와 비슷합니다. 그래서 용량이 더 큰 배터리를 달아도 자가 방전까지 함께 커져 기대만큼 늘지 않습니다. 마지막 줄처럼 온도를 다섯 시간에 한 번만 보내면 370일이 됩니다. 온도를 늦게 받아도 되는지가 이 선택의 조건입니다.

370일에는 여유가 거의 없습니다. 자가 방전은 온도가 높거나 가득 충전된 상태에서 빨라집니다. 추울 때 줄어드는 용량과 regulator의 손실도 따로 빼야 합니다. 2000 mAh로 파는 배터리의 최소 용량이 1900 mAh인 [예](https://cdn-shop.adafruit.com/datasheets/LiIon2000mAh37V.pdf)도 있으니, 고른 배터리의 데이터시트 값을 `run.mjs`에 넣습니다.

## 모았다가 보내기: RTC 메모리

Deep-sleep에서 깨면 `app_main()`부터 다시 실행하고 보통 변수는 사라집니다. `RTC_DATA_ATTR`을 붙인 변수만 RTC 메모리에 남습니다. 여기에 측정값을 모읍니다.

```c title="c3-door-sensor.c"
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_sleep.h"

#define DOOR_PIN GPIO_NUM_3     /* 0: closed, 1: open */
#define SAMPLES  6
#define PERIOD_US UINT64_C(600000000)

esp_err_t c3_prepare_deep_wake(unsigned pin, int level, uint64_t microseconds);
/* Provided by the application. app_send() gives up after a fixed time. */
int16_t app_read_temperature(void);
bool app_send(const int16_t *samples, unsigned count, int door);

RTC_DATA_ATTR static int16_t samples[SAMPLES];
RTC_DATA_ATTR static unsigned count;
RTC_DATA_ATTR static int reported = -1;     /* door level the server knows */

void app_main(void) {
    gpio_config_t input = {
        .pin_bit_mask = UINT64_C(1) << DOOR_PIN, .mode = GPIO_MODE_INPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&input));

    bool moved = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_GPIO;
    if (!moved) {
        if (count == SAMPLES) {             /* unsent and full: drop the oldest */
            memmove(samples, samples + 1, sizeof(samples) - sizeof(samples[0]));
            --count;
        }
        samples[count++] = app_read_temperature();
    }

    int door = gpio_get_level(DOOR_PIN);
    while (moved || door != reported || count == SAMPLES) {
        if (!app_send(samples, count, door)) break;     /* keep all for next wake */
        reported = door;
        count = 0;
        moved = false;
        door = gpio_get_level(DOOR_PIN);    /* it may have moved while sending */
    }

    esp_err_t error = c3_prepare_deep_wake(DOOR_PIN, door, PERIOD_US);
    if (error != ESP_OK) {      /* never sleep without any wake source */
        ESP_LOGE("door", "wake setup: %s", esp_err_to_name(error));
        ESP_ERROR_CHECK(esp_sleep_enable_timer_wakeup(PERIOD_US));
    }
    esp_deep_sleep_start();
}
```

문에 관한 규칙은 하나입니다. **서버에 마지막으로 알린 상태와 지금 상태가 다르면 보냅니다.** 깨어난 이유만 보고 정하면 두 경우를 놓칩니다.

- timer와 문이 함께 깨우면 `esp_sleep_get_wakeup_cause()`는 timer를 돌려줍니다. 이유가 timer여도 문이 움직였을 수 있습니다.
- 온도를 재거나 3초 동안 전송하는 사이에 문이 움직입니다. 그 상태를 새 기준으로 삼고 잠들면 아무에게도 알려지지 않습니다.

그래서 `reported`를 RTC 메모리에 두고, 깨어난 뒤와 전송한 뒤에 비교합니다. `app_send()`는 지금 문의 상태도 함께 보냅니다. 전원을 처음 넣으면 `reported`가 -1이라 첫 상태를 바로 알립니다.

핀과 sleep을 흉내 낸 프로그램에서 돌린 결과입니다. 두 번째 열은 서버가 마지막으로 아는 상태이고, 실제 문의 상태와 모두 같습니다.

| 문이 움직인 때 | 서버가 아는 상태 | 전송 |
|---|---|---:|
| timer와 동시에 열림 | 열림 | 1번 |
| 온도를 재는 동안 닫힘 | 닫힘 | 1번 |
| 열림을 보내는 동안 닫힘 | 닫힘 | 2번 |
| 비교를 마치고 잠들기 직전에 닫힘 | 닫힘 | 바로 다시 깨어나 1번 |

깨어 있는 동안 문이 열렸다가 원래대로 돌아오면 알 수 없습니다. 앞뒤 상태가 같기 때문입니다. 짧은 여닫힘까지 세어야 하면 깨어 있는 동안 GPIO 인터럽트로 횟수를 기록합니다.

RTC 메모리는 8 KB이고 ESP-IDF도 일부를 씁니다. 전원이 끊기면 지워지므로 오래 남겨야 하는 값은 NVS에 저장합니다([Ch 3](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash)). heap 주소나 task handle은 다음 부팅에서 의미가 없으니 넣지 않습니다.

전송에 실패하면 측정값과 `reported`를 그대로 두고 잡니다. 다음에 깰 때 다시 보내고, 배열이 가득 차면 가장 오래된 값을 버립니다. 이때는 10분마다 Wi-Fi를 켜므로 공유기가 오래 꺼져 있으면 206일짜리 설계와 비슷하게 배터리를 씁니다. `app_send()`는 정한 시간 안에 연결하지 못하면 `false`를 돌려주도록 만듭니다. 문 때문에 깨어나면 10분 timer도 처음부터 다시 셉니다.

## 문으로 깨우기: 세 가지 함정

Deep-sleep에서 깨울 수 있는 GPIO는 0~5번뿐입니다. 자는 동안에도 전원이 남는 핀이기 때문입니다. 다른 핀을 넣으면 `gpio 9 is an invalid deep sleep wakeup IO`처럼 로그가 나오고 `ESP_ERR_INVALID_ARG`가 돌아옵니다. Light-sleep에서는 아무 GPIO로나 깨울 수 있지만 함수가 다릅니다. `gpio_wakeup_enable(pin, GPIO_INTR_LOW_LEVEL)`처럼 핀마다 상태를 정하고 `esp_sleep_enable_gpio_wakeup()`을 부릅니다. Light-sleep은 UART, Wi-Fi, Bluetooth로도 깨울 수 있습니다.

문 센서는 GPIO3과 GND 사이에 자석 스위치를, 3.3 V와 GPIO3 사이에 pull-up 저항을 답니다.

| 문 | 스위치 | GPIO3 | pull-up에 흐르는 전류 |
|---|---|---|---|
| 닫힘 | 붙음 | low | 계속 흐름 |
| 열림 | 떨어짐 | high | 거의 없음 |

### 함정 1: 문을 열어 두면 계속 깹니다

깨우는 조건은 "바뀌는 순간"이 아니라 "지금 high인가, low인가"입니다. high일 때 깨우도록 고정하면 문이 열려 있는 동안에는 잠들자마자 다시 깹니다. 깨어 있는 80 mA가 이어지면 2000 mAh는 하루 남짓이면 바닥납니다.

그래서 자기 직전에 비교한 상태를 넘겨, 그 반대 상태에서 깨우도록 정합니다. 핀의 입력 설정은 `app_main()`이 먼저 합니다.

```c title="c3-sleep.c"
#include <stdint.h>
#include "esp_sleep.h"
#include "soc/soc_caps.h"

/* Wake after the given time, or when the pin is no longer at this level. */
esp_err_t c3_prepare_deep_wake(unsigned pin, int level, uint64_t microseconds) {
    if (pin >= 64 || microseconds == 0 || microseconds > UINT64_C(86400000000))
        return ESP_ERR_INVALID_ARG;
    uint64_t mask = UINT64_C(1) << pin;
    if (!(mask & SOC_GPIO_DEEP_SLEEP_WAKE_VALID_GPIO_MASK)) return ESP_ERR_INVALID_ARG;
    esp_err_t error = esp_sleep_enable_timer_wakeup(microseconds);
    if (error != ESP_OK) return error;
    return esp_deep_sleep_enable_gpio_wakeup(mask,
        level ? ESP_GPIO_WAKEUP_GPIO_LOW : ESP_GPIO_WAKEUP_GPIO_HIGH);
}
```

`level`은 `app_main()`이 `reported`와 비교한 바로 그 값입니다. 함수 안에서 핀을 다시 읽으면 그 사이에 움직인 문이 새 기준이 되어 버립니다. 비교한 값을 쓰면 그 뒤에 문이 움직여도 이미 조건이 맞은 상태로 잠들므로 곧바로 깹니다. timer 설정이 성공한 뒤 GPIO 설정이 실패하면 timer만 켜진 채 오류가 돌아옵니다. 깨울 방법이 하나도 없이 잠들면 전원을 다시 넣을 때까지 깨지 않으므로, `c3-door-sensor.c`는 오류가 나면 timer를 다시 확인하고 잠듭니다.

> 📌 이 코드는 v5.4.2 기준입니다. ESP-IDF 6.0에서는 두 이름이 바뀌어 그대로는 빌드되지 않습니다([이전 안내](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32c3/migration-guides/release-6.x/6.0/system.html)). `esp_deep_sleep_enable_gpio_wakeup()`은 `esp_sleep_enable_gpio_wakeup_on_hp_periph_powerdown()`으로, `SOC_GPIO_DEEP_SLEEP_WAKE_VALID_GPIO_MASK`는 `SOC_GPIO_HP_PERIPH_PD_SLEEP_WAKEABLE_MASK`로 고칩니다. 넘기는 인자는 같습니다. 6.x로는 빌드해 보지 않았습니다.

### 함정 2: 문을 열어도 깨지 않습니다

ESP-IDF는 기본 설정에서 깨우는 핀에 내부 저항을 자동으로 겁니다. high에서 깨우도록 하면 pull-down을, low에서 깨우도록 하면 pull-up을 켭니다. 버튼처럼 평소에 떨어져 있다가 눌러서 깨우는 회로에는 맞습니다.

문 스위치는 반대입니다. 문이 닫혀 있을 때 스위치가 붙어 있고, 열려서 떨어질 때 깨워야 합니다. 스위치가 떨어지면 핀은 저항이 정하는 쪽으로 가는데, 내부 pull-down이 켜져 있으니 low에 머뭅니다. high가 되지 않으므로 깨지 않습니다. 외부에 1 MΩ pull-up을 달아도 내부 45 kΩ pull-down이 이겨서 핀은 약 0.14 V입니다.

이런 회로에서는 외부 저항을 달고 자동 설정을 끕니다.

```text
CONFIG_ESP_SLEEP_GPIO_ENABLE_INTERNAL_RESISTORS=n
```

`esp_sleep.h`도 외부 저항을 쓸 때는 이 설정을 끄라고 적습니다. 저항을 두지 않고 설정만 끄면 떨어진 핀의 전압이 정해지지 않아 아무 때나 깹니다. 둘은 함께 바꿉니다.

### 함정 3: 닫힌 문이 전류를 씁니다

문은 대부분 닫혀 있고, 그동안 pull-up 저항에는 계속 전류가 흐릅니다. 내부 pull-up은 약 45 kΩ이므로 3.3 V에서 73 µA입니다. 외부 1 MΩ이면 3.3 µA입니다. 앞의 계산에서 471일과 964일을 가른 항목 중 하나입니다.

저항을 무조건 키울 수는 없습니다. 핀으로 새는 전류가 최대 50 nA라 1 MΩ에서는 전압이 0.05 V 낮아지는 정도이지만, 10 MΩ이면 0.5 V가 낮아지고 노이즈에도 약해집니다. 스위치까지 선이 길다면 작은 커패시터를 함께 답니다. 문이 열려 있을 때 붙는 스위치를 고르면 닫혀 있는 동안 전류가 흐르지 않습니다.

### 외부 센서가 깨우게 하기

C3에는 CPU가 자는 동안 센서를 읽는 보조 processor(ULP)가 없습니다. 온도가 기준을 넘을 때만 깨우고 싶으면, 스스로 값을 비교해 신호를 내는 센서를 GPIO0~5에 연결합니다. 그 센서는 C3가 자는 동안에도 켜져 있으므로 대기 전류를 앞의 계산에 더합니다.

## 깨어난 이유 확인하기

`esp_sleep_get_wakeup_cause()`가 이유를 알려 줍니다.

| 반환값 | 뜻 | 다음에 볼 것 |
|---|---|---|
| `ESP_SLEEP_WAKEUP_TIMER` | 정한 시간이 지남. GPIO가 함께 깨웠어도 이 값 | 핀의 지금 상태 |
| `ESP_SLEEP_WAKEUP_GPIO` | 핀 상태로 깨어남 | `esp_sleep_get_gpio_wakeup_status()`로 핀 번호 |
| `ESP_SLEEP_WAKEUP_UNDEFINED` | sleep에서 깬 것이 아님 | `esp_reset_reason()`으로 전원 투입, 오류로 인한 reset 등을 구분 |

배터리가 빨리 닳는 장치에서는 이 값을 먼저 모읍니다. GPIO가 계속 이어지면 함정 1이고, `UNDEFINED`가 이어지면 전송하는 순간 전압이 떨어져 reset되는지 봅니다. 순간 전류 335 mA는 약한 배터리의 전압을 크게 떨어뜨립니다.

Light-sleep은 확인 방법이 다릅니다. `esp_light_sleep_start()`가 `ESP_OK`가 아니면 잠들지 못한 것입니다. 이미 깨우는 조건이 맞아 있을 때도 그렇습니다.

## 깨는 시각이 어긋날 때

자는 동안의 시간은 기본 설정에서 칩 안의 136 kHz RC 발진기가 셉니다. 부품이 필요 없고 전류도 적지만 온도에 따라 빨라지거나 느려집니다. 10분마다 재는 센서라면 괜찮습니다.

정확한 시각이 필요하면 GPIO0·1에 32 kHz 크리스털을 달고 `CONFIG_RTC_CLK_SRC_EXT_CRYS`를 고릅니다. 두 핀은 ADC와 Deep-sleep wake에도 쓰는 핀이라 회로를 그리기 전에 정합니다. 문 센서는 GPIO0에 배터리, GPIO3에 문 스위치를 썼으므로 크리스털을 달려면 배터리 입력을 GPIO4로 옮깁니다. 하루에 한 번 Wi-Fi로 시각을 맞추는 방법도 있습니다.

## 증상별로 먼저 볼 곳

| 증상 | 먼저 볼 곳 |
|---|---|
| 보드의 Deep-sleep 전류가 수 mA | 전원 LED, USB 변환 칩, regulator |
| 수십~수백 µA가 더 흐름 | pull-up과 분압기, 켜져 있는 센서 |
| 잠들자마자 다시 깸 | 깨우는 상태가 지금 핀 상태와 같은지 |
| 핀을 바꿔도 깨지 않음 | GPIO0~5인지, 내부 저항 자동 설정이 회로와 반대인지 |
| 전혀 깨지 않음 | 깨우는 방법을 하나라도 켰는지 |
| 자동 Light-sleep에서 전류가 줄지 않음 | `esp_pm_dump_locks(stdout)`의 PM lock |
| 전송할 때마다 reset | 전송 순간의 배터리 전압 |
| 문이 움직였는데 서버가 모름 | 마지막으로 알린 상태와 비교하는지, 전송한 뒤에 다시 읽는지 |
| 계산보다 수명이 짧음 | 실제 Wi-Fi 연결 시간과 재시도 횟수, 자가 방전 |

마지막 줄은 공유기가 꺼졌을 때 특히 큽니다. Ch 7처럼 30초마다 계속 다시 시도하면 공유기를 찾는 데만 평균 4.2 mA가 들어 2000 mAh가 약 20일이면 바닥납니다. 배터리 장치는 정한 시간 안에 연결하지 못하면 측정값을 RTC 메모리에 둔 채 자고, 다음에 깰 때 다시 시도합니다.

## 정리

- 오래 자고 가끔 깨면 Deep-sleep, 연결을 유지해야 하면 Modem-sleep이나 자동 Light-sleep을 고릅니다.
- 먼저 Wi-Fi를 켜는 횟수를 줄입니다. 전송이 전하의 대부분을 쓰는 동안에는 자는 전류를 줄여도 수명이 거의 그대로입니다.
- 다음으로 자는 동안 흐르는 회로의 전류를 줄입니다. 분압기와 내부 pull-up만으로 수명이 절반이 됩니다.
- 1년을 가는지는 자가 방전까지 넣어 답합니다. 이 장치는 한 달 2%면 약 14개월, 5%면 약 10개월입니다.
- Deep-sleep을 깨우는 핀은 GPIO0~5이고, 조건은 상태입니다. 서버에 마지막으로 알린 상태와 비교하고, 비교한 값의 반대 상태에서 깨웁니다.
- 평소에 붙어 있는 스위치에는 외부 저항을 달고 내부 저항 자동 설정을 끕니다.
- 이 수명은 계산값입니다. 전송 시간과 자는 전류를 자기 보드에서 재어 다시 넣습니다.

## 시리즈를 마치며

이 시리즈는 ESP32-C3의 코어와 메모리에서 시작해 주변장치, 무선, 빌드, FreeRTOS, 보안, 전력까지 왔습니다. 제품으로 옮긴다면 이 장의 표에 있는 가정값부터 측정합니다. Wi-Fi 연결에 걸리는 시간, 자는 전류, 전송 순간의 전압 세 가지면 수명 계산을 믿을 수 있는지 알 수 있습니다.

### 다음 시리즈 추천

이 시리즈에서 깊이 다루지 못한 주제를 이어서 볼 수 있는 시리즈입니다.

- **[Embedded Security 시리즈](/blog/embedded/embedded-security/chapter01-threat-model)** — Secure Boot를 공격 모델 수준에서 더 깊이 다룹니다. fault injection, side-channel, glitching 방어까지 이어집니다.
- **[Practical RTOS Internals 시리즈](/blog/embedded/rtos/practical-internals/00-preface)** — FreeRTOS의 내부 자료구조와 스케줄링 정책을 다룹니다. C3의 단일 코어 시분할이 vanilla FreeRTOS와 어디서 다른지 비교해 볼 수 있습니다.
- **[Modern Embedded Recipes 시리즈](/blog/embedded/modern-recipes/00-preface)** — CMake, 동기화 패턴, IRQ 설계의 사례 모음입니다.

## 관련 항목

- [Ch 3: ESP32-C3 메모리 맵과 플래시](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash): RTC 메모리와 NVS
- [Ch 6: ESP32-C3 ADC](/blog/embedded/riscv/esp32-c3-mastering/chapter06-adc-touch): 배터리 분압기의 전류와 오차
- [Ch 7: ESP32-C3 WiFi 4 스택](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack): Modem-sleep과 다시 연결하는 규칙
- [Modern Embedded Recipes 4-11: 저전력 모드 분석](/blog/embedded/modern-recipes/part4-11-low-power-modes): STM32의 Sleep·Stop·Standby와 비교
- [ESP-IDF v5.4.2 Sleep Modes](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/system/sleep_modes.html): 깨우는 방법별 설정
- [ESP-IDF v5.4.2 Power Management](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/system/power_management.html): 자동 Light-sleep과 PM lock
