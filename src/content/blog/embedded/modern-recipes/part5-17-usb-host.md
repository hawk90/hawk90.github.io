---
title: "MCU가 USB 키보드와 메모리를 읽으려면 — TinyUSB host와 STM32F407"
slug: "embedded/modern-recipes/part5-17-usb-host"
date: 2026-12-31T16:40:00
description: "STM32F407에 USB 키보드를 꽂아 읽는 host를 TinyUSB 0.18.0으로 만듭니다. device와 달리 host가 맡는 5 V 공급, 장치 알아내기, 계속 묻기를 정리하고, a를 눌렀는데 Ctrl로 읽히는 report를 PC에서 재현해 고칩니다."
series: "Modern Embedded Recipes"
seriesOrder: 172
tags: [recipes, usb, usb-host, tinyusb, hid]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **읽을 수 있습니다. 대신 PC가 하던 일을 MCU가 맡습니다.** 5 V를 내주고, 무엇이 꽂혔는지 묻고, 데이터가 있는지 계속 물어야 합니다. 키보드가 보내는 바이트의 배치는 장치마다 다를 수 있어서, 첫 바이트가 키가 아니라 report 번호인 경우부터 가립니다.

## 어떤 상황에서 쓰나

장비에 USB 키보드나 바코드 스캐너를 꽂아 입력을 받고 싶습니다. 펌웨어 파일을 USB 메모리로 넣고 싶을 때도 있습니다. [5-11](/blog/embedded/modern-recipes/part5-11-usb-device)에서는 보드가 PC에 꽂히는 **device**였습니다. 여기서는 반대로 보드가 꽂힘을 받는 **host**가 됩니다.

모든 MCU가 되는 것은 아닙니다. USB가 device 전용인 칩에서는 소프트웨어로 해결할 수 없으므로 데이터시트에서 "host"나 "OTG"를 먼저 찾습니다. STM32F407의 OTG_FS는 host로도 동작하며, full speed(12 Mbit/s)와 low speed(1.5 Mbit/s) 장치를 받습니다([RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) 34장).

