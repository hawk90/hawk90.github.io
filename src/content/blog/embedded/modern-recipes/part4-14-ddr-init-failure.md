---
title: "DDR 초기화 실패 진단 — 초기화 순서·Training·메모리 테스트로 원인 좁히기"
slug: "embedded/modern-recipes/part4-14-ddr-init-failure"
date: 2026-04-13T09:48:00
description: "DDR3 초기화가 어디서 실패하는지 JESD79-3F의 초기화 순서·timing·ZQ calibration·write leveling으로 짚고, 증상별로 볼 곳을 정리한 뒤, 흔한 address test가 놓치는 주소선 고장을 host 실험으로 보여 줍니다."
series: "Modern Embedded Recipes"
seriesOrder: 48
tags: [recipes, ddr, sdram, memory, calibration]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"DDR 초기화는 JEDEC이 정한 순서와 timing 값을 controller·PHY에 맞게 넣고, 그 결과를 메모리 테스트로 확인하는 작업입니다."** 실패했을 때는 증상으로 단계를 좁히고, 주소선 검사는 0번 셀까지 확인해야 합니다.

## 어떤 상황에서 쓰나

Part 4의 앞 글들([4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)까지)은 주로 STM32F405/407처럼 RAM이 칩 안에 있는 MCU를 다뤘습니다. 칩 안 SRAM은 전원만 들어오면 바로 쓸 수 있습니다. 반면 STM32MP1이나 i.MX 8M처럼 Linux를 올리는 SoC는 외부 DDR 칩을 붙이고, 이 메모리는 펌웨어가 초기화하기 전까지 한 byte도 읽고 쓸 수 없습니다. 초기화 값이 하나만 틀려도 증상은 "부팅이 멈춤"이나 "가끔 데이터가 깨짐"처럼 막연하게 나옵니다.

- 새 보드 bring-up에서 bootloader가 DDR 초기화 단계에서 멈출 때
- DDR 부품이나 보드 배선을 바꾼 뒤 메모리 오류가 날 때
- 상온에서는 되는데 고온에서만 오류가 날 때

이 글의 DDR3 수치는 모두 JEDEC 표준 JESD79-3F(2012-07) 본문에서 확인했고, U-Boot 코드는 v2024.04 기준입니다. 메모리 테스트 실험은 보드 대신 host(macOS, Apple clang 21)에서 주소선 고장을 흉내 내 실행했습니다.

## DDR 종류와 속도

| 종류 | 출처 | data rate | 전원 |
|---|---|---|---|
| DDR3 | JESD79-3F | DDR3-800 ~ DDR3-2133 speed bin | VDD = VDDQ = 1.5 V ± 0.075 V |
| DDR4 | 8 Gb DDR4 부품 datasheet (D1028AN9CPGXN-U 등) | DDR4-3200 (22-22-22) | "JEDEC standard 1.2V", VDD = 1.2 V ± 0.06 V |
| LPDDR4/4X | Micron 오토모티브 MT53E datasheet | 4266 Mb/s(-046 등급) | VDD1/VDD2/VDDQ = 1.80/1.10/1.10 V, LPDDR4X는 VDDQ 0.60 V |

DDR3는 JESD79-3F, 다른 세대는 표에 적은 부품 datasheet의 값입니다. LPDDR의 LP는 low power를 뜻하고, DDR과는 다른 JEDEC 표준 계열(JESD209)입니다. 이 글의 나머지는 DDR3를 기준으로 합니다.

## CPU에서 DRAM까지 — controller와 PHY

DDR 초기화가 어려운 이유는 CPU와 DRAM 사이에 블록이 둘 더 있기 때문입니다. memory controller는 CPU의 버스(AXI) 요청을 DRAM 명령으로 바꾸고 refresh를 스케줄링합니다. DDR PHY는 실제 전기 신호를 다루며, DRAM 초기화 명령·ZQ calibration·leveling·training을 실행합니다.

