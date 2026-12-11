---
title: "MMIO 접근 검증 — 읽기 부작용·W1C·순서와 완료"
slug: "embedded/performance-engineering/part3-07-mmio"
date: 2026-04-25T09:06:00
description: "Cortex-M3 QEMU에서 최적화에 따른 읽기 횟수·접근 폭 변화와 W1C 오동작을 재현하고, volatile·메모리 순서·장치 완료 확인의 역할을 구분합니다."
series: "Embedded Performance Engineering"
seriesOrder: 25
tags: [mmio, register, cache-policy, volatile, barrier]
draft: false
topics: ["embedded"]
---

[인터럽트 폭주 편](/blog/embedded/performance-engineering/part3-06-interrupt-storm)에서는 알림을 줄이는 방법을 다뤘습니다. 알림 대신 상태 레지스터를 반복해서 읽기로 했다면, 이번에는 **읽기 자체가 상태를 바꾸는지** 확인해야 합니다. 읽는 순간 사건 표시가 지워지는 레지스터에서는 같은 주소를 두 번 읽어도 같은 값이 나오지 않습니다.

MMIO(Memory-Mapped I/O)는 주소 공간 일부를 주변장치 레지스터에 연결하는 방식입니다. 일반 RAM처럼 접근을 합치거나 지워도 되는지, 읽기에 부작용이 있는지, 쓰는 값이 명령인지가 장치마다 다릅니다. 이 글은 C와 비트 연산을 아는 독자를 대상으로, Cortex-M3의 실제 QEMU 장치 모델을 읽고 쓰며 그 차이를 확인합니다. 접근 지연이나 실물 버스 대역폭을 측정하는 실험은 아닙니다.

## 먼저 레지스터의 동작을 고릅니다

실험 대상은 Cortex-M3의 주기 타이머인 SysTick과 인터럽트 제어기인 NVIC(Nested Vectored Interrupt Controller)입니다. 비트 위치와 주소가 고정된 이 모델을 쓰면 RAM에 값을 넣어 흉내 내는 대신, 읽기·쓰기에 반응하는 장치를 대상으로 접근 코드를 비교할 수 있습니다.

| 대상 | 주소 | 실험에 쓰는 동작 |
| --- | --- | --- |
| SysTick `CTRL` | `0xe000e010` | 비트16 `COUNTFLAG`는 타이머가 0에 도달하면 1이 되고, `CTRL`을 읽으면 지워집니다. |
| NVIC `ISPR0` | `0xe000e200` | 비트에 1을 쓰면 해당 인터럽트를 대기 상태로 만듭니다. 0을 쓴 비트는 유지합니다. |
| NVIC `ICPR0` | `0xe000e280` | 읽으면 대기 상태가 보이고, 비트에 1을 쓰면 해당 대기를 해제합니다. 0은 유지합니다. |

마지막 두 동작을 각각 W1S(Write One to Set), W1C(Write One to Clear)라고 합니다. W1C 레지스터에 쓰는 값은 저장할 새 상태가 아니라 **지울 비트를 고르는 마스크**입니다. [CMSIS 6.1.0의 Cortex-M3 헤더](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/core_cm3.h)도 `NVIC_SetPendingIRQ()`와 `NVIC_ClearPendingIRQ()`에서 해당 비트 마스크를 직접 대입합니다.

## 같은 C 코드가 다른 장치 접근을 냅니다

다음 파일에서 `plain` 함수는 일반 포인터, `io` 함수는 `volatile uint32_t` 포인터를 받습니다. `volatile`은 컴파일러가 외부 상태를 다루는 접근임을 알게 합니다. 아래처럼 문장을 나눈 스칼라 접근을 비교하되, 이 지정자만으로 다른 일반 메모리 접근의 순서나 장치 동작 완료가 보장된다고 해석하면 안 됩니다. [GCC 14.2의 volatile 설명](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Volatiles.html)은 일반 메모리에 대한 장벽으로 쓸 수 없음을 명시합니다.

읽기 합계는 접근 횟수를, `flags_plain()`은 비트16만 필요할 때의 접근 폭을 살펴보기 위한 함수입니다. 쓰기 쌍은 W1S 레지스터에, 마지막 두 함수는 W1C 레지스터에 전달합니다. `noinline`은 비교할 함수가 어셈블리에 남도록 넣었으며, 호출부와 별도 파일로 컴파일하고 링크 시 최적화는 사용하지 않습니다.