[TinyUSB 0.18.0](https://github.com/hathach/tinyusb/tree/0.18.0)으로 스페이스 바를 누르면 LED가 바뀌는 프로그램을 만듭니다. **보드용 코드는 빌드만 했고 하드웨어에서 돌리지 않았습니다.** 키보드의 report를 해석하는 부분은 PC에서 TinyUSB의 해석기와 함께 실행했습니다.

## host가 새로 맡는 세 가지

| 일 | device일 때 | host일 때 |
|---|---|---|
| 전원 | 받음 | 5 V(VBUS)를 내줌 |
| 장치 알아내기 | 물으면 descriptor로 답함 | 리셋하고, 주소를 주고, descriptor를 읽고, 맞는 코드를 고름 |
| 데이터 | 보낼 것을 준비해 둠 | 장치마다 정해진 간격으로 "있나?" 하고 물음 |

### 5 V는 칩에서 나오지 않습니다

STM32F407은 VBUS를 만들지 못합니다. RM0090 34.6.2절은 외부 승압 회로나 5 V 전원 스위치를 달고 GPIO로 켜라고 적습니다. 핀 설정이 모두 맞아도 이 스위치를 켜지 않으면 키보드에 불이 들어오지 않습니다.

STM32F4DISCOVERY에서는 PC0을 **0으로** 내려야 켜집니다([TinyUSB의 보드 정의](https://github.com/hathach/tinyusb/blob/0.18.0/hw/bsp/stm32f4/boards/stm32f407disco/board.h#L65-L69)에서 `active_state`가 0). 보드마다 핀과 방향이 다르므로 회로도를 봅니다. TinyUSB도 시작할 때 `HPRT`의 전원 비트를 켜지만([`hcd_dwc2.c`](https://github.com/hathach/tinyusb/blob/0.18.0/src/portable/synopsys/dwc2/hcd_dwc2.c#L381)), 이것은 USB 회로에 알리는 것이지 5 V 스위치를 대신하지 않습니다.

전류도 따집니다. 장치는 필요한 전류를 configuration descriptor의 `bMaxPower`에 2 mA 단위로 적습니다. 값이 50이면 100 mA입니다. **TinyUSB 0.18.0의 host 코드는 이 값을 확인하지 않습니다.** 보드의 5 V가 감당할 수 있는 만큼만 허용하려면 직접 읽어서 비교해야 합니다. 꽂는 순간의 돌입 전류로 보드 전압이 떨어져 MCU가 리셋되기도 하므로, 전류를 제한하는 전원 스위치를 쓰고 그 과전류 신호를 GPIO로 받습니다.

### 알아내는 데 0.5초가 걸립니다

장치가 꽂히면 TinyUSB는 포트를 리셋하고, 접촉이 안정되기를 기다린 뒤, 주소를 주고 descriptor를 읽습니다. [코드](https://github.com/hathach/tinyusb/blob/0.18.0/src/host/usbh.c#L1538-L1571)를 보면 리셋에 50 ms, 안정되기까지 450 ms를 기다립니다.

RTOS 없이 쓰면 이 대기는 `tusb_time_millis_api()`를 보며 도는 반복문입니다. 여기서 두 가지가 따라옵니다.

- **장치를 꽂을 때마다 `tuh_task()`가 0.5초 넘게 돌아오지 않습니다.** 같은 반복문에서 모터를 제어하거나 워치독을 갱신한다면 문제가 됩니다. 그런 일은 타이머 인터럽트로 옮기거나, RTOS를 쓰고 `tuh_task()`를 낮은 우선순위의 task에 둡니다.
- **밀리초 값이 오르지 않으면 영원히 멈춥니다.** SysTick을 켜지 않았거나 인터럽트를 막은 채 `tuh_task()`를 부르면 그렇습니다.

### 물어야 답합니다

USB 장치는 먼저 말을 걸지 않습니다. 키를 눌러도 host가 물을 때까지 기다립니다. TinyUSB에서는 `tuh_hid_receive_report()`가 "다음 report를 받겠다"는 신청이고, **한 번에 하나만** 받습니다. 받을 때마다 다시 신청하지 않으면 첫 키 하나만 들어오고 조용해집니다. 간격은 장치가 descriptor의 `bInterval`로 정하고, TinyUSB와 USB 회로가 맞춥니다.

## a를 눌렀는데 Ctrl이 눌렸다고 나옵니다

키보드의 기본 형식은 8바이트입니다. 이것을 boot 형식이라고 부릅니다.

| 바이트 | 0 | 1 | 2~7 |
|---|---|---|---|
| 뜻 | Ctrl·Shift 같은 보조 키, 비트마다 하나 | 예약 | 눌린 키의 번호 여섯 개 |

예제를 보면 받은 바이트를 그대로 `hid_keyboard_report_t`로 읽습니다. 단순한 키보드에서는 맞습니다. TinyUSB가 boot 형식을 지원하는 인터페이스에는 처음에 [그 형식으로 바꾸라고 요청하기](https://github.com/hathach/tinyusb/blob/0.18.0/src/class/hid/hid_host.c#L587-L589) 때문입니다.

그런데 무선 수신기나 멀티미디어 키가 있는 키보드에는 boot 형식을 지원하지 않는 인터페이스가 있고, 하나로 여러 종류의 report를 보내기도 합니다. 이때 구별하려고 **첫 바이트에 report 번호**를 붙입니다. 키보드 report가 1번, 볼륨 키 report가 2번인 장치를 가정하고 PC에서 읽어 봤습니다.

```text
report 1: usage page 01 usage 06
report 2: usage page 0c usage 01
key a:
  first 8 bytes  modifier 01  keys 00 04 00 00 00 00
  by number      modifier 00  keys 04 00 00 00 00 00
volume up:
  by number      not a keyboard report
```

앞의 두 줄은 장치의 설명서인 **report descriptor**를 TinyUSB가 읽은 것입니다. usage page `01`의 usage `06`이 키보드이고, `0c`의 `01`은 볼륨 같은 소비자용 조작입니다.

`first 8 bytes`가 그대로 읽은 결과입니다. **번호 1이 보조 키 자리로 들어가 왼쪽 Ctrl이 눌린 것이 됐습니다.** `a`(`04`)는 한 칸 밀렸습니다. 아무것도 누르지 않아도 Ctrl은 늘 눌려 있습니다. `by number`는 번호를 떼고 읽은 것이고, 볼륨 키는 키보드가 아니라고 걸러 냅니다.

```c title="keys.c"
/* keys.c: keyboard reports from any HID interface (TinyUSB 0.18.0) */
#include "keys.h"
#define MAX_REPORT 4

static struct {
    uint8_t count;
    tuh_hid_report_info_t info[MAX_REPORT];
} known[CFG_TUH_DEVICE_MAX][CFG_TUH_HID];

const hid_keyboard_report_t *find_keys(const tuh_hid_report_info_t *info, uint8_t n,
                                       const uint8_t *report, uint16_t len) {
    uint8_t id = 0;
    if (n > 0 && info[0].report_id != 0) {      /* the first byte is the number */
        if (len == 0) return NULL;
        id = *report++;
        len--;
    }
    for (uint8_t i = 0; i < n; i++) {
        if (info[i].report_id == id && info[i].usage_page == HID_USAGE_PAGE_DESKTOP
            && info[i].usage == HID_USAGE_DESKTOP_KEYBOARD
            && len == sizeof(hid_keyboard_report_t))    /* other lengths: other layout */
            return (const hid_keyboard_report_t *)report;
    }
    return NULL;
}

void tuh_hid_mount_cb(uint8_t dev, uint8_t idx, const uint8_t *desc, uint16_t len) {
    known[dev - 1][idx].count = desc == NULL ? 0
        : tuh_hid_parse_report_descriptor(known[dev - 1][idx].info, MAX_REPORT, desc, len);
    tuh_hid_receive_report(dev, idx);           /* ask for the first report */
}

void tuh_hid_report_received_cb(uint8_t dev, uint8_t idx, const uint8_t *report, uint16_t len) {
    const hid_keyboard_report_t *keys = NULL;
    if (tuh_hid_interface_protocol(dev, idx) == HID_ITF_PROTOCOL_KEYBOARD) {
        if (len >= sizeof *keys) keys = (const hid_keyboard_report_t *)report;
    } else {
        keys = find_keys(known[dev - 1][idx].info, known[dev - 1][idx].count, report, len);
    }
    if (keys != NULL) on_keys(keys);
    tuh_hid_receive_report(dev, idx);           /* ask again, or nothing more comes */
}
```

[`tuh_hid_parse_report_descriptor()`](https://github.com/hathach/tinyusb/blob/0.18.0/src/class/hid/hid_host.h#L84-L89)는 간단한 해석기입니다. 번호와 용도만 알려 주고, 그 안의 비트 배치는 알려 주지 않습니다. 그래서 위 코드는 길이가 8바이트인 것만 boot 형식과 배치가 같다고 봅니다. 이것은 가정입니다. 여러 키를 동시에 받는 게이밍 키보드는 키마다 비트 하나를 쓰는 긴 report를 보내기도 하는데, 이 코드는 그것을 버립니다. 지원해야 한다면 descriptor를 끝까지 해석하는 코드가 필요합니다.

설명서가 `CFG_TUH_ENUMERATION_BUFSIZE`보다 길면 TinyUSB는 읽지 않고 `desc`에 `NULL`을 줍니다. 게이밍 키보드가 아무 반응이 없다면 이 값부터 늘려 봅니다.

## 보드 코드

```c title="tusb_config.h"
/* tusb_config.h: USB host on OTG_FS, keyboards and hubs */
#ifndef TUSB_CONFIG_H
#define TUSB_CONFIG_H

#ifndef CFG_TUSB_MCU
#define CFG_TUSB_MCU               OPT_MCU_STM32F4
#endif
#define CFG_TUSB_OS                OPT_OS_NONE
#define CFG_TUH_ENABLED            1
#define CFG_TUH_MAX_SPEED          OPT_MODE_FULL_SPEED

#define CFG_TUH_HUB                1    /* many keyboards contain a hub */
#define CFG_TUH_DEVICE_MAX         3    /* not counting hubs */
#define CFG_TUH_HID                4    /* HID interfaces, not devices */
#define CFG_TUH_ENUMERATION_BUFSIZE 256 /* longer descriptors are not read */

#endif
```

허브를 켠 이유가 있습니다. USB 포트가 달린 키보드는 안에 허브가 있고, 그 뒤에 키보드가 붙어 있습니다. 허브를 끄면 이런 키보드는 허브로만 보이고 아무것도 읽히지 않습니다. `CFG_TUH_HID`는 장치가 아니라 인터페이스의 수입니다. 키보드 하나가 둘이나 셋을 쓰기도 합니다.

```c title="main.c"
/* main.c: space bar toggles the green LED of the STM32F4DISCOVERY.
   Built for STM32F407, not run on a board. */
#include "stm32f4xx.h"
#include "gpio.h"                       /* 4-03 */
#include "keys.h"

void clock_init_168mhz(void);           /* 4-04: SYSCLK 168 MHz, 48 MHz for USB */

static volatile uint32_t ms_ticks;
void SysTick_Handler(void) { ms_ticks++; }
uint32_t tusb_time_millis_api(void) { return ms_ticks; }

void OTG_FS_IRQHandler(void) { tusb_int_handler(0, true); }

void _init(void) { }                    /* newlib asks for it; we link no crti.o */

void on_keys(const hid_keyboard_report_t *keys) {
    static bool was_down;
    bool down = false;
    for (int i = 0; i < 6; i++) down |= keys->keycode[i] == HID_KEY_SPACE;
    if (down && !was_down) GPIOD->ODR ^= 1u << 12;
    was_down = down;
}

int main(void) {
    clock_init_168mhz();
    SysTick_Config(168000000u / 1000u); /* TinyUSB's delays count on this */
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOCEN | RCC_AHB1ENR_GPIODEN;
    RCC->AHB2ENR |= RCC_AHB2ENR_OTGFSEN;
    (void)RCC->AHB2ENR;
    gpio_init(GPIOD, 12, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});

    /* PA9 is not used: take VBUS as always valid */
    USB_OTG_FS->GCCFG |= USB_OTG_GCCFG_NOVBUSSENS;
    USB_OTG_FS->GCCFG &= ~(USB_OTG_GCCFG_VBUSBSEN | USB_OTG_GCCFG_VBUSASEN);

    /* PC0 low switches the 5 V of the USB socket on (this board only). */
    GPIOC->BSRR = 1u << 0;              /* off first */
    gpio_init(GPIOC, 0, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});

    const gpio_config_t usb = {.mode = GPIO_MODE_AF, .speed = GPIO_SPEED_VH, .af = 10};
    gpio_init(GPIOA, 11, &usb);
    gpio_init(GPIOA, 12, &usb);

    const tusb_rhport_init_t host = {.role = TUSB_ROLE_HOST, .speed = TUSB_SPEED_FULL};
    if (!tusb_init(0, &host)) for (;;) { }
    GPIOC->BSRR = 1u << 16;             /* PC0 low: power on */

    for (;;) tuh_task();
}
```

`on_keys()`에는 지금 눌려 있는 키 전체가 옵니다. "눌렸다"는 사건이 아니라 상태이므로, 새로 눌린 것은 앞의 상태와 비교해 찾습니다. 또 `HID_KEY_A`는 글자가 아니라 **자리 번호**입니다. 대소문자와 자판 배열은 펌웨어가 바꿔야 합니다.

```c title="keys.h"
/* keys.h */
#include "tusb.h"
/* The 8 key bytes inside a report, or NULL if it is not a keyboard report. */
const hid_keyboard_report_t *find_keys(const tuh_hid_report_info_t *info, uint8_t n,
                                       const uint8_t *report, uint16_t len);
void on_keys(const hid_keyboard_report_t *keys);        /* yours */
```

`gpio.h`와 `gpio.c`는 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver), `clock.c`는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup), `stm32f411.ld`는 [4-01](/blog/embedded/modern-recipes/part4-01-first-baremetal)의 것입니다. Arm GNU Toolchain 14.2.Rel1에 든 newlib-nano를 썼습니다. 경로는 자기 것으로 바꿉니다.

```bash
T=tinyusb; CMS=cmsis-device-f4
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -O2 -Wall -Wextra \
    -ffunction-sections -fdata-sections -DSTM32F407xx \
    -I. -I$T/src -I$CMS/Include -ICMSIS/Core/Include \
    --specs=nano.specs -nostartfiles -Wl,--gc-sections -T stm32f411.ld -o host.elf \
    $CMS/Source/Templates/gcc/startup_stm32f407xx.s \
    $CMS/Source/Templates/system_stm32f4xx.c \
    main.c keys.c gpio.c clock.c $T/src/tusb.c $T/src/common/tusb_fifo.c \
    $T/src/host/usbh.c $T/src/host/hub.c $T/src/class/hid/hid_host.c \
    $T/src/portable/synopsys/dwc2/hcd_dwc2.c $T/src/portable/synopsys/dwc2/dwc2_common.c
arm-none-eabi-size host.elf
```

```text
   text	   data	    bss	    dec	    hex	filename
  15572	     24	   2176	  17772	   456c	host.elf
```

경고 없이 빌드되고 플래시 약 15.6 KB, RAM 2,200바이트를 씁니다. 스택은 들어 있지 않습니다.

PC 시험은 TinyUSB의 `hid_host.c`를 그대로 함께 컴파일합니다. 쓰지 않는 함수가 부르는 나머지 라이브러리를 링크에서 빼는 옵션이 macOS에서는 `-dead_strip`입니다. Linux에서는 `--gc-sections`가 같은 일을 하지만 실행해 보지는 않았습니다.

```bash
cc -std=c11 -Wall -DCFG_TUSB_MCU=OPT_MCU_NONE -I. -I$T/src -ffunction-sections \
    test.c keys.c $T/src/class/hid/hid_host.c -Wl,-dead_strip -o test && ./test
```

<details>
<summary>test.c — 같은 report를 두 가지로 읽기</summary>

```c title="test.c"
/* test.c: runs on a PC. One report, read in two ways. */
#include <stdio.h>
#include "keys.h"
#include "class/hid/hid_device.h"        /* only for the descriptor macros */

/* A keyboard and its volume keys share one interface: two numbered reports. */
static const uint8_t descriptor[] = {
    TUD_HID_REPORT_DESC_KEYBOARD(HID_REPORT_ID(1)),
    TUD_HID_REPORT_DESC_CONSUMER(HID_REPORT_ID(2)),
};

static void show(const char *how, const hid_keyboard_report_t *k) {
    printf("  %-15s", how);
    if (k == NULL) { puts("not a keyboard report"); return; }
    printf("modifier %02x  keys", k->modifier);
    for (int i = 0; i < 6; i++) printf(" %02x", k->keycode[i]);
    puts("");
}

int main(void) {
    tuh_hid_report_info_t info[4];
    uint8_t n = tuh_hid_parse_report_descriptor(info, 4, descriptor, sizeof descriptor);
    for (int i = 0; i < n; i++)
        printf("report %u: usage page %02x usage %02x\n",
               info[i].report_id, info[i].usage_page, info[i].usage);

    const uint8_t a[9] = {1, 0, 0, HID_KEY_A};          /* "a" pressed */
    const uint8_t volume[3] = {2, 0xE9, 0x00};          /* volume up pressed */
    puts("key a:");
    show("first 8 bytes", (const hid_keyboard_report_t *)a);
    show("by number", find_keys(info, n, a, sizeof a));
    puts("volume up:");
    show("by number", find_keys(info, n, volume, sizeof volume));
}

/* The parts of the library that this test never calls. */
void on_keys(const hid_keyboard_report_t *k) { (void)k; }
uint32_t tusb_time_millis_api(void) { return 0; }
```

</details>

## USB 메모리는 한 층이 더 있습니다

키보드는 report만 읽으면 끝이지만, USB 메모리는 512바이트 같은 블록을 번호로 읽고 쓰는 장치입니다. 파일은 그 위의 파일 시스템이 맡습니다.

1. `CFG_TUH_MSC`를 1로 켜고 `msc_host.c`를 빌드에 넣습니다. 장치가 준비되면 `tuh_msc_mount_cb()`가 불립니다.
2. `tuh_msc_read10()`이 블록을 읽습니다. 신청만 하고 돌아오며, 끝나면 callback이 불립니다.
3. FatFs의 `disk_read()`는 끝날 때까지 기다리는 함수입니다. 그래서 신청한 뒤 완료 표시가 설 때까지 `tuh_task()`를 돌리는 연결 코드가 필요합니다. TinyUSB의 [`msc_file_explorer` 예제](https://github.com/hathach/tinyusb/tree/0.18.0/examples/host/msc_file_explorer)에 이 코드가 있습니다. FatFs 자체는 [SD 카드 편](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs)과 같습니다.

미리 알아 둘 점이 있습니다. 12 Mbit/s는 계산으로도 초당 1.5 MB이고 실제 속도는 그보다 낮습니다. 메모리에 USB 3.0이라고 적혀 있어도 이 포트에서는 같습니다. 그리고 사용자는 쓰는 중에도 메모리를 뽑습니다. 읽기만 해도 되는 제품이라면 쓰기를 넣지 않는 편이 안전합니다. 이 절은 예제와 헤더를 읽고 쓴 것이며 빌드하지 않았습니다.

## 안 될 때 찾는 순서

| 증상 | 먼저 볼 곳 |
|---|---|
| 키보드에 불도 안 들어옴 | VBUS 스위치의 핀과 방향. 커넥터에서 5 V를 잼 |
| 꽂으면 보드가 리셋됨 | 5 V 전원의 여유와 돌입 전류. 또는 0.5초 대기 중 워치독 |
| 5 V는 있는데 mount callback이 안 옴 | 48 MHz 클럭, PA11·PA12의 AF10, `OTG_FS_IRQHandler` 이름, SysTick |
| 단순한 키보드는 되고 다른 것은 안 됨 | 허브 설정, `CFG_TUH_HID`의 수, descriptor 버퍼 크기 |
| 첫 키 하나만 들어옴 | callback 끝의 `tuh_hid_receive_report()` |
| Ctrl이 늘 눌려 있음 | report 번호를 보조 키로 읽음 |

둘째 줄은 전원과 워치독을 나눠야 합니다. 리셋 뒤 `RCC->CSR`의 플래그를 보면 전압 저하였는지 워치독이었는지 알 수 있습니다.

## 정리

- host는 5 V를 내주고, 장치를 알아내고, 계속 물어봅니다. 앞의 하나는 회로의 일입니다.
- `tuh_task()`는 장치를 꽂을 때 0.5초 넘게 붙잡힐 수 있습니다.
- report에 번호가 있는지 보고 나서 바이트를 읽습니다. 배치를 모르는 report는 버립니다.
- 제품이 지원할 키보드와 메모리를 정하고 실제로 꽂아 시험합니다. "USB 키보드 지원"은 모든 키보드를 뜻하지 못합니다.

## 관련 항목

- [5-11: USB Device](/blog/embedded/modern-recipes/part5-11-usb-device) — 같은 포트로 PC에 꽂히는 쪽
- [4-04: 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — USB에 필요한 48 MHz
- [5-13: SD 카드와 FatFs](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs) — 블록 장치 위에 파일 시스템 올리기
- [4-12: 워치독](/blog/embedded/modern-recipes/part4-12-watchdog) — 긴 대기와 갱신 간격
