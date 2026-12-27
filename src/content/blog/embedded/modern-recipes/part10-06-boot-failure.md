---
title: "임베디드 부팅 실패 진단 — 단계별 Isolation"
slug: "embedded/modern-recipes/part10-06-boot-failure"
date: 2026-04-19T09:05:00
description: "LED도 UART도 조용한 STM32F4 보드에 리셋 없이 디버거를 붙이고, 멈춘 pc의 주소로 원인을 나눕니다. 빈 플래시, BOOT 핀, 죽은 크리스털, 이름이 틀린 핸들러, 반복되는 리셋을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 116
tags: [recipes, debugging, boot]
topics: ["embedded"]
---

## 한 줄 요약

> **"조용한 보드는 먼저 리셋 없이 멈춰 세웁니다. 그때 CPU가 있던 주소가 원인의 절반을 말해 줍니다."**

## 어떤 상황에서 쓰나

STM32F407 보드에 새 펌웨어를 썼습니다. 쓰기와 검증은 성공했는데 LED도 UART도 반응이 없습니다. 손은 두 군데로 갑니다. 리셋 버튼을 여러 번 누르거나, `main()`의 코드를 다시 읽는 것입니다. 앞의 것은 증거를 지우고, 뒤의 것은 `main()`까지 왔다는 근거가 없습니다.

이 글의 질문은 하나입니다. **아무 출력도 없을 때 어디까지 갔는지 어떻게 알아낼까요?** 겉으로는 똑같이 조용한 펌웨어를 몇 가지 만들어, 멈춘 자리의 주소로 원인을 나눠 봅니다.

