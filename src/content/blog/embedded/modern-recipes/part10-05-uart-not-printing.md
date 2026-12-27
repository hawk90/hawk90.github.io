---
title: "UART 안 찍힐 때 — Bare-metal 체크리스트"
slug: "embedded/modern-recipes/part10-05-uart-not-printing"
date: 2026-04-19T09:04:00
description: "UART 터미널에 한 글자도 안 나올 때 길을 네 구간으로 나눠 끊긴 곳을 찾습니다. TX와 RX를 이어 PC 쪽을 확인하고, HAL의 반환값과 레지스터, 핀 토글, printf의 줄바꿈과 _write까지 차례로 가립니다."
series: "Modern Embedded Recipes"
seriesOrder: 115
tags: [recipes, uart, debugging, bare-metal]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **한 글자도 안 나오면 PC 쪽부터 확인하고 보드 쪽으로 거슬러 올라갑니다.** 변환기의 TX와 RX를 이어 보면 PC 쪽이, `HAL_UART_Transmit()`의 반환값과 레지스터를 보면 USART가, 핀을 1초마다 뒤집어 보면 전선이 살아 있는지 갈립니다.

## 어떤 상황에서 쓰나

새 보드에 펌웨어를 굽고 터미널을 열었습니다. 첫 줄로 `hello`가 나와야 하는데 화면이 비어 있습니다. 펌웨어가 안 도는 것일 수도 있고, 핀 설정이 빠졌거나 전선이 뒤바뀌었거나, PC에서 다른 포트를 열었을 수도 있습니다. 어느 쪽이든 화면은 똑같이 비어 있습니다.

이 글의 질문은 **글자가 어디까지 갔는가**입니다. 예로 드는 구성은 STM32F407의 USART1(TX는 PA9, RX는 PA10), 115200 baud, USB-UART 변환기입니다. 코드는 ST HAL v1.8.6을 씁니다. 코드는 컴파일했고 HAL이 쓰는 레지스터 값과 `printf`의 동작은 CPU 에뮬레이터에서 확인했습니다. 실제 보드에서는 실행하지 않았습니다.

