---
title: "SPI 드라이버 구현 — 바이트 교환·CS 경계·실패 처리"
slug: "embedded/modern-recipes/part4-08-spi-driver"
date: 2026-04-13T09:42:00
description: "STM32F407의 8비트 폴링 SPI 전송을 한 CS 구간으로 묶고, 제한된 대기·오류 후 재사용 차단과 JEDEC ID 응답 위치를 호스트 계약 모델·Arm 빌드·QEMU 관측으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 42
tags: [recipes, bare-metal, spi]
draft: false
topics: ["embedded"]
---

[UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver)는 바이트를 차례로 전송했습니다. SPI(Serial Peripheral Interface)에서는 바이트가 맞더라도 **어느 바이트들을 한 명령으로 묶었는지**가 중요합니다. 플래시의 식별자를 읽는 명령에서 명령 바이트 직후 CS를 올리거나, 그때 받은 값을 첫 응답으로 쓰면 원하는 식별자가 나오지 않습니다.

이 글은 C의 포인터·구조체와 [SPI 하드웨어 편](/blog/embedded/modern-recipes/part1-05-spi-hardware)의 신호·모드 선택을 아는 독자를 대상으로 합니다. STM32F407 SPI1의 8비트·모드0·폴링 전송에서 한 CS 구간, 대기 한도, 오류 뒤 재사용을 다룹니다. 인터럽트·DMA 구동과 여러 장치 사이의 버스 중재는 별도 설계가 필요하며, 여기서는 단일 호출자와 한 플래시를 전제로 합니다.

## 전송할 바이트와 받을 바이트를 따로 셉니다

컨트롤러는 클록 SCK를 내보내면서 MOSI로 보내고 MISO로 받습니다. CS(Chip Select)는 이 예제에서 낮은 동안 플래시를 선택하는 신호입니다. 8비트 전이 한 번에 송신·수신이 각각 한 바이트씩 생기므로, 읽기 명령도 응답을 받을 만큼 바이트를 보내야 합니다.