```c title="mmio-access.c"
#include <stdint.h>

__attribute__((noinline)) uint32_t read_sum_plain(uint32_t *reg) {
    uint32_t first = *reg;
    uint32_t second = *reg;
    return first + second;
}
__attribute__((noinline)) uint32_t read_sum_io(volatile uint32_t *reg) {
    uint32_t first = *reg;
    uint32_t second = *reg;
    return first + second;
}
__attribute__((noinline)) uint32_t flags_plain(uint32_t *reg) {
    uint32_t first = *reg;
    uint32_t second = *reg;
    return ((first >> 16) & 1u) * 2u + ((second >> 16) & 1u);
}
__attribute__((noinline)) void set_pair_plain(uint32_t *reg) {
    *reg = 1u;
    *reg = 2u;
}
__attribute__((noinline)) void set_pair_io(volatile uint32_t *reg) {
    *reg = 1u;
    *reg = 2u;
}
__attribute__((noinline)) void clear_rmw(volatile uint32_t *reg, uint32_t mask) {
    *reg |= mask;
}
__attribute__((noinline)) void clear_direct(volatile uint32_t *reg, uint32_t mask) {
    *reg = mask;
}
```

### 읽기 횟수가 바뀌면 사건을 다르게 해석합니다

실험 드라이버는 SysTick을 실행해 `COUNTFLAG`를 세운 뒤 타이머를 멈춥니다. 그러면 읽는 동안 새 주기가 끝나서 비트가 다시 서는 일을 배제할 수 있습니다. 이 상태에서 첫 읽기는 `0x00010000`, 두 번째 읽기는 `0`이어야 합니다. 타이머 인터럽트는 켜지 않으며, 전역 인터럽트도 마스킹합니다.

Arm GNU Toolchain 14.2.Rel1의 GCC 14.2.1로 `-mcpu=cortex-m3 -mthumb -ffreestanding`에 최적화 옵션만 바꿔 빌드했습니다. QEMU 11.1.4의 `mps2-an385`에서 다음 결과를 얻었습니다.

| 관찰 | `-O0` | `-O2` |
| --- | --- | --- |
| `read_sum_plain()` 반환값 | `0x00010000` | `0x00020000` |
| `read_sum_io()` 반환값 | `0x00010000` | `0x00010000` |
| `set_pair_plain()` 뒤 `ISPR0` 하위 두 비트 | `0b11` | `0b10` |
| `set_pair_io()` 뒤 `ISPR0` 하위 두 비트 | `0b11` | `0b11` |

`-O2`의 일반 읽기 함수에는 32비트 `ldr`이 하나만 남습니다. 첫 값을 두 번 더하므로 사건이 두 번 보인 것처럼 합계가 커집니다. `volatile` 함수는 `ldr` 두 번으로 읽기 부작용까지 관찰합니다. 쓰기도 일반 포인터에서는 마지막 `2`만 남아 대기 비트0을 세우는 첫 쓰기가 사라집니다. 디버그 빌드에서 맞게 보였던 동작이 최적화 후 달라지는 이유입니다.

### 접근 횟수에 이어 폭도 확인합니다

`flags_plain()`은 두 값의 비트16만 꺼냅니다. 같은 `-O2` 빌드에서 컴파일러는 읽기를 한 번으로 합치는 데 그치지 않고, `ldrh r0, [r0, #2]`로 줄였습니다. 32비트 포인터를 선언했어도 실제 읽기는 16비트가 되었고, 주소는 `CTRL`의 시작보다 2바이트 뒤인 `0xe000e012`가 됩니다.