실험은 보드에서 한 것이 아닙니다. ST의 스타트업 파일과 HAL을 링크한 진짜 펌웨어를 만들고, CPU 모델(Unicorn 2.1.4) 위에서 벡터 테이블부터 실행했습니다. 클록 준비 비트와 인터럽트는 제가 만든 작은 Python 코드가 흉내 냅니다. 전기 쪽 이야기는 STM32F405/407 데이터시트(DS8626)와 매뉴얼(RM0090 Rev 23)이 근거입니다. 파일은 [글 끝](#실험에-쓴-파일)에 있습니다.

## 먼저 리셋하지 않고 멈춥니다

전원을 켜 둔 채 디버거를 붙이고 다음을 실행합니다. OpenOCD에서 `init`은 붙기만 하고, `halt`는 그 자리에서 멈춥니다. `reset`이라는 낱말이 어디에도 없어야 합니다.

```bash
openocd -f interface/stlink.cfg -f target/stm32f4x.cfg \
  -c "init; halt; mdw 0x08000000 2; mdw 0x40023800; mdw 0x40023874; shutdown"
```

IDE의 디버그 버튼은 설정에 따라 펌웨어를 다시 쓰거나 리셋한 뒤에 멈춥니다. 그러면 지금 멈춰 있던 자리는 사라집니다.

`mdw`는 메모리를 32비트씩 읽는 명령입니다. 첫 `mdw`가 `Failed to read memory`로 끝나면 플래시가 읽기 보호(RDP Level 1)된 칩일 수 있습니다. **보호를 풀면 플래시가 모두 지워지므로** 해제하기 전에 [10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd#flash만-읽히지-않는다면-level-1)를 봅니다. 이 한 번으로 네 가지를 얻습니다.

| 출력 | 무엇인가 | 어디에 쓰나 |
|---|---|---|
| `halt`가 찍는 `pc` | CPU가 실행하던 주소 | 아래 그림 |
| `halt`가 찍는 `xPSR`과 모드 | 예외 안이었는지, 어떤 예외인지 | 플래시 안에서 멈췄을 때 |
| `0x08000000`의 두 값 | 벡터 테이블의 첫 두 칸. 처음 쓸 스택 주소와 `Reset_Handler`의 주소 | `pc`가 이상할 때 |
| `0x40023800`, `0x40023874` | 클록 상태 `RCC->CR`, 리셋 원인 `RCC->CSR` | 클록 대기, 반복 리셋 |

![부팅 실패를 나누는 순서. 디버거가 붙지 않으면 전원과 SWD 배선, 코어가 멈추지 않으면 NRST를 본다. 멈췄으면 pc가 0xFFFFFFFE, SRAM, 시스템 메모리, 플래시 가운데 어디인지에 따라 벡터 테이블, BOOT 핀, 내 코드로 나뉜다](/images/blog/modern-recipes/diagrams/part10-06-where-is-pc.svg)

디버거로 멈추기까지 했다면 전원, 리셋 핀, SWD 배선은 적어도 지금은 동작한다는 뜻입니다. 그래서 멀티미터보다 디버거를 먼저 꺼냅니다. 붙지 않을 때만 [전기 점검](#디버거가-붙지-않거나-멈추지-않는다면)으로 내려갑니다.

## pc가 내 코드 밖에 있다면

### 0xFFFFFFFE: 벡터 테이블을 봅니다

Cortex-M은 리셋되면 벡터 테이블의 첫 칸을 스택 포인터에, 둘째 칸을 `pc`에 넣습니다. 지워진 플래시는 모든 비트가 1입니다. 그래서 플래시가 비어 있으면 둘 다 `0xFFFFFFFF`가 됩니다.

4 KB짜리 0xFF 파일을 QEMU 11.1.3의 STM32F405 보드 모델에 올리면 이렇게 됩니다. 출력은 필요한 줄만 줄여 옮겼습니다.

```bash
qemu-system-arm -M netduinoplus2 -nographic -monitor none -serial none \
  -device loader,file=blank.bin,addr=0x08000000 -d int,guest_errors
```

```text
Loaded reset SP 0xffffffff PC 0xffffffff from vector table
Taking exception 3 [Prefetch Abort] on CPU 0
...at fault address 0xfffffffe
...with CFSR.IACCVIOL
...BusFault with BFSR.STKERR
```

첫 명령을 읽는 것부터 실패했습니다. `IACCVIOL`은 실행할 수 없는 주소에서 명령을 읽으려 했다는 표시입니다. 예외로 들어가려고 레지스터를 스택에 저장하는 일도 실패했습니다(`STKERR`). HardFault 핸들러의 주소 역시 `0xFFFFFFFF`라서 갈 곳이 없습니다.

이렇게 오류를 처리하다가 또 오류가 나면 Cortex-M은 lockup이라는 상태로 들어가 같은 주소만 되풀이해서 읽습니다. ARMv7-M 매뉴얼(DDI 0403E.b)의 B1.5.15절이 이 경우를 정리합니다. `halt`로 멈추면 코어는 lockup에서 빠져나오고, `pc`는 `0xFFFFFFFE`로 읽힙니다.

lockup이라고 늘 이 주소인 것은 아닙니다. HardFault 핸들러는 있는데 그 안에서 또 오류가 났다면 `pc`는 오류를 낸 명령의 주소, 곧 플래시 안입니다. `xPSR`의 예외 번호가 3이고 `pc`가 핸들러의 무한 루프가 아닌 줄에 있다면 핸들러의 코드도 의심합니다. 위의 OpenOCD 명령은 lockup이었다고 따로 알려 주지 않습니다.

이제 `0x08000000`의 두 값을 봅니다. 부트로더가 따로 있는 제품이라면 여기에는 부트로더의 표가 있습니다. 지금 쓰는 표의 주소는 `mdw 0xE000ED08`로 읽는 `VTOR` 레지스터에 있습니다. 부트로더가 애플리케이션으로 넘어간 뒤라면 그 주소의 두 값도 같은 방법으로 봅니다.

| 두 값 | 뜻 | 할 일 |
|---|---|---|
| 둘 다 `ffffffff` | 그 자리에 펌웨어가 없음 | 다시 씁니다. 부트로더가 있는 제품이라면 부트로더가 지워졌는지 봅니다 |
| 첫 값이 `2000....`, 둘째 값이 `0800....`이고 홀수 | 정상으로 보임 | HardFault 핸들러의 주소(`0x0800000C`)도 확인합니다 |
| 그 밖의 값 | 표가 다른 자리에 링크됐거나 다른 파일을 씀 | [3-03](/blog/embedded/modern-recipes/part3-03-elf-format)의 방법으로 ELF를 봅니다 |

둘째 값이 홀수인 것은 정상입니다. 맨 아래 비트는 Thumb 명령을 쓴다는 표시이고, 실제 주소는 그 비트를 뺀 값입니다. 스택을 CCM RAM에 두었다면 첫 값은 `1000....`입니다.

### 0x1FFF....: ST의 부트로더가 돌고 있습니다

STM32F405/407은 리셋 뒤에 BOOT 핀을 읽어 어디서 시작할지 정합니다(RM0090 2.4절).

| BOOT1 | BOOT0 | 시작하는 곳 |
|:---:|:---:|---|
| 무관 | 0 | 플래시 |
| 0 | 1 | 시스템 메모리. ST가 넣어 둔 부트로더 |
| 1 | 1 | SRAM |

`pc`가 `0x1FFF0000`~`0x1FFF77FF`라면 내 펌웨어는 시작도 하지 않았습니다. 코드에는 잘못이 없습니다. BOOT0 핀의 전압을 잽니다. 점퍼가 꽂혀 있거나, 저항이 빠져 핀이 떠 있을 수 있습니다. 떠 있는 핀은 켤 때마다 다르게 읽힐 수 있어서 "가끔 안 켜지는 보드"를 만듭니다.

### 0x2000....: SRAM에서 시작했거나, RAM 함수입니다

BOOT0과 BOOT1이 모두 1이면 SRAM에서 시작합니다. 다만 [RAM에서 실행하는 함수(3-05)](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)를 쓰는 펌웨어라면 이 주소가 정상일 수 있습니다. ELF에서 이름이 찾아지는지로 구분합니다.

## pc가 내 코드 안에 있다면

주소를 함수 이름과 줄 번호로 바꿉니다. **보드에 쓴 바로 그 ELF**를 넣어야 합니다. 다시 빌드한 파일은 주소가 다를 수 있습니다.

```bash
arm-none-eabi-addr2line -spfie f1.elf 0x08000240
```

```text
clock_168mhz at main.c:27 (discriminator 1)
 (inlined by) main at main.c:71 (discriminator 1)
```

겉으로 똑같이 조용한 경우를 만들어 같은 방법으로 봤습니다. `f0.elf`가 정상 펌웨어이고, 나머지는 한 곳씩 틀립니다. "크리스털 정지"는 HSE(외부 크리스털로 만드는 클록)가 준비되지 않는 보드를 흉내 낸 것입니다.

| 펌웨어와 조건 | `pc` | `addr2line`이 말한 이름 | `xPSR` | `RCC->CR` |
|---|---|---|---|---|
| `f0`, 정상 | `080003ea` | `HAL_GetTick` | `81000000` | `03030083` |
| `f0`, 크리스털 정지 | `08000318` | `Error_Handler` | `21000000` | `00010083` |
| `f1`, 크리스털 정지. 제한 없이 기다리는 코드 | `08000240` | `clock_168mhz` | `41000000` | `00010083` |
| `f2`, 핸들러 이름이 틀림 | `08000b50` | `RTC_Alarm_IRQHandler` | `8100002c` | `03030083` |
| `f3`, `SystemInit()`이 비어 있음 | `08000b48` | `RTC_Alarm_IRQHandler` | `01000003` | `03030083` |

`RCC->CR`은 모델의 값입니다. 실제 칩에서는 15~8번 비트에 칩마다 다른 HSI 보정값이 들어 있어 `0001xx83`처럼 읽힙니다(7.3.1절). 이 두 자리는 비교하지 않습니다.

이름을 그대로 믿으면 안 되는 줄이 셋 있습니다.

### 클록에서 멈춤: 같은 고장, 다른 이름

둘째와 셋째 줄은 원인이 같은 죽은 크리스털입니다. 레지스터만 보고 짠 코드는 준비 비트를 기다리는 줄에서 멈춥니다. HAL은 100 ms를 기다리다 `HAL_TIMEOUT`을 돌려주고(`HSE_STARTUP_TIMEOUT`), 그 값을 본 코드가 `Error_Handler()`로 갑니다. **`Error_Handler()`는 원인이 아니라 도착지입니다.** 누가 불렀는지까지 봐야 합니다. 이 실험에서는 `addr2line`의 `-i`가 인라인된 `main.c:45`를 알려 줬습니다. 인라인되지 않았다면 GDB의 `bt`를 씁니다.

어디까지 됐는지는 `RCC->CR`이 말해 줍니다. 16번 비트 `HSEON`은 1인데 17번 비트 `HSERDY`가 0이면, 켜라고 했지만 준비되지 않았습니다. `00010083`이 그런 값입니다. 크리스털이 아니라 외부 발진기의 클록을 받는 보드라면 그 클록이 오는지, 18번 비트 `HSEBYP`가 1인지도 봅니다.

두 비트가 모두 1이면 클록은 들어오고 있습니다. 주파수까지 맞다는 뜻은 아닙니다. 8 MHz용 코드를 25 MHz 크리스털 보드에 쓰면 HSE는 준비되지만 PLL의 설정이 틀립니다. 25번 비트 `PLLRDY`를 보고, 코드의 `HSE_VALUE`와 PLL의 `M` 값을 크리스털에 적힌 숫자와 비교합니다. 셋 다 맞다면 그 뒤의 초기화 함수를 봅니다.

보드에서는 크리스털의 납땜과 부하 커패시터를 확인합니다. 값을 고르는 식은 [1-02](/blog/embedded/modern-recipes/part1-02-clock-timing)에 있습니다. STM32F4는 내부 클록 HSI로 시작하므로 크리스털이 죽어도 여기까지는 옵니다. HSI로 계속 돌며 오류를 알리게 만드는 코드는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)에 있습니다.

### Default_Handler: 표시된 이름은 우연입니다

`f2`와 `f3`에는 RTC를 쓰는 코드가 없습니다. 그런데 `addr2line`은 `RTC_Alarm_IRQHandler`라고 답했습니다. ST의 스타트업 파일은 만들지 않은 핸들러를 모두 `Default_Handler` 하나로 연결합니다. `f2.elf`에서 이 주소를 가진 이름은 91개였고, `addr2line`은 그중 하나를 골랐을 뿐입니다. 이름 뒤의 `startup_stm32f407xx.s:114`가 진짜 정보입니다. 무한 루프 한 줄입니다.

어떤 예외였는지는 `xPSR`의 아래 9비트에 있습니다. OpenOCD는 이 값을 풀어 `HardFault`나 `External Interrupt(28)`처럼 함께 찍습니다.

- **`f2`는 `0x2c`, 곧 44입니다.** 16을 빼면 28이고, `stm32f407xx.h`에서 28은 `TIM2_IRQn`입니다. 코드에는 `TIM2_IrqHandler`라고 적혀 있었습니다. 벡터 테이블이 찾는 이름은 `TIM2_IRQHandler`입니다. 컴파일러도 링커도 이 오타를 알리지 않았습니다.
- **`f3`은 3, HardFault입니다.** 이때는 예외 직전의 `pc`가 필요합니다. 스택에 저장된 일곱째 값이고, OpenOCD에서는 `halt`가 찍은 `msp` 주소로 `mdw <msp> 8`을 하면 나옵니다. 값은 `080002f6`, 곧 `main.c:80`의 실수 계산이었습니다. 이 펌웨어는 ST의 `system_stm32f4xx.c`를 빼고 빈 `SystemInit()`을 넣었습니다. FPU를 켜는 코드가 그 파일에 있습니다.

`msp`를 그대로 읽는 방법은 핸들러가 스택을 쓰지 않는 `Default_Handler`라서 통합니다. 직접 쓴 핸들러나 RTOS의 태스크에서 난 오류는 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)의 방법으로 찾습니다.

### HAL_GetTick: 정상일 수도 있습니다

첫 줄은 고장이 없는 펌웨어입니다. `HAL_Delay()`를 부르는 `main()`은 대부분의 시간을 기다리며 보내니, 아무 때나 멈추면 이 근처입니다. 그런데 시간이 멈춘 펌웨어도 같은 자리에서 돕니다. 시간이 흐르는지는 따로 봐야 합니다.

```bash
arm-none-eabi-nm app.elf | grep uwTick
```

나온 주소를 `mdw`로 읽고, `resume`한 뒤 잠시 있다가 다시 멈춰 읽습니다. 값이 늘었다면 `main()`은 잘 돌고 있습니다. 부팅 문제가 아니니 [10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing)로 갑니다. 그대로라면 SysTick 인터럽트가 돌지 않는 것입니다. `SysTick_Handler()`가 `HAL_IncTick()`을 부르는지, 인터럽트를 꺼 둔 채로 `HAL_Delay()`를 부르지 않았는지 봅니다. 뒤의 것은 OpenOCD에서 `reg primask`가 1로 나옵니다.

## 멈출 때마다 자리가 다르다면: 반복되는 리셋

앞의 명령은 코어를 멈춘 채 OpenOCD를 끝냅니다. 다시 실행해도 같은 `pc`가 나옵니다. 되풀이해서 보려면 OpenOCD를 켜 두고 다른 터미널에서 명령을 보냅니다.

```bash
openocd -f interface/stlink.cfg -f target/stm32f4x.cfg
```

```bash
telnet localhost 4444
```

`telnet`이 없으면 `nc localhost 4444`도 됩니다. 여기서 `resume`과 `halt`를 서너 번 되풀이합니다. 자리가 부팅 초반의 여러 곳으로 바뀐다면, 멈춘 것이 아니라 계속 다시 시작하는 중일 수 있습니다. 리셋의 원인은 `RCC->CSR`(`0x40023874`)의 위 8비트에 있습니다.

이 플래그는 전원을 끄거나 직접 지울 때까지 **쌓입니다.** 전원을 켠 뒤 한 번도 지우지 않았다면, NRST가 계속 눌리는 보드도 전원을 켰을 때의 `0e`로 읽힙니다. 그대로 표를 보면 멀쩡한 전원을 의심하게 됩니다. 처음 값을 적어 둔 뒤 24번 비트 `RMVF`에 1을 써서 지우고, 다음 리셋이 지나간 뒤에 다시 읽습니다.

```text
mdw 0x40023874
mmw 0x40023874 0x01000000 0
resume
```

몇 초 기다린 다음 이어서 칩니다.

```text
halt
mdw 0x40023874
```

위 8비트가 `00`이면 그사이에 리셋이 없었거나 펌웨어가 읽고 지운 것입니다. 값이 있으면 아래 표에서 찾습니다.

| 위 8비트 | 켜진 플래그 | 뜻 | 다음에 볼 곳 |
|---|---|---|---|
| `0e` | `PORRSTF`, `PINRSTF`, `BORRSTF` | 전원이 꺼졌다 켜짐. BOR를 켜지 않았다면 전압 강하도 포함 | 전원과 커넥터 |
| `06` | `PINRSTF`, `BORRSTF` | BOR를 켠 보드에서 전압이 잠깐 떨어짐 | 부하가 커지는 순간의 전원 |
| `24` | `IWDGRSTF`, `PINRSTF` | 워치독이 리셋함 | 아래의 시간 계산, 멈춘 코드 |
| `14` | `SFTRSTF`, `PINRSTF` | 코드가 리셋을 요청함 | `NVIC_SystemReset()`을 부르는 곳, HardFault 핸들러 |
| `44` | `WWDGRSTF`, `PINRSTF` | 윈도 워치독(WWDG)이 리셋함 | 너무 일찍 또는 너무 늦게 갱신하는 코드 |
| `84` | `LPWRRSTF`, `PINRSTF` | Stop·Standby에 들어가는 대신 리셋됨 | 저전력 모드로 들어가는 코드, option byte의 `nRST_STOP`·`nRST_STDBY` |
| `04` | `PINRSTF` | 외부 리셋 | NRST 회로, 디버거, 버튼 |
| `00` | 없음 | 지운 뒤 리셋이 없었음. 또는 부트로더나 펌웨어가 읽고 지움 | 더 기다려 봄. 펌웨어가 지우기 전에 값을 저장하는지 |

BOR(Brownout Reset)는 전압이 정한 값 아래로 내려가면 리셋하는 기능이고, 처음에는 꺼져 있습니다(5.2.2절). `0e`는 매뉴얼에 적힌 초기값입니다(7.3.21절). 나머지는 플래그 설명에서 이끌어 낸 조합이고 보드에서 읽은 값은 아닙니다.

**`PINRSTF`가 켜졌다고 외부 리셋은 아닙니다.** 칩 안에서 난 리셋도 NRST 핀을 0으로 만들기 때문입니다(7.1.2절). 다른 플래그가 하나도 없을 때만 외부 리셋으로 봅니다. 지우지 않고 읽으면 `2e`처럼 워치독과 전원이 함께 있기도 합니다. 전원을 켠 뒤 워치독 리셋이 난 경우입니다. 펌웨어가 스스로 원인을 정하는 함수는 [4-12](/blog/embedded/modern-recipes/part4-12-watchdog#reset-원인-확인)에 있습니다.

워치독이라면 시간 계산부터 다시 합니다. IWDG는 LSI라는 내부 클록으로 세는데, 이 클록은 보드마다 많이 다릅니다. DS8626 Rev 4 Table 34의 LSI는 최소 17, 대표 32, 최대 47 kHz입니다. 32 kHz로 계산해 100 ms로 맞춘 제한은 47 kHz인 칩에서 100 × 32 ÷ 47 = 68 ms가 됩니다. 초기화에 80 ms가 걸리는 펌웨어라면 어떤 보드는 켜지고 어떤 보드는 계속 리셋됩니다.

## 디버거가 붙지 않거나 멈추지 않는다면

여기서부터는 전기입니다. 전원을 끄고 하는 저항 측정을 빼면 모두 켠 채로 잽니다.

| 잴 것 | 정상 | 아니라면 |
|---|---|---|
| VDD와 GND 사이 저항(전원 끔) | 정상 보드와 비슷 | 0 Ω에 가까우면 단락. 전원을 넣지 않습니다 |
| 칩의 VDD 핀 전압 | 회로의 전압, 보통 3.3 V | 전원 회로, 퓨즈, 커넥터 |
| 소비 전류 | 같은 펌웨어의 정상 보드와 비슷 | 훨씬 크면 뜨거운 부품부터 |
| NRST 핀 전압 | VDD 근처 | 버튼, 커패시터, 리셋 IC의 출력 |

> ⚠️ STM32F405/407의 VDD 절대 최대값은 4.0 V입니다(DS8626 Rev 4 Table 11). 5 V를 VDD에 바로 연결하지 않습니다.

**붙기는 하는데 `halt`가 시간 초과로 끝나면 NRST부터 잽니다.** 디버그 회로는 시스템 리셋과 따로 리셋됩니다. 그래서 NRST가 낮게 묶여 있어도 디버거는 붙을 수 있습니다(RM0090 38.11절). 이때 코어는 리셋에 잡혀 있어 `halt`가 끝나지 않을 것이라고 이 설명에서 이끌어 냈습니다. 보드에서 확인한 것은 아닙니다. 어느 쪽이든 붙었다는 것만으로 리셋이 풀렸다고 볼 수 없습니다. NRST에는 30~50 kΩ 내부 풀업이 있어서, 회로가 잡아당기지 않으면 스스로 올라갑니다.

전원과 NRST가 정상인데 붙지 않으면 [10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd)로 갑니다. 펌웨어가 SWD 핀을 일반 핀으로 바꿨거나 곧바로 저전력 모드로 들어간 경우에는 리셋을 잡은 채 붙는 방법이 거기 있습니다. 그렇게 붙으면 멈춘 자리는 볼 수 없지만 펌웨어를 다시 쓸 수는 있습니다.

### 디버거가 없다면 LED로 위치를 찾습니다

먼저 LED 핀을 출력으로 설정하고 켜는 코드를 `main()`의 첫 줄에 넣습니다. 이때는 내부 클록 HSI로 돌고 있으므로 클록 설정보다 앞에 두어도 됩니다.

| LED | 뜻 | 다음에 할 일 |
|---|---|---|
| 켜짐 | `main()`까지 왔음 | 켜는 코드를 `HAL_Init()` 뒤, 클록 설정 뒤로 한 단계씩 옮겨 다시 봄. 처음 꺼진 단계에서 멈춘 것 |
| 켜지지 않음 | `main()` 앞에서 멈췄거나 펌웨어가 시작하지 않음 | BOOT0 핀, 전원, 아래의 방법으로 다시 쓰기 |

클록 설정까지 지났다면 `HAL_Delay()`로 깜빡여 봅니다. 켜진 채 바뀌지 않으면 SysTick 인터럽트부터 봅니다. LED의 핀과 켜지는 전압은 정상 보드에서 먼저 확인합니다. PA13과 PA14에는 LED를 연결하지 않습니다. 리셋 뒤에 SWDIO와 SWCLK로 쓰이는 핀이라 출력으로 바꾸면 디버거가 끊깁니다. 핀 번호가 틀려도 똑같이 꺼져 있습니다.

### 부트로더로 다시 쓰기

SWD를 쓸 수 없다면 BOOT0을 1, BOOT1을 0으로 두고 리셋해 ST의 부트로더로 들어갑니다. USB로 펌웨어를 받는 방식을 DFU(Device Firmware Upgrade)라고 하고, 명령은 다음과 같습니다. `:leave`는 다 쓰고 나서 DFU를 끝내라는 뜻입니다.

```bash
dfu-util -a 0 -s 0x08000000:leave -D firmware.bin
```

> ⚠️ 이 명령은 플래시의 기존 펌웨어를 덮어씁니다.

USB가 PC에 나타나지 않는다고 부트로더가 없다고 판단하면 안 됩니다. 부트로더의 USB와 CAN은 외부 클록이 필요하고, USART는 내부 HSI로 동작합니다(RM0090 2.4절). **크리스털이 죽은 보드는 USB로는 쓸 수 없고 USART1(PA9, PA10)로는 쓸 수 있습니다.** 쓴 뒤에는 BOOT0을 0으로 되돌립니다. 그대로 두면 다시 부트로더로 들어갑니다.

## 실험에 쓴 파일

ST의 [HAL 드라이버](https://github.com/STMicroelectronics/stm32f4xx-hal-driver) v1.8.6과 [cmsis-device-f4](https://github.com/STMicroelectronics/cmsis-device-f4) v2.6.10, Arm의 CMSIS Core 헤더가 필요합니다. 컴파일러는 Arm GNU Toolchain 14.2.Rel1입니다. HAL의 `Inc/stm32f4xx_hal_conf_template.h`를 `stm32f4xx_hal_conf.h`라는 이름으로 복사해 둡니다.

```bash
export HAL=~/stm32f4xx-hal-driver DEV=~/cmsis-device-f4 CORE=~/CMSIS_5/CMSIS/Core/Include
cp "$HAL/Inc/stm32f4xx_hal_conf_template.h" stm32f4xx_hal_conf.h
sh build.sh
python3 -m venv venv && venv/bin/pip install unicorn==2.1.4
venv/bin/python boot.py f0.elf dead
```

```text
xPSR=21000000 pc=08000318 RCC_CR=00010083
```

`dead`를 빼면 크리스털이 살아 있는 보드입니다. `f0`과 `f1`은 그때 둘 다 `HAL_GetTick`에서 발견됩니다. 컴파일러나 HAL 버전이 다르면 주소도 달라집니다.

<details>
<summary>main.c, app.ld, build.sh</summary>

```c title="main.c"
#include "stm32f4xx_hal.h"

#ifndef FAULT
#define FAULT 0
#endif

#if FAULT == 3                       /* built without system_stm32f4xx.c: the FPU stays off */
uint32_t SystemCoreClock = 16000000;
const uint8_t AHBPrescTable[16] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 6, 7, 8, 9};
const uint8_t APBPrescTable[8] = {0, 0, 0, 0, 1, 2, 3, 4};
void SystemInit(void) { }
#endif

volatile float gain = 1.5f;
volatile uint32_t loops;

void Error_Handler(void)
{
    __disable_irq();
    while (1) { }
}

#if FAULT == 1                       /* wait for the crystal without a limit */
static void clock_168mhz(void)
{
    RCC->CR |= RCC_CR_HSEON;
    while (!(RCC->CR & RCC_CR_HSERDY)) { }
}
#else                                /* the same start through HAL */
static void clock_168mhz(void)
{
    RCC_OscInitTypeDef osc = {0};
    RCC_ClkInitTypeDef clk = {0};

    __HAL_RCC_PWR_CLK_ENABLE();
    __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);
    osc.OscillatorType = RCC_OSCILLATORTYPE_HSE;
    osc.HSEState = RCC_HSE_ON;
    osc.PLL.PLLState = RCC_PLL_ON;
    osc.PLL.PLLSource = RCC_PLLSOURCE_HSE;
    osc.PLL.PLLM = 8;
    osc.PLL.PLLN = 336;
    osc.PLL.PLLP = RCC_PLLP_DIV2;
    osc.PLL.PLLQ = 7;
    if (HAL_RCC_OscConfig(&osc) != HAL_OK) Error_Handler();

    clk.ClockType = RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_HCLK
                  | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
    clk.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
    clk.AHBCLKDivider = RCC_SYSCLK_DIV1;
    clk.APB1CLKDivider = RCC_HCLK_DIV4;
    clk.APB2CLKDivider = RCC_HCLK_DIV2;
    if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_5) != HAL_OK) Error_Handler();
}
#endif

void SysTick_Handler(void) { HAL_IncTick(); }

#if FAULT == 2
void TIM2_IrqHandler(void)           /* wrong case: the table wants TIM2_IRQHandler */
#else
void TIM2_IRQHandler(void)
#endif
{
    TIM2->SR = 0;
}

int main(void)
{
    HAL_Init();
    clock_168mhz();

    __HAL_RCC_TIM2_CLK_ENABLE();
    TIM2->ARR = 999;
    TIM2->DIER = TIM_DIER_UIE;
    NVIC_EnableIRQ(TIM2_IRQn);
    TIM2->CR1 = TIM_CR1_CEN;

    while (1) {
        gain = gain * 1.001f;
        loops++;
        HAL_Delay(1);
    }
}
```

```text title="app.ld"
ENTRY(Reset_Handler)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
    SRAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
_estack = ORIGIN(SRAM) + LENGTH(SRAM);
SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .text : { *(.text*) *(.rodata*) KEEP(*(.init)) KEEP(*(.fini)) . = ALIGN(4); } > FLASH
    .ARM.exidx : { *(.ARM.exidx*) } > FLASH
    .init_array :
    {
        __preinit_array_start = .; KEEP(*(.preinit_array*)) __preinit_array_end = .;
        __init_array_start = .; KEEP(*(.init_array*)) __init_array_end = .;
        __fini_array_start = .; KEEP(*(.fini_array*)) __fini_array_end = .;
    } > FLASH
    .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > SRAM AT > FLASH
    _sidata = LOADADDR(.data);
    .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; end = .; } > SRAM
}
```

```bash title="build.sh"
#!/bin/sh
# build.sh: f0.elf is good; f1, f2 and f3 have one mistake each
# HAL, DEV and CORE are the folders of the three ST and Arm packages
for f in 0 1 2 3; do
    sys="$DEV/Source/Templates/system_stm32f4xx.c"
    [ $f = 3 ] && sys=
    arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O1 -g -Wall \
        -ffunction-sections -fdata-sections -DSTM32F407xx -DUSE_HAL_DRIVER -DHSE_VALUE=8000000U \
        -DFAULT=$f -I. -I"$HAL/Inc" -I"$DEV/Include" -I"$CORE" \
        -T app.ld -Wl,--gc-sections -specs=nosys.specs -specs=nano.specs main.c $sys \
        "$HAL/Src/stm32f4xx_hal.c" "$HAL/Src/stm32f4xx_hal_rcc.c" \
        "$HAL/Src/stm32f4xx_hal_cortex.c" "$HAL/Src/stm32f4xx_hal_pwr.c" \
        "$DEV/Source/Templates/gcc/startup_stm32f407xx.s" -o f$f.elf > f$f.log 2>&1 || cat f$f.log
done
```

</details>

<details>
<summary>boot.py: 벡터 테이블부터 실행하는 CPU 모델</summary>

모델은 준비 비트 몇 개, SysTick, TIM2 인터럽트, HardFault 진입만 흉내 냅니다. lockup, 플래시 대기 시간, 실제 시간은 없습니다.

```python title="boot.py"
"""boot.py app.elf [dead]: start an STM32F407 image from its vector table on a
small CPU model and print where the core is. "dead" means a dead HSE crystal."""
import struct, subprocess, sys
from unicorn import *
from unicorn.arm_const import *

FLASH, SRAM, RCC, PWR, TIM2, SCS = 0x08000000, 0x20000000, 0x40023800, 0x40007000, 0x40000000, 0xE000E000
elf, crystal = sys.argv[1], "dead" not in sys.argv[2:]
subprocess.check_call(["arm-none-eabi-objcopy", "-O", "binary", elf, elf + ".bin"])

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS, UC_CPU_ARM_CORTEX_M4)
for base, size in ((FLASH, 0x100000), (SRAM, 0x20000), (0x40000000, 0x80000), (0x42000000, 0x1000000), (SCS, 0x1000)):
    cpu.mem_map(base, size)
cpu.mem_write(FLASH, open(elf + ".bin", "rb").read())
rd = lambda a: struct.unpack("<I", cpu.mem_read(a, 4))[0]
wr = lambda a, v: cpu.mem_write(a, struct.pack("<I", v))
reg = lambda name: cpu.reg_read(globals()["UC_ARM_REG_" + name])
put = lambda name, v: cpu.reg_write(globals()["UC_ARM_REG_" + name], v)
FRAME = ["R0", "R1", "R2", "R3", "R12", "LR", "PC", "XPSR"]
stop, irq_on = [], 0

def enter(n, pc):                             # exception entry: stack the frame, read the vector
    sp = (reg("SP") - 32) & ~7
    for i, name in enumerate(FRAME):
        wr(sp + 4 * i, pc if name == "PC" else reg(name))
    put("SP", sp); put("LR", 0xFFFFFFF9); put("IPSR", n)
    return rd(FLASH + 4 * n) & ~1

def leave():                                  # exception return: undo enter()
    sp = reg("SP")
    v = [rd(sp + 4 * i) for i in range(8)]
    for name, x in zip(FRAME[:6], v):
        put(name, x)
    put("SP", sp + 32); put("IPSR", 0); put("APSR", v[7] & 0xF8000000)
    return v[6] & ~1

def ready():                                  # the status bits that the boot code waits for
    cr = rd(RCC) & ~(1 << 17 | 1 << 25)
    if cr >> 16 & 1 and crystal: cr |= 1 << 17            # HSEON -> HSERDY
    if cr >> 24 & 1 and cr >> 17 & 1: cr |= 1 << 25       # PLLON -> PLLRDY
    wr(RCC, cr)
    cfgr = rd(RCC + 8)
    wr(RCC + 8, cfgr & ~0xC | (cfgr & 3) << 2)            # SW -> SWS
    wr(PWR + 4, rd(PWR + 4) | 1 << 14)                    # VOSRDY

def on_write(u, kind, a, size, v, d):
    global irq_on
    if a == SCS + 0x100: irq_on |= v                      # NVIC_ISER0
    if a >> 24 == 0x42:                                   # bit-band alias, used by the HAL
        word, bit = 0x40000000 + ((a - 0x42000000) >> 7 << 2), a >> 2 & 31
        wr(word, rd(word) & ~(1 << bit) | (v & 1) << bit)

def on_code(u, a, size, d):                   # an FPU instruction while CPACR keeps the FPU off
    if size == 4 and not rd(SCS + 0xD88) >> 20 & 15:
        h1, h2 = struct.unpack("<HH", u.mem_read(a, 4))
        if h1 & 0xEC00 == 0xEC00 and h2 >> 8 & 15 in (10, 11):
            stop.append(-1); u.emu_stop()

cpu.hook_add(UC_HOOK_MEM_WRITE, on_write)
cpu.hook_add(UC_HOOK_CODE, on_code)
cpu.hook_add(UC_HOOK_INTR, lambda u, n, d: (stop.append(n), u.emu_stop()))
wr(RCC, 0x83)
put("SP", rd(FLASH))
pc = rd(FLASH + 4) & ~1
for turn in range(402):                       # SysTick and TIM2 take turns; none in the last two
    while True:
        ready(); stop.clear()
        cpu.emu_start(pc | 1, 0xFFFFFFFC, count=2000)
        pc = reg("PC")
        if not stop: break
        pc = leave() if stop[0] == 8 else enter(3, pc)    # 8: exception return, else HardFault
    ready()
    if turn >= 400 or reg("IPSR") or reg("PRIMASK"): continue
    if turn % 2 and rd(SCS + 0x10) & 3 == 3: pc = enter(15, pc)
    elif irq_on >> 28 & 1 and rd(TIM2) & 1: pc = enter(16 + 28, pc)

print(f"xPSR={reg('XPSR'):08x} pc={pc:08x} RCC_CR={rd(RCC):08x}"
      + (f" stacked_pc={rd(reg('SP') + 24):08x}" if reg("IPSR") else ""))
```

</details>

## 정리

- 조용한 보드는 **리셋하지 말고** 붙여 `init; halt`로 멈춥니다. 붙고 멈추면 전원과 배선 점검은 미룹니다.
- `pc`가 `0xFFFFFFFE`면 벡터 테이블, `0x1FFF....`면 BOOT0, `0x0800....`이면 내 코드입니다.
- `Error_Handler()`와 `Default_Handler`는 도착지입니다. 앞의 것은 누가 불렀는지, 뒤의 것은 `xPSR`의 번호를 봅니다.
- `HSEON`이 1이고 `HSERDY`가 0이면 크리스털이나 외부 클록부터 봅니다. 둘 다 1이면 `PLLRDY`와 `HSE_VALUE`를 봅니다.
- 멈출 때마다 자리가 다르면 `RCC->CSR`을 지우고 다음 리셋 뒤에 읽습니다. `PINRSTF`는 혼자 있을 때만 외부 리셋입니다.

다음 편은 [인터럽트 누락과 중복](/blog/embedded/modern-recipes/part10-07-interrupt-debugging)입니다. `main()`은 도는데 핸들러가 불리지 않거나 두 번 불리는 경우를 다룹니다.

## 관련 항목

- [10-02: JTAG·SWD 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd) — 디버거가 아예 붙지 않을 때의 순서
- [10-04: 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — `xPSR`이 3일 때 원인 레지스터를 읽는 방법
- [10-05: UART 안 찍힐 때](/blog/embedded/modern-recipes/part10-05-uart-not-printing) — `main()`은 도는데 글자만 없을 때
- [10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — 디버거를 붙일 수 없는 곳에서 리셋 원인과 멈춘 자리를 남기는 방법
- [4-12: IWDG·WWDG 워치독 구현](/blog/embedded/modern-recipes/part4-12-watchdog#reset-원인-확인) — 리셋 플래그를 펌웨어가 읽어 원인 하나로 정하는 함수