![CPU가 AXI로 memory controller에, controller가 DDR PHY에 연결되고, PHY에서 CK·command·address는 한 선이 DRAM 칩 네 개를 차례로 지나가며, DQ·DQS는 칩마다 따로 연결되는 구조](/images/blog/modern-recipes/diagrams/part4-14-ddr-path.svg)

그림에서 볼 곳은 PHY 오른쪽의 두 종류 선입니다. 위쪽 CK·command·address는 한 선이 칩을 차례로 지나가는 fly-by 배선이라, PHY에서 먼 칩일수록 신호가 늦게 도착합니다. 아래쪽 DQ(데이터)와 DQS(그 데이터를 언제 읽을지 알려 주는 strobe 신호)는 칩마다 따로 연결됩니다. 그래서 칩마다 clock과 데이터 strobe가 도착하는 시점이 달라지고, 뒤에 나오는 write leveling이 그 차이를 잽니다.

U-Boot v2024.04에서 STM32MP1 driver(`drivers/ram/stm32mp1/stm32mp1_ddr.c`)는 controller와 별도의 PHY를 다루고, PHY 초기화를 `PIR` 레지스터의 `DLLSRST`·`DLLLOCK`·`ZCAL`·`DRAMINIT`·`QSTRN` bit로 시킵니다. i.MX 8M의 DDR 코드(`drivers/ddr/imx/imx8m/ddr_init.c`)는 `ddr_cfg_umctl2()`로 Synopsys uMCTL2 controller 레지스터를 씁니다. 칩마다 이름은 달라도 controller에 timing을 넣고 PHY에 초기화를 시키는 구조는 같습니다.

## JEDEC 초기화 순서 (DDR3)

JESD79-3F 3.3.1절 "Power-up Initialization Sequence"를 줄이면 아래와 같습니다. 먼저 나오는 약어를 정리합니다. RESET#은 DRAM reset 입력(낮을 때 reset), CKE는 clock enable 입력입니다. MR0~MR3는 DRAM 동작을 정하는 mode register이고, DLL(Delay-Locked Loop)은 DRAM 출력 타이밍을 clock에 맞추는 회로입니다.

1. 전원 인가 — RESET#을 LOW로 둔 채 VDD(코어 전원)·VDDQ(입출력 전원)를 올림
2. 전원이 안정된 뒤 RESET# LOW를 최소 200 µs 유지. CKE는 RESET#을 풀기 전에 LOW로 둠
3. RESET# 해제 후 500 µs 기다린 다음 CKE = HIGH
4. tXPR(reset에서 나와 첫 명령을 받기까지의 시간) 대기
5. MR2 설정 — CWL(CAS Write Latency, write 명령 뒤 데이터를 보내기까지의 clock 수) 등
6. MR3 설정 — MPR(Multi Purpose Register, training용 고정 패턴을 읽게 하는 기능)
7. MR1 설정 — DLL 켜기, 출력 드라이버 세기, RTT_Nom(종단 저항 값)
8. MR0 설정 — CL(CAS Latency, read 명령 뒤 데이터가 나오기까지의 clock 수), BL(Burst Length), DLL reset
9. ZQCL — 초기 ZQ calibration(아래 절)
10. tDLLK(DLL이 다시 맞춰지는 시간)와 tZQinit(초기 calibration 시간)가 모두 지날 때까지 대기한 뒤 정상 동작

펌웨어가 이 순서를 직접 실행하는 경우는 드뭅니다. SoC의 controller와 PHY가 실행하고, 펌웨어는 그 전에 timing 레지스터를 채운 뒤 완료를 기다립니다. U-Boot의 STM32MP1 driver도 주석에 "DRAM init is done by PHY"라고 적습니다.

## 핵심 timing 값 (DDR3-1600K, 11-11-11)

