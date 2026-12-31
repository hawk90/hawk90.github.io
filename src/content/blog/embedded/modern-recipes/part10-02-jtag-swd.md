---
title: "JTAG·SWD 안 붙을 때 — 핀·전압·속도·세션 진단"
slug: "embedded/modern-recipes/part10-02-jtag-swd"
date: 2026-04-19T09:01:00
description: "프로브가 안 붙을 때 무엇을 보고 배선·속도·리셋·잠금·설정 오류를 가를지 정리합니다. SWD 타깃 모델에 고장을 하나씩 넣고 실제 OpenOCD를 붙여, 다섯 고장이 같은 오류 줄을 내는 것과 그것을 나누는 관찰을 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 112
tags: [recipes, jtag, swd, openocd, debug, brick]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"오류 문장만으로는 원인을 알 수 없습니다. 타깃 전압, DPIDR이 나오는지, 속도를 낮추거나 리셋을 잡았을 때 달라지는지를 차례로 봅니다."**

## 어떤 상황에서 쓰나

어제까지 붙던 보드에 새 펌웨어를 올렸더니 OpenOCD가 다음 한 줄만 남기고 끝납니다.

```text
Error: Error connecting DP: cannot read IDR
```

케이블이 빠졌는지, 클록이 너무 빠른지, 방금 올린 펌웨어가 디버그 핀을 가져갔는지, 칩이 잠겼는지 이 문장은 말해 주지 않습니다. 케이블만 여러 번 바꿔 끼우다 멀쩡한 보드를 버리는 일도 생깁니다. 이 글은 추가로 무엇을 보면 원인이 갈리는지를 다룹니다.

예제 칩은 STM32F405/407, 연결 방식은 SWD(Serial Wire Debug), 도구는 OpenOCD입니다. 고장 실험은 보드가 아니라 SWD 신호를 비트 단위로 흉내 낸 프로그램으로 했습니다. 전압과 파형은 측정하지 않았으므로 그 부분은 제조사 문서를 근거로 적습니다. SWD 패킷과 JTAG(Joint Test Action Group) 상태 머신의 구조는 [Embedded Debugging 2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight)에서 설명합니다.

## 핵심 개념 — 첫 질문은 DPIDR 읽기

프로브가 타깃에 처음 묻는 것은 DP(Debug Port)의 식별 레지스터 DPIDR입니다. DP는 칩 안에서 디버그 신호를 처음 받는 회로이고, 코어와 메모리는 그 뒤의 AP(Access Port)를 거쳐 만납니다. DPIDR이 읽혔다면 전원, 클록 선, 데이터 선, 핀 기능이 모두 한 번은 제대로 동작했다는 뜻입니다. 그래서 **DPIDR이 나왔는지**가 원인을 둘로 나누는 기준이 됩니다.

타깃은 요청을 받으면 3비트 응답 ACK를 먼저 보냅니다. 정상(OK)이면 선에 1, 0, 0이 차례로 나타나고 32비트 데이터가 이어집니다. 요청을 알아듣지 못한 타깃은 오류를 알리지 않습니다. Arm ADIv5 명세(IHI 0031G) B4.2.5절 *Protocol error response*는 이때 타깃이 응답하지 않고 선도 구동하지 않는다고 정합니다. 프로브는 아무도 구동하지 않는 선을 읽어 엉뚱한 비트를 얻습니다. ACK에는 OK 말고도, 아직 처리 중이니 다시 물으라는 WAIT와 앞선 접근에서 오류가 났다는 FAULT가 있습니다.

그 비트가 어떻게 보일지는 계산할 수 있습니다. 다음 프로그램은 DPIDR 읽기 요청 바이트를 만들고, 네 가지 상황에서 프로브가 읽을 값을 구합니다.

