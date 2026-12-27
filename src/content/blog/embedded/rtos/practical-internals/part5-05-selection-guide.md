---
title: "RTOS 선택 가이드 — Footprint·License·Certification·Ecosystem"
slug: "embedded/rtos/practical-internals/part5-05-selection-guide"
date: 2026-05-08T09:50:00
description: "새 보드에 올릴 RTOS를 탈락 조건, 이미 있는 기능, 같은 보드의 image, 장기 비용 순서로 좁힙니다. FreeRTOS·ThreadX·Zephyr·NuttX의 라이선스·인증·지원 기간을 표로 비교하고, 같은 일을 하는 image 네 개를 QEMU에서 돌려 크기를 잽니다."
series: "Practical RTOS Internals"
seriesOrder: 50
tags: [selection, comparison, freertos, threadx, zephyr, nuttx]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **RTOS는 점수를 매겨 고르기보다 탈락시켜 고릅니다.** 보드 지원·라이선스·안전 인증처럼 하나만 어긋나도 못 쓰는 조건을 먼저 보고, 남은 후보만 같은 보드의 image와 지원 기간으로 비교합니다.

## 어떤 문제를 푸는가

새 보드에 올릴 RTOS를 골라야 합니다. 검색하면 "가장 작다", "가장 안전하다", "생태계가 가장 크다"는 말이 후보마다 나옵니다. 기준이 다른 장점을 나란히 놓으면 순위를 정할 수 없고, 한번 정하면 드라이버와 빌드 환경이 그 RTOS에 맞춰 쌓여서 바꾸기도 어렵습니다.

집을 구할 때 전망부터 비교하지 않는 것과 같습니다. 예산과 통근 시간으로 못 살 집을 먼저 지우고, 남은 집만 직접 가서 물을 틀어 봅니다. RTOS에서는 보드 지원이나 안전 인증이 예산에 해당하고, 직접 만들어 본 image가 물을 틀어 보는 일에 해당합니다.

이 글은 제품 하나를 끝까지 따라가며 후보를 줄입니다. 가정은 다음과 같습니다.

- 배터리로 도는 심박 센서이고, BLE(Bluetooth Low Energy)로 휴대폰에 값을 보냅니다.
- 칩은 Nordic nRF52840(Cortex-M4F core 하나, flash 1 MB, RAM 256 KB)이고 개발 보드는 nRF52840 DK(Development Kit)입니다.
- 의료기기가 아니어서 기능 안전 인증은 필요 없습니다.
- 2027년에 출시하고, 그 뒤 약 5년 동안 보안 수정을 받아야 합니다.

비교할 후보는 소스를 공개하는 FreeRTOS V11.3.3, Eclipse ThreadX 6.5.2(태그 `v6.5.2.202603b_rel`), Zephyr v4.5.1, Apache NuttX 13.1.1입니다. 이 시리즈의 소스 분석은 FreeRTOS V11.2.0, Zephyr v3.7.0, NuttX 13.1.0을 읽었지만, 새 제품은 새 버전에서 시작하므로 이 글은 2026년 12월에 나와 있는 최신 태그를 씁니다. VxWorks·QNX·INTEGRITY·SAFERTOS 같은 상용 제품은 image를 직접 만들 수 없으므로 안전 인증을 볼 때만 다룹니다.

## 확인하는 순서

![탈락 조건, 이미 있는 기능, 같은 보드의 image, 장기 비용을 차례로 확인하는 네 단계와, BLE 심박 센서에서 단계마다 얻은 결과. 마지막에 Zephyr 4.5로 개발하고 4.6에서 출시하기로 정함](/images/blog/rtos/diagrams/part5-05-selection-order.svg)

왼쪽이 확인하는 순서이고 오른쪽이 심박 센서에서 나온 결과입니다. 위에 있을수록 확인하기 쉽고, 어긋나면 되돌릴 방법이 없는 조건입니다. 문서와 저장소만 봐도 답이 나오는 1·2단계로 후보를 두세 개까지 줄인 뒤, 손이 가는 3단계의 image를 만듭니다.

## 1단계 — 하나만 어긋나도 탈락하는 조건

다섯 가지를 봅니다. 제품에 필요 없는 조건은 건너뜁니다.

| 조건 | FreeRTOS V11.3.3 | ThreadX 6.5.2 | Zephyr v4.5.1 | NuttX 13.1.1 |
| --- | --- | --- | --- | --- |
| 저장소가 제공하는 지원 단위 | core별 포트 | core별 포트 | 보드 | 보드 |
| 커널 라이선스 | MIT | MIT | Apache-2.0 | Apache-2.0 |
| 안전 인증 | 커널 자체는 없음, 별도 제품 SAFERTOS | 커널 6.1.1에 인증서 | 없음, IEC 61508 SIL 3을 목표로 진행 | 13.1.1 문서에 언급 없음 |
| 메모리 보호 | MPU 포트 | Modules의 선택 기능 | `CONFIG_USERSPACE` | Protected(MPU)·Kernel(MMU) 빌드 |
| SMP 지원을 확인할 곳 | 포트의 헤더 | `ports_smp/`의 core 이름 | SoC의 Kconfig | 칩의 Kconfig에서 `ARCH_HAVE_MULTICPU` |

### 보드와 무선