DRAM 셀은 bank마다 row와 column으로 된 격자에 있습니다. 값을 읽으려면 먼저 row 하나를 열고(activate), 그 row 안의 column을 읽습니다. 다른 row로 가려면 열린 row를 닫아야(precharge) 합니다. 아래 timing 값은 대부분 이 열고 닫는 동작 사이의 최소 시간이고, 제목의 11-11-11은 CL·tRCD·tRP를 clock 수로 적은 speed bin 표기입니다.

controller에 넣는 timing 값은 DRAM이 명령 사이에 최소한 기다려야 하는 시간입니다. 너무 짧게 넣으면 DRAM이 준비되기 전에 다음 명령이 가서 데이터가 깨지고, 너무 길게 넣으면 대역폭만 잃습니다.

| 파라미터 | 값 (ns) | 의미 |
|---|---|---|
| tCK | 1.25 | clock 한 주기 |
| tRCD | 13.75 | row를 연 뒤 column 명령까지 |
| tRP | 13.75 | precharge(row 닫기) 시간 |
| tRAS | 35 | row를 연 뒤 닫을 수 있기까지의 최소 시간 |
| tRC | 48.75 | tRAS + tRP |
| tRFC | 260 | refresh 한 번에 걸리는 시간(4 Gb. 512 Mb 90, 1 Gb 110, 2 Gb 160, 8 Gb 350) |
| tREFI | 7800 | refresh 명령 사이 평균 간격(TCASE, 곧 칩 케이스 온도 0~85 °C) |
| CL | 11 cycle | CAS latency |

tRCD·tRP·tRC·tRAS는 JESD79-3F의 DDR3-1600K speed bin 표, tRFC·tREFI는 Table 61 "Refresh parameters by device density"의 값입니다. controller 레지스터에는 ns가 아니라 clock 수로 넣으므로, tCK로 나눈 뒤 올림합니다. 내림하면 사양보다 짧아집니다.

| 파라미터 | 계산 | 레지스터 값 |
|---|---|---|
| tRCD | 13.75 / 1.25 = 11.0 | 11 |
| tRP | 13.75 / 1.25 = 11.0 | 11 |
| tRC | 48.75 / 1.25 = 39.0 | 39 |
| tRAS | 35 / 1.25 = 28.0 | 28 |

tREFI는 Table 61에서 "Average periodic refresh interval"로 정의됩니다. 그보다 짧게 넣으면 refresh에 쓰는 시간만 늘어 대역폭을 잃고, 길게 넣으면 사양을 벗어납니다.

## ZQ calibration

DRAM의 출력 드라이버와 ODT(On-Die Termination, DRAM 안의 종단 저항) 임피던스는 공정·전압·온도에 따라 달라집니다. ZQ calibration은 DRAM의 ZQ 핀에 연결된 기준 저항 RZQ에 맞춰 이 임피던스를 보정하는 절차입니다. JESD79-3F의 DC 특성 표는 "RZQ = 240 Ω +/- 1%"를 전제로 하고, ZQCS에 대해서는 "ZQCS command is used to perform periodic calibrations to account for voltage and temperature variations"라고 적습니다.

| 명령 | 시점 |
|------|------|
| `ZQCL`(ZQ Calibration Long) | 초기화 때(이후에도 다시 낼 수 있고, 그때는 tZQoper) |
| `ZQCS`(ZQ Calibration Short) | 운영 중 주기적으로 |

ZQCS 주기는 controller 레지스터로 설정합니다. 종단값과 출력 드라이버 세기는 MR1로 고르고, MR1 표의 선택지는 RZQ의 분수입니다. RZQ = 240 Ω에서 RTT_Nom RZQ/4는 60 Ω, 출력 드라이버 RZQ/7은 34 Ω입니다. 기준 전압은 JESD79-3F 초기화 절의 조건대로 "Vref tracks VDDQ/2"이고, 같은 곳은 전원 투입이 끝난 뒤 VTT(종단 전원)를 0.95 V max로 제한합니다.

## Write leveling과 보드 배선

JESD79-3F 4.8절은 위 그림의 fly-by 배선 때문에 칩마다 CK와 DQS의 도착 시점이 다르다고 설명합니다. write leveling은 controller가 그 어긋남을 재는 절차입니다.