```c
// swd_reply.c
#include <stdint.h>
#include <stdio.h>

/* Request byte for a DP read, sent LSB first: start, APnDP, RnW, A2, A3, parity, stop, park */
static unsigned dp_read_request(unsigned addr)
{
    unsigned a2 = (addr >> 2) & 1u, a3 = (addr >> 3) & 1u;
    unsigned parity = 1u ^ a2 ^ a3;                 /* APnDP = 0, RnW = 1 */
    return 1u | 1u << 2 | a2 << 3 | a3 << 4 | parity << 5 | 1u << 7;
}

/* Level of the wire at bit n when the target answers OK (ACK 1,0,0) and then DPIDR */
static unsigned answer(int n, uint32_t dpidr)
{
    if (n < 0) return 1u;                           /* released line, pulled up */
    return n < 3 ? (n == 0) : (dpidr >> (n - 3)) & 1u;
}

static void show(const char *name, int lag, int stuck, uint32_t dpidr)
{
    unsigned ack = 0;
    uint32_t data = 0;
    for (int n = 0; n < 35; ++n) {
        uint32_t bit = stuck >= 0 ? (uint32_t)stuck : answer(n - lag, dpidr);
        if (n < 3) ack |= bit << n;
        else data |= bit << (n - 3);
    }
    printf("%-18s ack=%u data=%08x\n", name, ack, (unsigned)data);
}

int main(void)
{
    const uint32_t dpidr = 0x2BA01477u;             /* STM32F405/407 SW-DP */
    printf("DPIDR request byte 0x%02X\n", dp_read_request(0));
    show("good answer", 0, -1, dpidr);
    show("line stays high", 0, 1, dpidr);
    show("line stays low", 0, 0, dpidr);
    show("one clock late", 1, -1, dpidr);
    return 0;
}
```

```text
DPIDR request byte 0xA5
good answer        ack=1 data=2ba01477
line stays high    ack=7 data=ffffffff
line stays low     ack=0 data=00000000
one clock late     ack=3 data=574028ee
```

![DPIDR 읽기에서 프로브가 읽는 비트를 네 줄로 비교한 그림. 정상은 ACK 1 0 0과 0x2ba01477, 선이 높게 머물면 모두 1과 0xffffffff, 낮게 머물면 모두 0과 0x00000000, 응답이 한 클록 늦으면 ACK 1 1 0과 0x574028ee](/images/blog/modern-recipes/diagrams/part10-02-swd-first-answer.svg)

마지막 줄의 `0x574028ee`는 `0x2ba01477`을 왼쪽으로 한 비트 민 값입니다. 모두 0이거나 모두 1인 값은 답이 없었다는 뜻이지만, 밀린 DPIDR은 타깃이 답했는데 프로브가 한 클록 어긋난 때에 읽었다는 뜻입니다. 이때는 배선을 의심하기 전에 속도를 낮춰 봅니다.

## 고장을 하나씩 넣어 보기

같은 상황에서 OpenOCD가 실제로 무엇을 출력하는지 확인했습니다. OpenOCD의 `remote_bitbang` 드라이버는 핀을 직접 움직이는 대신 핀 동작을 TCP로 보냅니다. 그 반대편에 STM32F407의 SW-DP, AP 하나, 코어 레지스터 일부를 흉내 낸 Python 프로그램을 두고 고장을 하나씩 넣었습니다. 표의 읽기 보호는 Flash 내용을 디버거로 빼내지 못하게 막는 STM32의 설정입니다. Level 1은 Flash 접근만 막고, Level 2는 디버그 기능 자체를 끕니다.

OpenOCD는 0.12.0 이후의 개발 버전 소스(커밋 `8f919a9`)를 빌드했고, `target/stm32f4x.cfg`를 썼습니다. 이 드라이버는 클록 속도를 다루지 못하므로 `reset-start` 이벤트의 속도 설정만 비웠습니다. 그래서 속도를 낮췄을 때 붙는지는 이 실험으로 확인하지 못했습니다.

