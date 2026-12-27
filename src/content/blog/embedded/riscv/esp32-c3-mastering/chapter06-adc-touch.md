---
title: "ESP32-C3 ADC — 캘리브레이션·샘플링과 터치 부재"
slug: "embedded/riscv/esp32-c3-mastering/chapter06-adc-touch"
date: 2026-05-20T09:06:00
description: "ESP32-C3 ADC로 리튬 배터리를 재어 3.3 V에서 끄는 장치를 만들며, raw 값을 3.3 V로 비례 환산하면 왜 2.8 V까지 쓰게 되는지와 보정·감쇠·분압 저항이 만드는 오차를 ESP-IDF v5.4.2 기준으로 계산합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 6
tags: [adc, touch, analog, calibration, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **C3의 ADC 값은 보정 함수로 mV로 바꾼 뒤, 남은 오차만큼 여유를 두고 판단합니다.** raw 값을 3.3 V로 비례 환산해 3.3 V에서 끄도록 만든 장치는 배터리가 약 2.8 V까지 내려간 뒤에야 꺼집니다.

## 어떤 문제를 푸는가

리튬 배터리 하나(만충 4.2 V)로 도는 장치가 배터리 전압이 3.3 V 아래로 내려가면 스스로 꺼져야 한다고 하겠습니다. 100 kΩ 두 개로 전압을 반으로 나눠 ADC에 넣고, 읽은 값을 두 배 하면 될 것 같습니다. 12-bit ADC이니 raw 값 4095가 3.3 V라고 보고 `raw * 3300 / 4095`로 계산합니다.

이 장치는 제때 꺼지지 않습니다. 배터리가 정확히 3.3 V일 때 ADC 입력은 1.65 V이고, 보정값이 기준값과 같은 칩이라면 이때 raw 값은 2422입니다. 비례식은 이 값을 1951 mV로, 배터리 전압은 3.90 V로 계산합니다. 배터리가 약 2.8 V까지 내려가야 비례식의 결과가 3.3 V가 됩니다.

이 장은 이 배터리 측정을 끝까지 따라가며 핀, 감쇠, 보정, 분압 저항을 차례로 정합니다. 마지막에는 남은 오차를 더해 몇 V에서 꺼야 하는지 정합니다. 기준은 [ESP32-C3 Datasheet v2.5](https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf)와 [ESP-IDF v5.4.2](https://github.com/espressif/esp-idf/tree/v5.4.2)입니다.

실제 칩으로 재지는 않았습니다. 정확도는 데이터시트 값이고, raw 값과 mV의 관계는 ESP-IDF v5.4.2의 보정 계산을 컴퓨터에서 돌려 얻었습니다.

## 핀: ADC1의 GPIO0~4에서 고릅니다

C3에는 12-bit ADC가 두 개 있지만 실제로 쓰는 것은 ADC1입니다.

| ADC | 채널 | GPIO | ESP-IDF v5.4.2 |
|---|---|---|---|
| ADC1 | CH0~CH4 | GPIO0~4 | oneshot(한 번씩 읽기), continuous(연속 읽기) |
| ADC2 | CH0 | GPIO5 | 기본 설정에서 막혀 있음 |

ADC2로 `adc_oneshot_new_unit()`을 부르면 `adc unit not supported` 로그와 함께 `ESP_ERR_INVALID_ARG`가 돌아옵니다. C3 Technical Reference Manual도 ADC2의 디지털 controller가 "does not work properly"라며 ADC1을 쓰라고 적습니다. Kconfig의 `CONFIG_ADC_ONESHOT_FORCE_USE_ADC2_ON_C3`를 켜면 열리지만 결과가 안정적이지 않다는 문제는 그대로입니다.

ADC1의 다섯 핀에도 조건이 있습니다([Ch 4](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm)).

- GPIO0·1은 외부 32 kHz 크리스털과 같은 핀입니다. 크리스털을 쓰면 ADC로 쓸 수 없습니다.
- GPIO2는 strapping 핀이고, 데이터시트는 부팅할 때 high로 두라고 권합니다. 분압기의 2.1 V는 high로 인정되는 최소 전압 2.475 V(0.75 × 3.3 V)보다 낮으므로 배터리 입력에는 쓰지 않습니다.
- GPIO4는 JTAG 핀입니다. 외부 JTAG 디버거를 쓰지 않을 때 씁니다.

이 장은 GPIO0을 씁니다. [Ch 5](/blog/embedded/riscv/esp32-c3-mastering/chapter05-uart-spi-i2c-i2s)의 보드는 GPIO0~4 중 0, 1, 3, 4를 이미 다른 장치에 썼습니다. 그런 보드에 배터리 측정을 넣으려면 장치 하나를 빼야 하므로, ADC 핀은 다른 핀보다 먼저 정합니다.

## 감쇠: 잴 수 있는 최대 전압을 정합니다

ADC는 낮은 전압만 직접 잽니다. 그래서 칩 안의 감쇠기로 입력을 줄인 뒤 변환하고, 얼마나 줄일지를 채널마다 고릅니다. 데이터시트 Table 5-6은 보정한 뒤의 측정 범위와 오차를 이렇게 적습니다.

| ESP-IDF 설정 | 데이터시트 표기 | 측정 범위 | 오차 (total error) |
|---|---|---|---|
| `ADC_ATTEN_DB_0` | ATTEN0 | 0~750 mV | ±10 mV |
| `ADC_ATTEN_DB_2_5` | ATTEN1 | 0~1050 mV | ±10 mV |
| `ADC_ATTEN_DB_6` | ATTEN2 | 0~1300 mV | ±10 mV |
| `ADC_ATTEN_DB_12` | ATTEN3 | 0~2500 mV | ±35 mV |

감쇠를 가장 크게 해도 범위는 2500 mV까지입니다. 그 위에서도 raw 값은 계속 늘어나므로 숫자는 그럴듯하지만, 표의 오차 안에 든다는 보장이 없습니다.

> ⚠️ 감쇠는 핀을 보호하지 않습니다. 데이터시트 Table 5-4의 핀 입력 상한은 VDD + 0.3 V이고, VDD가 3.3 V이면 3.6 V입니다. 4.2 V 배터리를 GPIO에 직접 연결하면 칩이 망가질 수 있습니다.

4.2 V를 반으로 나눈 2.1 V는 `ADC_ATTEN_DB_12`에서만 범위 안에 듭니다. 우선 이 설정으로 진행하고, 분압비를 바꿔 다른 감쇠를 쓰는 방법은 뒤에서 비교합니다.

## 보정: raw 값을 mV로 바꿉니다

칩마다 ADC의 기준 전압이 다릅니다. ESP-IDF 문서는 C3의 설계값이 1100 mV이고 실제로는 1000~1200 mV라고 적습니다. 같은 전압을 넣어도 칩마다 raw 값이 달라진다는 뜻입니다. Espressif는 공장에서 칩마다 정해진 전압을 넣어 본 결과를 eFuse에 기록합니다. eFuse는 한 번만 쓸 수 있는 칩 안의 저장 공간이고, [Ch 11](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)에서 자세히 다룹니다.

`ADC_ATTEN_DB_12`에서는 1370 mV를 넣었을 때의 raw 값이 기록돼 있고, 그 기준은 2000입니다. ESP-IDF는 이 한 점으로 기울기를 정한 다음, 곡선으로 휜 만큼을 빼서 mV를 만듭니다. 기록이 1900, 2000, 2100인 세 칩을 가정하고 이 계산을 돌린 결과입니다.

| raw 값 | `raw * 3300 / 4095` | 기록 1900 | 기록 2000 | 기록 2100 |
|---:|---:|---:|---:|---:|
| 1000 | 805 mV | 725 mV | 689 mV | 656 mV |
| 2000 | 1611 mV | 1436 mV | 1367 mV | 1301 mV |
| 3000 | 2417 mV | 2137 mV | 2032 mV | 1939 mV |
| 3700 | 2981 mV | 2604 mV | 2483 mV | 2372 mV |
| 4095 | 3300 mV | 2853 mV | 2727 mV | 2607 mV |

가정한 세 칩 모두에서 비례식이 실제보다 높게 나옵니다. 배터리 측정에서는 위험한 방향입니다. 비례식 대신 칩 하나를 재서 만든 상수를 써도 부족합니다. 같은 raw 값 2000이 칩에 따라 1301 mV에서 1436 mV까지 달라지기 때문입니다.

### 보정이 실패하면 mV를 내지 않습니다

보정값이 없는 칩에서는 `adc_cali_create_scheme_curve_fitting()`이 `ESP_ERR_NOT_SUPPORTED`를 돌려주고 `Calibration required eFuse bits not burnt`를 로그로 남깁니다. ESP-IDF v5.4.2는 eFuse의 `BLK_VERSION_MAJOR`가 1일 때만 보정값이 있다고 봅니다.

이때 설계값 1100 mV로 대신 계산하면 기준 전압의 차이인 약 ±9%가 결과에 들어갑니다. 3.3 V 배터리라면 ±300 mV입니다. 배터리 판단을 하지 않고 "보정 없음"을 따로 알리는 편이 낫습니다. 꼭 써야 한다면 제품마다 정확한 전압을 넣어 직접 보정합니다.

Espressif QEMU의 가상 칩에도 이 보정값이 없습니다. 이 장의 코드를 QEMU에서 돌리면 `calibration efuse version does not match, set default version to 0` 경고 뒤에 멈춰 `app_main()`까지 가지 못합니다. 코드가 틀려서가 아니므로 ADC 코드는 보드에서 확인합니다.

## oneshot으로 읽는 코드

배터리 전압은 천천히 변하므로 필요할 때 한 번씩 읽는 oneshot으로 충분합니다. 아래 코드는 GPIO0을 `ADC_ATTEN_DB_12`로 열고 보정까지 준비한 뒤, 여러 번 읽은 mV의 평균을 돌려줍니다.

```c title="c3-adc.c"
#include <stddef.h>
#include <stdint.h>
#include "esp_adc/adc_oneshot.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"

typedef struct {
    adc_oneshot_unit_handle_t unit;
    adc_cali_handle_t calibration;
} c3_adc_t;

esp_err_t c3_adc_close(c3_adc_t *ctx) {
    if (!ctx) return ESP_ERR_INVALID_ARG;
    if (ctx->calibration) {
        esp_err_t error = adc_cali_delete_scheme_curve_fitting(ctx->calibration);
        if (error != ESP_OK) return error;
        ctx->calibration = NULL;
    }
    if (ctx->unit) {
        esp_err_t error = adc_oneshot_del_unit(ctx->unit);
        if (error != ESP_OK) return error;
        ctx->unit = NULL;
    }
    return ESP_OK;
}

esp_err_t c3_adc_open(c3_adc_t *ctx) {
    if (!ctx) return ESP_ERR_INVALID_ARG;
    if (ctx->unit || ctx->calibration) return ESP_ERR_INVALID_STATE;
    adc_oneshot_unit_init_cfg_t unit = {
        .unit_id = ADC_UNIT_1, .ulp_mode = ADC_ULP_MODE_DISABLE,
    };
    esp_err_t error = adc_oneshot_new_unit(&unit, &ctx->unit);
    if (error != ESP_OK) return error;
    adc_oneshot_chan_cfg_t channel = {
        .bitwidth = ADC_BITWIDTH_12, .atten = ADC_ATTEN_DB_12,
    };
    error = adc_oneshot_config_channel(ctx->unit, ADC_CHANNEL_0, &channel);
    if (error == ESP_OK) {
        adc_cali_curve_fitting_config_t calibration = {
            .unit_id = ADC_UNIT_1, .chan = ADC_CHANNEL_0,
            .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12,
        };
        error = adc_cali_create_scheme_curve_fitting(&calibration, &ctx->calibration);
    }
    if (error != ESP_OK) (void)c3_adc_close(ctx);
    return error;
}

esp_err_t c3_adc_read_mean_mv(c3_adc_t *ctx, size_t count, int *out) {
    if (!ctx || !out || count == 0 || count > 64) return ESP_ERR_INVALID_ARG;
    if (!ctx->unit || !ctx->calibration) return ESP_ERR_INVALID_STATE;
    int64_t sum = 0;
    for (size_t i = 0; i < count; ++i) {
        int raw, millivolts;
        esp_err_t error = adc_oneshot_read(ctx->unit, ADC_CHANNEL_0, &raw);
        if (error != ESP_OK) return error;
        if (raw < 0 || raw > 4095) return ESP_ERR_INVALID_RESPONSE;
        error = adc_cali_raw_to_voltage(ctx->calibration, raw, &millivolts);
        if (error != ESP_OK) return error;
        sum += millivolts;
    }
    *out = (int)(sum / (int64_t)count);
    return ESP_OK;
}
```

`c3_adc_t adc = {0};`처럼 0으로 채운 변수를 넘깁니다. 초기화하지 않은 지역 변수를 넘기면 이미 열린 것으로 보고 `ESP_ERR_INVALID_STATE`를 돌려줄 수 있습니다. `count`의 상한 64는 한 번의 호출이 길어지지 않도록 이 예제에서 정한 값이고, 하드웨어 제한이 아닙니다.

raw 값을 평균한 뒤 한 번만 바꾸지 않고, 매번 mV로 바꿔 평균합니다. 보정식이 직선이 아니어서 두 결과가 조금 다를 수 있습니다. 읽기가 한 번이라도 실패하면 `out`을 건드리지 않고 오류를 돌려줍니다.

## 분압 저항: 전류와 오차를 함께 봅니다

회로는 저항 두 개와 커패시터 하나입니다.

![배터리와 GND 사이에 R1 100 kΩ과 R2 100 kΩ을 직렬로 두고, 가운데 점을 GPIO0에 연결한 회로. 가운데 점과 GND 사이에 100 nF 커패시터가 있고, 배터리 3.0~4.2 V가 1.5~2.1 V로 줄어든다](/images/blog/riscv/esp32-c3-mastering/diagrams/ch06-voltage-divider.svg)

100 nF는 데이터시트가 ADC 특성을 잴 때 쓴 조건(Table 5-5)과 같습니다. 이 조건에서 보정 전 raw 값의 오차는 이웃한 값 사이의 간격(DNL)이 ±7칸, 직선에서 벗어난 정도(INL)가 ±12칸입니다. ADC는 읽는 순간 입력에서 전하를 조금 가져가는데, 100 kΩ 두 개로는 그 전하를 빨리 채우지 못합니다. 커패시터가 옆에서 대신 내줍니다. 입력 저항이 크면 ADC 안의 커패시터를 채우는 데 왜 오래 걸리는지는 [Modern Embedded Recipes 1-07](/blog/embedded/modern-recipes/part1-07-adc-principles)에서 계산합니다.

저항은 크게 할수록 전류가 줄지만 오차가 늘어납니다. 배터리가 3.3 V일 때 결과가 최대 얼마나 틀릴 수 있는지, 세 가지 원인을 더해 비교했습니다. 데이터시트의 최댓값으로 계산한 값이며 측정값이 아닙니다.

| R1 / R2, 감쇠 | 4.2 V에서 전류 | ADC 오차 | 저항 1% 오차 | 입력 전류 50 nA | 합계 |
|---|---:|---:|---:|---:|---:|
| 100 kΩ / 100 kΩ, `DB_12` | 21 µA | ±70 mV | ±33 mV | ±5 mV | ±108 mV |
| 300 kΩ / 100 kΩ, `DB_6` | 10.5 µA | ±40 mV | ±50 mV | ±15 mV | ±105 mV |
| 1 MΩ / 1 MΩ, `DB_12` | 2.1 µA | ±70 mV | ±33 mV | ±50 mV | ±153 mV |

- **ADC 오차**는 분압비만큼 커집니다. 반으로 나눴으면 ±35 mV가 배터리 쪽에서는 ±70 mV입니다. 1/4로 나누면 범위가 좁은 `ADC_ATTEN_DB_6`을 쓸 수 있어 ±10 mV가 ±40 mV가 됩니다.
- **저항 오차**는 두 저항이 서로 반대로 1%씩 틀린 경우입니다. 분압비가 클수록 영향이 큽니다.
- **입력 전류**는 핀으로 새는 전류입니다. 데이터시트에는 ADC로 쓸 때의 값이 없어, 디지털 입력의 25 °C 최댓값인 50 nA(Table 5-4)를 빌려 썼습니다. 이 전류가 R1을 지나며 전압을 떨어뜨립니다. 저항을 1 MΩ으로 키우면 이 항목만으로 50 mV입니다.

1% 저항에서는 앞의 두 회로가 비슷합니다. 0.1% 저항을 쓰면 100 kΩ 두 개는 ±78 mV, 300 kΩ과 100 kΩ은 ±60 mV로 차이가 벌어집니다. 저항을 바꾸지 않고 줄이려면 조립한 뒤 정확히 아는 전압을 한 번 넣어 실제 분압비를 저장합니다.

전류도 확인합니다. C3의 Deep-sleep 전류는 5 µA이므로 21 µA짜리 분압기가 칩의 네 배를 씁니다. 오래 자는 장치라면 분압기를 MOSFET으로 끊습니다. 끊는 곳은 배터리와 R1 사이입니다. R2와 GND 사이를 끊으면 전류는 멈추지만 배터리 전압이 R1을 거쳐 핀에 그대로 걸립니다. 그리고 켠 뒤 바로 읽지 않습니다. 100 kΩ 두 개와 100 nF라면 시정수가 5 ms이고, 2.1 V의 1 mV 안까지 가는 데 약 38 ms가 걸립니다.

## 몇 V에서 끌 것인가

100 kΩ 두 개와 1% 저항이면 결과가 최대 ±108 mV 틀릴 수 있습니다. 실제 전압이 3.3 V 아래로 내려가기 전에 꺼지게 하려면 기준을 3.3 V가 아니라 3.41 V로 둡니다.

```c title="c3-battery.c"
#include <stdbool.h>

typedef enum { C3_BATTERY_OK, C3_BATTERY_LOW, C3_BATTERY_FAULT } c3_battery_t;

/* adc_mv: calibrated voltage at the pin, divider R1 = R2 */
c3_battery_t c3_battery_check(int adc_mv, int *battery_mv) {
    *battery_mv = adc_mv * 2;
    if (adc_mv > 2200 || *battery_mv < 2500)   /* no battery gives these values */
        return C3_BATTERY_FAULT;
    return *battery_mv < 3410 ? C3_BATTERY_LOW : C3_BATTERY_OK;
}
```

ADC 입력을 넣어 컴퓨터에서 돌린 결과입니다.

```text
adc 2100 mV -> battery 4200 mV, OK
adc 1705 mV -> battery 3410 mV, OK
adc 1650 mV -> battery 3300 mV, LOW
adc    3 mV -> battery    6 mV, FAULT
adc 2205 mV -> battery 4410 mV, FAULT
```

R1이 끊어지면 ADC는 오류 없이 0 mV 근처를 돌려줍니다. 배터리로 켜져 있는 장치의 배터리가 0 V일 수는 없으므로 방전이 아니라 고장으로 구분합니다.

R2가 끊어지면 배터리 전압이 나뉘지 않고 핀에 걸립니다. 이때 상한을 ADC 범위인 2500 mV로 두면 놓치는 칩이 있습니다. raw 값은 4095에서 더 올라가지 않고, 그 4095가 몇 mV인지는 칩마다 다르기 때문입니다. 공장 기록이 2200인 칩에서는 2499 mV이고, eFuse에 적을 수 있는 가장 큰 기록 2511에서는 2205 mV입니다. 정상인 4.2 V 배터리는 앞의 오차를 모두 더해도 약 2160 mV를 넘지 않습니다. 그래서 둘 사이인 2200 mV를 상한으로 둡니다.

> ⚠️ R2가 끊어진 상태는 측정값만 틀린 것이 아닙니다. 핀에 상한 3.6 V보다 높은 배터리 전압이 걸릴 수 있습니다. 이 고장이 나오면 배터리를 분리하고 R2부터 확인합니다.

USB 전원으로도 켜지는 장치라면 배터리를 뺀 상태가 정상일 수 있으니 이 조건을 다시 정합니다.

### 읽고, 판단하고, 끄기

앞의 두 함수를 잇습니다.

```c title="c3-battery-poll.c"
#include "esp_err.h"
#include "esp_sleep.h"

c3_battery_t battery_poll(c3_adc_t *adc, int *battery_mv) {
    int adc_mv;
    if (c3_adc_read_mean_mv(adc, 16, &adc_mv) != ESP_OK)
        return C3_BATTERY_FAULT;        /* no reading, no decision */
    c3_battery_t state = c3_battery_check(adc_mv, battery_mv);
    if (state == C3_BATTERY_LOW) {
        esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
        esp_deep_sleep_start();         /* until reset or power-on */
    }
    return state;
}
```

여기서 끈다는 것은 깨울 방법을 모두 지우고 Deep-sleep에 들어간다는 뜻입니다. 리셋하거나 전원을 다시 넣으면 켜지고, 배터리가 그대로라면 다시 재고 꺼집니다. `C3_BATTERY_FAULT`일 때는 끄지 않고 부른 쪽에 알립니다.

이렇게 꺼져도 배터리는 계속 줄어듭니다. 칩의 5 µA와 분압기의 16.5 µA(3.3 V ÷ 200 kΩ)를 더하면 하루에 약 0.5 mAh이고, regulator가 쓰는 전류가 더해집니다. 오래 내버려 둘 수 있는 장치라면 배터리 쪽을 회로로 끊거나, 과방전을 막는 보호 회로가 있는 배터리를 씁니다.

regulator도 3.3 V 근처의 입력을 견뎌야 합니다. 입력이 3.41 V이면 3.3 V 출력까지 여유가 0.11 V뿐이라, 입력과 출력의 차이가 그보다 더 필요한 regulator는 출력이 내려갑니다. C3의 권장 전압은 3.0 V부터이므로(Table 5-2), 배터리가 실제로 3.3 V일 때도 출력이 3.0 V 위에 있어야 합니다. Wi-Fi 송신 전류 335 mA에서 이 차이(dropout)가 0.3 V보다 작은 regulator를 고릅니다.

이 기준을 쓰면 실제로는 약 3.52 V에서 꺼지는 장치도 나옵니다. 오차가 반대쪽으로 나온 경우입니다. 이 손해가 크면 앞의 표에서 가장 큰 항목부터 줄입니다. 전압을 읽는 시점도 정합니다. Wi-Fi가 송신하는 순간에는 전류가 늘어 배터리 전압이 잠깐 내려가고, 데이터시트의 ADC 특성도 Wi-Fi를 끈 조건입니다. Wi-Fi를 켜기 전에 읽거나, 낮은 값이 여러 번 이어질 때만 끕니다.

## 값이 흔들릴 때

평균은 위아래로 흔들리는 값을 줄입니다. 한쪽으로 치우친 오차는 줄이지 못합니다. 64번 평균해도 보정 뒤에 남은 ±35 mV와 저항 오차는 그대로입니다. 먼저 어느 쪽인지 구분합니다. 전압계로 잰 값과 비교해 늘 같은 방향으로 다르면 치우친 오차입니다.

| 방법 | 잘 맞는 경우 | 대가 |
|---|---|---|
| N번 평균 | 위아래로 고르게 흔들림 | N번 읽는 시간 |
| 중앙값(median) | 가끔 크게 튀는 값이 섞임 | 값을 모아 정렬 |
| EMA(지수 이동 평균: 새 값과 이전 결과를 일정 비율로 섞음) | 계속 읽으며 메모리를 아낌 | 변화를 늦게 따라감, 첫 값에 영향받음 |
| RC 필터 | ADC에 들어오기 전의 빠른 노이즈 | 입력이 안정될 때까지 기다림 |

RC 필터는 `1 / (2πRC)`보다 빠른 신호를 줄입니다. 이 회로는 두 저항을 병렬로 본 50 kΩ과 100 nF가 이미 약 32 Hz 필터를 이룹니다. 배터리에는 충분하지만, 소리처럼 빠른 신호를 재는 핀에는 쓸 수 없습니다.

## 빠른 신호라면 continuous

진동이나 소리처럼 일정한 간격으로 읽어야 하는 신호는 continuous를 씁니다. ADC가 정해진 속도로 변환하고 DMA가 결과를 메모리에 쌓습니다. ESP-IDF v5.4.2가 받는 속도는 611~83333 Hz이고, 여러 채널을 넣으면 이 속도를 나눠 씁니다. 20 kHz로 네 채널을 읽으면 채널마다 5 kHz입니다.

결과는 하나에 4 byte입니다. C3에서는 `adc_digi_output_data_t`의 `type2`로 읽습니다.

| bit | 필드 | 뜻 |
|---|---|---|
| 0~11 | `data` | raw 값 |
| 13~15 | `channel` | 채널 번호 |
| 16 | `unit` | 0은 ADC1, 1은 ADC2 |
| 12, 17~31 | `reserved12`, `reserved17_31` | 예약 |

아래 함수는 ADC1 CH0의 결과만 들어 있는지 확인한 뒤 raw 값을 꺼냅니다. 다른 채널이 하나라도 섞였으면 `false`를 돌려주고 출력을 건드리지 않습니다. 여러 채널을 읽을 때는 이 검사 대신 `channel`별로 나눠 담습니다.

<details>
<summary>c3-adc-decode.c: DMA 결과에서 ADC1 CH0 값 꺼내기</summary>

```c title="c3-adc-decode.c"
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "hal/adc_types.h"

bool c3_adc_decode(const uint8_t *bytes, size_t size, uint16_t *out,
                   size_t capacity, size_t *count) {
    _Static_assert(sizeof(adc_digi_output_data_t) == 4, "C3 TYPE2 record size");
    if (!bytes || !out || !count || size == 0 || size % 4 || size / 4 > capacity)
        return false;
    for (size_t i = 0; i < size; i += 4) {
        adc_digi_output_data_t value;
        memcpy(&value, bytes + i, sizeof(value));
        if (value.type2.unit != 0 || value.type2.channel != 0) return false;
    }
    for (size_t i = 0; i < size; i += 4) {
        adc_digi_output_data_t value;
        memcpy(&value, bytes + i, sizeof(value));
        out[i / 4] = value.type2.data;
    }
    *count = size / 4;
    return true;
}
```

</details>

꺼낸 값은 oneshot과 마찬가지로 raw 값이므로 `adc_cali_raw_to_voltage()`로 mV로 바꿉니다. 처리하는 쪽이 늦으면 드라이버의 버퍼가 가득 차 중간 값이 빠집니다. 헤더와 문서는 이때 `adc_continuous_read()`가 `ESP_ERR_INVALID_STATE`를 돌려준다고 적지만, v5.4.2의 `adc_continuous.c`에는 그 검사가 없어 `ESP_OK`가 돌아옵니다. 반환값만 믿지 않습니다. `adc_continuous_register_event_callbacks()`로 `on_pool_ovf`를 등록해 횟수를 셉니다. 한 번이라도 불렸으면 앞뒤를 이어진 신호로 보지 않습니다.

## 터치 센서는 없습니다

ESP32에는 터치 센서가 있지만 C3에는 없습니다. 데이터시트의 주변장치 목록에도, ESP-IDF의 C3 `soc_caps.h`에도 나오지 않습니다. 터치 버튼이 필요하면 손가락을 감지해 GPIO나 I2C로 알려 주는 외부 터치 IC를 붙입니다. 터치로 Deep-sleep에서 깨우려면 그 IC의 출력을 GPIO0~5 중 하나에 연결합니다. C3를 Deep-sleep에서 깨울 수 있는 GPIO가 이 여섯 개뿐이기 때문입니다. ADC 핀과 겹치므로 함께 배정합니다.

## 증상별로 먼저 볼 곳

| 증상 | 먼저 볼 곳 |
|---|---|
| 모든 값이 전압계보다 10~25% 높음 | `raw * 3300 / 4095`로 계산하고 있는지 |
| `adc unit not supported` | ADC2(GPIO5)를 열었는지 |
| `adc1 is already in use` | 같은 ADC를 두 번 열었는지. 이때 반환값은 `ESP_ERR_NOT_FOUND` |
| `Calibration required eFuse bits not burnt` | 칩의 eFuse 보정값. QEMU에서는 정상 |
| 늘 같은 방향으로 수십 mV 다름 | 실제 분압비와 저항값 |
| 배터리가 0 V 근처로 나옴 | R1의 납땜과 ADC 핀 번호 |
| 배터리가 4.4 V보다 높게 나옴 | 배터리를 분리하고 R2의 납땜 |
| 분압기를 켠 직후에만 낮음 | 켠 뒤 기다린 시간 |
| Wi-Fi를 쓸 때만 낮음 | 읽는 시점과 배터리 전압 강하 |

## 정리

- 배터리 입력은 ADC1의 GPIO0~4에서 고르고, 부팅에 관여하는 GPIO2는 피합니다.
- raw 값을 3.3 V로 비례 환산하지 않습니다. 보정 함수를 쓰고, 보정이 실패하면 mV를 내지 않습니다.
- ADC 오차는 분압비만큼 커집니다. 저항을 키우면 전류는 줄지만 입력 전류로 생기는 오차가 늘어납니다.
- 끄는 기준은 목표 전압에 최대 오차를 더해 정합니다. 100 kΩ 두 개와 1% 저항이면 3.3 V + 0.11 V = 3.41 V입니다.
- 평균은 흔들림만 줄이고 치우친 오차는 줄이지 못합니다.

## 다음 장 예고

다음 편은 **[Ch 7: ESP32-C3 WiFi 4 스택 — Station·SoftAP·Mesh 구성](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack)**입니다. C3를 공유기에 연결하고, 공유기가 꺼졌다 켜져도 스스로 돌아오게 만드는 방법을 봅니다.

## 관련 항목

- [Ch 4: ESP32-C3 디지털 출력 — GPIO Matrix·LEDC와 PWM 한계](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm): 핀마다 붙은 제약과 strapping 핀
- [Ch 12: ESP32-C3 전력 관리 — Modem·Light·Deep Sleep와 Wake 소스](/blog/embedded/riscv/esp32-c3-mastering/chapter12-power-management): 분압기 전류를 포함한 배터리 수명과 GPIO wake
- [Modern Embedded Recipes 1-07: ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles): 입력 저항과 sampling 시간의 관계
- [ESP-IDF v5.4.2 ADC oneshot 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/adc_oneshot.html): 설정 순서와 하드웨어 제약
- [ESP-IDF v5.4.2 ADC calibration 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/adc_calibration.html): 보정 방식과 노이즈를 줄이는 방법