1. MR1의 A7을 1로 써서 write leveling mode에 들어감
2. controller가 DQS를 toggle하면 DRAM은 "CK - CK#, sampled with the rising edge of DQS - DQS#"을 DQ로 돌려줌
3. controller는 "repeatedly delays DQS - DQS# until a transition from 0 to 1 is detected"
4. byte lane마다 반복하고, MR1 A7을 0으로 써서 빠져나옴

controller가 보정할 수 있는 delay에는 한계가 있습니다. 배선 길이 차이가 그 범위를 넘으면 training으로 해결되지 않고 보드를 고쳐야 합니다. 허용 오차는 data rate마다 SoC 벤더의 DDR layout guide에 있으므로 그 문서의 값을 씁니다.

## DQS gate training과 완료 확인

STM32MP1의 U-Boot driver는 PHY에 초기화와 "Gate Training Evaluation"을 시킨 뒤 `PGSR`(PHY 상태 레지스터)을 polling해, 완료(`IDONE`)나 오류 bit(`DTERR`, `DTIERR` 등) 중 하나가 서기를 기다립니다.

```c
/* U-Boot v2024.04 drivers/ram/stm32mp1/stm32mp1_ddr.c, ddrphy_idone_wait() (excerpt) */
ret = readl_poll_timeout(&phy->pgsr, pgsr,
                         pgsr & (DDRPHYC_PGSR_IDONE |
                                 DDRPHYC_PGSR_DTERR |
                                 DDRPHYC_PGSR_DTIERR |
                                 DDRPHYC_PGSR_DFTERR |
                                 DDRPHYC_PGSR_RVERR |
                                 DDRPHYC_PGSR_RVEIRR),
                         1000000);
```

완료만 기다리지 않고 오류 bit도 함께 기다리는 것이 핵심입니다. 오류 bit가 서면 어느 단계에서 실패했는지가 레지스터에 남으므로, 그 값을 출력하는 것이 진단의 첫걸음입니다. U-Boot header(`stm32mp1_ddr_regs.h`)에는 bit 위치만 있고 뜻은 없으므로, 각 bit가 어떤 training 단계의 오류인지는 SoC 참조 매뉴얼의 DDR PHY 상태 레지스터 설명에서 찾습니다. training 결과를 읽고 해석하는 과정은 [Bootloader 26장](/blog/embedded/bootloader/chapter26-ddr-training)이 i.MX8M의 실제 코드로 다룹니다.

## 증상으로 원인 좁히기

초기화가 실패하면 위 단계 가운데 어디서 틀렸는지부터 좁힙니다. 아래 표는 이 글에서 다룬 단계와 증상을 이은 것입니다.

| 증상 | 먼저 의심할 곳 | 확인 방법 |
|---|---|---|
| PHY 초기화·training이 끝나지 않거나 오류 bit가 섬 | timing 값, 보드 배선(leveling 보정 범위 밖) | PHY 상태 레지스터(`PGSR` 등)의 오류 bit 출력 |
| 초기화 함수는 돌아왔는데 첫 접근에서 멈추거나 값이 틀림 | 완료 bit를 확인하지 않고 접근 | 완료·오류 bit polling 추가 |
| 특정 data bit만 항상 틀림 | 데이터선 단선·단락 | walking bit test |
| 한 주소에 쓰면 다른 주소의 값이 바뀜 | 주소선 단선·단락 | address test(0번 셀 포함) |
| 상온에서는 되고 85 °C를 넘는 환경에서만 오류 | refresh 주기 | tREFI가 3.9 µs인지 |

마지막 줄의 근거는 JESD79-3F Table 61입니다. tREFI는 0 °C ≤ TCASE ≤ 85 °C에서 7.8 µs, 85 °C < TCASE ≤ 95 °C에서 3.9 µs이고, 85 °C 초과 범위 지원 여부는 주에서 "Users should refer to the DRAM supplier data sheet"라고 넘깁니다. 보드가 85 °C를 넘을 수 있으면 refresh 주기를 절반으로 설정하고, 그 범위를 지원하는 부품인지 datasheet로 확인합니다.