| 넣은 고장 | 원인을 가리키는 줄 | DPIDR 자리에서 읽은 값 | 리셋을 잡고 다시 |
| --- | --- | --- | --- |
| 없음 | 오류 없이 연결 | `2ba01477` | 연결됨 |
| SWDIO·SWCLK가 끊김 | `cannot read IDR` | `ffffffff` | 그대로 실패 |
| SWDIO와 SWCLK를 바꿔 꽂음 | `cannot read IDR` | `00000000` | 그대로 실패 |
| 응답이 한 클록 늦음 | `cannot read IDR` | `574028ee` | 그대로 실패 |
| 펌웨어가 SWD 핀을 GPIO 출력(0)으로 바꿈 | `cannot read IDR` | `00000000` | **연결됨** |
| 읽기 보호 Level 2 | `cannot read IDR` | `ffffffff` | 그대로 실패 |
| 읽기 보호 Level 1 | `Failed to read memory at 0x08000000` | `2ba01477` | 같은 자리에서 실패 |
| AP가 계속 WAIT로 답함 | `Could not find MEM-AP to control the core` | `2ba01477` | 같은 자리에서 실패 |
| STM32F1용 설정 파일을 씀 | `Cannot identify target as a STM32 family.` | `2ba01477` | 같은 자리에서 실패 |

**다섯 고장이 똑같은 오류 줄로 끝납니다.** 읽은 값에서는 한 클록 늦은 응답이 확실히 갈라집니다. 리셋을 잡고 다시 붙이면 GPIO로 바뀐 핀이 갈라집니다. 끊긴 선과 Level 2는 둘 다 답이 없으므로, 디버거 출력만으로는 구분할 수 없습니다.

`ffffffff`와 `00000000`의 차이는 참고만 합니다. 모델은 끊긴 SWDIO를 풀업이 1로 당기고, 바꿔 꽂은 선은 타깃 SWCLK 핀의 내부 풀다운이 0으로 당긴다고 가정했습니다. STM32F4의 내부 저항은 RM0090 Rev 23의 38.4.3절에 있는 대로지만, 프로브 쪽 저항이 다르면 값이 바뀔 수 있습니다.

GPIO로 바뀐 핀의 값도 펌웨어에 달려 있습니다. 4단계의 `break_swd()`처럼 출력으로 바꾸고 `ODR`을 건드리지 않으면 핀이 0을 내보냅니다. 같은 모델에서 핀을 입력으로 바꿨을 때는 `ffffffff`가 나왔습니다.

Level 2는 SWD가 전혀 응답하지 않는다고 두었고, 늦은 응답은 정확히 한 클록 밀린다고 두었습니다. 두 줄은 이 가정에서 나온 결과이며 실제 칩에서 측정한 값이 아닙니다.

읽은 값은 OpenOCD에 `-d3`을 주면 나옵니다.

```text
JUNK DP read reg 0 = 574028ee
```

`JUNK`는 ACK가 OK, WAIT, FAULT 중 무엇도 아니라는 표시입니다. 무엇을 찍는지는 프로브마다 다릅니다.

| 프로브 | 남는 줄 | 알 수 있는 것 |
| --- | --- | --- |
| J-Link (`-d3`) | `SWD ack not OK: 3 JUNK` | ACK 숫자. 앞 프로그램의 `ack` 값(7, 0, 3)과 비교 |
| CMSIS-DAP (`-d3`) | `SWD ack not OK @ 1 JUNK` | 정상 응답이 아니라는 것. 숫자는 ACK가 아니라 전송 횟수 |
| ST-Link (0.12.0) | `init mode failed (unable to connect to the target)` | 접속 실패 |

값이 보이지 않으면 로직 분석기로 SWCLK와 SWDIO를 잡습니다. 요청 바이트 `0xA5`(최하위 비트부터 1, 0, 1, 0, 0, 1, 0, 1) 다음 비트를 그림과 비교합니다.

## 진단 순서

바꾸기 쉬운 것부터 확인하도록 순서를 잡았습니다. 앞의 두 단계는 출력만 읽고, 그다음 두 단계는 명령 하나를 바꿉니다. 보드를 뜯거나 다른 장비가 필요한 일은 마지막입니다.

![연결 실패 진단 순서. 타깃 전압, SWD DPIDR 줄, 100 kHz 재시도, 리셋을 잡은 연결, 다른 보드로 교차 확인의 다섯 질문이 세로로 이어지고 각 질문 오른쪽에 의심할 원인이 적혀 있다](/images/blog/modern-recipes/diagrams/part10-02-attach-decision.svg)