[QEMU의 SysTick 구현](https://github.com/qemu/qemu/blob/1774f2209b91274da1b83294a08ae1ab08995cd6/hw/timer/armv7m_systick.c)은 4바이트 접근만 허용합니다. 이 함수를 별도 실행하자 잘못된 접근이 오류 예외인 하드 폴트(HardFault)로 이어졌고, 오류 주소 레지스터에는 `0xe000e012`가 남았습니다. 같은 함수의 `-O0` 실행은 두 번의 정상 읽기로 `2`를 반환했습니다. 이 결과는 위 컴파일러·옵션·모델에서의 관찰이며, 모든 컴파일러가 같은 명령을 낸다는 뜻은 아닙니다.

따라서 레지스터 명세에서 허용 폭을 확인하고, 해당 환경의 접근자나 CMSIS 선언을 사용해야 합니다. 최적화된 어셈블리에서 실제 접근의 횟수·폭을 함께 보는 것이 출발점입니다. 일반 포인터로 우연히 동작하는 결과를 근거로 삼으면 빌드 옵션 변화까지 장치 동작 변화로 이어집니다.

## W1C에서는 volatile만 붙여도 다른 비트가 지워집니다

이번에는 `ISPR0`의 비트0과 비트1을 모두 세운 뒤, 비트0만 지웁니다. 두 함수 모두 `volatile` 접근을 쓰지만 결과는 다릅니다. 전역 인터럽트를 마스킹하고 인터럽트도 활성화하지 않았으므로, 중간에 다른 인터럽트 처리기가 값을 바꾸는 경쟁은 없습니다.

| 호출 | `ICPR0`에 쓰인 값 | 이후 대기 비트1·비트0 |
| --- | --- | --- |
| `clear_rmw(icpr, 1u)` | 읽은 `0b11`에 `0b01`을 OR한 `0b11` | `0b00` |
| `clear_direct(icpr, 1u)` | 지정한 `0b01` | `0b10` |

`|=`는 RMW(Read-Modify-Write, 읽기·수정·쓰기) 연산입니다. 읽어 온 다른 대기 비트까지 1로 다시 쓰므로, 지우려던 비트0뿐 아니라 비트1도 지웁니다. 인터럽트 금지나 장벽을 추가해도 이 쓰기 값은 바뀌지 않습니다. **이 문제는 경쟁을 막는 대신 W1C의 쓰기 의미에 맞춰 마스크를 직접 대입해야 해결됩니다.**

![비트1과 비트0이 모두 대기 중일 때 RMW는 11을 써서 둘 다 지우고 직접 대입은 01을 써서 비트1을 보존하는 흐름](/images/blog/perf-eng/diagrams/part3-07-w1c-semantics.svg)

그림의 두 자리는 왼쪽부터 비트1·비트0입니다. 검증에서는 마스크 `0`을 직접 써서 `0b11`이 유지되는 경우와, 마스크 `3`을 써서 둘 다 지워지는 경우도 확인합니다. 일반 읽기·쓰기 레지스터에 쓰던 `|=` 습관을 W1C에 옮기지 않으려면, 각 필드가 상태 저장인지 명령인지부터 읽어야 합니다.

## 접근 순서와 장치 완료는 따로 확인합니다

앞 실험은 컴파일러와 레지스터 의미를 다뤘습니다. 그 접근이 버스를 지나 어떤 순서로 보이는지, 장치가 일을 끝냈는지는 다른 확인이 필요합니다. 특히 상태를 한 번 읽는 행위가 무해하다고 가정해서는 안 됩니다. 앞의 `COUNTFLAG`처럼 읽으면서 지워지는 레지스터는 완료 확인용으로 함부로 추가할 수 없습니다.

| 확인할 것 | 근거와 선택 | 충분하지 않은 판단 |
| --- | --- | --- |
| 필요한 접근이 명령에 남았는가 | 환경의 MMIO 접근자, 허용 폭, 최적화된 어셈블리를 확인합니다. | C에 대입문이 있으니 쓰기가 나갔다고 봅니다. |
| 접근이 필요한 순서로 관찰되는가 | 메모리 속성과 아키텍처·운영체제의 장벽 규칙을 적용합니다. | `volatile`이면 일반 RAM 쓰기까지 모두 순서가 맞는다고 봅니다. |
| 지연된 쓰기가 장치에 도착했는가 | 버스 규칙에 따라 같은 장치의 안전한 레지스터를 다시 읽는 등의 절차를 따릅니다. | CPU가 쓰기 명령 다음으로 진행했으니 도착했다고 봅니다. |
| 장치가 명령을 끝냈는가 | 장치 명세의 완료 상태·인터럽트와 제한 시간을 확인합니다. | 쓰기가 도착했거나 장벽을 지났으니 내부 작업도 끝났다고 봅니다. |

Arm의 DMB(Data Memory Barrier)는 메모리 접근의 순서를 위한 명령이며, DSB(Data Synchronization Barrier)는 앞선 접근의 완료를 기다리는 동기화도 수행합니다. ISB(Instruction Synchronization Barrier)는 이후 명령을 다시 가져오게 하여 실행 문맥 변경을 반영합니다. [CMSIS의 명령 설명](https://arm-software.github.io/CMSIS_6/latest/Core/group__intrinsic__CPU__gr.html)을 출발점으로 삼되, 장치가 정한 준비·완료 신호까지 대신하지는 않습니다. 예를 들어 클록 활성화 레지스터에 쓴 뒤 `DSB`를 실행해도 발진기의 안정화 상태를 확인한 것은 아닙니다.

Linux 드라이버에서는 위 실험의 정수 주소 변환을 그대로 복사하지 않습니다. [Linux 6.12 장치 I/O 문서](https://www.kernel.org/doc/html/v6.12/driver-api/device-io.html)에 따라 매핑된 `__iomem` 토큰을 `readl()`·`writel()` 같은 접근자에 전달합니다. 일반 제어 레지스터는 보통 `ioremap()` 계열 매핑을 쓰며, 쓰기 결합을 허용하는 `ioremap_wc()`는 장치가 허용한 메모리 창에 한정합니다. 여러 쓰기를 합쳐도 되는 화면 버퍼의 규칙을, 쓰기 한 번이 명령인 레지스터에 적용하면 안 됩니다.

같은 문서는 PCI(Peripheral Component Interconnect)의 지연 쓰기(posted write)가 장치에 도착했는지 확인할 때 같은 장치를 읽는 절차를 설명합니다. 이는 장치가 요청을 받아들인 것과 내부 처리를 마친 것을 구별해야 하는 사례입니다. Linux 매핑과 PCI 읽기 확인은 여기서 직접 실행한 실험이 아니며, QEMU의 코어 레지스터 결과로 그 지연이나 순서를 입증하지 않습니다.

## 재현하고 자신의 장치에 적용합니다

저장소 루트에서 아래 명령을 실행합니다. Node.js와 `arm-none-eabi-gcc`·`arm-none-eabi-objdump`, `qemu-system-arm`이 필요합니다. 툴체인이 기본 경로에 없다면 `ARM_TOOLCHAIN_BIN`에 해당 `bin` 디렉터리를 지정합니다. 위 결과와 비교하려면 GCC 14.2.1을 사용합니다.

```bash
node scripts/verify-performance-mmio.mjs
```

스크립트는 본문의 `mmio-access.c`를 추출하고, 시작 코드와 장치 초기화 드라이버를 만들어 `-O0`·`-O2`로 빌드합니다. 두 정상 실행에 더해 `-O2`의 좁아진 읽기를 별도 실행하며, HardFault 처리기가 오류 주소와 상태를 확인한 경우에만 의도한 실패로 인정합니다. 생성 디렉터리에는 소스·ELF·역어셈블리·명령 기록·해시를 포함한 `report.json`을 남깁니다. QEMU의 가상 시간 설정은 사건 비트를 재현하기 위한 것이며, 실물 실행 시간으로 환산하지 않습니다.

자신의 장치에서는 먼저 레지스터별 허용 폭과 읽기 부작용, W1C 여부를 확인합니다. 그다음 최적화된 코드의 접근을 확인하고, 버스 도착과 내부 동작 완료를 어떤 신호로 구분할지 정합니다. 폴링 횟수나 장벽을 줄이는 최적화는 이 조건을 만족하는 범위에서 진행해야 사건을 놓치지 않습니다.

다음 [주변장치 클록 편](/blog/embedded/performance-engineering/part3-08-peripheral-clock)에서는 접근할 장치의 클록을 켜고 준비 상태를 기다리는 문제로 이어집니다. 여기서 구분한 레지스터 쓰기와 실제 준비 완료의 차이를 적용하는 자리입니다.

## 관련 항목

- [MMIO 레지스터 직접 접근](/blog/embedded/modern-recipes/part4-02-mmio-access) — 주소 매핑과 구조체·비트 필드 선언의 기본 접근 패턴을 살펴봅니다.
- [DMA 처리와 버퍼 재사용](/blog/embedded/performance-engineering/part3-03-dma-performance) — 장치 완료와 CPU가 버퍼를 다시 사용할 수 있는 시점을 구분합니다.