## Walking bit test — 데이터선 확인

초기화가 끝나면 메모리 테스트로 배선을 확인합니다. 첫 번째는 데이터선입니다. 32개 bit를 하나씩만 켠 값을 같은 주소에 쓰고 읽어, 각 bit가 따로 움직이는지 봅니다. 두 선이 붙어 있으면 한 bit만 켰는데 두 bit가 켜진 값이 읽힙니다.

```c
/* Data bus: each bit must toggle on its own. */
void walking_bit_test(volatile uint32_t *base, size_t words) {
    (void)words;
    for (int bit = 0; bit < 32; bit++) {
        uint32_t pattern = 1u << bit;
        base[0] = pattern;
        if (base[0] != pattern) {
            printf("Bit %d failed: wrote 0x%08x read 0x%08x\n",
                   bit, (unsigned)pattern, (unsigned)base[0]);
        }
    }
}
```

이 절과 다음 절의 함수들은 모두 대상 메모리를 `volatile` 포인터로 다룹니다. 그 이유는 다음 절의 실험에서 보입니다.

## Address test — 0번 셀을 빼먹지 않기

주소선 하나가 0에 붙으면, 그 bit만 다른 두 주소가 같은 셀을 가리킵니다. 그래서 address test는 주소 bit를 하나씩 켠 주소(1, 2, 4, 8, …)에 값을 쓰고 읽어 봅니다. 흔히 보는 판은 아래처럼 생겼습니다.

```c
/* Common address test: never touches base[0]. */
void address_test_naive(volatile uint32_t *base, size_t words) {
    for (size_t addr = 1; addr < words; addr <<= 1) base[addr] = (uint32_t)addr;
    for (size_t addr = 1; addr < words; addr <<= 1) {
        if (base[addr] != (uint32_t)addr) {
            printf("Address bit %d failure\n", __builtin_ctzl(addr));
        }
    }
}
```

이 함수는 0번 셀을 쓰지도 읽지도 않습니다. address bit 19가 0에 붙었다면 `base[1 << 19]`는 실제로 0번 셀에 쓰이지만, 자기가 쓴 값을 그대로 읽으므로 통과합니다. 0번 셀을 기준값으로 두고, 다른 주소를 쓸 때마다 기준값이 바뀌었는지 보는 판이 필요합니다.

```c
/* Address bus: base[0] is the reference cell. */
void address_test(volatile uint32_t *base, size_t words) {
    const uint32_t ref = 0xAAAAAAAAu;
    base[0] = ref;
    for (size_t addr = 1; addr < words; addr <<= 1) {
        base[addr] = (uint32_t)addr;
        if (base[0] != ref) {
            printf("Address bit %d aliases address 0\n", __builtin_ctzl(addr));
            base[0] = ref;
        }
    }
    for (size_t addr = 1; addr < words; addr <<= 1) {
        if (base[addr] != (uint32_t)addr) {
            printf("Address bit %d read back 0x%08x\n",
                   __builtin_ctzl(addr), (unsigned)base[addr]);
        }
    }
}
```

마지막으로 전체 영역을 두 패턴으로 확인하는 함수입니다. 첫 패턴은 이웃한 word에 0과 0xFFFFFFFF를 번갈아 쓰고, 두 번째는 각 word에 자기 index를 씁니다. 두 번째 패턴은 모든 word가 다른 값을 가지므로, 주소가 겹치면 어느 주소에서든 드러납니다.

