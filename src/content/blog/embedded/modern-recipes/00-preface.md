---
title: "Modern Embedded Recipes — 모던 임베디드 실전 레시피 시리즈 소개"
slug: "embedded/modern-recipes/00-preface"
date: 2026-04-10T09:00:00
description: "UART가 깨지거나, 빌드는 됐는데 보드가 멈추거나, 급한 태스크가 가끔 늦을 때 읽을 글을 증상에서 찾습니다. 회로 신호부터 RTOS·Linux·FPGA·Edge AI까지 레시피 152편의 목차와 읽는 순서입니다."
series: "Modern Embedded Recipes"
seriesOrder: 0
tags: [embedded, recipes, cookbook, arm, linux, rtos, fpga, edge-ai]
type: tech
featured: true
topics: ["embedded"]
---

보드에서 UART 글자가 깨집니다. 원인은 배선일 수도, 클록 설정일 수도, 인터럽트 핸들러일 수도 있습니다. 증상은 하나인데 봐야 할 층이 여럿인 것이 임베디드 문제의 특징입니다.

이 시리즈는 층을 오가며 원인을 좁히는 레시피 152편입니다. 레시피 하나가 문제 하나를 풀고, 회로 신호에서 드라이버, RTOS(Real-Time Operating System), Linux, 가속기까지 12개 Part로 이어집니다. 이 소개 글에서는 지금 겪는 문제에 맞는 레시피를 고르고, 처음부터 읽는다면 어떤 순서가 좋은지 정합니다.

## 읽기 전에 알아 둘 것

C의 포인터·구조체·비트 연산을 읽을 수 있고, AND/OR 게이트와 플립플롭이 무엇인지 아는 독자를 대상으로 합니다. Part 7부터는 Linux 셸 명령에 익숙해야 합니다. 어셈블리는 몰라도 시작할 수 있고, 필요한 명령은 나올 때 설명합니다.

저항과 커패시터로 회로를 설계하는 법은 다루지 않습니다. 신호가 왜 늦거나 깨지는지 펌웨어 개발자가 판단하는 데 필요한 만큼만 Part 1에서 계산합니다.

## 지금 겪는 문제에서 시작합니다

아래에서 증상과 가까운 행을 찾아 왼쪽 글부터 읽습니다. 마지막 칸은 그 글에서 가장 먼저 확인할 것입니다.

### 신호와 버스

| 증상 | 읽을 순서 | 먼저 확인할 것 |
|---|---|---|
| 배선을 늘리거나 GPIO 속도를 올린 뒤 SPI가 깨집니다 | [신호와 반사](/blog/embedded/modern-recipes/part1-01-digital-signal-basics) → [SPI 타이밍](/blog/embedded/modern-recipes/part1-05-spi-hardware) | SCK를 10분의 1로 낮춰 봅니다. 나아지면 1-05의 타이밍을, 그대로면 신호가 변하는 시간과 배선 길이를 봅니다 |
| I2C 센서를 더 달자 값이 틀리거나 버스가 멈춥니다 | [I2C 하드웨어](/blog/embedded/modern-recipes/part1-06-i2c-hardware) → [I2C 드라이버](/blog/embedded/modern-recipes/part4-09-i2c-driver) | 풀업 저항과 버스 용량이 정하는 상승 시간 |
| UART가 안 나오거나 글자가 깨집니다 | [UART 점검](/blog/embedded/modern-recipes/part10-05-uart-not-printing) → [클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) → [수신 허용 오차](/blog/embedded/modern-recipes/part1-04-uart-hardware) | 안 나오면 접지·TX/RX 교차·핀 설정, 깨지면 선로에서 잰 비트 하나의 폭 |
| 인터럽트가 안 들어오거나 두 번 들어옵니다 | [인터럽트 진단](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) → [인터럽트 핸들링](/blog/embedded/modern-recipes/part4-05-interrupt-handling) | 주변장치 플래그, NVIC, CPU 마스크 가운데 막힌 단계. 두 번 들어오면 핸들러가 플래그를 지웠는지 |
| DMA로 바꾼 뒤 끝부분이 안 오거나 데이터가 섞입니다 | [DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) → [캐시와 DMA](/blog/embedded/modern-recipes/part2-06-arm-cache) | 그 순간 버퍼의 주인이 CPU인지 DMA인지. 데이터 캐시를 켠 Cortex-M7이면 캐시도 봅니다 |

### 빌드·부팅·메모리

| 증상 | 읽을 순서 | 먼저 확인할 것 |
|---|---|---|
| 빌드는 됐는데 보드가 멈추거나 전역 변수의 초기값이 틀립니다 | [ELF 검사](/blog/embedded/modern-recipes/part3-03-elf-format) → [스타트업 코드](/blog/embedded/modern-recipes/part3-06-startup-code) → [부팅 실패](/blog/embedded/modern-recipes/part10-06-boot-failure) | ELF 파일의 벡터 테이블과 `.data` 적재 주소 |
| 펌웨어가 플래시에 들어가지 않습니다 | [맵 파일](/blog/embedded/modern-recipes/part3-10-map-file-analysis) → [용량 줄이기](/blog/embedded/modern-recipes/part8-10-code-size-optimization) | 어느 오브젝트가 무엇 때문에 링크됐는지 |
| 릴리스 빌드나 다른 코어에서만 HardFault가 납니다 | [하드폴트](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) → [메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment) | fault 원인 레지스터와, 수신 버퍼를 구조체 포인터로 읽는 코드 |
| 건드리지 않은 변수가 바뀝니다 | [메모리 오염](/blog/embedded/modern-recipes/part10-08-memory-corruption) → [스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) | 값을 쓴 주소를 잡는 watchpoint나 MPU 영역 |
| 디버거가 보드에 붙지 않습니다 | [JTAG·SWD 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd) | 프로브가 읽은 VTref 전압 |

