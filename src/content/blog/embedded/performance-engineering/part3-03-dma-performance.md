---
title: "DMA 전송 설계 — 버스트·연결 목록·버퍼 재사용 검증"
slug: "embedded/performance-engineering/part3-03-dma-performance"
date: 2026-04-25T09:02:00
description: "QEMU PL080에서 연결 목록 전송과 완료 상태를 대조하고, 버스트 설정·더블 버퍼 재사용 시한·캐시 소유권을 구분해 DMA 설계를 검증합니다."
series: "Embedded Performance Engineering"
seriesOrder: 21
tags: [dma, burst, scatter-gather, cache, double-buffer]
draft: false
topics: ["embedded"]
---

## DMA를 켠 뒤에도 확인할 것이 남습니다

[3-02 버스 경합](/blog/embedded/performance-engineering/part3-02-bus-contention)에서는 여러 요청 주체가 같은 메모리 경로를 다투는 상황을 봤습니다. DMA(Direct Memory Access)는 CPU 대신 컨트롤러가 데이터를 옮기는 방식이지만, 그 컨트롤러도 메모리와 버스를 사용합니다. CPU 명령이 줄었다고 전송 지연까지 반드시 줄어드는 것은 아닙니다.

이 글은 **전송 조각이 빠지지 않았는지, 완료 표시가 무엇을 뜻하는지, 버퍼를 언제 다시 넘겨도 되는지**를 확인합니다. 실행 예제는 QEMU 11.1.4의 Versatile/PB·PL080 DMA 모델입니다. STM32H7은 설정을 옮길 때 확인할 비교 사례이며 이 실험의 컨트롤러와 다릅니다. 여기서는 실물 대역폭·버스트 성능 배수·캐시 동작을 측정하지 않습니다.

## 버스트는 데이터 양과 버스 점유를 함께 바꿉니다

버스가 한 번에 전달하는 데이터 단위를 `beat`, 여러 `beat`를 묶는 전송을 버스트(burst)라 합니다. 4 B씩 4 beat를 보내면 데이터 양은 16 B입니다. 한 요청에 데이터를 더 담으면 요청마다 드는 고정 비용의 비중을 줄일 수 있지만, 같은 버스를 쓰는 CPU나 다른 장치의 대기는 늘어날 수 있습니다.

길이를 정할 때는 [3-01 버스 구조](/blog/embedded/performance-engineering/part3-01-bus-architecture)의 버스 규칙과 해당 컨트롤러의 제한을 함께 봅니다. 예를 들어 AXI의 4 KB 경계 제한을 PL080의 AHB 전송 설정과 같은 규칙으로 취급하지 않습니다. 버스 폭·메모리 정렬·주변장치 요청·완료 처리까지 고정한 뒤 버스트 길이만 바꾸는 것이 비교의 출발점입니다.

| 바꾸는 항목 | 먼저 확인할 것 | 결과에서 볼 것 |
|---|---|---|
| 한 번의 데이터 폭 | 원본·목적지 정렬과 장치가 허용하는 접근 폭 | 데이터·경계 바이트가 보존되는가? |
| 버스트 길이 | 컨트롤러의 인코딩과 메모리 경로 제한 | 전송 시간과 다른 작업의 대기가 함께 바뀌는가? |
| 연결 목록 | 조각별 주소·길이·다음 노드 | 모든 조각이 올바른 위치에 도착하는가? |
| 버퍼 수 | 생산 속도와 처리·통지 지연 | 처리 중인 버퍼가 먼저 재사용되지 않는가? |