```c
/* Whole range: returns the number of mismatching words. */
size_t full_dram_test(volatile uint32_t *base, size_t words) {
    size_t errors = 0;
    /* pattern 1: neighbouring words hold all-zeros and all-ones */
    for (size_t i = 0; i < words; i++) base[i] = (i & 1) ? 0xFFFFFFFFu : 0;
    for (size_t i = 0; i < words; i++) {
        if (base[i] != ((i & 1) ? 0xFFFFFFFFu : 0)) errors++;
    }
    /* pattern 2: every word holds its own index */
    for (size_t i = 0; i < words; i++) base[i] = (uint32_t)i;
    for (size_t i = 0; i < words; i++) {
        if (base[i] != (uint32_t)i) errors++;
    }
    return errors;
}
```

### host에서 주소선 고장 흉내 내기

보드 없이 이 차이를 보려고, host에서 2 MB 파일 하나를 연속된 두 가상 주소 구간에 `mmap`했습니다. 4 MB(2^20 word)로 보이는 buffer에서 word index `1 << 19`가 index 0과 같은 셀이 되므로, address bit 19가 고장 난 칩과 같은 상황입니다. `memtest.inc`는 위 네 함수를 순서대로 모은 파일입니다.

```c title="alias_host.c"
/* Simulate a shorted address line on the host: map one 2 MB object twice,
   back to back, so word index (1 << 19) aliases word 0 (address bit 19). */
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>
#include "memtest.inc"

int main(void) {
    const size_t half = 2u << 20;                       /* 2 MB = 1 << 19 words */
    int fd = open("alias.bin", O_CREAT | O_RDWR | O_TRUNC, 0600);
    if (fd < 0 || ftruncate(fd, half) != 0) { perror("file"); return 1; }
    uint8_t *p = mmap(NULL, 2 * half, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (p == MAP_FAILED) { perror("mmap"); return 1; }
    if (mmap(p + half, half, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_FIXED, fd, 0) == MAP_FAILED) {
        perror("mmap2"); return 1;
    }
    volatile uint32_t *base = (volatile uint32_t *)p;
    size_t words = (2 * half) / 4;                      /* 1 << 20 words, looks like 4 MB */

    base[0] = 1;
    printf("alias check: base[0]=1 -> base[1<<19]=%u\n", (unsigned)base[1u << 19]);
    printf("walking_bit_test:\n");   walking_bit_test(base, words);
    printf("address_test_naive:\n"); address_test_naive(base, words);
    printf("address_test:\n");       address_test(base, words);
    printf("full_dram_test: %zu errors\n", full_dram_test(base, words));
    return 0;
}
```

```bash
clang -O2 -Wall -Wextra -o alias_host alias_host.c && ./alias_host
```

```text
alias check: base[0]=1 -> base[1<<19]=1
walking_bit_test:
address_test_naive:
address_test:
Address bit 19 aliases address 0
Address bit 19 read back 0xaaaaaaaa
full_dram_test: 524288 errors
```

결과를 순서대로 읽으면 이렇습니다.

- 첫 줄에서 0번 셀에 쓴 1이 `base[1 << 19]`에서 읽혀, 별칭이 만들어졌음을 확인합니다.
- `walking_bit_test`는 데이터선만 보므로 아무것도 출력하지 않습니다.
- `address_test_naive`도 아무것도 찾지 못합니다. 0번 셀을 보지 않기 때문입니다.
- `address_test`는 bit 19를 정확히 짚습니다.
- `full_dram_test`는 2^19개(524288) word에서 오류를 냅니다. 오류는 모두 두 번째 패턴에서 나옵니다. 첫 패턴에서는 i와 i + 2^19의 짝·홀이 같아 같은 값이 쓰이므로, 셀이 겹쳐도 드러나지 않습니다. 이 함수는 오류가 *있다*는 것은 알려 주지만 어느 주소 bit인지는 알려 주지 않으므로, 원인을 짚는 데는 address test가 먼저입니다.

같은 함수들을 별칭 없는 일반 메모리(`calloc`)에서 돌리면 `full_dram_test: 0 errors` 외에는 아무것도 출력하지 않습니다.

### `volatile`을 빼면