J-Link를 쓴다면 OpenOCD를 거치지 않고 J-Link Commander로 같은 순서를 밟을 수 있습니다. 첫 출력의 `VTref`가 1단계이고, `-speed`가 3단계입니다.

```bash
JLinkExe -device STM32F407VG -if SWD -speed 100 -autoconnect 1
```

### 0. PC가 프로브를 여는가

`libusb_open() failed with LIBUSB_ERROR_ACCESS`처럼 USB 오류가 나오면 아직 타깃과 관계없는 단계입니다. Linux에서는 대개 권한 문제입니다. OpenOCD README는 소스에 있는 udev 규칙을 설치하고 사용자를 `plugdev` 그룹에 넣으라고 안내합니다.

```bash
sudo cp contrib/60-openocd.rules /etc/udev/rules.d/
sudo udevadm control --reload
sudo usermod -aG plugdev "$USER"
```

그룹은 다시 로그인해야 적용됩니다.

### 1. 타깃 전압이 나오는가

VTref는 타깃 보드의 전원 전압을 프로브에 알려 주는 핀입니다. SEGGER의 *J-Link Interface Description*에 따르면 J-Link는 이 전압으로 타깃에 전원이 있는지 확인하고, 입력을 판정할 기준과 출력 레벨을 정합니다. 보드의 VDD에서 직렬 저항 없이 연결해야 합니다.

OpenOCD는 ST-Link가 잰 값을 `Target voltage:` 줄로 출력하고, J-Link Commander는 VTref 값을 보여 줍니다. 0 V에 가까우면 뒤 단계는 의미가 없습니다. 멀티미터로 커넥터의 VTref와 GND 사이를 재서, 보드 전원이 없는지 VTref 선만 빠졌는지 나눕니다. 점퍼선으로 직접 이었다면 이때 5단계의 표를 보며 SWDIO, SWCLK, GND가 맞는 핀에 꽂혔는지도 확인합니다.

20핀 J-Link 커넥터의 19번은 반대로 프로브가 5 V를 *내보내는* 핀입니다(최대 300 mA). 3.3 V 보드의 VDD에 연결하면 안 됩니다.

### 2. DPIDR이 나오는가

타깃 전압이 정상이면 연결만 시도하고 끝내는 명령으로 확인합니다. 먼저 `openocd --version`으로 버전을 봅니다. 0.12.0의 `stlink.cfg`는 ST-Link의 상위 명령을 써서 DPIDR 줄이 나오지 않으므로, DP를 직접 다루는 `stlink-dap.cfg`를 씁니다. 0.12.0 이후의 개발 버전이라면 아래 명령들의 `stlink-dap.cfg`를 모두 `stlink.cfg`로 바꿉니다.

다른 프로브는 이 파일 이름만 바꿉니다. CMSIS-DAP는 `interface/cmsis-dap.cfg`이고, J-Link는 `interface/jlink.cfg` 바로 뒤에 `-c "transport select swd"`를 더합니다. 0.12.0의 J-Link 드라이버는 정해 주지 않으면 JTAG을 고르기 때문입니다.

```bash
openocd -f interface/stlink-dap.cfg -f target/stm32f4x.cfg -c "init; shutdown"
```

개발 버전으로 모델에 정상으로 붙었을 때의 출력은 다음과 같습니다. 0.12.0에서는 `DPv1`과 마지막 줄이 나오지 않습니다.

```text
Info : SWD DPIDR 0x2ba01477 DPv1
Info : [stm32f4x.cpu] Cortex-M4 r0p1 processor detected
Info : [stm32f4x.cpu] target has 6 breakpoints, 4 watchpoints
Info : [stm32f4x.cpu] Examination succeed
```

`SWD DPIDR` 줄이 없으면 3단계로 넘어갑니다. 줄이 있으면 코어를 멈추고 Flash까지 읽어 봅니다. `init`만으로는 읽기 보호 Level 1이나 틀린 설정 파일이 드러나지 않습니다. 앞의 표도 이 명령으로 얻었습니다.