예제 명령은 플래시의 JEDEC(Joint Electron Device Engineering Council) ID 읽기 `0x9f`입니다. [QEMU의 `w25q32` 모델 목록](https://github.com/qemu/qemu/blob/1774f2209b91274da1b83294a08ae1ab08995cd6/hw/block/m25p80.c)은 식별자를 `0xef4016`으로 둡니다. 아래 표는 그 식별자의 앞 세 바이트를 기대하는 계약이며 실물에서 캡처한 파형이 아닙니다.

| 바이트 위치 | MOSI | MISO의 해석 |
| --- | --- | --- |
| 0 | 명령 `9f` | 명령을 보내는 동안 받은 값은 버립니다. |
| 1 | 더미 `00` | 제조사 ID `ef` |
| 2 | 더미 `00` | 종류 ID `40` |
| 3 | 더미 `00` | 용량 ID `16` |

더미는 응답을 받기 위해 클록을 만드는 송신 값입니다. 이 명령에서는 `00`을 쓰지만, 모든 장치가 같은 값을 허용한다는 뜻은 아닙니다. 네 바이트 전체를 하나의 CS 구간으로 묶고, 정상 종료에서는 마지막 전송이 끝난 뒤 CS를 올립니다.

![CS가 낮은 한 구간에서 MOSI의 9f·00·00·00과 MISO의 버림·ef·40·16이 대응하며 마지막 BSY 해제 뒤 CS를 올리는 계약도](/images/blog/modern-recipes/diagrams/part4-08-spi-transaction.svg)

## 기다리는 조건과 실패의 의미를 정합니다

STM32F4에서 `TXE`는 송신 데이터 레지스터가 비었음을, `RXNE`는 수신 데이터가 있음을 뜻합니다. `BSY`는 통신이 진행 중임을 나타냅니다. [ST HAL v1.8.3의 SPI 구현](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_spi.c)은 8비트 전송에서 데이터 레지스터를 바이트 포인터로 접근하고, `SPI_EndRxTxTransaction()`에서 `TXE`와 `BSY`를 확인합니다. `TXE`만으로 마지막 비트까지 나갔다고 판단하지 않습니다.

이 예제는 전송 로직과 실제 레지스터 접근을 `spi_io`로 나눕니다. 테스트에서는 상태 변화와 CS 호출을 기록하는 포트를, Arm 빌드에서는 STM32F4 포트를 연결합니다. 간접 함수 호출의 시간 비용을 측정한 예제는 아니며, 여기서 확인할 대상은 접근 순서와 실패 계약입니다.

`SPI_ERRORS`는 모드 오류 `MODF`와 수신 오버런 `OVR`만 묶습니다. CRC·슬레이브 모드·다른 데이터 폭까지 처리하는 범용 HAL은 아닙니다. 상태를 읽을 수 있는 총횟수 `polls`를 전송 전체가 공유하며, 이는 벽시계 기준 타임아웃이나 실시간 지연 상한이 아닙니다.

먼저 포트와 결과를 선언합니다. 모든 콜백은 유효하게 연결돼 있어야 하며, 호출자는 버퍼 길이와 단독 버스 소유권을 보장합니다. 송수신 버퍼는 겹치지 않거나 완전히 같은 버퍼만 허용합니다.

```c title="spi-transaction.h"
#ifndef SPI_TRANSACTION_H
#define SPI_TRANSACTION_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { SPI_RX_READY = 1u, SPI_TX_READY = 2u,
       SPI_ERRORS = (1u << 5) | (1u << 6), SPI_BUSY = 1u << 7 };
typedef enum { SPI_OK, SPI_ARGUMENT, SPI_TIMEOUT,
               SPI_HARDWARE, SPI_DIRTY, SPI_NEEDS_RESET } spi_result;
typedef struct {
    uint32_t (*status)(void);
    void (*put8)(uint8_t);
    uint8_t (*get8)(void);
    void (*select)(bool active);
    void (*abort)(void);
} spi_io;
typedef struct { const spi_io *io; bool failed; } spi_bus;
spi_result spi_transfer(spi_bus *bus, const uint8_t *tx, uint8_t *rx,
                        size_t count, uint8_t dummy, uint32_t polls);
#endif
```

정상 흐름은 초기 상태 확인 → CS 선택 → 바이트별 송수신 → 마지막 `TXE`·`BSY` 확인 → CS 해제입니다. 시작부터 수신 데이터가 남았거나 전송 중이면 이전 상태가 섞일 수 있으므로 `SPI_DIRTY`로 거절합니다. 읽기를 버리는 쓰기 전용 호출도 실제 데이터 레지스터는 읽어 수신 상태를 소비합니다.

```c title="spi-transaction.c"
#include "spi-transaction.h"

static spi_result sample(const spi_io *io, uint32_t *left, uint32_t *sr) {
    if (*left == 0) return SPI_TIMEOUT;
    --*left;
    *sr = io->status();
    return (*sr & SPI_ERRORS) ? SPI_HARDWARE : SPI_OK;
}
static spi_result wait_flag(const spi_io *io, uint32_t *left,
                            uint32_t flag, bool set) {
    for (;;) {
        uint32_t sr;
        spi_result r = sample(io, left, &sr);
        if (r != SPI_OK) return r;
        if (((sr & flag) != 0) == set) return SPI_OK;
    }
}
spi_result spi_transfer(spi_bus *bus, const uint8_t *tx, uint8_t *rx,
                        size_t count, uint8_t dummy, uint32_t polls) {
    if (!bus || !bus->io || count == 0 || polls == 0) return SPI_ARGUMENT;
    if (bus->failed) return SPI_NEEDS_RESET;
    const spi_io *io = bus->io;
    uint32_t sr;
    spi_result r = sample(io, &polls, &sr);
    if (r == SPI_OK && (sr & (SPI_BUSY | SPI_RX_READY))) r = SPI_DIRTY;
    if (r != SPI_OK) goto failed;
    io->select(true);
    for (size_t i = 0; i < count; ++i) {
        r = wait_flag(io, &polls, SPI_TX_READY, true);
        if (r != SPI_OK) goto failed;
        io->put8(tx ? tx[i] : dummy);
        r = wait_flag(io, &polls, SPI_RX_READY, true);
        if (r != SPI_OK) goto failed;
        uint8_t value = io->get8();
        if (rx) rx[i] = value;
    }
    r = wait_flag(io, &polls, SPI_TX_READY, true);
    if (r != SPI_OK) goto failed;
    r = wait_flag(io, &polls, SPI_BUSY, false);
    if (r != SPI_OK) goto failed;
    io->select(false);
    return SPI_OK;
failed:
    bus->failed = true;
    io->abort();
    io->select(false);
    return r;
}
```

`tx == NULL`이면 `dummy`를 보내고, `rx == NULL`이면 수신 값을 저장하지 않습니다. 길이0·예산0은 잘못된 호출로 처리하며 CS를 선택하지 않습니다. 성공했을 때만 수신 버퍼 전체를 유효한 결과로 사용합니다.

대기 한도나 하드웨어 오류에 걸리면 `abort()`로 컨트롤러를 리셋하고 CS를 해제합니다. 이 해제는 정상 완료가 아니라 진행 중 명령을 중단하는 동작이며, 수신 버퍼 일부도 결과로 사용하지 않습니다. `failed`를 남겨 다음 호출은 `SPI_NEEDS_RESET`으로 막습니다. 호출자는 장치 명세의 중단·복구 절차와 컨트롤러 재설정을 끝낸 뒤에만 새 버스를 만들거나 `failed`를 해제해야 합니다. 포트 리셋만으로 플래시 내부 상태까지 복구됐다고 보지 않습니다.

## STM32F407의 접근 포트를 연결합니다

아래 포트는 SPI1과 GPIOA·RCC의 주소를 직접 사용합니다. [CMSIS Device F4 v2.6.10의 `stm32f407xx.h`](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h)의 주소·필드 배치를 기준으로 하며, 다른 MCU에 그대로 복사하지 않습니다. GPIOA의 PA4는 CS 출력, PA5·6·7은 대체 기능 AF5로 설정합니다. CS 출력값을 먼저 높게 둔 뒤 출력 모드로 바꾸고, SPI는 설정을 쓴 다음 `SPE` 비트로 마지막에 켭니다.

`SSM`은 NSS 입력을 소프트웨어로 관리하는 설정이고, `SSI`는 내부 NSS를 높게 둡니다. 외부 CS를 GPIO로 제어하면서 SPI 마스터 상태를 유지하기 위한 조합입니다. BSRR의 하위 16비트는 출력을 높이고 상위 16비트는 낮추므로 PA4에 대해 비트4·20을 씁니다. GPIO 모드의 PA4~7 필드는 출력·대체 기능·대체 기능·대체 기능인 2비트 값 01·10·10·10으로, 묶으면 `0xa9`입니다. 실제 핀 연결·전압과 CS 준비·유지 시간은 장치 및 보드에서 확인해야 합니다.

클록은 앞 [클록 설정 편](/blog/embedded/modern-recipes/part4-04-clock-setup)의 PCLK2 84 MHz를 전제로 합니다. `BR = 1`로 4분주해 SCK 21 MHz를 선택하며, 하드웨어 편에서 계산한 읽기 경로의 공칭 후보와 맞춥니다. 이것만으로 실물 타이밍 여유가 입증되는 것은 아닙니다.

```c title="spi-f4.c"
#include "spi-transaction.h"
#ifndef SPI_BASE
#define SPI_BASE 0x40013000u
#endif
#define REG32(a) (*(volatile uint32_t *)(a))
#define SPI_REG(offset) REG32(SPI_BASE + (offset))
#define GPIO_REG(offset) REG32(0x40020000u + (offset))
#define RCC_REG(offset) REG32(0x40023800u + (offset))

static uint32_t status(void) { return SPI_REG(0x08); }
static void put8(uint8_t v) { *(volatile uint8_t *)(SPI_BASE + 0x0c) = v; }
static uint8_t get8(void) { return *(volatile uint8_t *)(SPI_BASE + 0x0c); }
static void select_cs(bool active) {
    GPIO_REG(0x18) = active ? (1u << 20) : (1u << 4);
}
static void abort_spi(void) {
    RCC_REG(0x24) |= 1u << 12;
    (void)RCC_REG(0x24);
    RCC_REG(0x24) &= ~(1u << 12);
}
const spi_io spi_f4_io = {status, put8, get8, select_cs, abort_spi};

void spi_f4_init(void) {
    RCC_REG(0x30) |= 1u;
    (void)RCC_REG(0x30);
    RCC_REG(0x44) |= 1u << 12;
    (void)RCC_REG(0x44);
    abort_spi();
    select_cs(false);
    GPIO_REG(0x04) &= ~0xf0u;
    GPIO_REG(0x08) = (GPIO_REG(0x08) & ~(0xffu << 8)) | (0xaau << 8);
    GPIO_REG(0x0c) &= ~(0xffu << 8);
    GPIO_REG(0x20) = (GPIO_REG(0x20) & ~(0xfffu << 20)) | (0x555u << 20);
    GPIO_REG(0x00) = (GPIO_REG(0x00) & ~(0xffu << 8)) | (0xa9u << 8);
    SPI_REG(0x04) = 0;
    SPI_REG(0x00) = (1u << 2) | (1u << 3) | (1u << 8) | (1u << 9);
    SPI_REG(0x00) |= 1u << 6;
}
```

레지스터 오프셋 `0x08`은 상태, `0x0c`는 데이터, GPIO `0x18`은 BSRR입니다. 데이터 포트는 선언된 바이트 접근을 사용하고, CS는 PA4의 set/reset 쓰기로 제어합니다. `abort_spi()`의 APB2 리셋 비트12는 SPI1 리셋입니다. 이 포트의 초기화와 레지스터 접근은 Arm 대상으로 컴파일해 확인하며 실물 보드에서 실행한 결과는 아닙니다.

다음 함수는 네 번의 교환 중 첫 수신 바이트를 버립니다. 호출 전 `spi_f4_init()`을 한 번 실행하고 `spi_bus bus = {&spi_f4_io, false};`를 준비합니다. `id`는 세 바이트를 담을 수 있어야 하며, 실패했을 때는 기존 내용도 새 식별자로 사용하지 않습니다.

```c title="flash-id.c"
#include "spi-transaction.h"

spi_result read_flash_id(spi_bus *bus, uint8_t id[3]) {
    const uint8_t tx[4] = {0x9f, 0, 0, 0};
    uint8_t rx[4];
    spi_result r = spi_transfer(bus, tx, rx, 4, 0, 10000);
    if (r == SPI_OK) {
        id[0] = rx[1]; id[1] = rx[2]; id[2] = rx[3];
    }
    return r;
}
```

## 화면과 센서 글이 쓰는 한 바이트 함수

`spi_transfer()`는 CS와 한 묶음입니다. 그런데 Part 5의 화면은 바이트 사이에 명령·데이터 구분 핀을 바꾸고, SD 카드는 응답이 올 때까지 `0xFF`를 계속 보냅니다. 이런 장치에서는 호출자가 CS를 직접 올리고 내리면서 한 바이트씩 주고받는 편이 맞습니다. [5-06](/blog/embedded/modern-recipes/part5-06-spi-oled), [5-07](/blog/embedded/modern-recipes/part5-07-tft-display), [5-08](/blog/embedded/modern-recipes/part5-08-environmental-sensors), [5-13](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs)이 부르는 두 함수를 `spi-f4.c` 위에 얹습니다.

```c title="spi-byte.c"
#include "spi-transaction.h"

#define SPI1_CR1 (*(volatile uint32_t *)0x40013000u)
extern const spi_io spi_f4_io;
void spi_f4_init(void);

/* br: SPI_CR1.BR, SCK = PCLK2 / 2^(br+1) */
void spi_init_master(uint32_t br) {
    spi_f4_init();                          /* pins, mode 0, CS high */
    SPI1_CR1 &= ~(1u << 6);                 /* SPE off before changing BR */
    SPI1_CR1 = (SPI1_CR1 & ~(7u << 3)) | ((br & 7u) << 3);
    SPI1_CR1 |= 1u << 6;
}

uint8_t spi_xfer8(uint8_t b) {
    while (!(spi_f4_io.status() & SPI_TX_READY)) { }
    spi_f4_io.put8(b);
    while (!(spi_f4_io.status() & SPI_RX_READY)) { }
    return spi_f4_io.get8();
}
```

`spi_xfer8()`에는 대기 한도가 없습니다. SPI 클록이 꺼져 있으면 여기서 영원히 멈춥니다. 마스터는 스스로 클록을 만들기 때문에 장치가 빠져 있어도 `RXNE`는 서고, 그때는 멈추지 않고 의미 없는 값을 받습니다. 멈추면 안 되는 제품 코드에서는 앞의 `spi_transfer()`처럼 한도를 두고 실패를 돌려줍니다. 호출자는 CS를 올리기 전에 `BSY`가 0이 됐는지도 직접 확인해야 합니다.

## 계약 모델과 QEMU 결과를 구분해서 봅니다

저장소 루트에서 아래 명령을 실행합니다. 호스트 C 컴파일러, Arm GNU GCC·objdump, `qemu-system-arm`이 필요합니다. `ARM_TOOLCHAIN_BIN`으로 Arm 도구의 `bin` 경로를 지정할 수 있으며, 기준 도구는 Arm GNU 14.2.Rel1입니다. QEMU는 11.1.4와 11.2.0의 결과가 달라 둘 다 적습니다.

```bash
node scripts/verify-modern-recipes-spi-driver.mjs
```

스크립트는 위 다섯 파일을 그대로 추출합니다. `spi-byte.c`는 Arm 대상으로 컴파일되는지만 봅니다. 따로 QEMU `netduinoplus2`에서 `spi_init_master(0)`부터 `spi_init_master(7)`까지 불러, `SPI_CR1`이 `0x344`부터 `0x37c`까지 8씩 늘어나는 것(BR 필드만 바뀜)을 확인했습니다. 호스트의 계약 모델은 데이터 레지스터 읽기가 새 전송을 일으키지 않고, 읽을 때 수신 상태를 지운다는 동작을 구현합니다. 상태 플래그를 지연시키거나 고정하고, 선택된 구간·송신 값·수신 소비·중단 호출을 기록해 전송 로직을 검사합니다. 이 모델의 통과는 보드 통신이나 전기적 타이밍 검증과 다릅니다.

| 검사 | 판정할 조건 |
| --- | --- |
| ID 응답 두 종류 | 명령+더미 네 바이트가 한 CS 구간에 있고 첫 수신 값을 버립니다. |
| 읽기 전용·쓰기 전용·같은 버퍼 송수신 | 더미 생성과 수신 소비가 빠지지 않습니다. |
| `TXE`·`RXNE`·`BSY` 고정과 오류 주입 | 제한 안에서 실패하고 중단 뒤 재사용을 차단합니다. |
| 상태 읽기 예산의 마지막 허용 횟수 | 정확히 충분하면 성공하고 한 번 부족하면 실패합니다. |
| `BSY` 확인을 제거한 비교 빌드 | 정상 종료에서 CS를 너무 일찍 올린 것을 모델이 잡아야 합니다. |

QEMU 실험은 별도 관찰입니다. `netduinoplus2`에서 SPI 주소만 `0x40015400`으로 바꾸고 `w25q32` 모델을 연결합니다. 이 주소는 F407 SPI1 주소의 검증이 아니며, GPIO CS도 플래시 모델의 선택 입력에 연결하지 않습니다. 따라서 CS가 프레임을 실제로 구분하는지 이 실행으로 확인할 수 없습니다.

QEMU 11.1.4에서는 명령과 더미를 네 번 쓰고 네 번 읽는 실행에 플래시 전송 trace가 8번 기록되고, 정상 식별자 `ef 40 16` 대신 `16 00 00`이 나왔습니다. 데이터 레지스터를 읽지 않고 네 번 쓰기만 하는 진단에서는 trace가 4번입니다. 전송 함수가 `SPI_OK`를 반환하는 것과 장치 응답이 기대대로 맞는 것은 다릅니다. 원인은 드라이버가 아니라 QEMU의 SPI 모델이었습니다. 11.1.4의 모델은 데이터 레지스터를 읽을 때도 전송을 한 번 더 일으켰습니다.

QEMU는 이 동작을 [2026년 11월에 고쳤습니다](https://github.com/qemu/qemu/commit/df6cdfb3c3). 같은 코드를 11.2.0에서 실행하면 전송 trace는 4번이고 식별자도 `ef 40 16`으로 나옵니다. 11.1.4에서 응답을 맞추려고 받는 위치를 옮겼다면, 실제 보드와 새 QEMU에서는 오히려 틀린 드라이버가 됐을 것입니다. 에뮬레이터의 결과가 데이터시트와 다르면 드라이버를 고치기 전에 전송 횟수부터 셉니다.

작업 폴더에는 추출 소스·호스트 결과·Arm 역어셈블리·QEMU trace와 해시를 남깁니다. 정상 CS 종료는 호스트 모델로, 바이트 접근은 Arm 생성 코드로, QEMU 모델의 전송 횟수와 응답은 실제 trace로 각각 확인합니다. 실제 보드의 SCK·CS 타이밍과 오버런·리셋 복구는 여전히 별도 확인 대상입니다.

## 다음 드라이버로 이어가기

SPI에서는 한 바이트의 교환뿐 아니라 명령 전체의 CS 경계와 실패 후 상태를 관리해야 합니다. 다음 [I2C 드라이버 편](/blog/embedded/modern-recipes/part4-09-i2c-driver)에서는 시작·반복 시작·응답 거절 같은 상태 전이를 다룹니다. 이번에 구분한 정상 종료와 오류 중단, 제한된 대기를 다른 버스에서도 적용하는 자리입니다.

## 관련 항목

- [DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — CPU가 바이트마다 처리하던 전송을 DMA로 옮길 때의 컨트롤러 설정을 확인합니다.
- [MMIO 접근 검증](/blog/embedded/performance-engineering/part3-07-mmio) — 접근 폭과 읽기 부작용을 실제 장치 모델에서 구분합니다.