### 동시성과 RTOS

| 증상 | 읽을 순서 | 먼저 확인할 것 |
|---|---|---|
| 급한 태스크가 가끔 늦습니다 | [우선순위 역전](/blog/embedded/modern-recipes/part6-10-priority-inversion) → [Mutex](/blog/embedded/modern-recipes/part6-05-mutex-usage) | 기다리는 동안 실제로 CPU를 쓴 태스크 |
| `printf`를 넣으면 버그가 사라집니다 | [race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) → [로깅](/blog/embedded/modern-recipes/part10-11-logging-system) | 공유 변수에 `volatile`이 빠졌는지, ISR과 `main`이 같은 변수를 읽고 고쳐 쓰는지 |
| 스레드를 늘렸더니 더 느려집니다 | [false sharing](/blog/embedded/modern-recipes/part9-09-false-sharing) → [캐시 정렬](/blog/embedded/modern-recipes/part8-03-cache-alignment) | 서로 다른 변수가 같은 캐시 라인에 있는지 |

### Linux와 가속기

| 증상 | 읽을 순서 | 먼저 확인할 것 |
|---|---|---|
| 부팅이 중간에 멈춥니다 | [부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) → [U-Boot](/blog/embedded/modern-recipes/part7-02-uboot-usage) | 콘솔에 마지막으로 나온 줄이 어느 단계의 것인지 |
| Device Tree에 노드를 넣었는데 드라이버가 붙지 않습니다 | [Device Tree](/blog/embedded/modern-recipes/part7-03-device-tree-basics) → [Platform 드라이버](/blog/embedded/modern-recipes/part7-08-platform-driver) | `compatible` 문자열과 `status` |
| `smp_affinity`에 쓴 값이 거부되거나 되돌아갑니다 | [IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) | irqbalance와, 커널이 직접 관리하는 IRQ인지 여부 |
| PCIe 카드의 레지스터가 모두 `0xffffffff`이거나 DMA가 끝났는데 버퍼가 그대로입니다 | [PCIe BAR 매핑](/blog/embedded/modern-recipes/part11-03-pcie-bar) → [DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) | COMMAND 레지스터의 Memory Space와 Bus Master 비트 |
| 부하가 높을 때만 카메라 화면이 섞입니다 | [Zero-Copy Camera](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) | 다 쓰기 전에 버퍼를 카메라에 돌려주는지 |
| CXL 장치가 메모리로 보이지 않습니다 | [CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) → [QEMU 환경](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation) | PCI, 모듈, CXL 등록, region, NUMA 노드 가운데 끊긴 층 |
| 같은 모델인데 추론이 예상보다 느립니다 | [ONNX Runtime](/blog/embedded/modern-recipes/part12-07-onnx-runtime) → [단계별 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) | 연산이 실제로 어느 실행 장치에 배치됐는지 |
| 처음에는 빠르다가 몇 분 뒤 느려집니다 | [온도 관리](/blog/embedded/modern-recipes/part12-08-thermal) | 온도가 안정된 뒤의 처리량 |

### 한 증상을 따라가는 예

깨진 UART 글자를 표의 순서대로 따라가 보겠습니다. STM32F407의 USART1을 115200 baud로 쓰고, 펌웨어는 주변장치 클록 PCLK2가 84 MHz라고 믿고 분주비 `BRR`에 729를 넣었습니다. 글자가 나오기는 하므로, [UART 점검](/blog/embedded/modern-recipes/part10-05-uart-not-printing)의 앞 점검을 건너뛰고 "글자는 나오는데 깨진다면" 절로 가서 비트 하나의 폭부터 잽니다.