글자가 나오기는 하는데 깨진다면 [맨 뒤의 표](#글자는-나오는데-깨진다면)로 바로 갑니다. 보드가 켜지지도 않는 것 같으면 [10-06](/blog/embedded/modern-recipes/part10-06-boot-failure)이 먼저입니다.

## 글자가 지나는 길을 넷으로 나눕니다

`printf`로 찍은 글자는 아래 길을 지나 화면에 닿습니다. 네 점검은 서로 다른 구간을 맡습니다.

![printf에서 HAL, USART1, PA9 핀, 전선, 변환기, PC 터미널로 이어지는 길. 점검 1은 변환기와 PC, 점검 2는 HAL과 USART1, 점검 3은 핀과 전선, 점검 4는 printf를 확인함](/images/blog/modern-recipes/diagrams/part10-05-tx-path.svg)

번호는 확인하기 쉬운 순서입니다. 점검 1은 보드 없이 1분이면 끝나고, 여기서 걸리면 펌웨어를 아무리 고쳐도 소용이 없습니다. 고장이 둘 이상일 수도 있으므로, 하나를 고쳤는데도 조용하면 다음 점검으로 넘어갑니다.

## 점검 1: 변환기의 TX와 RX를 잇습니다

변환기를 보드에서 떼고, 변환기의 TX와 RX 핀을 점퍼선으로 서로 잇습니다. 터미널에서 친 글자가 변환기를 한 바퀴 돌아오게 하는 것입니다. pyserial(`pip install pyserial`)에 들어 있는 `miniterm`은 친 글자를 스스로 보여 주지 않으므로, 화면에 보이는 글자는 돌아온 글자입니다.

```bash
python3 -m serial.tools.list_ports                     # find the adapter
python3 -m serial.tools.miniterm /dev/ttyUSB0 115200   # 8N1, no flow control
```

포트 이름은 변환기와 운영체제에 따라 `/dev/ttyACM0`, `/dev/cu.usbserial-…`, `COM3`처럼 다릅니다.

| 결과 | 뜻 | 다음 |
|---|---|---|
| 글자가 보이고, 점퍼를 빼면 안 보임 | 포트, 드라이버, 변환기가 정상 | 점검 2 |
| 포트가 열리지 않음 | 권한이 없거나 다른 프로그램이 사용 중 | 오류 메시지대로 고침 |
| 열리는데 글자가 안 보임 | 다른 포트를 열었거나 변환기, 점퍼, 드라이버의 문제 | 변환기를 뽑았다 꽂으며 목록에서 사라지는 포트를 찾음 |
| 점퍼를 빼도 글자가 보임 | 터미널이 친 글자를 스스로 보여 줌(local echo) | echo를 끄고 다시 |

보내는 쪽과 받는 쪽이 같은 변환기라 속도를 잘못 골라도 글자는 돌아옵니다. 이 점검은 baud가 맞다는 증거는 아닙니다.

### 다시 연결할 때 볼 것

보드에 다시 이을 때는 전원을 끄고 세 가지를 확인합니다.

- **교차:** 보드의 TX는 변환기의 RX로 갑니다. 핀 이름은 각 장치가 자기 기준으로 붙인 것이라, 같은 이름끼리 이으면 출력끼리 부딪칩니다. 라벨의 기준이 모호하면 변환기 문서를 봅니다.
- **GND:** 받는 쪽은 신호의 전압을 자기 GND를 기준으로 읽습니다. TX 한 가닥만 이으면 기준이 없습니다.
- **전압:** 변환기의 신호가 3.3 V인지 봅니다. 5 V 신호를 PA10에 넣어도 되는지는 핀의 조건을 따져야 합니다([1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals)).

> ⚠️ RS-232 포트의 신호는 MCU 핀에 직접 잇지 않습니다. 신호 전압이 MCU의 허용 범위를 넘습니다. 사이에 RS-232 트랜시버가 있어야 합니다.

보드에 달린 USB 커넥터로 시리얼을 받는다면, 그 USB가 **어느 USART에 이어졌는지**도 회로도에서 봅니다. Nucleo-F446RE에서 Zephyr는 콘솔을 USART2(PA2·PA3)에 둡니다([Zephyr 보드 문서](https://docs.zephyrproject.org/4.0.0/boards/st/nucleo_f446re/doc/index.html)). 이런 보드에서 USART1로 보내면 점검 2를 깨끗하게 통과하고도 화면은 비어 있습니다.

## 점검 2: HAL이 무엇을 돌려줬는지 봅니다

이번에는 `printf`를 빼고 HAL을 직접 부릅니다. 인터럽트와 DMA도 쓰지 않습니다. 그래야 틀릴 수 있는 곳이 가장 적습니다.

```c title="uart_probe.c"
#include "stm32f4xx_hal.h"

UART_HandleTypeDef huart1;
volatile int tx_result = -1;              /* -1: HAL_UART_Transmit() never returned */

void HAL_UART_MspInit(UART_HandleTypeDef *huart)
{
    if (huart->Instance != USART1) return;
    __HAL_RCC_USART1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitTypeDef gpio = {
        .Pin = GPIO_PIN_9 | GPIO_PIN_10,  /* PA9 = TX, PA10 = RX */
        .Mode = GPIO_MODE_AF_PP, .Pull = GPIO_PULLUP,
        .Speed = GPIO_SPEED_FREQ_HIGH, .Alternate = GPIO_AF7_USART1,
    };
    HAL_GPIO_Init(GPIOA, &gpio);
}

int uart_probe(void)
{
    static const uint8_t msg[] = "hello\r\n";
    huart1.Instance = USART1;
    huart1.Init = (UART_InitTypeDef){
        .BaudRate = 115200, .WordLength = UART_WORDLENGTH_8B,
        .StopBits = UART_STOPBITS_1, .Parity = UART_PARITY_NONE,
        .Mode = UART_MODE_TX_RX, .HwFlowCtl = UART_HWCONTROL_NONE,
        .OverSampling = UART_OVERSAMPLING_16,
    };
    (void)HAL_UART_Init(&huart1);         /* fails only for a NULL handle */
    tx_result = HAL_UART_Transmit(&huart1, msg, sizeof msg - 1, 100);
    return tx_result;
}
```

`main()`에서 `HAL_Init()`과 클록 설정 다음에 `uart_probe()`를 부릅니다. 잠시 뒤 디버거로 멈추고 `print tx_result`를 봅니다. 연결 방법은 [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)에 있습니다. 디버거가 없으면 이 값에 따라 LED를 깜빡이는 횟수를 달리합니다.

| `tx_result` | 뜻 | 다음에 볼 곳 |
|---|---|---|
| -1 | 이 줄에 오지 못했거나, 불렀는데 돌아오지 않음 | `backtrace`로 멈춘 곳. SysTick이 멈췄다면 시간 초과도 오지 않음 |
| 0 (`HAL_OK`) | USART가 다 보냈다고 알림. **핀은 확인하지 않음** | 아래 레지스터 표, 점검 3 |
| 1 (`HAL_ERROR`) | 보낼 길이가 0이거나 버퍼가 `NULL` | 넘긴 인자 |
| 2 (`HAL_BUSY`) | 핸들이 준비 상태가 아님 | `HAL_UART_Init()`을 불렀는지, 앞선 인터럽트·DMA 전송이 끝났는지 |
| 3 (`HAL_TIMEOUT`) | 100 ms 안에 송신이 끝나지 않음 | 아래 레지스터 표 |
| 그 밖의 값 | 시작 코드가 변수를 초기화하기 전에 멈춤 | [10-06](/blog/embedded/modern-recipes/part10-06-boot-failure) |

RAM의 내용은 리셋해도 남습니다. 시작 코드에서 멈췄는데도 지난번에 실행한 0이나 -1이 보일 수 있습니다. 의심스러우면 디버거에서 `set var tx_result = 99`를 하고 리셋합니다. 여전히 99라면 변수를 초기화하는 코드까지 가지 못한 것입니다.

`HAL_OK`를 "핀으로 나갔다"로 읽으면 안 됩니다. 이 함수는 상태 레지스터의 `TXE`(다음 바이트를 써도 됨)와 `TC`(송신이 끝남) 두 비트만 기다립니다. 핀이 USART에 이어졌는지는 보지 않습니다([v1.8.6 `HAL_UART_Transmit()`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Src/stm32f4xx_hal_uart.c#L1135)).

`HAL_TIMEOUT`에는 예외가 하나 있습니다. 시간은 메시지 전체에 적용되므로 100 ms로는 115200 baud에서 약 1,150바이트까지만 보낼 수 있습니다. 더 긴 메시지라면 회로가 정상이어도 3이 나옵니다. 3이 나왔다고 같은 메시지를 처음부터 다시 보내면 앞부분이 두 번 찍힐 수 있습니다. 시간 초과 전까지의 글자는 이미 나갔기 때문입니다.

### 레지스터 여섯 개를 읽습니다

0이나 3이 나왔다면 멈춘 상태에서 설정을 읽습니다. 코드에 적은 것이 아니라 칩에 들어간 값을 보는 것입니다. 상태 레지스터 바로 다음의 `DR`은 읽으면 받은 바이트가 사라지므로 건너뜁니다.

```text
(gdb) x/1wx 0x40023844        # RCC_APB2ENR
(gdb) x/1wx 0x40023830        # RCC_AHB1ENR
(gdb) x/1wx 0x40020000        # GPIOA_MODER
(gdb) x/1wx 0x40020024        # GPIOA_AFRH
(gdb) x/4wx 0x40011008        # USART1: BRR CR1 CR2 CR3
```

| 레지스터 | 볼 비트 | 정상 | 다르면 |
|---|---|---|---|
| `RCC_APB2ENR` | 4 | 1 | USART1의 클록이 꺼짐 |
| `RCC_AHB1ENR` | 0 | 1 | GPIOA의 클록이 꺼짐 |
| `GPIOA_MODER` | 19:18 | `10` | PA9가 alternate function이 아님 |
| `GPIOA_AFRH` | 7:4 | `7` | PA9가 USART1이 아닌 다른 주변장치에 연결됨 |
| `USART1_CR1` | 13, 3 | 둘 다 1 | `UE`(USART 켜기)나 `TE`(송신기 켜기)가 빠짐 |
| `USART1_CR3` | 9 | 0 | `CTSE`가 켜져 CTS 핀이 0이 될 때까지 보내지 않음 |

위 코드가 정상으로 끝나면 모델에서 `MODER`는 `0xa8280000`, `AFRH`는 `0x00000770`, `CR1`은 `0x0000200c`, `CR3`은 0입니다. 다른 핀을 더 설정했다면 `MODER`와 `AFRH`의 나머지 자리는 달라집니다. `BRR`은 USART1로 가는 클록이 84 MHz일 때 `0x2d9`(729)입니다. 이 값이 다르면 조용한 것이 아니라 글자가 깨지는 원인이 됩니다.

### 클록과 핀이 모두 꺼져 있다면

`RCC_APB2ENR`의 4번 비트가 0이면 `HAL_UART_MspInit()`이 불리지 않은 것부터 의심합니다. 이 비트는 USART1만의 것이라 믿을 수 있습니다. `RCC_AHB1ENR`의 0번 비트는 LED처럼 GPIOA의 다른 핀을 쓰는 코드가 이미 1로 만들었을 수 있습니다. 클록이 꺼진 주변장치에서 읽은 값은 근거로 쓰지 않습니다. 4번 비트가 0이면 `USART1_CR1`과 `CR3`은, 0번 비트가 0이면 `GPIOA`의 두 값은 건너뜁니다. HAL은 이 함수의 빈 판을 weak 심벌로 갖고 있습니다. weak 심벌은 같은 이름의 함수가 있으면 자리를 내주는 기본 구현입니다. 그래서 이름을 `HAL_UART_MSPInit`처럼 한 글자만 틀려도 **경고 없이 빌드되고**, 빈 함수가 대신 불립니다.

위 코드의 이름을 이렇게 바꿔 보니 컴파일러도 링커도 말이 없었고, 모델에서 `RCC` 두 비트는 모두 0이었습니다. 함수 안의 `if`가 다른 USART를 가리키거나, 함수를 넣은 파일이 빌드에 빠졌을 때도 결과가 같습니다.

## 점검 3: 핀을 손으로 뒤집습니다

레지스터까지 정상인데 화면이 비어 있으면 핀에서 변환기까지의 길을 봅니다. 115200 baud의 신호는 멀티미터로 따라갈 수 없으니, 같은 핀을 1초마다 천천히 뒤집습니다.

> ⚠️ PA9를 출력으로 바꾸기 전에 변환기의 TX가 PA9에 물려 있지 않은지 확인합니다. 출력끼리 이어지면 전류가 크게 흐를 수 있습니다.

```c
/* Test only: PA9 as a plain output, 1 s high, 1 s low. */
void pin_test(void)
{
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitTypeDef gpio = { .Pin = GPIO_PIN_9, .Mode = GPIO_MODE_OUTPUT_PP };
    HAL_GPIO_Init(GPIOA, &gpio);
    for (;;) {
        HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_9);
        HAL_Delay(1000);
    }
}
```

멀티미터의 검은 리드는 **변환기의 GND**에, 빨간 리드는 **변환기의 RX 핀**에 댑니다. 보드 쪽에 대면 전선과 GND가 빠집니다.

| 변환기 RX에서 | MCU의 PA9에서 | 끊긴 곳 |
|---|---|---|
| 0 V와 3.3 V를 오감 | (잴 필요 없음) | 핀에서 변환기까지 이어져 있음. 터미널을 연 **뒤에** 글자를 보냈는지 봄 |
| 그대로 | 오감 | 전선, 커넥터, GND |
| 그대로 | 그대로 | 다른 핀을 재고 있거나, 납땜 불량이거나, 회로의 다른 부품이 핀을 붙잡고 있음 |

첫 줄은 부팅할 때 한 번만 찍는 펌웨어에서 자주 나옵니다. 글자가 나간 다음에 터미널을 열면 이미 지나간 글자는 보이지 않습니다. 터미널을 열어 둔 채 보드를 리셋하거나 `uart_probe()`를 1초마다 부릅니다.

둘째와 셋째 줄에서는 PA9를 잴 때 검은 리드를 보드의 GND로 옮깁니다. 둘 다 그대로라면 `pin_test()`까지 왔는지도 디버거로 확인합니다. `HAL_Delay()`에서 돌아오지 않으면 핀은 한 번만 바뀝니다.

1초마다 바뀌는 전압은 선이 이어졌다는 것만 증명합니다. 핀에 커패시터가 달려 있으면 이 점검은 통과하지만, 한 비트가 8.68 µs인 115200 baud의 파형은 뭉개집니다. PA9는 USB의 `OTG_FS_VBUS`로도 쓰는 핀입니다. USB 커넥터가 있는 보드라면 회로도에서 PA9에 커패시터나 다른 부품이 달렸는지 봅니다.

logic analyzer가 있다면 이 점검 대신 PA9와 변환기 RX를 함께 캡처합니다. `uart_probe()`를 반복해 부르면서 두 곳에 같은 파형이 보이는지 비교하면 됩니다. 신호를 푸는 방법은 [10-10](/blog/embedded/modern-recipes/part10-10-protocol-analyzer)에 있습니다.

## 점검 4: `hello`는 나오는데 `printf`만 조용하다면

여기까지 통과하면 `uart_probe()`의 `hello`가 화면에 나옵니다. 그런데도 `printf`가 조용하면 C 라이브러리와 HAL 사이를 봅니다. newlib의 `printf`는 글자를 버퍼에 모았다가 `_write()`로 넘깁니다. 그 `_write()`를 UART에 잇는 것은 개발자의 몫입니다.

```c
#include <errno.h>
#include "stm32f4xx_hal.h"
extern UART_HandleTypeDef huart1;

int _write(int fd, char *p, int n)
{
    if (fd != 1 && fd != 2) { errno = EBADF; return -1; }
    if (n <= 0) return 0;
    if (n > 1024) n = 1024;               /* 89 ms; newlib calls again for the rest */
    if (HAL_UART_Transmit(&huart1, (const uint8_t *)p, (uint16_t)n, 100) != HAL_OK) {
        errno = EIO;
        return -1;
    }
    return n;
}
```

`printf`가 돌아온 순간 `_write()`에 몇 바이트가 넘어왔는지 셌습니다. Arm GNU Toolchain 14.2.Rel1의 newlib-nano로 빌드해 Cortex-M4 명령을 에뮬레이터에서 실행한 결과입니다.

| 코드 | 빌드 | 넘어온 바이트 | 화면 |
|---|---|---:|---|
| `printf("boot ok\n")` | 위의 `_write()` | 8 | `boot ok` |
| `printf("waiting...")` | 위의 `_write()` | **0** | 아무것도 없음 |
| `printf("waiting...")` 뒤에 `fflush(stdout)` | 위의 `_write()` | 10 | `waiting...` |
| `printf("boot ok\n")` | `_write()`의 이름이 틀림 | **0** | 아무것도 없음 |
| `printf("temp=%.1f C\n", 23.5)` | 위의 `_write()` | 8 | `temp= C` |
| `printf("temp=%.1f C\n", 23.5)` | `-u _printf_float` 추가 | 12 | `temp=23.5 C` |

- **줄바꿈이 없으면 기다립니다.** newlib는 bare-metal의 표준 출력을 줄 단위로 모으게 설정합니다([`findfp.c`의 `stdout_init()`](https://sourceware.org/git/?p=newlib-cygwin.git;a=blob;f=newlib/libc/stdio/findfp.c;hb=refs/tags/newlib-4.4.0)). `\n`을 붙이거나 `fflush(stdout)`을 부릅니다. 처음에 `setvbuf(stdout, NULL, _IONBF, 0)`으로 버퍼를 끄면 늘 바로 나갑니다. 대신 `_write()`를 훨씬 자주 부릅니다.
- **이름이 틀리면 빈 함수가 불립니다.** `--specs=nosys.specs`로 링크하면 늘 실패하는 `_write()`가 들어갑니다. 이번에는 링커가 `_write is not implemented and will always fail`이라고 경고합니다. C++ 파일에 `extern "C"` 없이 적어도 이름이 달라져 같은 경고가 나옵니다.
- **`%f` 자리가 비면** newlib-nano의 실수 출력이 빠진 것입니다. 링크 옵션에 `-u _printf_float`를 더합니다. newlib의 README는 이것을 빼고 `%f`를 쓰면 정의되지 않은 동작이라고 적으므로, 자리만 비는 결과에 기대지 않습니다.

첫 항목은 죽은 위치를 찾을 때 사람을 속입니다. `printf("before init")` 다음에 멈추면 화면에는 그 앞의 줄까지만 보입니다. 그래서 고장이 실제보다 **앞에서** 난 것처럼 보입니다. 위치를 찾는 출력에는 꼭 `\n`을 붙입니다.

이 `_write()`는 한 태스크에서만 부르고 HAL tick이 도는 상황을 가정합니다. HardFault 핸들러나 인터럽트에서 `printf`를 부르는 용도로는 쓰지 않습니다. 여러 태스크가 함께 찍는 로그는 [10-11](/blog/embedded/modern-recipes/part10-11-logging-system)에서 다룹니다.

<details>
<summary>표를 만든 파일과 실행 방법</summary>

`wire`가 TX 핀을 대신하고, `main()`이 끝나는 순간 그 안을 봅니다. CPU 에뮬레이터 [Unicorn](https://www.unicorn-engine.org/) 2.1.4가 명령만 실행하므로 UART 하드웨어의 동작은 확인하지 못합니다.

```c title="out.c"
/* out.c: how many bytes have reached _write() when printf() returns? */
#include <stdio.h>
#include <string.h>

char wire[4096];                    /* stands in for the TX pin */
volatile int sent;
volatile float temp = 23.5f;

int _write(int fd, char *p, int n)  /* the real one calls HAL_UART_Transmit() */
{
    (void)fd;
    memcpy(wire + sent, p, (size_t)n);
    sent += n;
    return n;
}

int main(void)                      /* returns to the emulator, not to exit() */
{
#if TEST == 1
    printf("boot ok\n");
#elif TEST == 2
    printf("waiting...");
#elif TEST == 3
    printf("waiting...");
    fflush(stdout);
#elif TEST == 4
    printf("temp=%.1f C\n", (double)temp);
#endif
    return 0;
}
```

```text title="flat.ld"
ENTRY(main)
SECTIONS {
  . = 0x20000000;
  .text : { *(.text*) *(.rodata*) }
  .ARM.exidx : { *(.ARM.exidx*) }
  .data : { *(.data*) }
  .bss  : { *(.bss*) *(COMMON) . = ALIGN(8); end = .; }
}
```

```python title="run.py"
"""Run main() of a Cortex-M ELF on the Unicorn CPU emulator, then show wire[]."""
import subprocess, sys
from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
from unicorn.arm_const import UC_ARM_REG_SP, UC_ARM_REG_LR

RAM, SIZE = 0x20000000, 0x40000
STOP = RAM + SIZE - 16
elf = sys.argv[1]
sym = {}
for line in subprocess.check_output(["arm-none-eabi-nm", elf], text=True).splitlines():
    field = line.split()
    if len(field) == 3:
        sym[field[2]] = int(field[0], 16)
subprocess.check_call(["arm-none-eabi-objcopy", "-O", "binary", elf, elf + ".bin"])

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.mem_map(RAM, SIZE)
cpu.mem_write(RAM, open(elf + ".bin", "rb").read())
cpu.reg_write(UC_ARM_REG_SP, STOP - 16)
cpu.reg_write(UC_ARM_REG_LR, STOP | 1)
cpu.emu_start(sym["main"] | 1, STOP, count=5_000_000)
n = int.from_bytes(cpu.mem_read(sym["sent"], 4), "little")
print(f"{n:3d}  {bytes(cpu.mem_read(sym['wire'], n))!r}")
```

```bash
python3 -m venv venv && venv/bin/pip install unicorn==2.1.4
run() {
  arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O1 -Wall -nostartfiles -T flat.ld \
      --specs=nano.specs --specs=nosys.specs "$@" out.c -o out.elf
  venv/bin/python run.py out.elf
}
run -DTEST=1
run -DTEST=2
run -DTEST=3
run -DTEST=1 -D_write=uart_write      # the name newlib does not know
run -DTEST=4
run -DTEST=4 -u _printf_float
```

`_close`, `_fstat`, `_isatty`, `_lseek`, `_read`가 구현되지 않았다는 링커 경고는 늘 나옵니다. 이 가운데 `_write`가 있는지만 봅니다.

</details>

## 인터럽트와 DMA는 그다음입니다

위 방식이 통과한 뒤에 `HAL_UART_Transmit_IT()`나 `_DMA()`로 바꿉니다. 바꾼 뒤에 조용해졌다면 전선과 핀은 이미 확인했으므로 새로 필요해진 것만 봅니다.

| 방식 | 더 필요한 것 | 빠졌을 때 |
|---|---|---|
| 인터럽트 | NVIC에서 USART1을 켬 | 첫 호출이 `HAL_OK`인데 한 글자도 안 나가고, 다음 호출은 `HAL_BUSY` |
| 인터럽트 | `USART1_IRQHandler()`가 `HAL_UART_IRQHandler()`를 부름 | 핸들러가 없으면 시작 코드의 기본 핸들러에서 멈춤([4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)) |
| DMA | 위의 둘에 더해 DMA stream 설정과 그 인터럽트 | 완료 인터럽트가 빠지면 첫 메시지만 나가고 다음 호출이 `HAL_BUSY` |

두 함수는 전송을 **시작만** 하고 돌아옵니다. 넘긴 버퍼가 지역 변수라면 다 나가기 전에 내용이 바뀔 수 있습니다. 세 방식의 구현은 [4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)에 있습니다.

같은 이유로 마지막 메시지가 잘리기도 합니다.

```c
printf("fatal: sensor missing\n");
NVIC_SystemReset();
```

앞의 `_write()`는 `TC`까지 기다리므로 안전합니다. 인터럽트나 DMA로 보내는 `_write()`라면 리셋이 먼저 일어납니다. 리셋 전에 소프트웨어 큐가 비고, DMA가 끝나고, `TC`가 1이 될 때까지 시간 제한을 두고 기다립니다. 큐가 남았는데 `TC`만 잠깐 1일 수도 있으므로 순서대로 봅니다.

## 글자는 나오는데 깨진다면

길은 이어졌고 약속이 다른 것입니다. 115200 baud의 한 비트는 8.68 µs, 8N1의 한 글자는 10비트라 86.8 µs입니다. logic analyzer로 가장 짧은 펄스의 폭을 잽니다.

| 비트 폭 | 볼 곳 |
|---|---|
| 8.68 µs가 아님 | 보내는 쪽의 클록과 `BRR`. 틀린 배수로 원인을 찾는 방법은 [1-02](/blog/embedded/modern-recipes/part1-02-clock-timing#배수로-원인-찾기) |
| 8.68 µs | 받는 쪽의 baud, 데이터 비트, 패리티. 그다음 GND와 배선 |

정상일 때의 오차도 계산해 둡니다. 84 MHz ÷ 729 = 115,226 baud이므로 목표보다 0.023% 빠릅니다. 여기에 양쪽 클록의 오차를 더한 값이 받는 쪽의 허용 범위 안이어야 합니다. 허용 범위를 계산하는 예는 [1-04](/blog/embedded/modern-recipes/part1-04-uart-hardware)에 있습니다.

글자는 맞는데 줄이 계단처럼 밀리면 터미널이 `\n`만으로는 줄 머리로 돌아가지 않는 것입니다. `\r\n`을 보내거나 터미널에서 받은 `\n`을 `\r\n`으로 바꾸는 옵션을 켭니다.

## QEMU에서는 나오는데 보드에서 조용하다면

QEMU에서 확인한 UART 코드라도 점검 2의 레지스터는 다시 봐야 합니다. QEMU 11.1.3의 [STM32F405 USART 모델](https://github.com/qemu/qemu/blob/v11.1.3/hw/char/stm32f2xx_usart.c)은 `DR`에 쓴 바이트를 곧바로 내보냅니다. `UE`와 `TE`를 확인하지 않고 클록 입력도 없습니다. GPIO는 [구현되지 않은 장치](https://github.com/qemu/qemu/blob/v11.1.3/hw/arm/stm32f405_soc.c)로만 등록되어 있습니다. 클록, 핀 설정, `TE`를 모두 빠뜨린 코드도 QEMU에서는 글자를 찍습니다.

## UART 없이 출력 보기

변환기가 없거나 핀을 다른 곳에 써야 한다면 디버그 프로브로 글자를 받을 수도 있습니다. CMSIS의 `ITM_SendChar()`로 쓴 글자가 SWO(Serial Wire Output) 핀으로 나옵니다. 설정은 [10-03의 "멈추지 않고 출력 보기"](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#멈추지-않고-출력-보기)에 있습니다. 이 출력은 USART를 거치지 않으므로, SWO에 글자가 보이면 펌웨어가 거기까지 돌았다는 증거도 됩니다.

## Semihosting — 디버거가 붙어 있을 때만

semihosting은 `BKPT 0xAB` 명령으로 디버거를 불러 입출력을 맡기는 방식입니다. 디버거가 없으면 이 명령을 받아 줄 곳이 없습니다. ARMv7-M 아키텍처 매뉴얼(DDI 0403, B1.5.14)에 따르면 halting debug가 꺼져 있고 DebugMonitor도 이를 처리할 수 없을 때 `BKPT`는 HardFault가 됩니다. 이때 `HFSR`의 `DEBUGEVT`가 1이 됩니다.

그래서 책상에서 잘 되던 펌웨어가 디버거를 뽑으면 첫 출력에서 멈춥니다. `--specs=rdimon.specs`로 링크했다면 `printf`도 semihosting으로 나갑니다. 배포할 빌드에서는 이 옵션을 빼고 앞의 `_write()`를 넣습니다.

## 정리

| 순서 | 점검 | 통과하면 |
|---:|---|---|
| 1 | 변환기의 TX와 RX를 이어 친 글자가 돌아오는지 | PC와 변환기는 정상 |
| 2 | `HAL_UART_Transmit()`의 반환값과 레지스터 여섯 개 | 클록, 핀 설정, 송신기는 정상 |
| 3 | PA9를 1초마다 뒤집어 변환기 RX에서 전압이 바뀌는지 | 핀에서 변환기까지 이어져 있음. 빠른 신호까지 보장하지는 않음 |
| 4 | `\n`을 붙인 `printf`가 `_write()`까지 오는지 | 펌웨어의 출력 경로도 정상 |

- `HAL_OK`는 USART가 다 보냈다는 뜻이고, 핀까지 나갔다는 뜻은 아닙니다.
- `HAL_UART_MspInit()`은 이름이 틀려도 경고 없이 빌드됩니다. `_write()`는 링커가 경고합니다.
- 위치를 찾으려고 찍는 `printf`에는 `\n`을 붙입니다. 없으면 고장이 실제보다 앞에서 난 것처럼 보입니다.

`tx_result`가 -1이거나 디버거로 봐도 `main()`에 닿지 못했다면 UART의 문제가 아닙니다. 다음 편 [부팅 안 될 때](/blog/embedded/modern-recipes/part10-06-boot-failure)에서 그 앞을 봅니다.

## 관련 항목

- [1-02: 클록과 타이밍](/blog/embedded/modern-recipes/part1-02-clock-timing): 글자가 깨질 때 틀린 배수로 클록 설정을 찾는 방법
- [4-07: UART 드라이버 구현](/blog/embedded/modern-recipes/part4-07-uart-driver): 폴링 다음 단계인 인터럽트와 DMA
- [10-11: 로깅 시스템](/blog/embedded/modern-recipes/part10-11-logging-system): 출력이 나온 뒤, 실행을 덜 늦추는 로그