`memtest.inc`와 `alias_host.c`에서 `volatile`만 빼고 `-O2`로 빌드하면 `address_test`도 bit 19를 찾지 못했습니다. `full_dram_test`는 그대로 524288을 냈습니다. compiler는 `base[0]`과 `base[addr]`(addr ≠ 0)이 서로 다른 메모리라고 보고 `base[0] != ref` 비교를 상수로 접어 버리기 때문입니다. `-O0`으로 빌드하면 다시 잡습니다. 메모리 테스트 코드는 대상 메모리를 반드시 `volatile`로 다룹니다.

이미 있는 도구로는 Linux 사용자 공간의 memtester, 독립 부팅 이미지인 MemTest86, U-Boot의 `mtest` 명령이 있습니다. QEMU에서 U-Boot `mtest`를 돌린 결과는 [Bootloader 9장](/blog/embedded/bootloader/chapter09-dram-init)에 있습니다.

## 자주 보는 함정

> ⚠️ 초기화 함수가 돌아오자마자 DDR에 접근함

초기화 함수가 반환됐다고 training까지 끝났다는 보장은 없습니다. controller와 PHY가 초기화·training 완료를 알리는 status bit를 확인한 뒤 첫 접근을 합니다. 위 U-Boot STM32MP1 driver가 `PGSR`의 `IDONE`과 오류 bit를 함께 polling하는 것이 그 예입니다.

> ⚠️ ns 값을 clock 수로 바꿀 때 내림함

DDR3-1600의 tCK 1.25 ns에서는 위 값들이 딱 나누어떨어지지만, 다른 speed bin에서는 소수가 남습니다. 내림하면 DRAM이 기다려야 할 시간보다 짧아지므로 항상 올림합니다.

> ⚠️ 쓰고 있는 메모리 위에서 테스트를 돌림

`address_test`와 `full_dram_test`는 넘겨받은 범위 전체를 덮어씁니다. bootloader나 kernel이 올라가 있는 영역을 넘기면 실행 중인 코드와 데이터가 지워집니다. 보드에서는 아직 아무것도 올리지 않은 영역이나, 테스트용으로 비워 둔 범위만 넘깁니다.

## 정리

- DDR3 초기화는 JESD79-3F 3.3.1절의 순서를 controller·PHY가 실행하고, 펌웨어는 timing 레지스터를 채운 뒤 완료·오류 bit를 확인합니다.
- timing 값은 ns를 tCK로 나눠 올림하고, tREFI는 85 °C를 넘으면 3.9 µs로 줄입니다.
- ZQ calibration은 RZQ로 임피던스를, write leveling은 fly-by 배선의 도착 시점 차이를 맞춥니다. 보정 범위를 넘는 배선 차이는 보드를 고쳐야 합니다.
- 실패하면 PHY 오류 bit, 데이터선(walking bit), 주소선, 온도 순으로 증상과 단계를 맞춰 좁힙니다.
- address test는 0번 셀을 기준값으로 확인해야 하고, 메모리 테스트 코드는 대상을 `volatile`로 다룹니다.

다음 편 [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)부터는 Part 5 Peripheral 제어로 넘어가, 다시 STM32F407에서 timer로 LED 밝기와 모터 속도를 조절합니다.

## 관련 항목

- [4-13: Flash 프로그래밍](/blog/embedded/modern-recipes/part4-13-flash-programming) — 칩 안 Flash를 지우고 쓰는 앞 편
- [Bootloader Internals: DDR Controller 프로그래밍과 PHY Training](/blog/embedded/bootloader/chapter09-dram-init) — SPL이 DDR을 초기화하는 흐름과 QEMU에서 돌린 `mtest`
- [Bootloader Internals: DDR training 깊이](/blog/embedded/bootloader/chapter26-ddr-training) — i.MX8M 코드로 보는 training 결과 해석
- [BSP Development: DDR 매개변수 결정](/blog/embedded/bsp/chapter05-ddr-params) — i.MX 8M Plus 보드의 DDR timing 표(`lpddr4_timing.c`)와 training firmware가 U-Boot에 들어가 쓰이는 구조