| 잰 비트 폭 | 계산으로 알 수 있는 것 | 다음에 볼 글 |
|---|---|---|
| 8.68 µs 근처 | 84 MHz ÷ 729 = 115,226 baud. 보내는 쪽의 속도는 맞습니다 | 양쪽의 패리티·데이터 길이, 접지, 받는 쪽 속도와 [허용 오차](/blog/embedded/modern-recipes/part1-04-uart-hardware) |
| 45.6 µs 근처 | 16 MHz ÷ 729 = 21,948 baud. PCLK2가 리셋 직후의 내부 발진기(HSI) 16 MHz 그대로일 때 나오는 값입니다 | [클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup)에서 클록을 높이는 회로인 PLL(Phase-Locked Loop)로 바꾸는 코드가 불렸는지 |
| 그 밖의 폭 | 729 ÷ 폭(µs) = 실제 PCLK2(MHz). 91.1 µs라면 8 MHz입니다 | [배수로 원인 찾기](/blog/embedded/modern-recipes/part1-02-clock-timing#배수로-원인-찾기)로 크리스털, PLL, 분주비 가운데 하나를 고른 뒤 [클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) |
| 변화 없음 | 이때는 글자가 깨지는 것이 아니라 아예 안 나옵니다 | [UART 점검](/blog/embedded/modern-recipes/part10-05-uart-not-printing)의 점검 1~4. 변환기, 레지스터, 핀, `printf` 순서 |

같은 "글자가 깨진다"가 폭 하나로 갈립니다. 폭이 5.25배로 늘었다면 배선을 바꾸거나 수신 코드를 고쳐도 소용이 없습니다. 원인을 찾을 때는 이렇게 **한 번 재서 층 하나를 지우는** 순서로 좁힙니다. 표의 baud와 폭은 식으로 계산한 값이고, 보드에서 잰 값이 아닙니다.

## 처음부터 읽는다면

앞 Part가 뒤 Part의 전제가 되는 곳이 있어, 입문자에게는 아래 순서를 권합니다.

| 단계 | Part | 이 순서인 이유 |
|---|---|---|
| 1. 보드 하나를 켠다 | 1 → 2 → 3 → 4 | 드라이버(4)는 신호(1), 예외와 메모리 맵(2), 시작 코드와 링커(3)를 안다고 보고 씁니다 |
| 2. 장치를 붙인다 | 5 | 4에서 만든 클록·GPIO·I2C·지연 함수를 불러 씁니다 |
| 3. 일을 나눈다 | 6 → 9 | 태스크와 인터럽트가 데이터를 나누는 법(6)을 본 뒤에 잠금 없는 구조(9)로 갑니다. 커널 모듈을 쓰는 9-03은 7-06 뒤로 미뤄도 됩니다 |
| 4. Linux로 옮긴다 | 7 → 8 | 드라이버와 `mmap`(7)을 알아야 DMA 버퍼와 zero-copy(8)가 읽힙니다 |
| 5. 가속기를 쓴다 | 11 또는 12 | 서로 독립입니다. FPGA와 PCIe 장치를 다루면 11, 모델을 장치에서 돌리면 12로 갑니다 |

디버깅을 다루는 Part 10은 순서와 상관없이, 문제가 생겼을 때 꺼내 봅니다. 다 읽기 부담스러우면 1단계의 48편까지만 읽어도 제조사 라이브러리인 HAL(Hardware Abstraction Layer) 없이 드라이버를 쓰고 문제를 좁힐 수 있습니다.

## 레시피 152편

이 소개 글을 포함하면 시리즈는 153편입니다.

| Part | 영역 | 편수 |
|---|---|---:|
| 1 | 하드웨어 인터페이스 동작 원리 | 12 |
| 2 | ARM 아키텍처 실용 관점 | 10 |
| 3 | 빌드 툴체인 | 12 |
| 4 | bare-metal 드라이버 작성 | 14 |
| 5 | 주변장치 제어 | 14 |
| 6 | RTOS 실전 활용 | 12 |
| 7 | Linux 임베디드 기초 | 14 |
| 8 | 메모리와 성능 | 12 |
| 9 | 동시성 응용 | 10 |
| 10 | 디버깅 | 12 |
| 11 | FPGA와 가속기 | 17 |
| 12 | Edge AI와 보안 | 13 |

### Part 1: 하드웨어 인터페이스 동작 원리 (12편)

드라이버를 쓰기 전에 신호가 왜 그렇게 움직이는지를 봅니다. 데이터시트 숫자로 속도와 배선의 한계를 계산합니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 1-01 | [디지털 신호 기초](/blog/embedded/modern-recipes/part1-01-digital-signal-basics) | TTL/CMOS·noise margin·signal integrity |
| 1-02 | [클록과 타이밍](/blog/embedded/modern-recipes/part1-02-clock-timing) | 틀린 배수로 클록 오류 찾기·PLL·jitter·skew |
| 1-03 | [GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) | push-pull·open-drain·pull·drive strength |
| 1-04 | [UART 하드웨어 동작](/blog/embedded/modern-recipes/part1-04-uart-hardware) | framing·샘플링·허용 오차·BRR·FIFO |
| 1-05 | [SPI 하드웨어](/blog/embedded/modern-recipes/part1-05-spi-hardware) | MOSI/MISO/SCK/CS·mode 0~3·daisy-chain |
| 1-06 | [I2C 하드웨어](/blog/embedded/modern-recipes/part1-06-i2c-hardware) | open-drain·풀업 계산·clock stretching |
| 1-07 | [ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles) | sampling·SAR vs Σ-Δ·ENOB |
| 1-08 | [DAC 동작 원리](/blog/embedded/modern-recipes/part1-08-dac-principles) | 출력 범위·계단과 필터·부하·단조성 |
| 1-09 | [PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal) | duty·frequency·dead-time |
| 1-10 | [CAN 버스 전기적 특성](/blog/embedded/modern-recipes/part1-10-can-electrical) | differential·termination·bit timing |
| 1-11 | [RS-485 / RS-422](/blog/embedded/modern-recipes/part1-11-rs485-rs422) | multi-drop·fail-safe biasing |
| 1-12 | [LVDS / 차동 신호](/blog/embedded/modern-recipes/part1-12-lvds-differential) | LVDS·LVPECL·impedance matching |

### Part 2: ARM 아키텍처 실용 관점 (10편)

레지스터, 예외, 메모리 맵, 캐시, 보호 장치를 소프트웨어가 만지는 순서대로 봅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 2-01 | [Cortex-M 시리즈 비교](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison) | M0·M3·M4·M7·M33·M55·M85 |
| 2-02 | [Cortex-A 시리즈 비교](/blog/embedded/modern-recipes/part2-02-cortex-a-comparison) | A53·A72·A78·Neoverse V1 |
| 2-03 | [ARM 레지스터 구조](/blog/embedded/modern-recipes/part2-03-arm-registers) | R0-R15·xPSR·CONTROL·PRIMASK |
| 2-04 | [Cortex-M 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) | NVIC·vector table·tail-chaining |
| 2-05 | [ARM 메모리 맵](/blog/embedded/modern-recipes/part2-05-arm-memory-map) | bit-band·Normal·Device·Strongly-ordered |
| 2-06 | [Cortex-M7 캐시와 DMA](/blog/embedded/modern-recipes/part2-06-arm-cache) | write-back·clean·invalidate 순서 |
| 2-07 | [MPU 활용](/blog/embedded/modern-recipes/part2-07-arm-mpu) | region·attributes·fault analysis |
| 2-08 | [MMU 기초](/blog/embedded/modern-recipes/part2-08-arm-mmu) | page table·TLB·virtual address |
| 2-09 | [TrustZone-M 기초](/blog/embedded/modern-recipes/part2-09-trustzone-m) | Secure에서 Non-secure로 넘어가기·SFSR로 원인 찾기 |
| 2-10 | [Memory Barrier 실전](/blog/embedded/modern-recipes/part2-10-memory-barrier) | DMB·DSB·ISB |

### Part 3: 빌드 툴체인 (12편)

소스가 플래시에 올라갈 이미지가 되기까지를 따라가며, 어느 단계에서 무엇이 잘못될 수 있는지 봅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 3-01 | [크로스 컴파일러](/blog/embedded/modern-recipes/part3-01-cross-compiler) | arm-none-eabi·sysroot·multilib |
| 3-02 | [컴파일 4단계](/blog/embedded/modern-recipes/part3-02-compile-pipeline) | preprocess·compile·assemble·link |
| 3-03 | [ELF 파일 구조](/blog/embedded/modern-recipes/part3-03-elf-format) | header·section·segment·symbol, 플래시에 쓰기 전 검사 |
| 3-04 | [링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) | MEMORY·SECTIONS·alignment |
| 3-05 | [링커 스크립트 고급](/blog/embedded/modern-recipes/part3-05-linker-script-advanced) | LMA vs VMA·KEEP·AT>·overlay |
| 3-06 | [스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) | Reset_Handler·vector table·main 진입 |
| 3-07 | [C 런타임 (crt0)](/blog/embedded/modern-recipes/part3-07-c-runtime) | .data 복사·.bss·ctors·atexit |
| 3-08 | [메모리 레이아웃](/blog/embedded/modern-recipes/part3-08-memory-layout) | stack/heap/static |
| 3-09 | [컴파일러 최적화](/blog/embedded/modern-recipes/part3-09-compiler-optimization) | -O0~-O3·-Os·-Og·LTO |
| 3-10 | [맵 파일 분석](/blog/embedded/modern-recipes/part3-10-map-file-analysis) | 링크된 이유·버려진 섹션·SRAM 사용처 |
| 3-11 | [Make와 CMake (cross-compile)](/blog/embedded/modern-recipes/part3-11-make-cmake-cross) | toolchain file·preset |
| 3-12 | [Bootloader 체인](/blog/embedded/modern-recipes/part3-12-bootloader-chain) | BootROM·SPL·U-Boot·Kernel·Secure Boot |

### Part 4: bare-metal 드라이버 작성 (14편)

CMSIS(Cortex Microcontroller Software Interface Standard) 헤더의 레지스터 이름만 쓰고 HAL 없이 드라이버를 작성합니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 4-01 | [첫 bare-metal 프로그램](/blog/embedded/modern-recipes/part4-01-first-baremetal) | LED toggle |
| 4-02 | [레지스터 직접 접근](/blog/embedded/modern-recipes/part4-02-mmio-access) | volatile·접근 폭·read-modify-write |
| 4-03 | [GPIO 드라이버 작성](/blog/embedded/modern-recipes/part4-03-gpio-driver) | MODER/OTYPER/OSPEEDR/PUPDR/AFR |
| 4-04 | [클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) | HSE/HSI·PLL·peripheral clock enable |
| 4-05 | [인터럽트 핸들링](/blog/embedded/modern-recipes/part4-05-interrupt-handling) | NVIC·ISR·priority |
| 4-06 | [SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) | 1 ms tick·delay·timeout |
| 4-07 | [UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) | polling·interrupt·DMA |
| 4-08 | [SPI 드라이버](/blog/embedded/modern-recipes/part4-08-spi-driver) | 8비트 폴링·CS 경계·대기 한도·실패 처리 |
| 4-09 | [I2C 드라이버](/blog/embedded/modern-recipes/part4-09-i2c-driver) | repeated start·NACK·timeout |
| 4-10 | [DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) | 버퍼의 주인·끝나지 않은 수신·덮어쓰기 감지 |
| 4-11 | [저전력 모드](/blog/embedded/modern-recipes/part4-11-low-power-modes) | Sleep/Stop/Standby·wake-up |
| 4-12 | [워치독 (IWDG/WWDG)](/blog/embedded/modern-recipes/part4-12-watchdog) | refresh 전략·debug freeze |
| 4-13 | [Flash 프로그래밍](/blog/embedded/modern-recipes/part4-13-flash-programming) | erase/write·dual bank·EEPROM emul |
| 4-14 | [DDR 초기화 실패](/blog/embedded/modern-recipes/part4-14-ddr-init-failure) | 증상별 순서·메모리 시험·캐시 |

### Part 5: 주변장치 제어 (14편)

모터, 화면, 센서, 통신 칩을 Part 4의 드라이버 위에 붙입니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 5-01 | [PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output) | LED 밝기·complementary 출력·dead-time |
| 5-02 | [DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor) | H-bridge·PWM·encoder 속도 제어 |
| 5-03 | [스테퍼 모터](/blog/embedded/modern-recipes/part5-03-stepper-motor) | 시작 속도·가속도 계산, 펄스를 놓치지 않는 타이머 드라이버, 1/2~1/32 스텝 |
| 5-04 | [서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor) | 50 Hz·펄스 폭·calibration |
| 5-05 | [Character LCD (HD44780)](/blog/embedded/modern-recipes/part5-05-character-lcd) | 4-bit 배선·초기화 순서·custom char |
| 5-06 | [SPI OLED (SSD1306)](/blog/embedded/modern-recipes/part5-06-spi-oled) | 128×64·framebuffer·부분 갱신 |
| 5-07 | [TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display) | ILI9341 SPI·LTDC·이중 버퍼 |
| 5-08 | [환경 센서](/blog/embedded/modern-recipes/part5-08-environmental-sensors) | BME280·SHT3x·calibration |
| 5-09 | [IMU](/blog/embedded/modern-recipes/part5-09-imu-sensor) | MPU-6050·Data Ready·complementary filter |
| 5-10 | [CAN 통신](/blog/embedded/modern-recipes/part5-10-can-communication) | bxCAN·bit timing·filter·error 상태 |
| 5-11 | [USB Device](/blog/embedded/modern-recipes/part5-11-usb-device) | TinyUSB·CDC·descriptor |
| 5-12 | [Ethernet MAC + PHY](/blog/embedded/modern-recipes/part5-12-ethernet-mac-phy) | RMII·MDIO·lwIP |
| 5-13 | [SD 카드 SPI 모드 + FatFs](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs) | SPI 모드 초기화·diskio 포팅·f_sync |
| 5-14 | [RTC 활용](/blog/embedded/modern-recipes/part5-14-rtc-utilization) | VBAT backup·alarm·tamper |

### Part 6: RTOS 실전 활용 (12편)

슈퍼루프로 버티기 어려운 때가 언제인지 정하고, FreeRTOS의 태스크와 동기화 도구를 고르는 기준을 봅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 6-01 | [RTOS 도입 결정](/blog/embedded/modern-recipes/part6-01-rtos-decision) | 기다리는 절차의 수·flash와 RAM 비용·새로 생기는 고장 |
| 6-02 | [Task 설계 패턴](/blog/embedded/modern-recipes/part6-02-task-design) | 데드라인에 따른 태스크 분할·우선순위·스택 크기 |
| 6-03 | [Scheduler 동작 분석](/blog/embedded/modern-recipes/part6-03-scheduler-internals) | 깨어난 태스크가 늦게 도는 원인·전환 요청·원인별 지연 분포 |
| 6-04 | [Semaphore 활용](/blog/embedded/modern-recipes/part6-04-semaphore-usage) | 사라진 알림·binary·counting·notification 선택 |
| 6-05 | [Mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage) | priority inheritance·recursive |
| 6-06 | [Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) | 포인터 큐·풀 크기·반환 책임 |
| 6-07 | [Event Group](/blog/embedded/modern-recipes/part6-07-event-group) | 놓치는 알림과 헛도는 태스크·상태와 사건 bit |
| 6-08 | [Software Timer](/blog/embedded/modern-recipes/part6-08-software-timer) | 디바운스·타임아웃·주기 점검·안전한 해제 |
| 6-09 | [ISR-Safe API](/blog/embedded/modern-recipes/part6-09-isr-api) | ISR과 태스크의 공유 변수·critical section·처리 미루기 |
| 6-10 | [Priority Inversion 진단](/blog/embedded/modern-recipes/part6-10-priority-inversion) | 리셋 뒤에 읽는 잠금 기록·우선순위 상속·대기 상한 |
| 6-11 | [Timer Wheel](/blog/embedded/modern-recipes/part6-11-timer-services) | hashed·hierarchical·O(1) tick |
| 6-12 | [RTOS 디버깅](/blog/embedded/modern-recipes/part6-12-rtos-debugging) | stack overflow·deadlock·heap |

### Part 7: Linux 임베디드 기초 (14편)

부팅부터 드라이버, 사용자 공간 인터페이스, 루트 파일시스템까지 Linux 보드 하나를 이루는 조각을 차례로 만듭니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 7-01 | [임베디드 Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) | BootROM → Kernel → Init |
| 7-02 | [U-Boot 활용](/blog/embedded/modern-recipes/part7-02-uboot-usage) | TFTP 부팅·bootcmd·실패 대비·script |
| 7-03 | [Device Tree 실전](/blog/embedded/modern-recipes/part7-03-device-tree-basics) | DTS·DTB·phandle |
| 7-04 | [Device Tree overlay](/blog/embedded/modern-recipes/part7-04-device-tree-overlay) | symbol·fragment·동적 로딩 |
| 7-05 | [커널 빌드](/blog/embedded/modern-recipes/part7-05-kernel-build) | menuconfig·defconfig·deb-pkg |
| 7-06 | [커널 모듈 기초](/blog/embedded/modern-recipes/part7-06-kernel-module) | init/exit·param·Kbuild·modprobe |
| 7-07 | [캐릭터 드라이버 작성](/blog/embedded/modern-recipes/part7-07-char-driver) | cdev·file_operations·copy_to/from_user |
| 7-08 | [Platform 드라이버](/blog/embedded/modern-recipes/part7-08-platform-driver) | DT match·probe·resource 획득 |
| 7-09 | [mmap 네 가지 모드](/blog/embedded/modern-recipes/part7-09-mmap) | anonymous·file-backed·shared·huge page |
| 7-10 | [epoll 실전](/blog/embedded/modern-recipes/part7-10-epoll) | LT vs ET·ONESHOT·EXCLUSIVE |
| 7-11 | [UIO·VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio) | UIO와 VFIO 고르기·인터럽트가 멈추는 원인 |
| 7-12 | [sysfs·configfs](/blog/embedded/modern-recipes/part7-12-sysfs) | kobject·attribute·configfs |
| 7-13 | [IRQ Affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) | smp_affinity·isolcpus·irqbalance |
| 7-14 | [루트 파일시스템 (Buildroot)](/blog/embedded/modern-recipes/part7-14-rootfs-buildroot) | `make` 뒤에도 옛 프로그램이 도는 이유·overlay·부팅 스크립트 |

### Part 8: 메모리와 성능 (12편)

메모리를 어디에 어떻게 놓을지, 그 배치가 속도·용량·전력에 무엇을 바꾸는지 봅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 8-01 | [동적 메모리 (malloc 위험)](/blog/embedded/modern-recipes/part8-01-dynamic-memory) | fragmentation·pool·arena |
| 8-02 | [메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment) | alignment·packed·unaligned penalty |
| 8-03 | [캐시 라인 정렬](/blog/embedded/modern-recipes/part8-03-cache-alignment) | alignas·padding·line 크기 |
| 8-04 | [DMA-Friendly Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) | coherent vs streaming·IOMMU |
| 8-05 | [Zero-Copy Pipeline](/blog/embedded/modern-recipes/part8-05-zero-copy) | DMA-BUF·sendfile·io_uring·splice |
| 8-06 | [NUMA Memory Topology](/blog/embedded/modern-recipes/part8-06-numa) | first touch·membind·페이지 옮기기 |
| 8-07 | [SIMD 활용](/blog/embedded/modern-recipes/part8-07-simd) | vectorizer 보고·tail 처리·MVE·OpenMP SIMD |
| 8-08 | [ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon) | 4×4 행렬 곱·회색조·Sobel·CMSIS-DSP FFT |
| 8-09 | [Cortex-M3 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) | 패턴 잔여량·SP·함수별 프레임 |
| 8-10 | [펌웨어 용량 줄이기](/blog/embedded/modern-recipes/part8-10-code-size-optimization) | -Os·LTO·section gc |
| 8-11 | [전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization) | WFI 경합·절전 전환 비용·전하 예산 |
| 8-12 | [WCET 분석 준비](/blog/embedded/modern-recipes/part8-12-wcet-analysis) | 입력 상한·오류 경로·실행시간 기록 |

### Part 9: 동시성 응용 (10편)

여러 코어가 데이터를 나눌 때 잠금 없이 되는 것과 안 되는 것을 실행으로 가릅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 9-01 | [Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring) | SPSC·power-of-2·memory order |
| 9-02 | [Wait-Free Signaling](/blog/embedded/modern-recipes/part9-02-wait-free) | atomic flag·sequence·latest-value |
| 9-03 | [RCU 기초](/blog/embedded/modern-recipes/part9-03-rcu-basics) | grace period·reader 비용 |
| 9-04 | [Hazard Pointer](/blog/embedded/modern-recipes/part9-04-hazard-pointer) | 메모리 회수·ABA 회피 |
| 9-05 | [Compare-And-Swap 패턴](/blog/embedded/modern-recipes/part9-05-cas-patterns) | strong vs weak·exponential backoff |
| 9-06 | [Atomic operation 비용](/blog/embedded/modern-recipes/part9-06-atomic-cost) | 공유 카운터의 비용·나눌지 정하는 계산 |
| 9-07 | [Spinlock vs Mutex 결정](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex) | 인터럽트와 공유하는 잠금·커널 경고·PREEMPT_RT |
| 9-08 | [ABA 문제 회피](/blog/embedded/modern-recipes/part9-08-aba-problem) | tagged pointer·hazard pointer |
| 9-09 | [False sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing) | alignas·padding·per-CPU |
| 9-10 | [MPMC 큐](/blog/embedded/modern-recipes/part9-10-mpmc-queue) | mutex 큐와 Vyukov 큐 고르기·칸마다 두는 순번·멈춘 생산자 |

### Part 10: 디버깅 (12편)

증상마다 점검 순서를 정해 두고 한 단계씩 지웁니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 10-01 | [디버깅 마인드셋](/blog/embedded/modern-recipes/part10-01-debug-mindset) | 가설·실패율·git bisect·수정 확인 |
| 10-02 | [JTAG·SWD 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd) | 핀·VTref·속도·리셋·보호 설정 |
| 10-03 | [GDB 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) | OpenOCD·watchpoint·SWO |
| 10-04 | [하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) | xPSR·stacked PC·CFSR·HFSR |
| 10-05 | [UART 안 찍힐 때](/blog/embedded/modern-recipes/part10-05-uart-not-printing) | 변환기 루프백·레지스터·핀 토글·printf |
| 10-06 | [부팅 안 될 때](/blog/embedded/modern-recipes/part10-06-boot-failure) | 멈춘 pc·Default_Handler·크리스털·빈 플래시 |
| 10-07 | [인터럽트 누락/중복 진단](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) | pending·priority·level vs edge |
| 10-08 | [메모리 오염 진단](/blog/embedded/modern-recipes/part10-08-memory-corruption) | canary·MPU guard·watchpoint·asan |
| 10-09 | [타이밍/race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) | 명령마다 인터럽트 넣어 보기·기록 버퍼·확인할 시간 |
| 10-10 | [통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) | logic analyzer·protocol decoder·SPI mode |
| 10-11 | [로깅 시스템 설계](/blog/embedded/modern-recipes/part10-11-logging-system) | level·circular buffer·SWO·deferred |
| 10-12 | [포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) | core dump·MCU mini-dump·addr2line |

### Part 11: FPGA와 가속기 (17편)

FPGA와 PCIe 장치를 호스트 드라이버 쪽에서 봅니다. 마지막 세 편은 PCIe 위에서 메모리를 확장하는 CXL(Compute Express Link)입니다. 이 세 편은 다음 글 버튼으로는 12-13 뒤에 나오므로, 11-14에서 이어 읽으려면 아래 표에서 고릅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 11-01 | [FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics) | LUT·FF·BRAM·DSP slice |
| 11-02 | [Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) | 빠진 클록 제약·비동기 입력·build.tcl |
| 11-03 | [PCIe BAR 매핑](/blog/embedded/modern-recipes/part11-03-pcie-bar) | `0xffffffff`와 DMA 진단 |
| 11-04 | [AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) | AXI4·AXI4-Lite·AXI-Stream |
| 11-05 | [PS-PL 통신 (Zynq)](/blog/embedded/modern-recipes/part11-05-ps-pl-communication) | GP/HP/ACP·coherent vs non-coherent |
| 11-06 | [Mailbox Protocol](/blog/embedded/modern-recipes/part11-06-mailbox) | doorbell·ack·sequence 검사 |
| 11-07 | [Command Queue·SQ](/blog/embedded/modern-recipes/part11-07-cq-sq) | NVMe·io_uring·XDMA와의 차이 |
| 11-08 | [DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) | polling과 인터럽트 고르기·timeout과 다시 시작하기 |
| 11-09 | [PCIe Streaming](/blog/embedded/modern-recipes/part11-09-pcie-streaming) | BAR type·MSI-X·kernel bypass |
| 11-10 | [Vitis HLS](/blog/embedded/modern-recipes/part11-10-hls) | pragma·pipeline II·dataflow |
| 11-11 | [HLS 최적화](/blog/embedded/modern-recipes/part11-11-hls-optimization) | II를 막는 포트·의존성 가려내기, DEPENDENCE의 위험 |
| 11-12 | [Vitis AI](/blog/embedded/modern-recipes/part11-12-vitis-ai) | DPU·xmodel·VART |
| 11-13 | [OpenCL on FPGA](/blog/embedded/modern-recipes/part11-13-opencl-fpga) | single work-item kernel·channel·ivdep |
| 11-14 | [Quartus 프로젝트 준비](/blog/embedded/modern-recipes/part11-14-intel-quartus) | 리셋 시험·QSF·SDC 연결 |
| 11-15 | [PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) | CXL.io·CXL.cache·CXL.mem·Flex Bus |
| 11-16 | [QEMU CXL Type 3 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation) | 노트북에서 CXL 개발 환경 |
| 11-17 | [Linux CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) | cxl_pci·cxl_core·region·DAX |

### Part 12: Edge AI와 보안 (13편)

모델을 장치에서 돌릴 때의 시간·메모리·온도와, 장치를 지키는 펌웨어·통신 표준을 다룹니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 12-01 | [Edge Inference 개요](/blog/embedded/modern-recipes/part12-01-edge-inference) | cloud vs edge·latency·privacy |
| 12-02 | [Edge 추론 Pipeline 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) | stage latency·mailbox·buffer 수 |
| 12-03 | [NPU 구성 비교](/blog/embedded/modern-recipes/part12-03-npu-architecture) | Vela MAC 구성·메모리 설정 민감도·CSV 검산 |
| 12-04 | [Quantization](/blog/embedded/modern-recipes/part12-04-quantization) | PTQ·per-channel·calibration·LLM 4-bit |
| 12-05 | [TensorRT](/blog/embedded/modern-recipes/part12-05-tensorrt) | 엔진 빌드·출력 비교·실행 시간 분리 |
| 12-06 | [TFLite Micro](/blog/embedded/modern-recipes/part12-06-tflite-micro) | op resolver·tensor arena·MCU |
| 12-07 | [ONNX Runtime](/blog/embedded/modern-recipes/part12-07-onnx-runtime) | EP·CUDA/TensorRT/DML·minimal |
| 12-08 | [Thermal Management](/blog/embedded/modern-recipes/part12-08-thermal) | 10분 뒤의 처리량·trip point·전력 한도 고르기·nvpmodel·fan |
| 12-09 | [Jetson](/blog/embedded/modern-recipes/part12-09-jetson) | Orin 가속기 유무·GPU/DLA 비교·공유 메모리 |
| 12-10 | [Zero-Copy Camera](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) | V4L2·DMA-BUF·EGL/CUDA import·버퍼 반납 시점 |
| 12-11 | [온디바이스 LLM](/blog/embedded/modern-recipes/part12-11-on-device-llm) | llama.cpp·GGUF·KV cache·MLX |
| 12-12 | [TF-M·TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) | Cortex-M33 secure·PSA·MCUboot |
| 12-13 | [Matter·Thread](/blog/embedded/modern-recipes/part12-13-matter-thread) | poll 주기와 배터리·commissioning·multi-fabric |

## 글에 나오는 수치를 읽는 법

임베디드 글에서는 같은 "12 µs"라도 어디서 나온 값인지에 따라 쓸 수 있는 곳이 다릅니다. 수치를 만나면 그 글이 적은 출처를 먼저 보고, 아래 표로 자기 보드에 옮겨도 되는지 판단합니다.

| 수치의 출처 | 믿어도 되는 것 | 내 보드에서 다시 재야 하는 것 |
|---|---|---|
| 데이터시트·레퍼런스 매뉴얼 | 그 부품의 보장 범위 | 배선·전원·온도가 더해진 실제 여유 |
| QEMU·Renode 실행 | 명령과 레지스터의 동작 순서 | 시간, 클록 게이팅처럼 모델이 빼놓은 동작 |
| 개발용 컴퓨터나 가상 머신 측정 | 그 컴퓨터에서 두 방법의 차이 | 배수와 절대값 전부 |
| 식으로 계산한 값 | 식에 넣은 조건 아래의 결과 | 넣지 않은 조건 |

예를 들어 QEMU의 STM32 USART 모델은 클록을 켜지 않아도 글자를 내보냅니다. 에뮬레이터에서 된다는 사실이 보드에서 된다는 뜻은 아닙니다. 실행하지 못한 내용은 글에서 그렇다고 밝히고 근거 문서를 적습니다.

예제 코드는 주로 아래 칩을 기준으로 씁니다. 칩이 다르면 레지스터 이름과 숫자는 달라지지만 확인 순서는 그대로 쓸 수 있습니다.

| 플랫폼 | 코어 | 주로 나오는 곳 |
|---|---|---|
| STM32F405/407 | Cortex-M4 | Part 1~5, 10 |
| STM32H743·STM32F746 | Cortex-M7 | UART 허용 오차(1-04), LTDC 화면(5-07) |
| QEMU `mps2-an385`·`mps2-an386` | Cortex-M3·M4 | Part 2, 6, 8~10 |
| QEMU `netduinoplus2` | STM32F405 모델(Cortex-M4) | Part 1, 3, 4, 10 일부 |
| i.MX8M Mini EVK, QEMU `virt` | Cortex-A53, 가상 보드 | Part 7 |
| Debian 13 arm64 가상 머신 | 호스트 CPU | Part 3, 7~9, 11, 12 |
| Apple M2 Pro | 측정에 쓴 개발 컴퓨터 | Part 8, 9, 11, 12 일부 |
| Zynq-7000, Artix-7 | FPGA | Part 11 |
| Jetson Orin | GPU·DLA | Part 12. 문서로 정리했고 보드에서 돌리지는 않았습니다 |

Arm 코드는 주로 `arm-none-eabi-gcc`와 QEMU로 빌드해 돌리고, HDL은 Icarus Verilog나 Yosys로 확인합니다. 버전에 따라 출력이 달라지므로 재현할 때는 각 글이 적은 버전에 맞춥니다.

## 더 깊이 들어갈 때

레시피는 문제를 푸는 데 필요한 깊이에서 멈춥니다. 내부 구조가 궁금해지면 아래 시리즈로 갑니다.

| 궁금한 것 | 이 시리즈 | 깊이 다루는 시리즈 |
|---|---|---|
| 스케줄러와 동기화가 안에서 어떻게 도는지 | Part 6 | [Practical RTOS Internals](/blog/embedded/rtos/practical-internals/00-preface) |
| 왜 느린지 측정으로 밝히는 방법 | Part 8, 9 | [Embedded Performance Engineering](/blog/embedded/performance-engineering/00-preface) |
| 같은 일을 C++로 하는 법 | 대부분 C 코드(Part 9는 C++도 씀) | [Embedded C++ for Real Systems](/blog/embedded/embedded-cpp/00-preface) |
| TrustZone을 RTOS와 함께 쓰는 법 | [12-12 TF-M·TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) | [Practical RTOS Internals 4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) |

## 레퍼런스

각 레시피의 근거 문서와 판은 그 글 안에 적혀 있습니다. 아래는 시리즈 전체에 걸쳐 곁에 두기 좋은 자료입니다.

- Elecia White, *Making Embedded Systems*, 2nd ed., O'Reilly, 2024 — Part 4~6의 배경
- Jonathan Corbet, Alessandro Rubini, Greg Kroah-Hartman, [*Linux Device Drivers*](https://lwn.net/Kernel/LDD3/), 3rd ed., O'Reilly, 2005 — Part 7. 커널 2.6 기준이라 API는 [현행 커널 문서](https://docs.kernel.org/)와 함께 봅니다
- Maurice Herlihy, Nir Shavit, Victor Luchangco, Michael Spear, *The Art of Multiprocessor Programming*, 2nd ed., Morgan Kaufmann, 2020 — Part 9
- David R. Butenhof, *Programming with POSIX Threads*, Addison-Wesley, 1997 — Part 9
- Pong P. Chu, *FPGA Prototyping by SystemVerilog Examples: Xilinx MicroBlaze MCS SoC Edition*, 2nd ed., Wiley, 2018 — Part 11
- Miro Samek, [*Modern Embedded Systems Programming*](https://www.state-machine.com/video-course/) — Cortex-M을 다루는 공개 영상 강의. Part 2~6
- [LWN.net](https://lwn.net) — Linux 커널 변경을 따라갈 때
- [Interrupt](https://interrupt.nordicsemi.com/) — Memfault 블로그로 시작해 지금은 Nordic Semiconductor가 운영하는 임베디드 펌웨어 글 모음

---

다음 글: [Part 1-01: 디지털 신호 기초](/blog/embedded/modern-recipes/part1-01-digital-signal-basics)
