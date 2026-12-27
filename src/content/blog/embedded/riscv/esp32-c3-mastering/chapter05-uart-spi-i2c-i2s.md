---
title: "ESP32-C3 시리얼 통신 4종 — UART·SPI·I2C·I2S 분석"
slug: "embedded/riscv/esp32-c3-mastering/chapter05-uart-spi-i2c-i2s"
date: 2026-05-20T09:05:00
description: "GPS·IMU·OLED·스피커를 ESP32-C3 하나에 붙이며 UART·SPI2·I2C·I2S의 핀과 속도를 정합니다. 화면 전송 23 ms가 소리를 끊는 조건과, ESP-IDF v5.4.2 전송 함수가 돌아온 뒤 buffer를 다시 써도 되는지도 확인합니다."
series: "ESP32-C3 Mastering"
seriesOrder: 5
tags: [uart, spi, i2c, i2s, dma, esp32-c3]
draft: false
topics: ["embedded", "embedded/riscv"]
---

## 한 줄 요약

> **C3의 범용 시리얼은 UART 2개, SPI2 1개, I2C 1개, I2S 1개입니다.** 개수와 핀이 맞아도 한 번의 전송이 다른 장치를 얼마나 기다리게 하는지, 전송 함수가 돌아온 뒤 buffer를 다시 써도 되는지는 따로 확인해야 합니다.

## 어떤 문제를 푸는가

ESP32-C3 하나로 작은 기기를 만든다고 하겠습니다. 붙일 장치는 다섯 개입니다. 장치마다 인터페이스를 하나씩 고르면 개수는 맞습니다.

| 장치 | 인터페이스 | 핀 | 가정한 조건 |
|---|---|---|---|
| GPS 모듈 | UART1 | RX 20 | 9600 bps, 받기만 함 |
| IMU(가속도·자이로 센서) | SPI2 | CLK 6, MOSI 7, MISO 3, CS 10 | 10 MHz, mode 0 |
| 128×64 OLED | I2C | SDA 0, SCL 1 | 400 kHz, 주소 0x3C |
| 온도 센서 | I2C | 위와 같은 두 선 | 400 kHz, 주소 0x48 |
| 스피커용 DAC | I2S0 | BCK 4, WS 5, DATA 21 | 44.1 kHz, 16-bit stereo |

그런데 task 하나에서 화면을 그리고 이어서 소리를 보내면 소리가 끊길 수 있습니다. 화면을 그리는 동안 온도 센서를 읽는 다른 task는 timeout을 받기도 합니다. 배선도 주소도 맞는데 생기는 문제라 배선부터 의심하면 시간을 버립니다. 이 장은 네 인터페이스를 하나씩 설정하면서 이 두 문제가 생기는 조건을 계산합니다.

핀은 열 개를 씁니다. Ch 4의 분류에서 제약이 없는 핀은 GPIO0, 1, 3, 10 네 개뿐이므로 나머지 여섯 개는 다음 전제로 얻습니다.

- **GPIO4~7(JTAG).** 디버깅은 GPIO18·19의 USB Serial/JTAG로 합니다.
- **GPIO20·21(UART0).** 콘솔을 USB로 옮깁니다. `idf.py menuconfig`의 `Channel for console output`에서 `USB Serial/JTAG Controller`를 고릅니다. ROM 메시지는 기본 설정에서 여전히 UART0로도 나오므로, 부팅 직후 GPIO21이 잠깐 움직입니다. 이때 DAC에는 아직 BCK가 없습니다.
- **GPIO0·1.** 32 kHz 크리스털을 달지 않습니다.

부팅 모드에 관여하는 GPIO2, 8, 9는 비워 둡니다. 이 전제에서 남는 핀은 없습니다. 장치를 하나 더 달려면 같은 I2C 두 선에 올리거나 strapping 핀의 reset 레벨을 따져야 합니다.