```bash
openocd -f interface/stlink-dap.cfg -f target/stm32f4x.cfg \
  -c "init; reset halt; mdw 0x08000000 2; flash probe 0; shutdown"
```

`mdw`는 메모리를 32비트 단위로 읽고, `flash probe`는 칩의 품번을 확인합니다. 둘 다 Flash에 쓰지 않지만 `reset halt`는 보드를 리셋합니다. 여기서 실패하면 아래 「DPIDR은 나오는데 실패할 때」로 갑니다.

### 3. 속도를 낮추면 나오는가

SEGGER의 연결 문제 해결 문서는 100 kHz까지 낮춰 보라고 권합니다. 설정 파일이 속도를 정하므로 그 뒤에 적어야 덮어씁니다.

```bash
openocd -f interface/stlink-dap.cfg -f target/stm32f4x.cfg \
  -c "adapter speed 100" -c "init; shutdown"
```

100 kHz에서 붙으면 케이블 길이, GND 연결, 신호 품질이 원인 후보입니다. OpenOCD 개발 버전(커밋 `8f919a9`) 설명서의 *JTAG Speed* 절도 최대 디버그 클록이 PCB 배선이나 외부 어댑터 배선 때문에 데이터시트 값보다 낮아질 수 있다고 적습니다.

이때 `reset` 명령을 섞으면 결과가 헷갈립니다. `stm32f4x.cfg`는 `reset-start` 이벤트에서 2000 kHz, `reset-init` 이벤트에서 8000 kHz로 속도를 다시 정하기 때문에, 낮춰 둔 값이 사라집니다. 반대로 CPU 클록이 느린 것은 이 단계의 원인이 되지 않습니다. 같은 절은 ADIv5 이후의 디버그 회로가 자기 클록으로 동작하므로 디버그 클록이 CPU 클록보다 훨씬 높아도 된다고 설명합니다. CPU 클록의 1/6이라는 제한은 ARM7, ARM9, ARM11에 해당합니다. 0.12.0 설명서에는 이 제한이 대부분의 Arm 코어에 있다고 적혀 있지만, 개발 버전에서 이렇게 고쳐졌습니다.

### 4. 리셋을 잡은 채로는 나오는가

STM32F4의 SWDIO(PA13)와 SWCLK(PA14)는 리셋 직후 디버그 핀이지만, 펌웨어가 `GPIOA->MODER`를 고치면 일반 핀이 됩니다. 다음 `break_swd()`가 그 실수입니다. 포트 A 전체를 한 번에 초기화하면 이렇게 됩니다.

```c
// debug_pins.c
#include "stm32f407xx.h"

/* Keep the debug connection usable in Sleep and Stop mode */
void debug_keep_alive_in_low_power(void) {
    DBGMCU->CR |= DBGMCU_CR_DBG_SLEEP | DBGMCU_CR_DBG_STOP;
}

/* The mistake: PA13 (SWDIO) and PA14 (SWCLK) become push-pull outputs */
void break_swd(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    GPIOA->MODER = (GPIOA->MODER & ~((3u << (13 * 2)) | (3u << (14 * 2))))
                 | (1u << (13 * 2)) | (1u << (14 * 2));
}
```

이 펌웨어가 도는 동안에는 붙을 수 없지만, 리셋 중에는 코드가 돌지 않습니다. 부팅하자마자 저전력 모드로 들어가는 펌웨어도 같은 이유로 이 단계에서 붙을 수 있습니다. RM0090 38.4.4절은 시스템 리셋 동안 SWD와 JTAG이 함께 쓰는 디버그 핀(SWJ 핀)이 모두 디버그 기능으로 배정되고, 디버거가 리셋을 잡은 채로 접속해 첫 명령 전에 코어를 멈출 수 있다고 설명합니다. OpenOCD에서는 다음과 같이 합니다.

> ⚠️ 이 명령은 보드를 리셋하고 코어를 멈춥니다. 모터나 전력 회로가 연결돼 있다면 먼저 부하를 분리합니다.