core가 같다고 바로 쓸 수 있는 것은 아닙니다. FreeRTOS와 ThreadX의 커널 저장소는 Cortex-M4 같은 core까지 지원하고, 클록과 핀 설정, 드라이버는 칩 공급자의 SDK(Software Development Kit)에서 가져와야 합니다. Zephyr와 NuttX는 보드 단위로 이 부분까지 담습니다. 저장소에서 이름을 찾으면 바로 확인됩니다. 아래 명령은 [글 끝](#전체-코드로-재현하기)의 `get.sh`가 만드는 `src/` 폴더에서 실행했습니다.

```text
$ ls FreeRTOS-Kernel/portable/GCC | grep CM4
ARM_CM4_MPU
ARM_CM4F
$ ls threadx/ports | grep m4
cortex_m4
$ ls zephyr/boards/nordic | grep 52840
nrf52840dk
nrf52840dongle
$ ls nuttx/boards/arm/nrf52 | grep 52840
nrf52840-dk
nrf52840-dongle
xiao-nrf52840
```

문서나 블로그에서 본 보드 이름을 그대로 믿지 않고 쓰려는 태그에서 찾습니다. [5-02](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)에서 찾은 `nucleo_f407g`는 있을 법한 이름이지만 Zephyr에 없는 보드였습니다. 같은 칩이라도 보드 정의가 있어야 바로 빌드됩니다. 없으면 [5-04](/blog/embedded/rtos/practical-internals/part5-04-porting)의 포팅 작업이 일정에 들어갑니다.

심박 센서에는 BLE가 필요한데, FreeRTOS와 ThreadX의 커널 저장소에는 BLE가 없습니다. 칩 공급자의 SDK나 다른 BLE 스택을 골라 직접 붙이고 업데이트도 따로 따라가야 합니다. 붙여서 만들 수 있으므로 탈락은 아닙니다. 다만 Zephyr와 NuttX의 저장소에는 nRF52840 DK에서 BLE까지 빌드하는 샘플이나 구성이 이미 있습니다. 그래서 이 둘을 먼저 보고, FreeRTOS와 ThreadX는 둘 다 맞지 않을 때 돌아올 예비 후보로 둡니다.

### 라이선스

네 커널은 MIT 아니면 Apache-2.0(Apache License 2.0)이라 제품 소스를 공개하라는 조건이 없습니다. 대신 저작권과 라이선스 문구를 제품에 함께 넣어야 합니다. 하지만 커널의 `LICENSE`만 보고 끝내면 안 됩니다. image에는 칩 공급자의 라이브러리처럼 라이선스가 다른 부품도 들어가기 때문입니다.

NuttX의 nRF52840 BLE 구성이 그런 예입니다. 무선 신호를 다루는 controller로 Nordic의 SoftDevice Controller를 쓰는데, 이 라이브러리의 5-Clause 라이선스 4항은 **Nordic 칩에서만** 쓰도록 제한합니다. NuttX도 `CONFIG_ALLOW_BSDNORDIC_COMPONENTS`를 직접 켜야 빌드되게 해 두었습니다. nRF52840만 쓴다면 문제가 없지만, 나중에 다른 회사 칩으로 옮길 계획이 있다면 그 부분은 가져갈 수 없습니다. 후보를 정할 때 image에 들어가는 구성 요소를 적고 각각의 라이선스 파일을 모아 둡니다. 배포 조건의 최종 판단은 회사의 법무 담당자에게 맡깁니다.

### 안전 인증

기능 안전 인증은 "이 소프트웨어의 결함이 사람을 다치게 하지 않도록 정해진 절차로 만들었다"는 것을 외부 기관이 확인한 문서입니다. 산업용은 IEC 61508, 자동차는 ISO 26262, 의료기기 소프트웨어는 IEC 62304, 항공은 DO-178C를 씁니다. 표준마다 요구하는 엄격함을 등급으로 나누는데, IEC 61508은 SIL(Safety Integrity Level) 1~4, ISO 26262는 ASIL(Automotive SIL) A~D이고 뒤로 갈수록 엄격합니다. 제품에 이 요구가 있으면 후보가 크게 줄고, **인증받은 버전**이 무엇인지가 가장 중요해집니다.

ThreadX가 좋은 예입니다. ThreadX Alliance의 인증 페이지에 따르면 인증서가 있는 커널은 6.1.1이고 SMP 커널은 6.1.3입니다. 같은 페이지는 제품을 인증받으려면 인증서가 있는 버전만 쓸 수 있다고 못 박습니다. 이 글이 빌드하는 6.5.2는 "ThreadX는 인증받은 RTOS"라는 문장에 들어가지 않습니다. 안전 매뉴얼이 든 산출물 묶음은 ThreadX Alliance 회원이 따로 라이선스를 사야 합니다. 커널 소스가 MIT라고 해서 인증 자료까지 무료인 것은 아닙니다.

Zephyr의 safety 문서는 제한된 소스 범위에 대해 IEC 61508 SIL 3 인증을 얻는 것이 목표라고 적습니다. 목표이지 결과가 아니므로, 지금 인증이 필요한 제품에는 근거로 쓸 수 없습니다.

상용 제품은 공급자가 공개한 내용만 옮기면 다음과 같습니다.

| 제품 | 공급자가 밝힌 인증 |
| --- | --- |
| SAFERTOS (WITTENSTEIN) | IEC 61508-3 SIL 3, ISO 26262 ASIL D(TÜV SÜD). IEC 62304도 언급. FreeRTOS의 기능 모델을 바탕으로 다시 개발한 별도 제품 |
| QNX OS for Safety 8.0 | ISO 26262 ASIL D, IEC 61508 SIL 3, IEC 62304 Class C(TÜV Rheinland) |
| VxWorks (Wind River) | 인증에 쓸 수 있다고 밝힌 표준: DO-178C, IEC 61508, IEC 62304, ISO 26262. Cert Edition과 VxWorks 653이 인증 증거를 제공 |
| INTEGRITY (Green Hills) | IEC 61508 SIL 3, ISO 26262 ASIL D, EN 50128 SIL 4. 항공용 INTEGRITY-178은 DO-178B/C DAL A |

표의 EN 50128은 철도 소프트웨어 표준이고, DAL(Design Assurance Level)은 항공의 등급으로 A가 가장 엄격합니다.

제품 이름만으로는 내 구성이 인증 범위에 드는지 알 수 없습니다. 견적을 받을 때 이렇게 묻습니다. 표에 없는 µC/OS나 PX5를 검토할 때도 질문은 같습니다.

- 인증서에 적힌 **버전, CPU, 컴파일러 버전, 설정**은 무엇이고 우리 것과 같은가
- 네트워크 스택과 드라이버도 범위에 드는가, 커널만인가
- 안전 매뉴얼과 시험 결과를 받을 수 있는가, 가격과 사용 조건은 무엇인가
- 보안 수정을 적용하면 인증은 어떻게 되는가

보안 인증은 기능 안전과 별개입니다. PSA Certified 같은 등급은 [4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm)에서 이어집니다.

### 메모리 보호와 SMP

메모리 보호는 태스크 하나의 잘못된 포인터가 커널이나 다른 태스크의 데이터를 덮지 못하게 막는 기능입니다. MCU에서는 MPU(Memory Protection Unit), 더 큰 프로세서에서는 MMU(Memory Management Unit)가 접근을 검사합니다. 네 후보 모두 방법이 있지만 보호하는 단위가 다릅니다. FreeRTOS의 MPU 포트와 Zephyr의 user mode는 태스크마다 접근할 영역을 정합니다. ThreadX는 따로 빌드해 올리는 module 단위인데, module이 이 보호를 넘을 수 있는 취약점이 2026년 11월의 `202603b`에서 고쳐졌으므로 그 이후 태그를 씁니다. NuttX의 Protected 빌드는 커널과 앱 전체를 둘로 나눕니다. 그래서 NuttX Protected에서는 앱끼리 서로를 보호하지 못합니다([5-06](/blog/embedded/rtos/practical-internals/part5-06-nuttx)). 동작 원리는 [4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에 있습니다.

SMP(Symmetric Multi-Processing)는 커널 하나가 여러 core에 태스크를 나눠 주는 방식입니다. "SMP 지원"이라는 말보다 **내 칩에서** 되는지를 봅니다. FreeRTOS V11.3.3은 RP2040, Cortex-M33 등 몇몇 포트에서만 됩니다([4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)). Cortex-M33 SMP는 V11.3.1에 들어왔으므로, 4단계에서 볼 LTS의 커널 V11.3.0에는 없습니다. 기능이 있는 버전과 오래 지원하는 버전도 함께 확인합니다. ThreadX의 `ports_smp`에는 Cortex-A와 Cortex-R8은 있어도 Cortex-M은 없습니다.

두 조건이 모두 필요하면 **함께 켤 수 있는지**도 확인합니다. FreeRTOS의 Cortex-M33 포트는 MPU와 SMP를 각각 지원하지만 함께 켜면 빌드를 멈춥니다.

```c title="portable/GCC/ARM_CM33_NTZ/non_secure/portmacrocommon.h"
#if ( configNUMBER_OF_CORES > 1 )
    #if ( portVALIDATED_FOR_SMP != 1 ) || ( configENABLE_MPU == 1 ) || ( configENABLE_TRUSTZONE == 1 )
        #error "Multi-core SMP is currently only validated for Cortex-M33 non-TrustZone non-MPU port."
```

표의 두 칸이 모두 "지원"이어도 제품은 만들지 못하는 경우입니다. 심박 센서는 core가 하나이고 외부 코드를 올리지 않으므로 두 조건을 요구하지 않습니다.

## 2단계 — 이미 있는 기능

탈락하지 않은 후보는 "내가 직접 만들어야 할 것이 얼마나 남는가"로 비교합니다.

| 항목 | FreeRTOS V11.3.3 | ThreadX 6.5.2 | Zephyr v4.5.1 | NuttX 13.1.1 |
| --- | --- | --- | --- | --- |
| 기본 API | `xTask*`, `xQueue*` | `tx_*` | `k_*` | POSIX(`pthread_*`, `mq_*`) |
| 스케줄링 | 우선순위 선점, 같은 우선순위는 time slicing | 우선순위 선점, preemption-threshold | 우선순위 선점과 협력형, EDF 선택 가능 | 우선순위 선점, RR·sporadic 선택 가능 |
| 높은 우선순위 | 큰 숫자 | 작은 숫자 | 작은 숫자 | 큰 숫자 |
| POSIX | 커널 저장소에 없음 | 일부 함수를 감싼 계층 | 일부를 구현한 계층 | 기본 API |
| 드라이버 | 없음 | 없음 | 저장소에 포함 | 저장소에 포함 |
| 네트워크 | 별도 FreeRTOS-Plus-TCP | 별도 NetX Duo | 저장소에 포함, BLE 포함 | 저장소에 포함, BLE host 포함. nRF52840의 controller는 Nordic 라이브러리 |

처음 보는 용어를 짧게 풀면, preemption-threshold는 정한 우선순위보다 높은 태스크만 나를 밀어낼 수 있게 하는 기능입니다. EDF(Earliest Deadline First)는 데드라인이 가까운 스레드를 먼저 돌리는 방식입니다. RR(Round Robin)은 같은 우선순위끼리 시간을 나눠 쓰고, sporadic은 정해 둔 시간을 다 쓰면 우선순위를 낮춥니다.

**POSIX**(Portable Operating System Interface)는 유닉스 계열이 함께 쓰는 API 표준입니다. Linux에서 쓰던 코드를 가져올 계획이라면 큰 차이가 됩니다. 이때 "POSIX 지원"이라는 이름만 보지 않고, 코드가 부르는 함수를 목록으로 뽑아 후보의 소스에서 찾습니다. 커널마다 구현한 범위가 다릅니다.

심박 센서에 필요한 것은 심박 서비스, 페어링, 배터리 서비스, 전원 관리, 그리고 무선 펌웨어 업데이트입니다. 5년 동안 보안 수정을 받아도 이미 팔린 제품에 넣을 수 없으면 소용이 없습니다. Zephyr에는 심박 서비스와 페어링까지 들어 있는 `peripheral_hr` 샘플이 있고, BLE의 host(연결과 페어링, 서비스를 맡는 위쪽 절반)와 controller(무선 신호를 맡는 아래쪽 절반)가 모두 소스로 들어 있습니다. NuttX에도 nRF52840 DK용 BLE 구성이 둘 있습니다. `sdc`는 NuttX가 가진 host를, `sdc_nimble`은 외부의 Apache NimBLE을 host로 쓰고, controller는 둘 다 앞에서 본 Nordic 라이브러리를 받습니다. 외부 코드를 받는 것은 두 후보가 같습니다. Zephyr의 이 샘플도 `CMSIS_6`, `hal_nordic`, `mbedtls`, `tf-psa-crypto`를 함께 씁니다. 차이는 BLE 스택을 누가 관리하느냐입니다. Zephyr에서는 host와 controller의 문제를 한 프로젝트에 묻고, NuttX에서는 controller의 문제를 Nordic에 물어야 합니다. NuttX 13.1.1이 받는 controller는 `sdk-nrfxlib` v2.3.0으로 고정돼 있어, 보안 수정이 나오면 이 버전도 직접 올려야 합니다. 이 단계에서 Zephyr를 첫 번째로 두고 image를 만들어 봅니다.

표에 없는 RT-Thread도 이 방식의 후보가 됩니다. 커널과 파일 시스템, shell, POSIX 계층을 한 저장소에 두고 라이선스는 Apache-2.0입니다. [5-03](/blog/embedded/rtos/practical-internals/part5-03-rt-thread)에서 v5.1.0을 빌드했을 때 QEMU 보드용 BSP(Board Support Package)는 바로 돌았지만 Linux simulator용 BSP는 arm64 Debian 13에서 glibc 헤더와 충돌해 빌드되지 않았습니다. 이런 차이는 기능 표에 나오지 않으므로, 마지막 두세 후보는 하루를 들여서라도 직접 빌드합니다.

## 3단계 — 같은 보드에서 image를 만들어 비교

크기를 비교하려면 RTOS 말고는 모두 같아야 합니다. 출력 방식이나 heap 크기가 다르면 숫자에 그 차이가 섞입니다. 그래서 네 후보로 똑같은 일을 하는 image를 만들었습니다.

- **보드**: QEMU 11.2.0의 `mps2-an521`(Cortex-M33). [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)과 같은 보드이고 네 후보 모두 지원합니다. QEMU에는 nRF52840 모델이 없어 심박 센서 image는 뒤에서 따로 빌드합니다.
- **컴파일러**: Arm GNU Toolchain 14.2.Rel1, `-Os`, 쓰지 않는 함수 제거
- **하는 일**: producer가 10 ms마다 큐에 숫자를 넣고, consumer가 꺼내 UART에 출력
- **공통 조건**: producer와 consumer의 스택 512 byte씩, 1 ms tick, 같은 UART 출력 코드(`board.c`)
- **맞추지 못한 조건**: Zephyr와 NuttX는 자기 시작 코드를 쓰고, FreeRTOS와 ThreadX는 `.data` 복사와 `.bss` 초기화를 뺀 짧은 시작 코드를 씁니다. NuttX의 `main()` 스택은 1,024 byte입니다. 장치 인터럽트 표도 FreeRTOS와 ThreadX는 80개, Zephyr는 96개, NuttX는 130개로 다릅니다. 그래서 결과는 이 설정의 크기이지 각 RTOS가 줄일 수 있는 최소 크기가 아닙니다.

FreeRTOS 쪽 태스크는 이렇습니다. 나머지 셋도 API 이름만 다르고 구조는 같습니다. 전체 파일은 [글 끝](#전체-코드로-재현하기)에 있습니다.

```c title="freertos/app.c (일부)"
static void producer(void *arg)
{
    (void)arg;
    for (uint32_t n = 1;; n++) {
        vTaskDelay(pdMS_TO_TICKS(10));
        xQueueSend(queue, &n, portMAX_DELAY);
    }
}
static void consumer(void *arg)
{
    uint32_t n = 0;
    (void)arg;
    while (n < 5) {
        xQueueReceive(queue, &n, portMAX_DELAY);
        board_got(n);
    }
    board_exit();
}
```

`arm-none-eabi-size`의 출력과 QEMU 실행 결과입니다. `text`는 flash에 들어가는 코드와 상수, `data`는 초깃값이 있는 변수(flash와 RAM 양쪽을 차지), `bss`는 0으로 시작하는 변수(RAM만 차지)입니다.

```text
   text	   data	    bss	    dec	    hex	filename
   4118	      0	   2564	   6682	   1a1a	out/plain/freertos.elf
  26672	    128	   3040	  29840	   7490	out/plain/nuttx.elf
   4972	      4	   2364	   7340	   1cac	out/plain/threadx.elf
   8204	     72	   3338	  11614	   2d5e	out/plain/zephyr.elf
out/plain/freertos.elf: got 1 got 2 got 3 got 4 got 5
out/plain/nuttx.elf: got 1 got 2 got 3 got 4 got 5
out/plain/threadx.elf: got 1 got 2 got 3 got 4 got 5
out/plain/zephyr.elf: got 1 got 2 got 3 got 4 got 5
```

flash 순서는 FreeRTOS, ThreadX, Zephyr, NuttX입니다. 숫자가 어디서 오는지 링커 맵 파일의 크기를 소스 디렉터리별로 더해 보면 순위보다 쓸모 있는 정보가 나옵니다.

| image | flash(text+data) | RAM(data+bss) | RAM 중 스택 | 큰 항목 |
| --- | --- | --- | --- | --- |
| FreeRTOS | 4,118 | 2,564 | 2,048 | 태스크와 큐 함수 |
| ThreadX | 4,976 | 2,368 | 1,536 | 큐·스레드 함수, API마다 있는 인자 검사 |
| Zephyr | 8,276 | 3,410 | 2,560 | 커널 4,057, Cortex-M 코드 1,352, 인터럽트 표 1,152 |
| NuttX | 26,800 | 3,168(idle 스택 512와 heap 3,588 별도) | 512 | `sched/` 12,463, `fs/` 4,595 |

- **RAM의 대부분은 스택입니다.** ThreadX는 할 일이 없으면 스케줄러 안에서 기다리므로 idle 태스크 스택 512 byte가 없습니다. 대신 스레드 관리 구조체와 타이머 목록이 커서 RAM은 FreeRTOS보다 196 byte만 적습니다. Zephyr에는 `main` 스레드 스택이 하나 더 있습니다. 태스크 하나의 스택을 512 byte에서 2 KB로 늘리면 앞의 세 image 사이의 차이는 모두 묻힙니다.
- **FreeRTOS와 ThreadX의 차이는 검사 설정으로도 뒤집힙니다.** ThreadX의 인자 검사를 `-DTX_DISABLE_ERROR_CHECKING`으로 끄면 flash가 4,380 byte이고, 반대로 FreeRTOS에 `#define configASSERT(x) if (!(x)) { for (;;) {} }`를 넣으면 4,418 byte입니다.
- **Zephyr의 인터럽트 표**는 핸들러마다 인자를 넘기기 위한 표 768 byte가 더해진 결과입니다.
- **NuttX는 `bss`만 보면 안 됩니다.** idle 태스크의 스택 512 byte는 `bss` 바로 뒤에 두어 `size`에 나오지 않고, 다른 태스크의 스택과 관리 구조체는 실행 중에 heap에서 잡습니다. 아래 코드에는 넣지 않았지만 `nuttx/app.c`의 `board_exit()` 바로 앞에서 `mallinfo().uordblks`를 출력하면 3,588이 나옵니다. 셋을 더하면 RAM은 7,268 byte로 네 image 가운데 가장 큽니다. flash는 `sched/`가 12,463 byte로 절반 가까이를 차지합니다. 스케줄러와 함께 pthread, 메시지 큐, 시그널처럼 POSIX API를 이루는 코드가 여기에 있습니다. 파일 시스템 코드 4,595 byte도 들어갑니다. `mq_open()`으로 연 큐는 이름이 있는 파일처럼 다뤄지므로, 큐 하나만 써도 이름을 찾는 코드가 따라옵니다.

### 설정 하나로 순위가 바뀝니다

위 실험의 출력 코드는 숫자 한 자리만 찍습니다. 실제 펌웨어라면 `snprintf()`로 문자열을 만드는 일이 많으니, 그 한 줄만 바꿔 다시 빌드했습니다. 서식 처리는 스택을 많이 써서 consumer 스택은 네 image 모두 2 KB로 늘렸습니다.

```c title="board.c (일부)"
#if LAB_SNPRINTF
    char line[16];
    snprintf(line, sizeof line, "got %u\n", (unsigned)n);
#else
```

FreeRTOS와 ThreadX에는 C 라이브러리가 없어서 toolchain의 newlib을 씁니다. newlib에는 크기를 줄인 nano 판과 전체 판이 있고, 링커 옵션 `--specs=nano.specs`를 넣느냐 빼느냐로 갈립니다. Zephyr와 NuttX는 자기 C 라이브러리를 씁니다. 단위는 byte이고 flash(text+data)입니다.

| 출력 방식 | FreeRTOS | ThreadX | Zephyr | NuttX |
| --- | --- | --- | --- | --- |
| 숫자 한 자리(앞의 표) | 4,118 | 4,976 | 8,276 | 26,800 |
| `snprintf()`, newlib-nano | 6,604 | 7,488 | 11,404 | 26,792 |
| `snprintf()`, newlib 전체 판 | **37,108** | **37,984** | 11,404 | 26,792 |

`--specs=nano.specs` 한 단어를 빼자 가장 작던 FreeRTOS image가 NuttX보다 커졌습니다. 전체 판의 `snprintf()`는 부동소수점 출력까지 지원하느라 관련 코드를 함께 끌어옵니다. NuttX가 거의 그대로인 것은 서식 처리 코드가 처음부터 image에 들어 있었기 때문입니다. "FreeRTOS는 4 KB"라는 문장은 맞지만 **어떤 설정에서** 그런지 없으면 후보를 고르는 데 쓸 수 없습니다.

기능을 켤 때도 같습니다. Zephyr image에서 MPU와 user mode를 켜면(`CONFIG_ARM_MPU=y`, `CONFIG_USERSPACE=y`) 스레드를 user mode로 옮기기 전인데도 flash가 8,276에서 23,816 byte로 늘어납니다. MPU 영역을 맞추느라 비는 자리까지 세면 26,892 byte입니다. 1단계에서 메모리 보호를 필수로 정했다면 처음부터 켠 채로 비교해야 합니다.

### 제품 기능을 넣고 다시 봅니다

이제 심박 센서에 가까운 image를 만듭니다. Zephyr의 `peripheral_hr` 샘플을 nRF52840 DK용으로 빌드하면 링커가 이렇게 알려 줍니다. 심박·배터리 서비스와 페어링, 로그가 들어 있습니다.

```text
Memory region         Used Size  Region Size  %age Used
           FLASH:      164704 B         1 MB     15.71%
             RAM:       28476 B       256 KB     10.86%
```

BLE를 넣으니 flash가 160 KB를 넘습니다. 남은 두 후보인 Zephyr와 NuttX의 최소 image 차이는 18,524 byte로 이 칩 flash의 1.8%이고, FreeRTOS와 Zephyr의 차이 4 KB는 0.4%입니다. 심박 센서에서는 **커널 크기로 후보를 가를 이유가 없습니다.** 반대로 flash가 32 KB인 칩이라면 이 image는 들어가지 않고, 4 KB 차이가 다시 중요해집니다. 크기 비교는 남은 flash와 견줘야 결론이 나옵니다. NuttX의 `sdc_nimble` image는 만들지 않았으므로, 여기서 확인한 것은 Zephyr가 크기 때문에 탈락하지 않는다는 점까지입니다.

이 image는 빌드만 했고 제품도 아닙니다. 샘플은 가짜 심박 값을 보내며, 센서 드라이버와 페어링 키 저장, 펌웨어 업데이트가 들어 있지 않습니다. 새 image를 받아 둘 자리를 따로 두면 flash를 image 두 벌로 나눠 써야 하므로, 1 MB가 아니라 그 절반과 비교합니다. 전류와 무선 동작은 개발 보드에서 재야 하고, 배터리 제품이라면 연결을 유지하는 동안과 쉬는 동안의 전류를 나눠 잽니다.

### 응답 시간은 QEMU로 재지 않습니다

위 실행은 네 image가 같은 일을 끝낸다는 것만 보여 줍니다. QEMU는 명령어의 실제 cycle과 메모리 지연을 흉내 내지 않으므로 빠르기의 근거가 되지 않습니다. 데드라인이 있는 제품이라면 실제 보드에서 인터럽트가 걸린 뒤 태스크가 깨어나기까지를 cycle counter로 재고, 평균보다 **최댓값과 분포**를 남깁니다. DMA(Direct Memory Access)와 다른 인터럽트가 함께 도는 부하도 걸어 둡니다. [5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)의 `cyclictest`가 Linux에서 같은 생각으로 재는 도구입니다.

## 4단계 — 출시한 뒤의 비용

RTOS를 고르면 출시 뒤에도 그 프로젝트의 수정본을 계속 받아야 합니다. 먼저 언제까지 받을 수 있는지 봅니다. LTS(Long Term Support)는 새 기능 없이 보안 수정과 중요한 버그 수정만 오래 넣어 주는 버전입니다.

| 후보 | 지원 정책 |
| --- | --- |
| FreeRTOS | LTS를 2년 지원. 202604-LTS는 커널 V11.3.0을 담고 2028-04-30까지. 그 뒤 최대 10년은 AWS의 별도 연장 계약(EMP)이며, AWS가 12개월 전에 알리고 끝낼 수 있음 |
| ThreadX | 분기마다 새 버전. LTS 브랜치도, 이전 버전에 수정을 넣는 일도 없음. 지원 대상은 6.5.x |
| Zephyr | 일반 버전 약 1년, LTS 약 5년. 4.5는 2027-10-28까지, 3.7(LTS3)은 2029-07-27까지. 다음 LTS는 2027년 4월 예정인 4.6 |
| NuttX | 3개월마다 새 버전을 목표로 함. 오래 지원하는 버전이 있는지는 커뮤니티에 물을 것 |

이 표를 1단계와 함께 보면 놓치기 쉬운 문제가 드러납니다. ThreadX에서 인증서가 있는 커널은 6.1.1인데 공개 저장소의 보안 수정은 6.5.x에만 들어갑니다. `202603b`가 고친 취약점 8건도 릴리스 노트에 따르면 6.0.1이나 해당 포트가 처음 들어온 버전부터 있었습니다. 인증이 필요한 제품이라면 6.1.1의 취약점을 누가 고치고 다시 평가하는지를 계약 전에 정해야 합니다.

심박 센서는 2027년에 출시해 약 5년을 버텨야 합니다. 3.7 LTS로 시작하면 2029년 7월에 지원이 끝나 모자랍니다. 그래서 4.5로 개발을 시작하고, 2027년 4월로 예정된 4.6 LTS로 옮긴 뒤 출시합니다. 다만 LTS의 약 5년은 제품을 낸 날이 아니라 그 버전이 나온 날부터 셉니다. 4.6의 지원은 2032년 4월쯤 끝나므로, 2027년 10월에 출시하면 마지막 반년이 빕니다. 그 전에 2029년 10월로 예정된 다음 LTS인 5.4로 한 번 옮기는 작업도 계획에 넣습니다. 4.6이 늦어지면 출시 일정도 다시 봐야 하므로, 이 의존성을 계획에 적어 둡니다.

### 프로젝트가 끝나는 경우

지원 기간보다 먼저 프로젝트 자체가 끝날 수도 있습니다. Arm의 Mbed가 그랬습니다. 공식 안내는 Mbed가 2026년 7월에 종료됐고, 온라인 도구로는 더 이상 빌드할 수 없으며, Mbed OS 소스는 공개로 남지만 Arm이 유지·지원하지 않는다고 적습니다. 로컬에서 빌드하는 Mbed Studio의 마지막 판과 커뮤니티가 이어받은 Mbed CE를 대안으로 안내합니다. 온라인 컴파일러에만 의존하던 제품은 소스가 있어도 다시 빌드할 방법부터 찾아야 합니다.

어떤 RTOS를 고르든 다음을 회사 저장소에 보관해 두면 이런 상황에서도 수정본을 만들 수 있습니다.

- RTOS와 모든 module의 소스, 정확한 commit
- toolchain 설치 파일과 빌드 스크립트
- 인터넷 없이 빌드해 본 기록

### 견적에 넣을 항목

- 라이선스 비용과 지원 계약
- 없는 드라이버를 만들고 보드에 맞추는 시간
- 분기나 반년마다 새 버전으로 올리고 다시 시험하는 시간
- 인증이 필요하면 산출물 구입과 재평가 비용
- 나중에 다른 RTOS로 바꾸는 비용

표로 비교하기 어려운 것도 있습니다. 팀이 이미 써 본 RTOS인지, 회사의 기존 코드가 어느 API에 묶여 있는지, 디버거가 태스크 목록을 보여 주고 trace 도구를 쓸 수 있는지, 문서가 팀이 읽을 수 있는 언어로 있고 코드와 맞는지입니다. 문서와 코드가 어긋나는 일은 실제로 있습니다. Zephyr v3.7.0은 `CONFIG_PRIORITY_CEILING`의 기본값을 문서와 Kconfig가 다르게 적었습니다([3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)). 칩 공급자나 지역 커뮤니티가 특정 RTOS의 BSP와 기술 지원을 제공하는지도 함께 봅니다. 두 후보가 비슷하게 남았다면 팀이 아는 쪽을 고르는 것이 합리적입니다.

## 조건이 바뀌면 결론도 바뀝니다

심박 센서의 답은 Zephyr였습니다. NuttX와 갈린 곳은 두 가지입니다. Zephyr는 BLE host와 controller를 자기 저장소의 소스로 관리하고, LTS의 종료 날짜를 미리 밝힙니다. NuttX는 controller를 Nordic 라이브러리로 받고, 5년을 채울 버전이 있는지는 따로 물어야 합니다. 크기는 두 후보를 가르지 않았습니다. NuttX 커뮤니티나 지원 업체가 5년 유지보수를 약속하고 칩을 Nordic으로 고정한다면 결론이 달라질 수 있습니다.

같은 순서를 다른 제품에 적용하면 먼저 걸리는 조건이 달라집니다.

| 제품 | 먼저 갈리는 조건 | 먼저 볼 후보와 이유 |
| --- | --- | --- |
| STM32G4 모터 제어, 인증 없음 | 제어 주기, 이미 있는 모터 코드 | 공급자 SDK에 제어 코드가 있다면 커널만 얹는 FreeRTOS·ThreadX. 처음부터 만든다면 `b-g431b-esc1` 보드용 FOC(Field-Oriented Control, 모터 전류 제어 방식) 예제가 있는 NuttX |
| 같은 모터인데 IEC 61508 SIL 3 필요 | 인증서의 버전과 CPU | SAFERTOS. ThreadX 6.1.1은 인증 페이지에 SIL 등급이 없으므로, 인증서에서 등급과 CPU를 확인한 뒤에 넣음. Zephyr v4.5.1은 이 조건에서 탈락 |
| 자동차·항공·의료 | 요구 표준과 파티션 분리 | QNX, VxWorks, INTEGRITY에서 견적. 간섭 분석과 변경 책임을 계약에 적음 |
| Linux 코드를 옮기는 게이트웨이 | 쓰는 POSIX 함수, 네트워크 | NuttX. 함수 목록이 짧으면 Zephyr의 POSIX 계층 |
| PX4 드론 | PX4가 지원하는 비행 제어 보드 | NuttX. PX4 문서가 비행 제어 보드의 기본 RTOS로 적음 |
| Edge AI처럼 Linux와 MCU core를 함께 쓰는 칩 | 가속기 드라이버가 어느 쪽에 있는지 | core마다 Linux와 RTOS를 따로 올리는 AMP(Asymmetric Multi-Processing, [4-12](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)). 공유 메모리와 한쪽만 재시작하는 경우를 시험 |

모터 제어의 첫 줄과 둘째 줄은 칩도 기능도 같습니다. 인증 요구 하나로 앞에 설 후보가 바뀌었습니다. 요구 사항을 확정하기 전에 RTOS부터 정하면 안 되는 이유입니다. 공장 제어기나 로봇처럼 산업용 통신(fieldbus)을 쓰는 제품이라면 그 통신 스택이 어느 RTOS에 있는지가 심박 센서의 BLE와 같은 역할을 합니다.

## 자주 하는 실수

- **조건이 다른 크기를 비교합니다.** "최소 크기"를 보면 C 라이브러리, heap, 스택이 들어 있는지부터 확인합니다. 앞의 실험에서도 C 라이브러리만 바꿨는데 FreeRTOS image가 6,604에서 37,108 byte로 늘었습니다. FreeRTOS의 `configTOTAL_HEAP_SIZE`를 64 KB로 두면 `bss`가 그만큼 늘지만 커널이 커진 것은 아닙니다.
- **보드 기본 설정으로 잰 크기를 최소 크기로 봅니다.** 위 Zephyr 실험에서 `zephyr/prj.conf`를 빈 파일로 바꾸고 `build.sh plain`을 다시 실행하면 UART 드라이버, 콘솔, MPU, GPIO와 더 큰 인터럽트 스택이 켜집니다. flash는 8,276에서 18,432 byte로 두 배 넘게 늘어납니다.
- **C 라이브러리를 바꾸고 스택은 그대로 둡니다.** FreeRTOS image에서 `INCLUDE_uxTaskGetStackHighWaterMark`를 1로 켜고 consumer가 끝나기 직전에 `uxTaskGetStackHighWaterMark(NULL)`로 남은 스택을 확인했습니다. `snprintf()`를 부를 때 newlib 전체 판은 약 660 byte, nano 판은 약 460 byte를 썼습니다. 이 실험은 FPU를 끄고 빌드했으므로, FPU를 쓰는 태스크는 레지스터를 저장할 자리가 더 필요합니다. 전체 판을 512 byte 스택으로 돌리면 첫 줄도 출력하지 못하고 멈추며, QEMU는 `Ctrl+A`를 누른 뒤 `x`로 끝냅니다. `build.sh`의 `newlib` 줄에서 `STACK=2048`을 `512`로 바꾸면 확인할 수 있습니다.
- **인증받은 버전과 내려받은 버전을 같은 것으로 봅니다.** 이름이 같아도 인증서는 특정 버전에만 해당합니다.
- **종료에 대비하지 않습니다.** 소스와 toolchain을 보관하지 않으면 Mbed 같은 종료 뒤에 버그 하나를 고치기 위해 빌드 환경부터 복원해야 합니다.

## 전체 코드로 재현하기

준비물은 git, CMake 3.28 이상, Ninja, Python 3.12 이상, QEMU, 그리고 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)입니다. toolchain의 `bin`을 `PATH` 앞에 둡니다. 아래 파일을 제목의 경로대로 한 폴더에 두고, 그 폴더에서 다음을 실행합니다. 소스를 받는 데 디스크가 약 1.5 GB, 뒤의 심박 센서까지 만들면 약 2 GB 필요합니다.

```bash
bash get.sh
bash build.sh plain
bash build.sh snprintf
bash build.sh newlib
```

`newlib`을 빌드할 때 `_read is not implemented and will always fail` 같은 링커 경고가 나옵니다. 파일 입출력을 연결하지 않았다는 뜻이고 이 실험은 그 기능을 쓰지 않습니다. NuttX와 Zephyr의 맵 파일은 `out/plain/nuttx/nuttx.map`과 `out/plain/zephyr/zephyr/zephyr.map`에 있습니다. 큰 심벌부터 보려면 다음 명령을 씁니다.

```bash
arm-none-eabi-nm -S --size-sort -r out/plain/zephyr.elf | head -15
```

<details>
<summary>소스를 받고 빌드하는 스크립트, 네 RTOS의 앱과 설정 전체</summary>

```bash title="get.sh"
#!/bin/bash
set -e
mkdir -p src && cd src
get() { git clone -q --depth 1 -c advice.detachedHead=false -b $2 https://github.com/$1; }
rev() {                                  # one exact commit, no tag
  git init -q $1
  git -C $1 fetch -q --depth 1 https://github.com/zephyrproject-rtos/$1 $2
  git -C $1 checkout -q FETCH_HEAD
}
get FreeRTOS/FreeRTOS-Kernel V11.3.3
get eclipse-threadx/threadx v6.5.2.202603b_rel
get zephyrproject-rtos/zephyr v4.5.1
get apache/nuttx nuttx-13.1.1
get apache/nuttx-apps nuttx-13.1.1
rev CMSIS_6 1c1840af7a7e757d6e2fec3ddb0e5ce0dfcc93c8       # zephyr/west.yml
python3 -m venv ../venv
../venv/bin/pip -q install pyelftools PyYAML pykwalify jsonschema packaging \
  semver patool tqdm kconfiglib
```

```bash title="build.sh"
#!/bin/bash
# usage: build.sh plain | snprintf | newlib
set -e
S=$PWD/src
GCC=$(command -v arm-none-eabi-gcc)
export PATH=$PWD/venv/bin:$PATH
export ZEPHYR_BASE=$S/zephyr ZEPHYR_TOOLCHAIN_VARIANT=gnuarmemb
export GNUARMEMB_TOOLCHAIN_PATH=${GCC%/bin/*}

NANO=--specs=nano.specs; STACK=512; FORMAT=0
case $1 in
  snprintf) FORMAT=1; STACK=2048 ;;
  newlib)   FORMAT=1; STACK=2048; NANO= ;;
esac
printf '#define LAB_SNPRINTF %d\n#define CONSUMER_STACK %d\n' \
  $FORMAT $STACK > lab_config.h
OUT=out/$1; mkdir -p $OUT

FLAGS="-mcpu=cortex-m33 -mthumb -mfloat-abi=soft -Os -ffunction-sections
  -fdata-sections -I. -nostartfiles $NANO --specs=nosys.specs -T board.ld
  -Wl,--gc-sections -Wl,--no-warn-rwx-segments"

K=$S/FreeRTOS-Kernel; P=$K/portable/GCC/ARM_CM33_NTZ/non_secure
arm-none-eabi-gcc $FLAGS -Ifreertos -I$K/include -I$P -o $OUT/freertos.elf \
  freertos/app.c start.c board.c $K/{tasks,list,queue}.c $P/port.c $P/portasm.c

X=$S/threadx; P=$X/ports/cortex_m33/gnu
arm-none-eabi-gcc $FLAGS -DTX_INCLUDE_USER_DEFINE_FILE -Ithreadx \
  -I$X/common/inc -I$P/inc -o $OUT/threadx.elf \
  threadx/app.c start.c board.c $X/common/src/*.c $P/src/*.S

if [ $1 != newlib ]; then                # these two bring their own C library
  cmake -GNinja -S zephyr -B $OUT/zephyr -DBOARD=mps2/an521/cpu0 \
    -DZEPHYR_MODULES=$S/CMSIS_6 > $OUT/zephyr.log 2>&1
  ninja -C $OUT/zephyr >> $OUT/zephyr.log 2>&1
  cp $OUT/zephyr/zephyr/zephyr.elf $OUT/zephyr.elf

  BOARD=$S/nuttx/boards/arm/mps/mps2-an521/configs/lab
  mkdir -p $S/nuttx-apps/external $BOARD
  cp nuttx/{app.c,CMakeLists.txt} board.[ch] lab_config.h $S/nuttx-apps/external/
  cp nuttx/defconfig $BOARD/
  cmake -GNinja -S $S/nuttx -B $OUT/nuttx -DBOARD_CONFIG=mps2-an521:lab \
    -DNUTTX_APPS_DIR=$S/nuttx-apps > $OUT/nuttx.log 2>&1
  ninja -C $OUT/nuttx >> $OUT/nuttx.log 2>&1
  cp $OUT/nuttx/nuttx $OUT/nuttx.elf
fi

arm-none-eabi-size $OUT/*.elf
for elf in $OUT/*.elf; do
  echo "$elf: $(qemu-system-arm -M mps2-an521 -nographic -semihosting \
    -kernel $elf | tr '\n' ' ')"
done
```

```c title="board.h"
#include <stdint.h>
#include "lab_config.h"                  /* written by build.sh */
void board_puts(const char *s);          /* polled UART0 output */
void board_got(uint32_t n);              /* prints "got <n>" */
void board_exit(void);                   /* ends the QEMU run */
```

```c title="board.c"
#include <stdio.h>
#include "board.h"
#define UART0(off) (*(volatile uint32_t *)(0x50200000u + (off)))
#define DATA  0x00
#define STATE 0x04                       /* bit 0: transmit buffer full */
#define CTRL  0x08                       /* bit 0: transmitter on */
#define BAUD  0x10

void board_puts(const char *s)
{
    UART0(BAUD) = 25000000 / 115200;
    UART0(CTRL) = 1;
    while (*s) {
        while (UART0(STATE) & 1) {}
        UART0(DATA) = (uint8_t)*s++;
    }
}
void board_got(uint32_t n)
{
#if LAB_SNPRINTF
    char line[16];
    snprintf(line, sizeof line, "got %u\n", (unsigned)n);
#else
    char line[] = "got 0\n";
    line[4] += (char)n;                  /* one digit is enough here */
#endif
    board_puts(line);
}
void board_exit(void)                    /* semihosting SYS_EXIT */
{
    register uint32_t r0 __asm("r0") = 0x18, r1 __asm("r1") = 0x20026;
    __asm volatile("bkpt 0xAB" :: "r"(r0), "r"(r1));
    for (;;) {}
}
```

`start.c`와 `board.ld`는 FreeRTOS와 ThreadX image에만 씁니다. Zephyr와 NuttX는 자기 시작 코드와 링커 스크립트를 씁니다. QEMU가 ELF의 `.data`를 RAM에 올리고 `.bss`를 0으로 채워 주므로 복사 코드를 생략했습니다. 실제 보드의 시작 코드로는 쓸 수 없습니다.

```c title="start.c"
#include <stdint.h>
extern int main(void);
extern void SVC_Handler(void), PendSV_Handler(void), SysTick_Handler(void);
static uint32_t boot_stack[128];            /* 512 bytes, also used by ISRs */
static void fault(void) { for (;;) {} }
void reset(void) { main(); for (;;) {} }

typedef void (*vector_t)(void);
__attribute__((section(".vectors"), used))
static const vector_t vectors[16 + 80] = {
    (vector_t)(boot_stack + 128), reset, fault, fault, fault, fault, fault,
    fault, 0, 0, 0, SVC_Handler, fault, 0, PendSV_Handler, SysTick_Handler,
    [16 ... 95] = fault,                    /* 80 device interrupts */
};
```

```text title="board.ld"
ENTRY(reset)
SECTIONS {
  .text 0x10000000 : { KEEP(*(.vectors)) *(.text* .rodata*) }
  .ARM.exidx : { *(.ARM.exidx*) }
  .data 0x38000000 : { *(.data*) }
  .bss 0x38000000 + SIZEOF(.data) : { *(.bss* COMMON) }
  end = .;
}
```

```c title="freertos/FreeRTOSConfig.h"
#define configCPU_CLOCK_HZ               20000000
#define configTICK_RATE_HZ               1000
#define configTICK_TYPE_WIDTH_IN_BITS    TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES             4
#define configMINIMAL_STACK_SIZE         128         /* words: 512 bytes */
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 0x40
#define configUSE_PREEMPTION             1
#define configUSE_IDLE_HOOK              0
#define configUSE_TICK_HOOK              0
#define configENABLE_TRUSTZONE           0
#define configRUN_FREERTOS_SECURE_ONLY   1
#define configENABLE_FPU                 0
#define configENABLE_MPU                 0
#define configSUPPORT_STATIC_ALLOCATION  1
#define configSUPPORT_DYNAMIC_ALLOCATION 0
#define configKERNEL_PROVIDED_STATIC_MEMORY 1
#define configUSE_TIMERS                 0
#define INCLUDE_vTaskDelay               1
```

```c title="freertos/app.c"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"
#include "board.h"

static StackType_t producer_stack[128], consumer_stack[CONSUMER_STACK / 4];
static StaticTask_t producer_tcb, consumer_tcb;
static uint8_t slots[4 * sizeof(uint32_t)];
static StaticQueue_t queue_cb;
static QueueHandle_t queue;

static void producer(void *arg)
{
    (void)arg;
    for (uint32_t n = 1;; n++) {
        vTaskDelay(pdMS_TO_TICKS(10));
        xQueueSend(queue, &n, portMAX_DELAY);
    }
}
static void consumer(void *arg)
{
    uint32_t n = 0;
    (void)arg;
    while (n < 5) {
        xQueueReceive(queue, &n, portMAX_DELAY);
        board_got(n);
    }
    board_exit();
}
int main(void)
{
    queue = xQueueCreateStatic(4, sizeof(uint32_t), slots, &queue_cb);
    xTaskCreateStatic(producer, "prod", 128, NULL, 1,
                      producer_stack, &producer_tcb);
    xTaskCreateStatic(consumer, "cons", CONSUMER_STACK / 4, NULL, 2,
                      consumer_stack, &consumer_tcb);
    vTaskStartScheduler();
    return 0;
}
```

```c title="threadx/tx_user.h"
#define TX_TIMER_TICKS_PER_SECOND 1000
#define TX_TIMER_PROCESS_IN_ISR             /* no separate timer thread */
#define TX_SINGLE_MODE_SECURE               /* runs in Secure state only */
```

```c title="threadx/app.c"
#include "tx_api.h"
#include "board.h"
#define REG(a) (*(volatile uint32_t *)(a))

static ULONG producer_stack[128], consumer_stack[CONSUMER_STACK / 4], slots[4];
static TX_THREAD producer_tcb, consumer_tcb;
static TX_QUEUE queue;

static void producer(ULONG arg)
{
    (void)arg;
    for (ULONG n = 1;; n++) {
        tx_thread_sleep(10);
        tx_queue_send(&queue, &n, TX_WAIT_FOREVER);
    }
}
static void consumer(ULONG arg)
{
    ULONG n = 0;
    (void)arg;
    while (n < 5) {
        tx_queue_receive(&queue, &n, TX_WAIT_FOREVER);
        board_got(n);
    }
    board_exit();
}
void tx_application_define(void *first_unused)
{
    (void)first_unused;
    tx_queue_create(&queue, "queue", TX_1_ULONG, slots, sizeof slots);
    tx_thread_create(&producer_tcb, "prod", producer, 0, producer_stack,
                     sizeof producer_stack, 2, 2, TX_NO_TIME_SLICE, TX_AUTO_START);
    tx_thread_create(&consumer_tcb, "cons", consumer, 0, consumer_stack,
                     sizeof consumer_stack, 1, 1, TX_NO_TIME_SLICE, TX_AUTO_START);
}

/* Board part the port asks for: tick timer and exception priorities. */
extern void _tx_timer_interrupt(void);
extern void *_tx_initialize_unused_memory;
extern uint8_t end[];
void SysTick_Handler(void) { _tx_timer_interrupt(); }
void _tx_initialize_low_level(void)
{
    __asm volatile("cpsid i");              /* the kernel enables it later */
    _tx_initialize_unused_memory = end;
    REG(0xE000ED1C) = 0xFF000000;           /* SVC: lowest */
    REG(0xE000ED20) = 0x40FF0000;           /* SysTick 0x40, PendSV lowest */
    REG(0xE000E014) = 20000000 / 1000 - 1;  /* 1 ms at 20 MHz */
    REG(0xE000E018) = 0;
    REG(0xE000E010) = 7;
}
int main(void) { tx_kernel_enter(); return 0; }
void SVC_Handler(void) { for (;;) {} }      /* unused in secure-only mode */
```

```cmake title="zephyr/CMakeLists.txt"
cmake_minimum_required(VERSION 3.28.0)
find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(app)
target_sources(app PRIVATE app.c ../board.c)
target_include_directories(app PRIVATE ..)
```

```ini title="zephyr/prj.conf"
CONFIG_SERIAL=n
CONFIG_CONSOLE=n
CONFIG_UART_CONSOLE=n
CONFIG_PRINTK=n
CONFIG_BOOT_BANNER=n
CONFIG_GPIO=n
CONFIG_ARM_MPU=n
CONFIG_MINIMAL_LIBC=y
CONFIG_MAIN_STACK_SIZE=512
CONFIG_IDLE_STACK_SIZE=512
CONFIG_ISR_STACK_SIZE=512
CONFIG_SYS_CLOCK_TICKS_PER_SEC=1000
```

```c title="zephyr/app.c"
#include <zephyr/kernel.h>
#include "board.h"

K_MSGQ_DEFINE(queue, sizeof(uint32_t), 4, 4);

static void producer(void *a, void *b, void *c)
{
    for (uint32_t n = 1;; n++) {
        k_msleep(10);
        k_msgq_put(&queue, &n, K_FOREVER);
    }
}
static void consumer(void *a, void *b, void *c)
{
    uint32_t n = 0;
    while (n < 5) {
        k_msgq_get(&queue, &n, K_FOREVER);
        board_got(n);
    }
    board_exit();
}
K_THREAD_DEFINE(producer_tid, 512, producer, NULL, NULL, NULL, 2, 0, 0);
K_THREAD_DEFINE(consumer_tid, CONSUMER_STACK, consumer, NULL, NULL, NULL, 1, 0, 0);
```

```cmake title="nuttx/CMakeLists.txt"
if(CONFIG_APPS_DIR)     # skipped in the pass that only collects Kconfig
  nuttx_add_application(NAME lab SRCS app.c board.c STACKSIZE 1024)
endif()
```

```ini title="nuttx/defconfig"
CONFIG_ARCH="arm"
CONFIG_ARCH_BOARD="mps2-an521"
CONFIG_ARCH_BOARD_MPS2_AN521=y
CONFIG_ARCH_CHIP="mps"
CONFIG_ARCH_CHIP_MPS2_AN521=y
CONFIG_ARCH_CHIP_MPS=y
CONFIG_ARCH_INTERRUPTSTACK=512
# CONFIG_DEV_CONSOLE is not set
# CONFIG_DISABLE_MQUEUE is not set
# CONFIG_DISABLE_PTHREAD is not set
CONFIG_SYSLOG_NONE=y
CONFIG_ARMV8M_SYSTICK=y
CONFIG_TIMER=y
CONFIG_TIMER_ARCH=y
CONFIG_DEBUG_FULLOPT=y
CONFIG_DEFAULT_SMALL=y
CONFIG_IDLETHREAD_STACKSIZE=512
CONFIG_INIT_ENTRYPOINT="lab_main"
CONFIG_INIT_STACKSIZE=1024
CONFIG_PTHREAD_STACK_MIN=512
CONFIG_RAM_SIZE=2097152
CONFIG_RAM_START=0x38000000
CONFIG_USEC_PER_TICK=1000
```

```c title="nuttx/app.c"
#include <fcntl.h>
#include <mqueue.h>
#include <pthread.h>
#include <sched.h>
#include <unistd.h>
#include "board.h"

static mqd_t queue;

static void *producer(void *arg)
{
    for (uint32_t n = 1;; n++) {
        usleep(10000);
        mq_send(queue, (const char *)&n, sizeof n, 0);
    }
    return NULL;
}
static void *consumer(void *arg)
{
    uint32_t n = 0;
    while (n < 5) {
        mq_receive(queue, (char *)&n, sizeof n, NULL);
        board_got(n);
    }
    board_exit();
    return NULL;
}
int main(int argc, char *argv[])
{
    struct mq_attr qa = { .mq_maxmsg = 4, .mq_msgsize = sizeof(uint32_t) };
    struct sched_param sp = { .sched_priority = 101 };
    pthread_attr_t pa;
    pthread_t p, c;

    queue = mq_open("queue", O_RDWR | O_CREAT, 0600, &qa);
    pthread_attr_init(&pa);
    pthread_attr_setstacksize(&pa, 512);
    pthread_create(&p, &pa, producer, NULL);
    pthread_attr_setstacksize(&pa, CONSUMER_STACK);
    pthread_attr_setschedparam(&pa, &sp);
    pthread_create(&c, &pa, consumer, NULL);
    return pthread_join(c, NULL);
}
```

</details>

user mode를 켠 image와 심박 센서 image는 위 폴더에서 이어서 만듭니다. user mode 빌드에는 `gperf`가 더 필요합니다. module의 commit은 v4.5.1의 `west.yml`에 적힌 값입니다. 제품 개발에서는 이 일을 west가 대신합니다([5-02](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)).

```bash title="zephyr-more.sh"
#!/bin/bash
# usage: bash zephyr-more.sh   (after get.sh and build.sh plain)
set -e
S=$PWD/src
GCC=$(command -v arm-none-eabi-gcc)
export PATH=$PWD/venv/bin:$PATH
export ZEPHYR_BASE=$S/zephyr ZEPHYR_TOOLCHAIN_VARIANT=gnuarmemb
export GNUARMEMB_TOOLCHAIN_PATH=${GCC%/bin/*}

printf '#define LAB_SNPRINTF 0\n#define CONSUMER_STACK 512\n' > lab_config.h
cmake -GNinja -S zephyr -B out/user -DBOARD=mps2/an521/cpu0 \
  -DZEPHYR_MODULES=$S/CMSIS_6 -DCONFIG_ARM_MPU=y -DCONFIG_USERSPACE=y
ninja -C out/user
arm-none-eabi-size out/user/zephyr/zephyr.elf

rev() {
  git init -q $S/$1
  git -C $S/$1 fetch -q --depth 1 https://github.com/zephyrproject-rtos/$1 $2
  git -C $S/$1 checkout -q FETCH_HEAD
}
rev hal_nordic    c708b9fe1b7a36090c468374811a6e934b97e54a
rev mbedtls       c43f34b93797e81fd0257c30004dcd0ae332ae51
rev tf-psa-crypto 765af96a20a2b408474dcd950372ba9af4d26b62
cmake -GNinja -S $S/zephyr/samples/bluetooth/peripheral_hr -B out/ble \
  -DBOARD=nrf52840dk/nrf52840 \
  "-DZEPHYR_MODULES=$S/CMSIS_6;$S/hal_nordic;$S/mbedtls;$S/tf-psa-crypto"
ninja -C out/ble
```

## 정리

- 보드·라이선스·인증·메모리 보호·SMP 가운데 제품에 필요한 것부터 확인하면, image를 만들기 전에 후보가 두세 개로 줄어듭니다.
- 같은 조건의 최소 image는 FreeRTOS가 가장 작았지만, C 라이브러리 옵션 하나로 순위가 뒤집혔습니다. BLE를 넣은 제품 image에서는 커널 차이가 flash의 0.4%였습니다.
- 인증서의 버전, 보안 수정을 받는 버전, 내가 빌드한 버전은 서로 다를 수 있습니다. 세 버전을 한 줄에 적어 비교합니다.
- 결정은 요구 사항에 딸려 있습니다. 가정이 바뀌면 1단계부터 다시 봅니다.

다음 [5-06](/blog/embedded/rtos/practical-internals/part5-06-nuttx)에서는 큐 하나에 파일 시스템까지 따라온 NuttX를 열어 봅니다. Linux에서 돌던 프로그램을 소스 그대로 옮겨, 그대로 되는 곳과 다르게 동작하는 곳을 실행 결과로 가립니다.

## 근거 자료

공급자 웹 페이지와 정책 문서는 2026년 12월에 확인했습니다.

- FreeRTOS V11.3.3: [LICENSE.md](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/LICENSE.md), [portmacrocommon.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/portable/GCC/ARM_CM33_NTZ/non_secure/portmacrocommon.h)(MPU와 SMP의 조합), [202604-LTS README](https://github.com/FreeRTOS/FreeRTOS-LTS/blob/202604.01-LTS/README.md)(지원 기간)
- ThreadX v6.5.2.202603b: [릴리스 노트](https://github.com/eclipse-threadx/threadx/releases/tag/v6.5.2.202603b_rel)(취약점 8건), [LICENSE.txt](https://github.com/eclipse-threadx/threadx/blob/v6.5.2.202603b_rel/LICENSE.txt), [SECURITY.md](https://github.com/eclipse-threadx/threadx/blob/v6.5.2.202603b_rel/SECURITY.md)(지원 버전), [ports_smp](https://github.com/eclipse-threadx/threadx/tree/v6.5.2.202603b_rel/ports_smp), [POSIX 계층](https://github.com/eclipse-threadx/threadx/tree/v6.5.2.202603b_rel/utility/rtos_compatibility_layers/posix), [Modules 문서](https://threadx.io/releases/6.5.1/threadx-modules/main/chapter1.html), [ThreadX Alliance 인증 목록](https://threadxalliance.org/subscription/safety-certifications)
- Zephyr v4.5.1: [LICENSE](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/LICENSE), [지원 버전과 일정](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/doc/releases/index.rst), [safety 개요](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/doc/safety/safety_overview.rst), [user mode](https://github.com/zephyrproject-rtos/zephyr/blob/v4.5.1/doc/kernel/usermode/overview.rst), [peripheral_hr](https://github.com/zephyrproject-rtos/zephyr/tree/v4.5.1/samples/bluetooth/peripheral_hr)
- NuttX 13.1.1: [LICENSE](https://github.com/apache/nuttx/blob/nuttx-13.1.1/LICENSE), [메모리 구성](https://github.com/apache/nuttx/blob/nuttx-13.1.1/Documentation/implementation/memory_configurations.rst), [nRF52840 DK](https://github.com/apache/nuttx/blob/nuttx-13.1.1/Documentation/platforms/arm/nrf52/boards/nrf52840-dk/index.rst), [출시 주기](https://github.com/apache/nuttx/blob/nuttx-13.1.1/Documentation/contributing/releases.rst), [Nordic 5-Clause 라이선스](https://github.com/nrfconnect/sdk-nrfxlib/blob/main/LICENSE)
- [RT-Thread v5.1.0 LICENSE](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/LICENSE)
- 상용 제품: [SAFERTOS](https://www.highintegritysystems.com/safertos/), [QNX OS for Safety](https://qnx.software/en/software/products-and-solutions/qnx-os-and-os-for-safety), [VxWorks](https://www.windriver.com/products/embedded/vxworks), [INTEGRITY](https://www.ghs.com/products/rtos/integrity.html)
- [Arm Mbed 종료 안내](https://github.com/ArmMbed), [PX4 v1.15 architecture](https://docs.px4.io/v1.15/en/concept/architecture)

## 관련 항목

- [1-01: 왜 RTOS인가](/blog/embedded/rtos/practical-internals/part1-01-why-rtos) — RTOS가 필요한지부터 정하는 기준
- [5-01: FreeRTOS 소스 분석](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) — 가장 작은 image에 들어간 커널의 구조
- [5-02: Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source) — 보드 정의와 Kconfig가 image를 만드는 과정
- [5-04: RTOS 포팅 가이드](/blog/embedded/rtos/practical-internals/part5-04-porting) — 보드 지원이 없을 때 직접 할 일
- [5-07: PREEMPT_RT Linux](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) — 후보에 Linux까지 넣어야 할 때