사양은 [ESP32-C3 Datasheet v2.5](https://www.espressif.com/sites/default/files/documentation/esp32-c3_datasheet_en.pdf) 4.2.1절, driver 동작은 [ESP-IDF v5.4.2](https://github.com/espressif/esp-idf/tree/v5.4.2)가 기준입니다. 코드는 모두 v5.4.2 header로 문법과 타입을 검사했고, 그중 `c3-i2c-read.c`, `c3-oled-write.c`, `c3-stereo.c`는 esp32c3 target 빌드까지 통과했습니다. 보드에서 실행하거나 측정하지는 않았습니다. 시간은 Espressif 문서의 측정값이거나 계산값이며, 어느 쪽인지 본문에 적었습니다.

## 한눈 비교

데이터시트 4.2.1.1~4.2.1.4절과 v5.4.2 `soc_caps.h`에서 옮긴 표입니다. DMA(Direct Memory Access)는 CPU 대신 메모리와 주변장치 사이에서 데이터를 옮기는 하드웨어이고, C3에서는 GDMA(General DMA)라는 공용 controller가 맡습니다.

| 항목 | UART | SPI2 (GP-SPI) | I2C | I2S |
|------|------|-----|-----|-----|
| controller 수 | 2 (UART0, UART1) | 1 | 1 | 1 |
| 속도 상한 | 5 Mbps | master 80 MHz, slave 60 MHz | 800 Kbit/s (SCL·SDA pull-up 강도에 따라) | BCK 10 kHz~40 MHz |
| 동기 방식 | 비동기 | master clock | master clock | BCK·WS |
| 다중 장치 | RS485 등 별도 계층 | CS 핀 6개 | 7-bit·10-bit 주소 | TDM(시분할) slot |
| DMA | UHCI0를 거쳐 GDMA | GDMA | 없음 | GDMA |
| 흔한 용도 | 콘솔, GPS, 모뎀 | 디스플레이, 외부 ADC | 센서, EEPROM | 오디오 codec, PDM 출력 |

UHCI0는 UART의 바이트를 DMA로 넘겨 주는 회로입니다. 아래의 `uart_driver_install()` 경로는 DMA가 아니라 interrupt로 FIFO를 비웁니다.

SPI는 칩 안에 SPI0, SPI1, SPI2 세 개가 있지만(데이터시트 Features의 "Three SPI") SPI0·SPI1은 flash용이고, 응용이 쓰는 범용 host는 SPI2 하나입니다. `soc_caps.h`의 `SOC_SPI_PERIPH_NUM 2`는 driver가 다루는 SPI1·SPI2를 센 값입니다.

I2C controller가 하나라서 주소가 같은 센서 두 개를 달려면 센서의 주소 선택 핀을 쓰거나 I2C multiplexer를 둡니다.

## UART — 가장 단순한 시리얼

UART는 콘솔, GPS, 모뎀, RS-232/485처럼 clock 선 없이 양쪽이 약속한 baud로 주고받는 통신입니다. C3의 두 UART는 최대 5 Mbps이고, 하드웨어 흐름 제어(CTS/RTS)와 소프트웨어 흐름 제어(XON/XOFF)를 지원합니다. UART0는 기본 콘솔이므로 응용 통신에는 보통 UART1을 GPIO Matrix로 원하는 핀에 연결합니다.

### 기본 사용

UART1을 9600 bps로 설정하고 GPS가 보낸 바이트를 콘솔에 그대로 찍는 task입니다. 보낼 것이 없으므로 TX 핀은 연결하지 않습니다.

```c title="c3-uart.c"
#include <stdint.h>
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/uart.h"

#define UART_NUM    UART_NUM_1
#define RX_GPIO     20
#define BUF_SIZE    1024

esp_err_t setup_uart(void) {
    uart_config_t cfg = {
        .baud_rate = 9600,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    esp_err_t error = uart_param_config(UART_NUM, &cfg);
    if (error != ESP_OK) return error;
    error = uart_set_pin(UART_NUM, UART_PIN_NO_CHANGE, RX_GPIO,
                         UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
    if (error != ESP_OK) return error;
    return uart_driver_install(UART_NUM, BUF_SIZE * 2, 0, 0, NULL, 0);
}

void gps_print_task(void *arg) {
    (void)arg;
    uint8_t buf[128];
    while (1) {
        int len = uart_read_bytes(UART_NUM, buf, sizeof(buf), pdMS_TO_TICKS(100));
        if (len < 0) break;
        fwrite(buf, 1, (size_t)len, stdout);
    }
    vTaskDelete(NULL);
}
```

9600 bps에서 한 바이트는 start와 stop bit를 더해 10 bit이므로 초당 960 byte가 들어옵니다. RX buffer 2048 byte는 약 2.1초 분량입니다. 읽는 task가 이보다 오래 멈추면 GPS 데이터를 잃습니다.

보낼 데이터가 있는 UART라면 `uart_driver_install()`의 세 번째 인자인 TX buffer 크기도 정해야 합니다. 이 값이 `uart_write_bytes()`의 동작을 바꿉니다. v5.4.2 `uart.h`의 주석은 두 경우를 이렇게 적습니다.

| `tx_buffer_size` | `uart_write_bytes()`가 돌아오는 시점 |
|------|------|
| 0 | 모든 데이터를 보냈거나 적어도 TX FIFO에 넣은 뒤 |
| > 0 | 모든 데이터를 TX ring buffer에 복사한 뒤. 이후 ISR이 FIFO로 옮김 |

두 경우 모두 함수가 돌아오면 원본 buffer를 다시 써도 됩니다. 다만 반환은 마지막 bit가 선로를 떠났다는 뜻이 아닙니다. RS485 방향 전환처럼 송신 완료 시점이 필요하면 `uart_wait_tx_done(uart_num, ticks_to_wait)`을 씁니다. 이 함수의 timeout 단위는 FreeRTOS tick이고, 아래 I2C·I2S API의 millisecond와 다릅니다.

예를 들어 GPS에 설정 명령을 보내려면 `setup_uart()`의 TX 핀에 `UART_PIN_NO_CHANGE` 대신 핀 번호를 주고 다음처럼 보냅니다. 이 보드에는 남는 핀이 없으므로 TX가 필요한 모듈인지 핀을 정할 때 확인합니다.

```c title="c3-uart-send.c"
#include <stddef.h>
#include "freertos/FreeRTOS.h"
#include "driver/uart.h"

esp_err_t gps_send(const char *cmd, size_t len) {
    if (uart_write_bytes(UART_NUM_1, cmd, len) != (int)len) return ESP_FAIL;
    return uart_wait_tx_done(UART_NUM_1, pdMS_TO_TICKS(200));   // last bit has left
}
```

### Pattern 감지로 줄 단위 파싱

GPS가 보내는 NMEA 문장처럼 `\n`으로 끝나는 줄을 받을 때는 driver의 pattern 감지를 씁니다. `uart_enable_pattern_det_baud_intr(uart_num, pattern_chr, chr_num, chr_tout, post_idle, pre_idle)`로 같은 문자가 `chr_num`번 이어지는 것을 감지하게 하고, `uart_pattern_queue_reset()`으로 위치 큐를 만듭니다. `uart_driver_install()`의 네 번째 인자로 이벤트 큐도 만들어 두어야 합니다. 이벤트 큐에 `UART_PATTERN_DET`이 오면 `uart_pattern_pop_pos()`로 pattern 위치를 꺼내 그 길이만큼 읽습니다. ESP-IDF의 `examples/peripherals/uart/uart_events`와 `nmea0183_parser` 예제가 이 흐름을 그대로 보여 줍니다.

이벤트 큐에는 `UART_FIFO_OVF`와 `UART_BUFFER_FULL`도 옵니다. 읽는 task가 늦어 데이터가 넘쳤다는 뜻이므로, 위치 큐만 보고 있으면 데이터가 사라진 줄 모르고 지나갑니다.

## SPI — 가장 빠른 시리얼

SPI는 master가 clock을 주는 동기 통신입니다. CLK가 clock, MOSI(Master Out Slave In)가 보내는 데이터, MISO(Master In Slave Out)가 받는 데이터이고, CS(Chip Select)가 지금 대화할 장치를 고릅니다. SPI2는 master로 full-duplex·half-duplex 모두 최대 80 MHz, slave로 최대 60 MHz이고, CS 핀을 6개까지 둘 수 있습니다.

### Master 기본 설정

SPI2 bus를 DMA와 함께 초기화하고 10 MHz, mode 0 device 하나를 붙입니다. mode는 쉬는 동안의 clock 레벨(CPOL)과 데이터를 읽는 시점(CPHA)의 조합입니다. mode 0은 쉴 때 low이고 clock이 올라갈 때 읽습니다. 값은 장치의 데이터시트에서 찾습니다. C3 SPI2의 IO MUX 핀은 CLK 6, MOSI 7, MISO 2, CS 10입니다. GPIO2는 strapping 핀이라 MISO만 GPIO3으로 옮겼습니다.

```c title="c3-spi.c"
#include "driver/spi_master.h"

#define PIN_NUM_MISO 3
#define PIN_NUM_MOSI 7
#define PIN_NUM_CLK  6
#define PIN_NUM_CS   10

spi_device_handle_t spi;

esp_err_t setup_spi(void) {
    spi_bus_config_t bus_cfg = {
        .miso_io_num = PIN_NUM_MISO,
        .mosi_io_num = PIN_NUM_MOSI,
        .sclk_io_num = PIN_NUM_CLK,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 4096,
    };
    esp_err_t error = spi_bus_initialize(SPI2_HOST, &bus_cfg, SPI_DMA_CH_AUTO);
    if (error != ESP_OK) return error;

    spi_device_interface_config_t dev_cfg = {
        .clock_speed_hz = 10 * 1000 * 1000,    // 10 MHz
        .mode = 0,                              // CPOL=0, CPHA=0
        .spics_io_num = PIN_NUM_CS,
        .queue_size = 7,
    };
    error = spi_bus_add_device(SPI2_HOST, &dev_cfg, &spi);
    if (error != ESP_OK) {
        spi_bus_free(SPI2_HOST);
        return error;
    }
    return ESP_OK;
}
```

`max_transfer_sz = 4096`은 DMA를 쓸 때의 한도입니다. DMA 없이 쓰면 C3의 `SOC_SPI_MAXIMUM_BUFFER_SIZE`가 64이므로 한 transaction이 64 byte로 제한됩니다. SPI master 문서도 "If DMA is not enabled ... the transaction length is limited to 64 bytes for both write and read"라고 적습니다. 같은 bus에 장치를 더 붙일 때는 `spi_bus_add_device()`를 장치마다 부르고 CS 핀을 따로 줍니다.

MISO를 옮기면 신호가 GPIO Matrix를 거치지만 C3에서는 속도 손해가 없습니다. v5.4.2 SPI master 문서는 ESP32 외 칩에 대해 "When an SPI Host is set to 80 MHz or lower frequencies, routing SPI pins via the GPIO matrix will behave the same compared to routing them via IOMUX"라고 적습니다. 실제로 나오는 clock은 driver가 하드웨어 분주비에 맞춰 다시 계산하므로 `spi_device_get_actual_freq()`로 확인할 수 있습니다.

### Interrupt transaction과 polling transaction

IMU처럼 몇 byte씩 자주 읽는 장치에서는 clock보다 transaction을 시작하고 끝내는 비용이 큽니다. 10 MHz에서 1 byte는 0.8 µs면 지나갑니다. DMA는 데이터가 오가는 길이고, interrupt와 polling은 CPU가 완료를 기다리는 방식입니다. 둘은 독립이라 네 조합이 모두 가능합니다. v5.4.2 SPI master 문서는 C3에서 1 byte transaction 하나에 걸리는 시간을 다음 표로 싣고 있습니다(`CONFIG_SPI_MASTER_ISR_IN_IRAM` 활성 상태에서 Espressif가 측정).

| 방식 | C3 typical (1 byte) |
|------|------|
| Interrupt transaction, DMA | 28 µs |
| Interrupt transaction, CPU | 27 µs |
| Polling transaction, DMA | 10 µs |
| Polling transaction, CPU | 9 µs |

문서에 따르면 interrupt transaction은 ISR이 두 번 돌기를 기다려야 하고("need to wait for the ISR to run twice") 큐 처리와 context switch 비용도 치르므로, polling이 약 3배 빠릅니다. 대신 polling 중에는 CPU가 다른 일을 못 합니다. 같은 문서는 DMA를 켜면 linked list 설정에 transaction당 약 2 µs가 든다고도 적습니다. 짧은 register 읽기에는 polling이, 수 KB의 화면 데이터에는 기다리는 동안 다른 task가 도는 interrupt transaction과 DMA가 맞습니다.

`spi_device_queue_trans()`로 맡긴 interrupt transaction은 함수가 돌아와도 아직 끝난 것이 아닙니다. transaction 구조체와 buffer는 `spi_device_get_trans_result()`로 결과를 돌려받을 때까지 driver 소유입니다. 이 함수의 timeout은 tick 단위이고, timeout으로 돌아왔다고 transaction이 취소되지는 않으므로 그 사이에 그 메모리를 고치거나, 지역 변수로 둔 채 함수를 빠져나가면 안 됩니다. 같은 device에 polling을 섞으려면 문서의 "mixed transactions" 절에 따라 interrupt transaction을 모두 회수한 뒤 `spi_device_polling_start()`를 불러야 합니다.

### SD card와 VFS

SD card를 SPI로 쓸 때는 `esp_vfs_fat_sdspi_mount()`가 card 초기화와 FAT mount를 함께 합니다. 이 함수가 실패하면 card handle이 없으므로 `sdmmc_card_print_info()`나 `fopen()`으로 넘어가면 안 됩니다. 끝낼 때는 file을 닫고 unmount한 뒤 bus를 해제하는 순서입니다. 전체 흐름은 v5.4.2의 `examples/storage/sd_card/sdspi` 예제에 있습니다.

## I2C — 센서의 표준

I2C는 SDA·SCL 두 선에 여러 장치를 주소로 구분해 붙이는 bus입니다. C3는 standard mode(100 Kbit/s)와 fast mode(400 Kbit/s)를 지원하고, 데이터시트는 "Up to 800 Kbit/s (constrained by SCL and SDA pull-up strength)"라고도 적습니다.

### Pull-up 저항부터 정한다

I2C 장치는 선을 low로 끌기만 하고, high로 올리는 일은 pull-up 저항이 합니다. 그래서 저항이 크거나 선의 정전용량이 크면 high로 오르는 시간이 길어집니다. 400 kHz의 상한은 300 ns이고, 상승 시간은 0.8473 × 저항 × 정전용량입니다. 이 보드의 정전용량을 100 pF로 가정하면 다음과 같습니다.

| Pull-up | 상승 시간(계산) | 400 kHz |
|---|---:|---|
| C3 내부, typ 45 kΩ | 3813 ns | 불가. 100 kHz의 상한 1000 ns도 넘음 |
| 4.7 kΩ | 398 ns | 상한 초과 |
| 2.2 kΩ | 186 ns | 가능 |

이 보드에는 SDA와 SCL에 각각 2.2 kΩ을 3.3 V로 답니다. OLED와 센서 모듈에 pull-up이 이미 달려 있으면 병렬로 합쳐져 저항이 작아지므로 모듈 회로도도 확인합니다. 하한은 약 967 Ω입니다. 식의 근거와 정전용량별 값은 [Modern Embedded Recipes 1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware)에 있습니다.

v5.4.2에는 새 driver(`driver/i2c_master.h`)와 deprecated legacy driver(`driver/i2c.h`)가 있습니다. I2C 문서는 "The legacy driver can't coexist with the new driver"라고 적고, legacy driver의 `i2c.c`는 둘이 함께 링크되면 부팅 중 `CONFLICT! driver_ng is not allowed to be used with this old driver`를 찍습니다. 이 장은 새 driver만 씁니다.

### Master bus와 device

`i2c_new_master_bus()`로 bus를 만들고, `i2c_master_bus_add_device()`로 장치마다 주소와 SCL 속도를 가진 handle을 얻습니다.

```c title="c3-i2c-setup.c"
#include "driver/i2c_master.h"

i2c_master_dev_handle_t oled, thermo;

esp_err_t setup_i2c(void) {
    i2c_master_bus_config_t bus_cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = 0,
        .scl_io_num = 1,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = false,   // 2.2 kohm resistors on the board
    };
    i2c_master_bus_handle_t bus;
    esp_err_t error = i2c_new_master_bus(&bus_cfg, &bus);
    if (error != ESP_OK) return error;

    i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = 0x3C,                  // OLED
        .scl_speed_hz = 400000,
    };
    error = i2c_master_bus_add_device(bus, &dev_cfg, &oled);
    if (error != ESP_OK) goto del_bus;
    dev_cfg.device_address = 0x48;               // temperature sensor
    error = i2c_master_bus_add_device(bus, &dev_cfg, &thermo);
    if (error == ESP_OK) return ESP_OK;
    i2c_master_bus_rm_device(oled);              // remove the device before its bus
del_bus:
    i2c_del_master_bus(bus);
    return error;
}
```

`device_address`에는 R/W bit를 뺀 7-bit 주소를 넣습니다. 문서에 0x78로 적힌 OLED라면 한 칸 오른쪽으로 옮긴 0x3C입니다. `glitch_ignore_cnt`는 이보다 짧은 잡음을 무시하는 필터이고, header가 적은 보통 값이 7입니다. 전송 함수의 timeout은 `xfer_timeout_ms`라는 이름 그대로 millisecond이고, -1이면 무한 대기입니다.

다음 helper는 register 주소 하나를 쓰고 이어서 읽습니다.

```c title="c3-i2c-read.c"
#include <stddef.h>
#include <stdint.h>
#include "driver/i2c_master.h"

esp_err_t c3_read_register(i2c_master_dev_handle_t device, uint8_t reg,
                           uint8_t *out, size_t size) {
    if (!device || !out || !size || size > 256) return ESP_ERR_INVALID_ARG;
    return i2c_master_transmit_receive(device, &reg, 1, out, size, 100);
}
```

이 helper는 함수가 돌아올 때 전송도 끝나 있다는 전제로 씁니다. 그 전제는 bus를 만들 때의 `trans_queue_depth`가 정합니다. `c3-i2c-setup.c`처럼 0이면 동기입니다. 0이 아니면 그 bus의 모든 전송이 비동기가 되어 함수가 먼저 돌아옵니다([`i2c_master.c`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/esp_driver_i2c/i2c_master.c#L1042-L1045)). callback을 등록하지 않아도 마찬가지입니다. 이때 stack의 `reg` 변수를 넘기는 위 코드는 이미 사라진 메모리를 전송할 수 있습니다.

`i2c_master.h`의 주석은 callback을 등록하면 비동기가 된다고 적지만, v5.4.2에서 callback은 끝난 시점을 알려 줄 뿐입니다. 동기 bus에서 `i2c_master_register_event_callbacks()`를 부르면 `ESP_ERR_INVALID_STATE`가 돌아옵니다.

장치가 응답하는지만 볼 때는 데이터를 쓰지 않는 `i2c_master_probe(bus, address, timeout_ms)`를 씁니다. 임의의 byte를 주소마다 써 보는 스캔은 쓰기에 반응하는 장치의 상태를 바꿀 수 있습니다.

### OLED payload와 전송 시간

SSD1306 계열 OLED처럼 control byte 0x40 뒤에 화면 데이터를 붙이는 장치에 최대 1024 byte를 보내는 helper입니다. 패널 초기화 명령은 들어 있지 않습니다.

```c title="c3-oled-write.c"
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "driver/i2c_master.h"

esp_err_t c3_oled_write(i2c_master_dev_handle_t device,
                        const uint8_t *data, size_t size) {
    if (!device || !data || size == 0 || size > 1024) return ESP_ERR_INVALID_ARG;
    uint8_t *packet = malloc(size + 1);
    if (!packet) return ESP_ERR_NO_MEM;
    packet[0] = 0x40;
    memcpy(packet + 1, data, size);
    esp_err_t error = i2c_master_transmit(device, packet, size + 1, 200);
    free(packet);
    return error;
}
```

`malloc()`한 packet을 전송 직후 `free()`하므로, 이 helper도 동기 bus(`trans_queue_depth = 0`)에서만 안전합니다. 비동기 bus라면 아직 보내는 중인 packet을 해제합니다.

전송 시간을 계산해 보면 128×64 1-bit 화면은 1024 byte이고, 주소 byte와 control byte를 더하면 1026 byte입니다. byte마다 ACK 1 bit가 붙어 9 bit이므로 400 kHz에서 1026 × 9 / 400,000 ≈ 23.09 ms입니다. start/stop 조건, clock stretching, 렌더링 시간은 빠져 있으니 이 값은 하한입니다. 400 kHz I2C로 화면 전체를 다시 그리면 초당 43 frame을 넘을 수 없습니다.

이 23 ms 동안 온도 센서도 기다립니다. 동기 전송은 bus의 lock을 잡고 시작하며, 다른 task는 자기 `xfer_timeout_ms`만큼만 그 lock을 기다립니다(`i2c_master.c`의 `s_i2c_synchronous_transaction()`). 온도를 읽는 쪽이 timeout을 10 ms로 두었다면 센서가 멀쩡해도 `ESP_ERR_TIMEOUT`을 받을 수 있습니다. 동기 전송에서 이 값은 lock을 얻지 못했다는 뜻입니다. lock을 얻은 뒤에 생긴 timeout이나 NACK은 둘 다 `ESP_ERR_INVALID_STATE`로 돌아오고, 원인은 driver가 찍는 로그로 가립니다. 위의 `c3_read_register()`가 timeout을 100 ms로 둔 이유입니다.

기다림 자체를 줄이려면 화면을 나눠 보냅니다. 128 byte씩 보내면 한 번은 130 × 9 / 400,000 ≈ 2.9 ms입니다. 조각 사이에 lock이 풀리므로 다른 task가 끼어들 수 있습니다. 패널이 다음 조각을 이어서 받는 주소 모드인지는 패널 데이터시트에서 확인합니다.

화면이 더 크거나 빨라야 하면 SPI로 옮깁니다. 같은 1024 byte는 10 MHz SPI에서 약 0.82 ms입니다.

## I2S — 오디오와 PCM/PDM

I2S는 BCK(bit clock), WS(좌우 선택), 데이터 선으로 오디오 sample을 연속해서 흘리는 인터페이스입니다. sample 값을 그대로 보내는 형식이 PCM(Pulse Code Modulation), 1의 밀도로 크기를 나타내는 형식이 PDM(Pulse Density Modulation)입니다. C3의 I2S는 master·slave, full-·half-duplex로 동작하고 8/16/24/32-bit sample, BCK 10 kHz~40 MHz, TDM PCM·TDM MSB·TDM standard·PDM standard를 지원하며 GDMA에 연결됩니다. 다만 v5.4.2 `soc_caps.h`는 `SOC_I2S_SUPPORTS_PDM_TX`만 정의하고 `SOC_I2S_SUPPORTS_PDM_RX`는 없으므로, v5.4.2 driver는 C3에서 PDM 송신만 지원합니다. 마이크를 달려면 PDM 출력이 아니라 I2S 출력을 내는 부품을 고릅니다.

### 기본 송신 — DAC 출력

I2S0를 master TX로 열고 44.1 kHz, 16-bit stereo Philips 형식으로 설정합니다.

```c title="c3-i2s.c"
#include "driver/i2s_std.h"

#define BCK_PIN  4
#define WS_PIN   5
#define DATA_PIN 21

i2s_chan_handle_t tx_handle;

esp_err_t setup_i2s(void) {
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan_cfg.auto_clear_after_cb = true;   // play silence, not old sound, when late
    esp_err_t error = i2s_new_channel(&chan_cfg, &tx_handle, NULL);
    if (error != ESP_OK) return error;

    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(44100),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(
            I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = BCK_PIN,
            .ws = WS_PIN,
            .dout = DATA_PIN,
            .din = I2S_GPIO_UNUSED,
        },
    };
    error = i2s_channel_init_std_mode(tx_handle, &std_cfg);
    if (error == ESP_OK) error = i2s_channel_enable(tx_handle);
    if (error != ESP_OK) {
        i2s_del_channel(tx_handle);
        tx_handle = NULL;
    }
    return error;
}
```

### Stereo frame과 byte 수

16-bit stereo에서는 L과 R 두 sample이 한 frame입니다. 44.1 kHz는 1초에 44100 frame이고, sample로는 88200개, byte로는 176400개입니다. 아래 helper는 sine 값을 양쪽 slot에 똑같이 써서 frame을 채웁니다.

```c title="c3-stereo.c"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <math.h>

bool c3_stereo_sine(int16_t *out, size_t capacity, size_t frames,
                    uint32_t rate, double frequency, double *phase) {
    const double tau = 6.2831853071795864769;
    if (!out || !phase || frames == 0 || frames > 256 || frames > capacity / 2 ||
        rate == 0 || !isfinite(frequency) || frequency <= 0 || frequency >= rate / 2.0 ||
        !isfinite(*phase) || *phase < 0 || *phase >= tau)
        return false;
    double current = *phase;
    for (size_t i = 0; i < frames; ++i) {
        int16_t value = (int16_t)(sin(current) * 8000.0);
        out[2*i] = value;
        out[2*i+1] = value;
        current = fmod(current + tau * frequency / rate, tau);
    }
    *phase = current;
    return true;
}
```

호스트에서 1 kHz, 240 frame으로 실행하면 첫 세 frame이 `0 0 | 1135 1135 | 2248 2248`이고, `i2s_channel_write()`에 넘길 크기는 240 × 2 × 2 = 960 byte입니다. 257 frame을 요청하거나 주파수를 Nyquist(22050 Hz) 이상으로 주면 함수가 `false`를 돌려줍니다.

`i2s_channel_write(handle, src, size, &bytes_written, timeout_ms)`는 `esp_err_t`와 별도로 실제로 쓴 byte 수를 돌려줍니다. timeout으로 일부만 들어갔다면 `bytes_written` 이후부터 다시 보내야 하고, 같은 buffer를 처음부터 다시 보내면 소리가 반복됩니다.

```c title="c3-i2s-write.c"
#include <stddef.h>
#include <stdint.h>
#include "driver/i2s_std.h"

// Send everything; after a timeout continue where the driver stopped.
esp_err_t c3_i2s_write_all(i2s_chan_handle_t tx, const uint8_t *pcm, size_t size) {
    while (size > 0) {
        size_t written = 0;
        esp_err_t error = i2s_channel_write(tx, pcm, size, &written, 100);
        pcm += written;
        size -= written;
        if (error != ESP_OK && (error != ESP_ERR_TIMEOUT || written == 0)) return error;
    }
    return ESP_OK;
}
```

이 함수는 sample을 DMA buffer로 복사하고 돌아옵니다. 그래서 원본은 바로 다시 써도 되지만, 마지막 sample은 아직 소리로 나오지 않았습니다. 곧바로 channel을 끄면 끝부분이 잘릴 수 있습니다.

### 화면을 그리는 동안 소리가 버티는 시간

I2S driver는 DMA descriptor를 원형으로 연결해 둡니다. descriptor는 buffer의 주소와 크기를 적은 작은 구조체이고, DMA는 이 고리를 따라 buffer를 차례로 재생합니다. `I2S_CHANNEL_DEFAULT_CONFIG`는 descriptor 6개(`dma_desc_num`)에 240 frame씩(`dma_frame_num`)입니다.

![I2S DMA 고리의 descriptor 6개. DMA가 desc 1을 재생하는 동안 desc 2~5와 0에 다음 소리가 들어 있고, 하나는 5.44 ms 분량이다. task가 늦으면 DMA는 채우지 않은 desc 1로 돌아온다](/images/blog/esp32-c3/diagrams/ch05-dma-ring.svg)

44.1 kHz에서 descriptor 하나는 240 / 44100 ≈ 5.44 ms, 여섯 개는 약 32.65 ms입니다. 고리가 가득 찬 상태에서 새로 쓴 sample이 소리로 나오기까지 이 정도 걸립니다. 반대로 task가 쓰기를 멈췄을 때 버티는 시간은 재생 중인 descriptor가 얼마나 남았는지에 따라 27.2~32.65 ms입니다. 설계에는 짧은 쪽인 (`dma_desc_num` - 1) × `dma_frame_num` / sample rate를 씁니다. 한 번에 descriptor 크기의 배수(기본 설정에서 960 byte)를 쓸 때의 값입니다. 배수가 아니면 마지막 descriptor가 덜 찬 채로 남아 그만큼 더 짧아집니다.

이 값으로 한 task에서 화면과 소리를 번갈아 처리해도 되는지 판단합니다.

| 화면 전송 | 쓰기를 멈추는 시간(하한) | 기본 설정 27.2 ms와 비교 |
|---|---:|---|
| 400 kHz, 1024 byte 한 번에 | 23.1 ms | 약 4 ms 남음. 렌더링이나 다른 일이 4 ms를 넘으면 끊길 수 있음 |
| 100 kHz, 1024 byte 한 번에 | 92.3 ms | 끊김 |
| 400 kHz, 128 byte씩 보내고 사이마다 소리를 채움 | 2.9 ms | 여유 있음 |

시간만 맞아서는 부족합니다. 한 바퀴에 23.1 ms를 쓰면서 소리를 240 frame, 즉 5.44 ms 분량만 쓰면 고리는 곧 빕니다. 한 바퀴에 쓰는 소리는 그 바퀴에 걸린 시간보다 길어야 합니다.

화면을 128 byte(2.9 ms)씩 보내고 그때마다 소리를 240 frame(5.44 ms) 쓰면 두 조건이 함께 맞습니다. 남는 2.5 ms 안에 렌더링과 소리 만들기를 끝내야 합니다. 고리가 차 있으면 `i2s_channel_write()`가 descriptor 하나가 빌 때까지 기다리므로 바퀴의 속도는 소리에 맞춰집니다. 화면 한 장은 조각 8개라 `8 × 5.44 ≈ 43.5 ms`가 걸리고, 화면은 초당 23장쯤이 한계입니다.

두 조건을 계속 지키기 어려우면 소리를 별도 task로 나누고 화면 task보다 높은 우선순위를 줍니다. 동기 `i2c_master_transmit()`은 전송이 끝나기를 semaphore와 큐로 기다리므로, 그동안 하나뿐인 C3의 코어를 소리 task가 쓸 수 있습니다.

고리를 늘리는 방법도 있습니다. `dma_desc_num`을 12로 바꾸면 버티는 시간은 약 59.9 ms가 되지만, 버튼을 누른 뒤 소리가 나기까지도 최대 65.3 ms로 늘어납니다. 음악 재생에는 괜찮아도 효과음에는 늦을 수 있습니다.

늦었을 때 들리는 소리도 설정에 달렸습니다. 기본값에서는 DMA가 채우지 않은 buffer를 그대로 다시 재생해 직전 소리가 반복됩니다. `c3-i2s.c`처럼 `auto_clear_after_cb`를 켜면 재생을 마친 buffer를 0으로 지우므로 그 자리가 무음이 됩니다. 듣기는 낫지만 늦은 원인은 그대로이고, 반복음이라는 단서도 사라집니다. 끊김을 찾을 때는 `i2s_channel_register_event_callback()`으로 `on_send_q_ovf`를 channel을 켜기 전에 등록해 횟수를 셉니다. 재생을 마친 buffer가 쌓이는데 task가 가져가지 않아 큐가 넘칠 때 불립니다.

## 함수가 돌아온 뒤 buffer를 다시 써도 되는가

지금까지 나온 전송 함수를 한자리에서 비교합니다.

| 함수 | 돌아오는 시점 | buffer 재사용 | timeout 단위 |
|---|---|---|---|
| `uart_write_bytes()` | FIFO나 TX ring buffer에 넣은 뒤 | 바로 가능 | 없음 |
| `spi_device_transmit()`, `spi_device_polling_transmit()` | 전송이 끝난 뒤 | 바로 가능 | 없음 |
| `spi_device_queue_trans()` | 큐에 넣은 뒤 | `spi_device_get_trans_result()`가 돌려준 뒤 | tick |
| `i2c_master_transmit()`, `trans_queue_depth`가 0 | 전송이 끝나거나 실패한 뒤 | 바로 가능 | ms |
| `i2c_master_transmit()`, `trans_queue_depth`가 0이 아님 | 전송을 시작하거나 큐에 넣은 뒤 | 완료 callback 뒤 | ms |
| `i2s_channel_write()` | DMA buffer에 복사한 뒤 | 바로 가능 | ms |

"바로 가능"은 원본 메모리 이야기입니다. UART와 I2S에서는 함수가 돌아온 뒤에도 데이터가 아직 선로로 나가는 중입니다.

## 증상별로 먼저 볼 곳

| 증상 | 먼저 볼 곳 |
|---|---|
| UART 수신 누락 | 이벤트 큐의 `UART_FIFO_OVF`·`UART_BUFFER_FULL`, RX ring buffer 크기 |
| SPI에서 0xFF만 읽힘 | mode(CPOL/CPHA), CS 핀, MISO 배선, `spi_device_get_actual_freq()` 결과 |
| I2C가 `ESP_ERR_INVALID_STATE`, 로그에 NACK | 7-bit 주소(8-bit로 shift한 값을 넣지 않았는지), 전원, `i2c_master_probe()` 결과 |
| I2C가 `ESP_ERR_TIMEOUT` | 다른 task의 긴 전송이 bus를 잡은 시간과 `xfer_timeout_ms` |
| I2C가 `ESP_ERR_INVALID_STATE`, 로그에 timeout | pull-up 유무와 값, low에 멈춘 SDA·SCL |
| 직전 소리가 짧게 반복되거나 무음이 낌 | 쓰기를 멈춘 시간과 (`dma_desc_num` - 1) × `dma_frame_num` 분량, `on_send_q_ovf` 횟수 |
| 소리가 같은 구간부터 다시 나옴 | timeout 뒤 `bytes_written`만큼 건너뛰었는지 |

## 정리

- 먼저 controller 수와 핀을 셉니다. 이 장의 다섯 장치는 콘솔을 USB로 옮기고 JTAG 핀까지 써야 strapping 핀 없이 들어갑니다.
- I2C는 속도보다 pull-up을 먼저 정합니다. 100 pF에서 400 kHz에는 2.2 kΩ이 맞고, 내부 pull-up은 100 kHz에도 느립니다.
- 같은 bus의 가장 긴 전송이 다른 장치의 대기 시간입니다. 1 KB 화면은 400 kHz에서 최소 23 ms이므로, 다른 task의 timeout을 그보다 길게 두거나 화면을 나눕니다.
- 소리 task가 멈춰도 되는 시간은 (`dma_desc_num` - 1) × `dma_frame_num` / sample rate이고, 기본 설정의 44.1 kHz에서 27.2 ms입니다.
- 짧은 SPI 전송은 polling(9~10 µs), 긴 전송은 interrupt와 DMA를 씁니다. DMA가 없으면 transaction 하나는 64 byte까지입니다.
- 큐에 맡기는 SPI 전송과 `trans_queue_depth`를 준 bus의 I2C 전송은 완료를 확인할 때까지 buffer를 건드리지 않습니다.

## 다음 장 예고

다음 편은 **[Ch 6: ESP32-C3 ADC — 캘리브레이션·샘플링과 터치 부재](/blog/embedded/riscv/esp32-c3-mastering/chapter06-adc-touch)**입니다. ADC 값을 mV로 바꾸는 데 필요한 감쇠와 eFuse 보정을 다루고, 배터리 전압을 읽는 분압 회로를 계산합니다.

## 관련 항목

- [Ch 4: ESP32-C3 디지털 출력 — GPIO Matrix·LEDC와 PWM 한계](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm): 핀 배정에 쓴 분류와 strapping 핀의 조건
- [Ch 10: ESP32-C3 위 FreeRTOS](/blog/embedded/riscv/esp32-c3-mastering/chapter10-freertos): 소리와 화면을 task로 나눌 때 필요한 단일 코어 scheduling
- [Modern Embedded Recipes 1-04: UART 하드웨어](/blog/embedded/modern-recipes/part1-04-uart-hardware): baud 오차와 FIFO가 넘치는 과정
- [Modern Embedded Recipes 1-05: SPI 하드웨어](/blog/embedded/modern-recipes/part1-05-spi-hardware): CPOL·CPHA를 잘못 골랐을 때의 파형
- [Modern Embedded Recipes 1-06: I2C 하드웨어](/blog/embedded/modern-recipes/part1-06-i2c-hardware): pull-up 계산과 low에 멈춘 bus의 복구
- [ESP-IDF v5.4.2 SPI Master 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/spi_master.html): transaction 시간 표와 mixed transactions 규칙
- [ESP-IDF v5.4.2 I2C 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/i2c.html): bus·device 설정과 비동기 전송
- [ESP-IDF v5.4.2 I2S 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/api-reference/peripherals/i2s.html): DMA buffer 크기를 정하는 절차