```bash
openocd -f interface/stlink-dap.cfg -f target/stm32f4x.cfg \
  -c "reset_config srst_only srst_nogate connect_assert_srst" \
  -c "init; reset halt"
```

- `srst_only`는 보드에 nRESET 선만 연결됐다는 뜻입니다. OpenOCD는 칩 전체를 리셋하는 이 신호를 SRST라고 부릅니다. JTAG 회로만 리셋하는 nTRST는 TRST입니다.
- `srst_nogate`는 SRST가 걸린 동안에도 디버그 통신이 된다는 뜻입니다. `connect_assert_srst`를 쓰려면 필요합니다.
- `connect_assert_srst`는 접속하기 전에 SRST를 겁니다.

핀을 GPIO로 바꾸는 모델에 두 명령을 차례로 실행하면 결과가 이렇게 갈립니다.

```text
# init only
Error: Error connecting DP: cannot read IDR

# connect_assert_srst, then reset halt
Info : SWD DPIDR 0x2ba01477 DPv1
Info : [stm32f4x.cpu] Cortex-M4 r0p1 processor detected
[stm32f4x.cpu] halted due to debug-request, current mode: Thread
```

코어가 멈춰 있는 동안 고친 펌웨어를 씁니다. 멈추지 않고 실행시키면 핀이 다시 바뀌어 연결이 끊깁니다. 그래서 리셋 설정과 쓰기를 한 명령에 넣습니다.

```bash
openocd -f interface/stlink-dap.cfg -f target/stm32f4x.cfg \
  -c "reset_config srst_only srst_nogate connect_assert_srst" \
  -c "program firmware.elf verify reset exit"
```

`program`은 리셋해 코어를 멈춘 뒤 Flash를 지우고 쓰고, 확인한 다음 새 펌웨어를 실행합니다. 이 순서는 OpenOCD의 `startup.tcl`에서 확인했고, 모델에 Flash 쓰기가 없어 명령 자체는 실행하지 않았습니다.

**이 방법에는 nRESET 선이 꼭 필요합니다.** SWD는 데이터와 클록 두 선으로 통신하므로 nRESET 없이도 평소에는 붙습니다. 그래서 이 선이 빠져 있어도 모르고 지나치기 쉽습니다. 모델에서 nRESET 선만 끊고 같은 명령을 실행했더니 처음과 똑같이 `cannot read IDR`로 끝났습니다.

선이 없을 때는 두 가지 방법이 있습니다.

- **시스템 메모리로 부팅합니다.** BOOT0을 1, BOOT1을 0으로 두고 리셋하면 문제의 펌웨어가 돌지 않습니다. 시점을 맞출 필요가 없어 먼저 해 볼 만합니다.
- **리셋 버튼을 씁니다.** 버튼을 누른 채 명령을 실행하고, `SWD DPIDR` 줄이 나온 뒤에 놓습니다. 너무 일찍 놓으면 펌웨어가 핀을 다시 바꾸고, 너무 늦으면 코어가 멈추기를 기다리는 시간이 끝납니다. 여러 번 해야 할 수 있습니다.

### 5. 남는 것은 배선과 Level 2

여기까지 모두 실패했다면 같은 프로브와 케이블을 붙는 것이 확인된 보드에 연결합니다. 거기서도 안 되면 프로브나 케이블 문제입니다. 거기서는 붙는다면 원래 보드의 SWDIO와 SWCLK가 칩까지 이어졌는지 멀티미터로 확인합니다. SWD에서 연결할 핀은 다음과 같습니다.

| 신호 | J-Link 20핀 | Arm 10핀 Cortex Debug | STM32F405/407 |
| --- | --- | --- | --- |
| VTref | 1 | 1 | VDD |
| SWDIO | 7 | 2 | PA13 |
| SWCLK | 9 | 4 | PA14 |
| GND | 4~20 짝수 | 3, 5 | VSS |
| nRESET | 15 | 10 | NRST |
| SWO (선택) | 13 | 6 | PB3 |