다음 실험에서는 PL080의 소스·목적지 폭을 4 B로 고정하고 버스트 설정을 1·4·16 beat로 바꿉니다. [QEMU PL080 구현](https://github.com/qemu/qemu/blob/1774f2209b91274da1b83294a08ae1ab08995cd6/hw/dma/pl080.c)은 데이터를 옮기지만 버스트 요청의 시간 효과를 재현하는 성능 모델은 아닙니다. 설정을 받아 복사하는지와 그 설정이 실물에서 빠른지는 별도 질문입니다.

## 연결 목록으로 세 조각을 모으기

스캐터·개더(scatter-gather)는 흩어진 조각의 주소와 길이를 목록으로 기술해 옮기는 방식입니다. 아래에서는 서로 떨어진 세 배열의 16·32·8개 워드를 연속 목적지에 모읍니다. 워드 하나가 4 B이므로 총 56워드, 224 B입니다. 디스크립터(descriptor)는 컨트롤러가 읽을 전송 정보이고, 형식은 컨트롤러마다 다릅니다.

[PL080 TRM, DDI 0196G](https://documentation-service.arm.com/static/5e8e3c6488295d1e18d3a8c3)의 연결 목록 항목은 소스·목적지·다음 항목·제어값의 네 워드입니다. 첫 전송은 채널 레지스터에 넣고, 뒤의 두 항목을 메모리에서 따라가게 합니다. `next=0`은 목록 끝입니다. 아래 `pl080-chain.c`는 실험용 전체 전송 모듈이며 시작 코드·출력·테스트 드라이버는 저장소의 검증 스크립트가 생성합니다.

```c title="pl080-chain.c"
#include <stdint.h>

#define DMA_REG(o) (*(volatile uint32_t *)(0x10130000u + (o)))
typedef struct { uint32_t src, dst, next, control; } dma_node;
typedef struct {
    uint32_t bad_words, tc, error, enabled, guards_ok;
} dma_result;
_Static_assert(sizeof(dma_node) == 16, "PL080 descriptor layout");
static uint32_t source[3][32];
static volatile uint32_t output[58];
static dma_node nodes[2] __attribute__((aligned(16)));

int run_chain(unsigned burst_code, int skip_middle, int notify,
              dma_result *result) {
    if (burst_code != 0 && burst_code != 1 && burst_code != 3) return -2;
    for (unsigned k = 0; k < 3; ++k)
        for (unsigned i = 0; i < 32; ++i) source[k][i] = 100 * (k + 1) + i;
    for (unsigned i = 0; i < 58; ++i) output[i] = 0xdeadbeef;
    uint32_t dst = (uint32_t)&output[1];
    uint32_t control = (2u << 18) | (2u << 21) |
                       (1u << 26) | (1u << 27) |
                       (burst_code << 12) | (burst_code << 15);
    nodes[0] = (dma_node){(uint32_t)source[1], dst + 64,
                         (uint32_t)&nodes[1], control | 32};
    nodes[1] = (dma_node){(uint32_t)source[2], dst + 192, 0,
                         control | 8 | (notify ? (1u << 31) : 0)};
    /* Compiler publication barrier; not cache maintenance or a CPU barrier. */
    __asm__ volatile("" ::: "memory");
    DMA_REG(0x30) = 1;
    DMA_REG(0x08) = 1;
    DMA_REG(0x10) = 1;
    DMA_REG(0x100) = (uint32_t)source[0];
    DMA_REG(0x104) = dst;
    DMA_REG(0x108) = (uint32_t)&nodes[skip_middle ? 1 : 0];
    DMA_REG(0x10c) = control | 16;
    DMA_REG(0x110) = 1u | (1u << 14) | (1u << 15);
    unsigned remaining = 1000000;
    while ((DMA_REG(0x1c) & 1u) && --remaining) {}
    if (!remaining) return -1;
    result->bad_words = 0;
    for (unsigned i = 0; i < 56; ++i) {
        uint32_t expected = i < 16 ? 100 + i :
                            i < 48 ? 200 + i - 16 : 300 + i - 48;
        if (output[i + 1] != expected) ++result->bad_words;
    }
    result->tc = DMA_REG(0x14) & 1u;
    result->error = DMA_REG(0x18) & 1u;
    result->enabled = DMA_REG(0x1c) & 1u;
    result->guards_ok = output[0] == 0xdeadbeef && output[57] == 0xdeadbeef;
    return 0;
}
```

`control`의 폭 인코딩 2는 32비트 접근을, 비트 26·27은 소스·목적지 주소 증가를 지정합니다. 이 PL080에서 버스트 인코딩 0·1·3은 각각 1·4·16회 전송 요청을 지정합니다. 이 값은 AHB의 `HBURST` 신호와 같은 뜻이 아닙니다(TRM 표 3-20). `0x100`부터는 채널 0 레지스터이고, `0x108`이 다음 디스크립터 주소, `0x10c`가 첫 조각의 제어값입니다. 주소는 이 보드 모델의 메모리 맵에 한정합니다([QEMU Versatile/PB 구성](https://github.com/qemu/qemu/blob/1774f2209b91274da1b83294a08ae1ab08995cd6/hw/arm/versatilepb.c)).

이 프로그램은 MMU(Memory Management Unit)와 데이터 캐시가 꺼진 ARM926EJ-S 환경인지 확인한 뒤 실행합니다. CPU 주소와 DMA가 쓰는 주소가 같은 단순한 실험 조건입니다. `volatile`만으로 일반 메모리의 디스크립터 기록 순서를 보장하지 않으므로 컴파일러 장벽을 둡니다. 이 빈 어셈블리문은 캐시 정리나 CPU의 메모리 장벽을 대신하지 않습니다. 다른 플랫폼에서는 해당 드라이버의 주소 매핑·캐시·장벽 규칙을 적용해야 합니다.

## 완료 표시와 데이터 검사를 함께 실행하기

저장소 루트에서 아래 명령을 실행합니다. Arm GNU 툴체인과 `qemu-system-arm`이 필요하며, 결과·바이너리·실행 인수는 작업 폴더에 남습니다. QEMU는 디스크·네트워크 없이 이 실험 프로그램만 실행합니다.

```bash
DMA_REVIEW_WORK=/tmp/dma-review \
node scripts/verify-performance-dma.mjs
```

테스트는 채널이 더 이상 활성 상태가 아닌지 확인한 뒤, 원시 완료 상태인 TC(Terminal Count), 오류 상태, 전체 데이터와 양 끝 보호 워드를 검사합니다. 제한 횟수 안에 채널이 끝나지 않으면 실행을 실패로 종료하며, 버퍼를 재사용하는 경로로 진행하지 않습니다. 여기서는 인터럽트 처리기가 아니라 레지스터 조회로 완료를 확인합니다.

Arm GNU 14.2.Rel1과 QEMU 11.1.4에서 얻은 결과입니다. 모든 행에서 오류 상태는 0, 활성 채널은 0이고 양 끝 보호 워드는 보존됐습니다.

| 버스트 설정 | 가운데 조각 생략 | 마지막 완료 알림 | 틀린 워드 수 | TC |
|---:|---|---|---:|---:|
| 1 beat | 아니오 | 켬 | 0 | 1 |
| 4 beat | 아니오 | 켬 | 0 | 1 |
| 16 beat | 아니오 | 켬 | 0 | 1 |
| 4 beat | 아니오 | 끔 | 0 | 0 |
| 4 beat | 예 | 켬 | 32 | 1 |

정상 목록의 세 설정은 모두 224 B를 맞게 복사했습니다. 목적지 밖의 두 보호 워드까지 확인했지만, 이 결과가 다른 주소·폭·주변장치 전송까지 보장하지는 않습니다.

`skip_middle`은 목록의 가운데 조각을 건너뛰도록 주소를 바꾼 시험입니다. 컨트롤러는 주어진 목록을 끝냈으므로 TC가 1이어도 의도한 32워드가 빠집니다. 이 경우는 잘못된 주소 접근 오류가 아니라 소프트웨어가 잘못 구성한 목록이며, 오류 상태가 0인 것과 데이터가 옳은 것은 다릅니다.

반대로 마지막 항목의 완료 알림 비트를 끈 시험에서는 복사는 맞지만 TC가 0입니다. 따라서 TC 하나만 기다리는 코드와, 채널 상태·알림 설정·데이터 검사를 함께 보는 코드는 결과가 다릅니다. 위 함수의 성공 반환은 시험을 끝냈다는 뜻이며, 전송이 옳다는 판정은 `bad_words`·`error`·`guards_ok`까지 보고 내립니다.

## 더블 버퍼는 처리 시한을 늘리는 장치가 아닙니다

더블 버퍼는 DMA가 버퍼 A를 채운 뒤 B로 넘어가는 동안 CPU가 A를 처리하게 합니다. 단일 버퍼에서 기다리며 처리할 때보다 작업을 겹칠 수 있지만, 멈출 수 없는 입력이라면 A를 다시 채우기 전까지 CPU가 A를 반환해야 합니다. 버퍼 둘이 있다는 사실만으로 처리 지연이 사라지지는 않습니다.

다음 그림은 DMA가 버퍼 하나를 채우는 데 10 ms가 걸리고, 완료 통지 뒤 CPU 시작까지 2 ms가 걸린다는 **가정 모델**입니다. 위 CPU 행은 7 ms 처리라 재사용 시각 20 ms 전에 끝나고, 아래 행은 9 ms 처리라 그 시각을 넘깁니다. 두 CPU 행은 서로 다른 조건을 비교한 것이며 동시에 실행하는 작업이 아닙니다.

![DMA가 A와 B를 10 ms씩 번갈아 채우며 A를 20 ms에 재사용할 때, 통지 지연 2 ms와 CPU 처리 7 ms는 시한 안에 들고 9 ms는 넘기는 비교](/images/blog/perf-eng/diagrams/part3-03-buffer-reuse.svg)

검증 스크립트는 이 일정도 계산합니다. CPU가 이전 버퍼를 처리 중일 수 있으므로 다음 처리 시작은 ‘통지 도착’과 ‘CPU가 비는 시각’ 중 늦은 쪽입니다. 버퍼 A의 재사용 시각과 CPU 종료 시각이 같으면 여유가 없으므로 이 모델은 안전 판정을 주지 않습니다.

| 가정: DMA 10 ms·통지 지연 2 ms | A의 첫 처리 종료 | A의 재사용 | 양의 여유를 확보했는가? |
|---|---:|---:|---|
| CPU 처리 7 ms | 19 ms | 20 ms | 예 |
| CPU 처리 8 ms | 20 ms | 20 ms | 아니오, 경계에 걸림 |
| CPU 처리 9 ms | 21 ms | 20 ms | 아니오, 1 ms 초과 |

이 표는 실물 DMA 측정값이 아닙니다. 같은 조건의 버퍼 4개를 단일 버퍼로 직렬 처리하면 `4 × (10 + 2 + 7) = 76 ms`이고, 통지 지연을 포함한 두 버퍼 일정은 마지막 CPU 처리가 49 ms에 끝납니다. 무한히 긴 정상 상태의 처리율 식만 적용하면 시작·종료 비용과 재사용 충돌을 놓칩니다. 실물에서는 가장 긴 통지·처리 지연, 입력 중단 가능 여부, 버스 경합을 함께 측정합니다.

## STM32H7과 캐시가 있는 시스템에 적용하기

PL080 디스크립터를 STM32H7에 그대로 넘기지 않습니다. STM32H7의 HAL(Hardware Abstraction Layer)은 별도 설정과 구조를 사용합니다. 아래는 [HAL DMA 소스](https://github.com/STMicroelectronics/stm32h7xx-hal-driver/blob/23147a4352c313487d327572298f8853bff8d894/Src/stm32h7xx_hal_dma.c)와 [확장 소스](https://github.com/STMicroelectronics/stm32h7xx-hal-driver/blob/23147a4352c313487d327572298f8853bff8d894/Src/stm32h7xx_hal_dma_ex.c)에 근거한 확인 항목이며 이번 PL080 실행 결과에 포함하지 않습니다.

| STM32H7에서 볼 항목 | 구분할 의미 |
|---|---|
| `MemDataAlignment`·`PeriphDataAlignment` | 한 번의 데이터 폭 |
| `MemBurst`·`PeriphBurst`·`FIFOMode` | 버스트 설정과 FIFO(First In, First Out) 사용 조건 |
| `XferCpltCallback`·`XferM1CpltCallback` | 메모리 0·1의 버퍼 완료 알림 |
| `HAL_DMAEx_MultiBufferStart_IT()` | 더블 버퍼 시작; memory-to-memory 방향은 거부 |

FIFO가 꺼져 있으면 HAL의 `HAL_DMA_Init()`은 버스트 필드를 설정에 반영하지 않습니다. MDMA(Master DMA)는 별도 컨트롤러이며, [MDMA 헤더](https://github.com/STMicroelectronics/stm32h7xx-hal-driver/blob/23147a4352c313487d327572298f8853bff8d894/Inc/stm32h7xx_hal_mdma.h)의 `BufferTransferLength`는 1~128 B의 버퍼 전송 길이입니다. `SourceBurst`·`DestBurst`는 별도 필드이므로 버스트 길이와 바꿔 읽지 않습니다.

캐시가 있는 시스템에서는 데이터 버퍼뿐 아니라 디스크립터도 DMA에 넘기는 메모리입니다. DMA가 읽는 동안 CPU가 내용을 고치거나, CPU 캐시에만 있는 최신 디스크립터를 넘기지 않도록 소유권과 가시성을 함께 관리합니다. 방향별 clean·invalidate와 캐시 라인 공유 문제는 [2-07 캐시 라인](/blog/embedded/performance-engineering/part2-07-cache-line)에서 이어 확인합니다. MPU(Memory Protection Unit)로 캐시를 쓰지 않는 영역을 만드는 선택도 접근 가능성·영역 정렬·활성화 설정까지 확인해야 하며, 버퍼 수명과 순서 보장까지 대신하지는 않습니다.

Linux에서는 [DMA API 가이드](https://www.kernel.org/doc/html/v6.12/core-api/dma-api-howto.html)의 주소 매핑과 소유권 규칙을 따릅니다. CPU 포인터를 그대로 32비트 정수로 바꾼 위 실험 코드를 일반 Linux 드라이버에 옮기지 않습니다. Linux의 DMA 컨트롤러 API나 STM32H7의 실물 전송을 실행한 결과는 이 글에 포함하지 않습니다.

## 다음 글과 관련 항목

다음은 [3-04 DMA와 CPU 복사의 손익 분석](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu)입니다. 전송 정확성·소유권이 정리된 뒤, 경과 시간과 CPU 점유를 따로 재어 어떤 크기부터 DMA가 유리한지 비교합니다.

- [3-02 버스 경합](/blog/embedded/performance-engineering/part3-02-bus-contention) — DMA를 빠르게 만든 설정이 다른 요청 주체의 대기를 늘리는지 확인합니다.
- [2-07 캐시 라인](/blog/embedded/performance-engineering/part2-07-cache-line) — DMA 버퍼의 캐시 관리 범위와 다른 변수의 손상 가능성을 확인합니다.
- [Modern Recipes 4-10 DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 주변장치 전송을 구성할 때의 기본 수명·완료 처리와 연결합니다.