JTAG로 쓸 때는 같은 자리가 TMS(SWDIO), TCK(SWCLK), TDO(SWO)이고, TDI(20핀의 5번, 10핀의 8번)가 더해집니다. 이름이 같은 핀끼리 연결하며, UART의 TX와 RX처럼 엇갈려 꽂지 않습니다.

GND로 보이는 핀도 문서를 확인하고 연결합니다. 10핀 커넥터의 9번은 Arm 문서에서 GNDDetect지만 [J-Link EDU Mini](https://kb.segger.com/J-Link_EDU_Mini)는 nTRST로 씁니다. 일부 J-Link 제품은 20핀의 짝수 핀 몇 개를 다른 용도로 예약해 두었습니다. 10핀 커넥터의 7번은 거꾸로 꽂지 못하게 핀을 빼 둔 자리입니다. 20핀 커넥터의 7번은 SWDIO이므로 혼동하지 않습니다.

배선이 멀쩡하면 RDP(Read Protection) Level 2를 의심합니다. RM0090 3.7.3절에 따르면 Level 2에서는 JTAG를 비롯한 디버그 기능이 꺼지고, RAM이나 시스템 부트로더로 부팅할 수도 없습니다. 이 점이 배선 문제와 구분할 단서가 됩니다. 4단계처럼 시스템 메모리로 부팅했을 때 부트로더가 UART로 응답한다면(USART1이면 PA9, PA10) Level 2가 아닙니다. 반대로 응답이 없다고 해서 Level 2로 확정되지는 않습니다. BOOT 핀과 UART 배선이 틀려도 응답이 없기 때문입니다. Level 2는 되돌릴 수 없으므로, 확정되면 칩을 바꿔야 합니다.

## DPIDR은 나오는데 실패할 때

DPIDR이 나왔다면 케이블은 그만 만지고 그다음 오류 줄을 읽습니다.

### Flash만 읽히지 않는다면 Level 1

```text
[stm32f4x.cpu] halted due to debug-request, current mode: Thread
Error: Failed to read memory at 0x08000000
```

연결과 정지는 되는데 Flash 주소를 읽을 때만 실패합니다. RM0090 3.7.3절은 Level 1에서 디버그 기능이 연결돼 있으면 Flash를 읽거나 쓰거나 지울 수 없고, 읽기에는 버스 오류가 난다고 적습니다.

| 레벨 | 옵션 바이트 RDP | 디버거로 보이는 모습 | 되돌리기 |
| --- | --- | --- | --- |
| 0 | `0xAA` | 제한 없음 | 해당 없음 |
| 1 | `0xAA`와 `0xCC`를 뺀 모든 값 | 연결됨, Flash 접근 실패 | 0으로 내리면 Flash 전체 삭제 |
| 2 | `0xCC` | 연결되지 않음 | 불가능 |

Level 1을 0으로 내리면 Flash와 백업 SRAM의 내용이 사라집니다. 펌웨어나 보정값을 살려야 한다면 해제 명령부터 치지 않습니다. Level 2를 쓰는 양산 스크립트는 개발 보드에서 실수로 돌리지 않도록 따로 둡니다.

### 코어를 찾지 못한다면 저전력

```text
Info : SWD DPIDR 0x2ba01477 DPv1
Error: [stm32f4x.cpu] Could not find MEM-AP to control the core
```

DP는 답했지만 코어와 메모리로 가는 AP가 응답을 끝내지 못했습니다. 모델에서는 AP가 WAIT만 돌려주게 해서 이 줄을 얻었습니다. 실제 보드에서 먼저 볼 것은 저전력 모드입니다. RM0090 38.16.1절은 디버거 연결에 코어 클록(FCLK, HCLK)이 필요하고, Sleep과 Stop에서 이를 유지하려면 `DBGMCU_CR`의 `DBG_SLEEP`, `DBG_STOP`을 미리 켜야 한다고 설명합니다. 실제 칩이 이 줄로 실패할지, DPIDR부터 실패할지는 보드에서 확인하지 않았습니다.

이미 잠든 보드에는 4단계의 방법으로 붙습니다. `stm32f4x.cfg`는 접속에 성공하면 세 저전력 디버그 비트를 스스로 켜므로, 그 뒤로는 연결이 유지됩니다. 디버거 없이 부팅한 보드에 나중에 붙어야 한다면 개발용 빌드에서 앞의 `debug_keep_alive_in_low_power()`를 부릅니다. 소비 전류가 늘어나므로 제품 빌드에는 넣지 않습니다.

### 붙었는데 Flash 드라이버가 거부하면 설정 파일

STM32F4 모델에 `target/stm32f1x.cfg`를 주면 다음과 같이 나옵니다.

```text
Info : SWD DPIDR 0x2ba01477 DPv1
Info : [stm32f1x.cpu] Cortex-M4 r0p1 processor detected
Info : [stm32f1x.cpu] Examination succeed
Info : device id = 0x10076413
Warn : Cannot identify target as a STM32 family.
```

SWD 접속은 설정 파일이 틀려도 성공합니다. DPIDR은 Arm이 만든 디버그 회로의 번호이지 STM32의 품번이 아니기 때문입니다. 칩을 구분하는 값은 `device id`의 아래 12비트입니다. RM0090의 `DBGMCU_IDCODE` 설명에서 `0x413`은 STM32F405/407/415/417, `0x419`는 STM32F42x/43x입니다. 설정 파일 이름이 `stm32f1x`인데 코어가 Cortex-M4로 나온 두 번째 줄에서도 이미 어긋남이 보입니다.

## 자주 하는 실수

- **리셋을 놓자마자 접속합니다.** NRST에 단 커패시터는 리셋이 풀리는 시간을 늦춥니다. DS8626 Rev 12의 6.3.17절은 0.1 µF를 권장 회로로 그리고 내부 풀업을 30~50 kΩ으로 적습니다. 이 풀업만으로 0.7 VDD까지 오르는 시간을 계산하면 0.1 µF에서 3.6~6.0 ms, 1 µF에서 36~60 ms입니다. `stm32f4x.cfg`는 `adapter srst delay 100`으로 100 ms를 기다리므로 그대로 두면 되고, 이 값을 줄였다면 커패시터부터 확인합니다.
- **`reset-init` 핸들러를 다시 정의해 속도만 바꿉니다.** 같은 이벤트에 핸들러를 새로 정의하면 원래 있던 PLL 설정까지 사라집니다. 원래 내용을 옮겨 온 뒤 고칩니다.
- **디버그 핀을 바꾸는 코드를 `main()` 첫 줄에 둡니다.** SEGGER는 개발하는 동안 애플리케이션 코드 앞에 1초 지연을 두라고 권합니다. 문제가 되는 코드가 돌기 전에 프로브가 코어를 멈출 시간이 생깁니다.

## 정리

- 모델 실험에서 `cannot read IDR`은 끊긴 선, 바꿔 꽂은 선, 한 클록 늦은 응답, GPIO로 바뀐 핀, RDP Level 2에서 똑같이 나왔습니다.
- 타깃 전압을 확인한 뒤 DPIDR이 나오는지로 원인을 둘로 나눕니다.
- DPIDR이 안 나오면 100 kHz, 리셋을 잡은 접속, 다른 보드와의 교차 확인 순서로 좁힙니다.
- DPIDR이 나오면 케이블이 아니라 읽기 보호, 저전력, 설정 파일을 봅니다.
- 리셋을 잡고 접속하려면 nRESET 선이 필요합니다. 보드를 설계할 때 디버그 커넥터에 넣어 둡니다.

다음 편은 [GDB 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)입니다.

## 관련 항목

- [10-01: 임베디드 디버깅 마인드셋](/blog/embedded/modern-recipes/part10-01-debug-mindset) — 한 번에 하나씩 바꿔 원인을 가르는 방법
- [10-03: GDB 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) — 연결된 뒤 GDB로 멈추고 읽는 방법
- [Embedded Debugging 2장: JTAG·SWD·CoreSight](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight) — SWD 패킷, JTAG 체인의 IR 길이, SWO와 ITM 설정
