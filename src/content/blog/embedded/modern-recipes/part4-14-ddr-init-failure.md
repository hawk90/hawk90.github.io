---
title: "DDR 초기화 실패 진단 — 초기화 순서·Training·메모리 테스트로 원인 좁히기"
slug: "embedded/modern-recipes/part4-14-ddr-init-failure"
date: 2026-04-13T09:48:00
description: "SPL이 멈추거나, 재시작을 반복하거나, 부팅 뒤 무작위로 죽을 때 DDR에서 볼 곳을 증상별로 정합니다. 데이터선·주소선·ADDRMAP·캐시 고장을 넣은 DRAM 모델로 어느 메모리 시험이 무엇을 찾고 무엇을 놓치는지 실행해 비교합니다."
series: "Modern Embedded Recipes"
seriesOrder: 48
tags: [recipes, ddr, sdram, memory, calibration]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **메모리 시험이 통과했다는 말은 "그 시험이 볼 수 있는 고장은 없다"는 뜻입니다.** 증상으로 볼 곳을 정한 뒤, 데이터선, 주소선, 전체 영역 순서로 캐시를 끄고 시험합니다.

## 어떤 문제를 푸는가

[4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)까지는 RAM이 칩 안에 있는 MCU를 주로 다뤘습니다. Linux를 올리는 SoC는 바깥에 DDR 칩을 붙입니다. 이 메모리는 부트로더가 초기화하기 전까지 한 바이트도 쓸 수 없습니다.

이 글의 보드는 STM32MP157에 2 Gb(기가비트) x16 DDR3 칩 두 개를 붙인 512 MB 보드입니다. x16은 칩 하나의 데이터선이 16개라는 뜻이고, 둘을 나란히 써서 32비트를 만듭니다. 새로 조립한 보드 한 장에서 부트로더의 짧은 메모리 시험은 통과했습니다. 그런데 부팅하면 어떤 때는 멈추고 어떤 때는 엉뚱한 곳에서 죽습니다. DDR은 정상일까요?

답은 어떤 시험을 통과했느냐에 달려 있습니다. 이 글은 먼저 증상으로 볼 곳을 정합니다. 그다음 PC에서 돌아가는 DRAM 모델에 고장을 하나씩 넣고, 자주 쓰는 시험들이 무엇을 찾고 무엇을 놓치는지 실행해 봅니다. 모델은 주소와 데이터만 흉내 냅니다. 신호의 타이밍과 전압은 다루지 않으므로, 그쪽 고장은 [보드에서 봐야 합니다](#시험이-모두-통과하는데-죽는다면).

소스는 U-Boot v2024.04와 TF-A v2.15.0입니다. TF-A(Trusted Firmware-A)도 STM32MP1에서 DDR을 초기화할 수 있는 부트로더입니다. SPL은 U-Boot 본체보다 먼저 실행되는 작은 단계입니다.

## 고장이 생기는 곳

CPU가 DRAM에 값을 쓰면 데이터 캐시, 컨트롤러, PHY(물리 계층 회로)를 차례로 지나갑니다. 각 자리의 고장은 모양이 다릅니다.

![CPU의 데이터 캐시, 컨트롤러의 ADDRMAP, PHY의 training을 지나 DRAM 칩 두 개로 가는 경로. 주소 핀은 두 칩이 함께 쓰고 끊기면 주소가 겹치며, 데이터선은 칩마다 따로 있고 끊기면 모든 주소에서 그 비트만 틀린다](/images/blog/modern-recipes/diagrams/part4-14-ddr-path.svg)

- **컨트롤러**는 CPU 주소의 비트를 DRAM의 행(row), 열(column), bank로 나눕니다. 이 대응을 정하는 레지스터가 ADDRMAP입니다.
- **PHY**는 전기 신호를 내보내고 받습니다. 배선 길이에 맞춰 신호를 읽는 시점을 찾는 과정이 training입니다.
- **주소 핀**은 한 핀이 두 번 일합니다. 먼저 행 번호를 보내고, 같은 핀으로 열 번호를 보냅니다. 그래서 핀 하나가 끊기면 주소 비트가 두 개 틀릴 수 있습니다.

## 증상으로 원인 좁히기

UART의 마지막 줄부터 봅니다. 표의 메시지는 두 부트로더의 STM32MP1 코드에 있는 문장입니다. 다른 SoC에서는 문장이 다르지만 나누는 방법은 같습니다.

| 보이는 것 | 알 수 있는 것 | 다음에 볼 곳 |
|---|---|---|
| SPL 배너 뒤에 아무것도 나오지 않음 | 초기화가 응답을 기다리며 멈췄을 가능성이 큼 | 디버거로 멈춘 주소 읽기. [Bootloader 9장](/blog/embedded/bootloader/chapter09-dram-init#멈춘-pc로-단계-찾기) |
| `PANIC at PC : 0x...` (TF-A) | 초기화 코드가 오류를 보고 스스로 멈춤 | [PHY 결과](#초기화-함수가-돌아왔다고-성공은-아닙니다) |
| `DDR invalid size`, `DDR addr bus test`, `DDR data bus test` | 접근은 되지만 값이 틀림. 메시지의 이름이 곧 원인은 아님 | [데이터선](#데이터선--쓰고-바로-읽으면-속습니다)부터 |
| `DRAM:  512 MiB` 뒤에 멈춤 | U-Boot가 자신을 DRAM의 맨 위쪽으로 옮기는 단계에서 멈춤 | [주소선](#address-test--0번-셀을-빼먹지-않기) |
| 부팅은 되는데 무작위로 죽음 | 겹친 주소, 가끔 틀리는 비트, 또는 DDR과 무관한 버그 | [전체 영역](#전체-영역--칩마다-따로-봐야-합니다) |
| 뜨거울 때만 죽음 | 타이밍이나 전기적 여유 | [refresh 간격](#시험이-모두-통과하는데-죽는다면) |

네 번째 줄은 U-Boot의 순서에서 나옵니다. `DRAM:` 줄을 찍은 다음 `gd->ram_top`에서 아래로 내려가며 자기 자리를 잡고(`common/board_f.c`의 `setup_dest_addr()`, `reserve_uboot()`), 코드를 그곳으로 복사해 뜁니다. 512 MB 보드에서는 그 자리가 위쪽 절반입니다. 앞서 SPL이 아래쪽만 시험했다면 여기서 처음 고장을 만납니다.

반대로 이 단계를 통과했다고 위쪽 절반이 정상인 것도 아닙니다. 위쪽 주소가 아래쪽 셀과 겹쳐 있어도, 두 주소를 모두 쓰기 전까지는 값이 맞습니다. 나중에 커널이 아래쪽을 채우면 그때 U-Boot가 깨집니다. 증상이 "무작위"로 보이는 까닭입니다.

## 초기화 함수가 돌아왔다고 성공은 아닙니다

PHY는 training 결과를 상태 레지스터에 남깁니다. 그런데 그 결과를 부트로더가 확인하는지는 코드마다 다릅니다. STM32MP1에서는 이 레지스터의 이름이 `PGSR`이고, 같은 칩인데도 두 부트로더가 다르게 다룹니다.

U-Boot SPL은 완료 비트나 오류 비트가 설 때까지 최대 1초를 기다립니다. 그리고 결과를 버립니다.

```c
/* U-Boot v2024.04, drivers/ram/stm32mp1/stm32mp1_ddr.c:546 */
static void ddrphy_idone_wait(struct stm32mp1_ddrphy *phy)
{
	u32 pgsr;
	int ret;

	ret = readl_poll_timeout(&phy->pgsr, pgsr,
				 pgsr & (DDRPHYC_PGSR_IDONE |
					 DDRPHYC_PGSR_DTERR |
					 DDRPHYC_PGSR_DTIERR |
					 DDRPHYC_PGSR_DFTERR |
					 DDRPHYC_PGSR_RVERR |
					 DDRPHYC_PGSR_RVEIRR),
				1000000);
	log_debug("\n[0x%08x] pgsr = 0x%08x ret=%d\n",
		  (u32)&phy->pgsr, pgsr, ret);
}
```

반환형이 `void`입니다. training이 실패하거나 1초가 지나도 호출한 쪽은 모르고 다음 단계로 갑니다. 실패는 그 뒤의 `get_ram_size()`에서 `DDR invalid size`로 처음 드러날 수도 있습니다. 용량을 틀리게 적었을 때와 같은 메시지입니다.

TF-A는 같은 비트를 보고 `panic()`을 부릅니다. 하지만 어떤 오류였는지 알리는 문장은 `VERBOSE()`라서 기본 빌드에서는 나오지 않습니다. 화면에는 `PANIC at PC`만 남습니다. release 빌드에서는 이어서 시스템을 리셋하므로 재시작을 반복하는 보드로 보입니다. `LOG_LEVEL=50`으로 다시 빌드하면 아래 문장이 나옵니다. `Trainig`은 소스의 철자 그대로입니다.

| `PGSR` 비트 | 이름 | TF-A가 찍는 문장 |
|---|---|---|
| 5 | `DTERR` | `DQS Gate Trainig Error` |
| 6 | `DTIERR` | `DQS Gate Trainig Intermittent Error` |
| 7 | `DFTERR` | `DQS Drift Error` |
| 8 | `RVERR` | `Read Valid Training Error` |
| 9 | `RVEIRR` | `Read Valid Training Intermittent Error` |

DQS는 데이터와 함께 오가며 언제 읽을지 알려 주는 신호이고, gate training은 읽기에서 DQS가 도착하는 때를 찾는 단계입니다. read valid training은 두 코드 모두 LPDDR2와 LPDDR3에서만 실행합니다. 그래서 이 DDR3 보드에서는 5~7번을 봅니다.

U-Boot SPL을 쓴다면 `CONFIG_STM32MP1_DDR_INTERACTIVE=y`로 빌드합니다. 켤 때 콘솔에서 `d`를 누르고 있으면 `DDR>` 프롬프트가 나옵니다. SPL이 이 글자를 기다리는 시간은 100 ms입니다. `step 3`으로 training까지 진행한 다음 `print pgsr`로 값을 읽습니다.

오류 비트가 섰다면 메모리 시험보다 training이 먼저입니다. 다음 순서로 바꿔 봅니다.

1. DRAM 전원과 기준 전압을 잽니다.
2. 같은 펌웨어를 다른 보드에서 돌립니다. 모두 실패하면 설정이나 설계, 한 장만 실패하면 그 보드의 조립을 봅니다.
3. DRAM 속도를 낮춥니다. 클록만 바꾸지 말고 타이밍 레지스터도 그 속도로 다시 계산합니다. 클록이 느려지면 같은 클록 수가 더 긴 시간이 되어 refresh 간격이 규격을 넘길 수 있습니다([BSP 5장](/blog/embedded/bsp/chapter05-ddr-params#속도만-바꾸는-경우)). 그렇게 해서 통과하면 타이밍 여유가 부족한 쪽입니다.

한 번에 하나만 바꿔야 어느 쪽이 효과를 냈는지 알 수 있습니다. 초기화 단계마다 확인할 부품은 [아래 표](#초기화-단계에서-확인할-부품과-값)에 모았습니다.

## 고장을 넣을 DRAM 모델

여기부터는 초기화가 끝나고 값이 틀리는 경우입니다. 보드에 고장을 만들 수는 없으니 PC의 모델에 넣습니다. 주소 배치는 U-Boot의 `stm32mp15-ddr3-dhsom-2x2Gb-1066-binG.dtsi`를 따랐습니다. 같은 용량과 폭을 쓰는 실제 보드의 설정입니다.

| 워드 번호의 비트 | DRAM으로 가는 값 | 핀 |
|---|---|---|
| 0~9 | 열 0~9 | A0~A9 |
| 10~12 | bank | BA0~BA2 |
| 13~26 | 행 0~13 | A0~A13 |

워드 번호는 DRAM 시작부터 32비트 단위로 센 번호입니다. 바이트 주소로 바꾸려면 4를 곱하고 시작 주소 `0xC0000000`을 더합니다. A3 핀은 비트 3과 비트 16에 모두 나옵니다. A13은 비트 26에만 나옵니다.

시험 함수는 `rd()`와 `wr()`로만 메모리를 만집니다. PC에서는 이 둘이 모델을 부르고, 보드에서는 `volatile` 포인터로 DRAM에 접근합니다. 전체 파일과 빌드 명령은 [글 끝](#전체-코드)에 있습니다.

## 데이터선 — 쓰고 바로 읽으면 속습니다

첫 시험은 데이터선입니다. 32비트 가운데 하나만 1인 값을 쓰고 읽습니다. walking bit test라고 부르며, 흔히 이렇게 씁니다.

```c
/* Write and read back at once: a floating line can still hold what we just drove. */
uint32_t data_quick(void) {
    uint32_t bad = 0;
    for (int bit = 0; bit < 32; bit++) {
        wr(0, 1u << bit);
        bad |= rd(0) ^ (1u << bit);
    }
    return bad;
}
```

DQ5가 0에 붙은 보드에서는 `00000020`이 나와 5번 비트를 짚습니다. DQ5가 **끊긴** 보드에서는 `00000000`이 나옵니다. 통과입니다.

끊긴 선은 아무도 움직이지 않으므로 방금 내보낸 전압이 잠시 남습니다. 그 상태에서 읽으면 DRAM이 아니라 선에 남은 값을 읽습니다. U-Boot의 `cmd/mem.c`는 이 경우를 막으려고 읽기 전에 반대 값을 다른 주소에 씁니다. 주석에 "so a floating bus doesn't give a false OK"라고 적혀 있습니다. 같은 방법으로 고칩니다.

```c
/* Drive the opposite value on every line before reading back. */
uint32_t data_lines(void) {
    uint32_t bad = 0;
    for (int bit = 0; bit < 32; bit++) {
        for (int inv = 0; inv < 2; inv++) {
            uint32_t v = inv ? ~(1u << bit) : 1u << bit;
            wr(0, v);
            wr(3, ~v);                     /* word 3: two index bits away from word 0 */
            bad |= rd(0) ^ v;
        }
    }
    return bad;
}
```

이제 끊긴 DQ5도 `00000020`으로 나옵니다. 반대 값을 1번이 아니라 3번 워드에 쓰는 데도 이유가 있습니다. A0 핀이 고장 나면 1번 워드가 0번과 같은 셀이 되어, 데이터선이 멀쩡한데도 모두 틀린 것으로 나옵니다. 3번은 주소 비트가 두 개 달라서 핀 하나의 고장으로는 0번과 겹치지 않습니다.

모델은 선에 남은 값이 영원히 유지된다고 봅니다. 실제로는 종단 저항이 있으면 빨리 사라지므로 `data_quick()`이 고장을 찾을 때도 있습니다. 순서를 바꾸는 비용이 없으니 운에 맡길 까닭이 없습니다.

벤더 코드도 살펴봐야 합니다. TF-A의 `stm32mp_ddr_test_data_bus()`와 U-Boot STM32MP1 SPL의 `test` 명령에 있는 `Simple DataBus`는 쓰고 바로 읽습니다. TF-A의 함수 두 개를 그대로 이 모델에 연결하면 끊긴 DQ5에서 이렇게 나옵니다.

```text
 1 DQ5 stuck at 0       data c0000000 addr c0000004
 2 DQ5 open             data 00000000 addr c0000004
 4 A13 stuck at 0       data 00000000 addr d0000000
```

0은 통과이고 다른 값은 실패한 주소입니다. 끊긴 데이터선은 데이터 시험을 통과한 뒤 **주소** 시험에서 걸립니다. 이때 TF-A가 찍는 말은 `DDR addr bus test: can't access memory @ 0xc0000004`입니다. 메시지만 믿으면 주소 핀을 찾게 됩니다. A0 핀이 고장 나도 같은 주소가 나오므로, `data_lines()`로 데이터선이 정상인지부터 확인합니다.

## Address test — 0번 셀을 빼먹지 않기

데이터선이 정상이면 주소선을 봅니다. 주소 핀 하나가 0에 붙으면 그 비트만 다른 두 주소가 같은 셀을 가리킵니다. 그래서 번호의 비트를 하나씩 켠 워드(1, 2, 4, 8, …)에 값을 씁니다. 흔히 보는 코드입니다.

```c
/* Common version: never touches word 0. */
struct result addr_quick(size_t words) {
    struct result r = { 0, 0, 0, 0 };
    for (size_t i = 1; i < words; i <<= 1) wr(i, (uint32_t)i);
    for (size_t i = 1; i < words; i <<= 1) check(&r, i, rd(i), (uint32_t)i);
    return r;
}
```

`check()`는 값이 다르면 그 번호를 `index_bits`에, 틀린 데이터 비트를 `data_bits`에 모읍니다. A13이 0에 붙은 보드에서 이 함수는 통과합니다. 비트 26을 켠 워드는 실제로 0번 셀에 쓰이지만, 자기가 쓴 값을 그대로 읽기 때문입니다. 0번 셀은 쓰지도 읽지도 않았습니다.

0번 셀에 기준값을 두고, 다른 워드를 쓸 때마다 기준값이 바뀌는지 봅니다.

```c
/* Word 0 is the reference: writing any other word must not change it. */
struct result addr_lines(size_t words) {
    const uint32_t ref = 0xAAAAAAAAu;
    struct result r = { 0, 0, 0, 0 };
    wr(0, ref);
    for (size_t i = 1; i < words; i <<= 1) {
        wr(i, (uint32_t)i);
        check(&r, i, rd(0), ref);
        wr(0, ref);
    }
    for (size_t i = 1; i < words; i <<= 1) check(&r, i, rd(i), (uint32_t)i);
    return r;
}
```

마지막 반복문은 0번과는 겹치지 않고 서로 겹치는 경우를 찾습니다. A11과 A12가 붙은 고장이 그렇습니다. 네 가지 고장에서 `index_bits`는 이렇게 나왔습니다.

| 고장 | `addr_quick()` | `addr_lines()` | 읽는 법 |
|---|---|---|---|
| A3이 0에 붙음 | `00000008` | `00010008` | 비트 3과 16. 13만큼 떨어진 두 비트는 A0~A9 가운데 한 핀 |
| A13이 0에 붙음 | `00000000` | `04000000` | 비트 26 하나. A10~A13이 싣는 주소 비트는 행뿐 |
| A11과 A12가 붙음 | `01000000` | `03000000` | 비트 24와 25. 이웃한 두 핀 |
| 1 GB로 잘못 설정 | `00000000` | `08000000` | 비트 27. 512 MB 칩에는 없는 비트 |

A10과 A12는 읽기와 쓰기 명령의 옵션도 싣습니다. 이 두 핀이 고장 나면 주소가 겹치는 것 말고 다른 증상이 함께 나올 수 있습니다.

A3과 A13은 드러나는 시점도 다를 수 있습니다. DRAM의 모드 레지스터(mode register) 설정값도 주소 핀으로 보내는데, DDR3에서 A13은 이때 항상 0입니다. 그래서 A13이 0에 붙어도 초기화 명령은 제대로 전달됩니다. A3처럼 설정값을 싣는 핀이 고장 나면 DRAM이 틀린 설정으로 시작하므로 이 시험에 오기 전에 멈출 수 있습니다.

비트 하나만 나왔을 때는 원인이 셋입니다. 핀 고장, 틀린 ADDRMAP, 실제보다 크게 적은 용량입니다. ADDRMAP에서 행 13번의 값을 하나 작게 적은 고장도 모델에서 A13 고장과 똑같이 `04000000`이 나왔습니다. 시험 결과만으로는 나눌 수 없고 다음으로 나눕니다.

- **같은 펌웨어를 쓰는 다른 보드에서도 나오면** 설정입니다. 용량은 BOM의 부품 번호로, ADDRMAP은 [BSP 5장의 방법](/blog/embedded/bsp/chapter05-ddr-params#주소-지도가-틀리면-주소가-겹친다)으로 확인합니다.
- **한 장에서만 나오면** 조립입니다. `data_bits`를 함께 봅니다. `0000aaaa`처럼 아래 16비트만 틀리면 칩 0의 핀, 위아래가 모두 틀리면 두 칩이 함께 쓰는 배선 쪽입니다.

용량을 잘못 적는 실수는 사소해 보입니다. 앞의 2x2Gb 설정과 같은 보드의 2x4Gb 설정은 이름과 `DDR_MEM_SIZE`를 빼면 `DDR_ADDRMAP6`만 다릅니다. `0x0F0F0707`과 `0x0F070707`, 16진수 한 자리입니다.

## 전체 영역 — 칩마다 따로 봐야 합니다

앞의 두 시험은 워드 수십 개만 만집니다. 특정 셀의 불량이나 가끔 틀리는 비트를 찾으려면 전체를 써야 합니다. 가장 흔한 방법은 워드마다 자기 번호를 쓰는 것입니다. 값이 모두 다르니 주소가 겹치면 반드시 드러날 것 같습니다.

그렇지 않습니다. A13이 **칩 0에서만** 끊긴 보드를 넣으면 이 방법은 오류를 0개로 보고합니다. 번호의 비트 26은 위쪽 16비트에 있고, 그 값은 칩 1이 저장합니다. 겹친 칩 0에는 번호의 아래쪽 16비트만 들어가는데, 비트 26만 다른 두 번호는 아래쪽이 같습니다. 같은 값을 같은 셀에 두 번 쓴 셈입니다. 512 MB를 모두 읽고도 칩 하나의 절반이 없다는 사실을 놓칩니다.

칩마다 저장하는 값이 번호의 모든 비트에 따라 달라지게 하면 됩니다.

```c
/* Both 16-bit halves depend on every index bit, so each x16 chip is checked alone. */
static uint32_t mix(size_t i) {
    uint32_t h = ((uint32_t)i ^ (uint32_t)i >> 16) & 0xFFFF;
    return h << 16 | h;
}
```

`range_test()`는 이 값을 전체에 쓰고 읽은 다음, 뒤집은 값으로 한 번 더 합니다. 비트마다 0과 1을 모두 저장해 보기 위해서입니다. x8 칩 네 개를 쓰는 보드라면 같은 방법으로 8비트씩 섞어야 합니다.

U-Boot의 `mtest`도 기본 방식은 1씩 커지는 값을 씁니다. 그래서 `mtest`를 통과한 뒤에도 `CONFIG_SYS_ALT_MEMTEST=y`의 대체 방식이나 `addr_lines()`를 따로 돌립니다. 대체 방식의 주소선 검사는 `0xAAAA…`와 `0x5555…`를 쓰므로 칩마다 값이 달라집니다.

## 고장을 넣은 결과

모델을 실행하면 고장마다 한 줄이 나옵니다. 앞의 네 열은 틀린 비트의 모음이고 0이면 통과입니다. `range_i`는 자기 번호를 쓰는 방식, `range_t`는 `range_test()`의 오류 수, `bits`는 `range_test()`에서 틀린 데이터 비트입니다.

```text
 #  fault                 data_q   data_l   addr_q   addr_l   range_i   range_t   bits
 0  none                  00000000 00000000 00000000 00000000         0         0 00000000
 1  DQ5 stuck at 0        00000020 00000020 00000020 07ffffff  67108864 134217728 00000020
 2  DQ5 open              00000000 00000020 00000020 07ffffdf  67108864 134217728 00000020
 3  A3 stuck at 0         00000000 00000000 00000008 00010008 100663296 201326592 00090009
 4  A13 stuck at 0        00000000 00000000 00000000 04000000  67108864 134217728 04000400
 5  A13 open at chip 0    00000000 00000000 00000000 04000000         0 134217728 00000400
 6  A11 shorted to A12    00000000 00000000 01000000 03000000  67108864 134217728 03000300
 7  A11 and A12 swapped   00000000 00000000 00000000 00000000         0         0 00000000
 8  ADDRMAP row 13 wrong  00000000 00000000 00000000 04000000  67108864 134217728 04000400
 9  configured as 1 GB    00000000 00000000 00000000 08000000 134217728 268435456 08000800
10  byte lane 2 weak      00000000 00000000 00000000 00000000         7        21 00ff0000
11  A13, 8-way cache      00000000 00000000 00000000 04000000  67108864 134217728 04000400
12  A13, 16-way cache     00000000 00000000 00000000 00000000  67108864 134217728 04000400
13  DQ5=0, 8-way cache    00000000 00000000 00000000 00000000  67108864 134217728 00000020
```

- **6행과 7행을 비교합니다.** 두 주소 핀이 붙으면 찾지만, 서로 **바뀌면** 어느 시험도 찾지 못합니다. 번호와 셀이 여전히 하나씩 짝을 이루기 때문입니다. 대신 모드 레지스터 설정값의 비트가 바뀌므로 초기화 쪽에서 문제가 됩니다. 회로도에서 확인할 일입니다.
- **1행에서는 주소 시험도 실패합니다.** 데이터선이 틀리면 뒤의 시험은 모두 실패하므로 첫 번째 결과만 씁니다. `memprobe_report()`는 그래서 실패한 단계에서 멈춥니다.
- **10행은 전체 시험만 찾습니다.** DQ16~DQ23에서 약 1,700만 번에 한 번꼴로 비트가 틀리게 만든 고장입니다. `bits`가 `00ff0000`이므로 byte lane 2, 곧 칩 1의 아래쪽 8비트를 봅니다.

10행의 고장은 한 번 통과했다고 없는 것이 아닙니다. `range_test()` 한 번은 워드를 2^28번 읽습니다. 오류가 서로 무관하게 생긴다고 보면, N번 읽어 하나도 틀리지 않았을 때 95% 확신으로 말할 수 있는 것은 오류율이 대략 3/N보다 작다는 것뿐입니다. 2^30번에 한 번 틀리는 보드는 한 바퀴를 78%의 확률로 통과합니다. 이 정도 오류를 95% 확률로 보려면 12바퀴를 돌려야 합니다(계산값).

### 캐시가 켜져 있으면

11~13행은 A13과 DQ5 고장을 그대로 두고 데이터 캐시만 켠 결과입니다. 캐시가 켜지면 방금 쓴 값은 DRAM이 아니라 캐시에 있습니다. DQ5가 0에 붙었는데도 데이터선 시험이 통과합니다. 512 MB를 모두 쓰면 캐시에서 밀려난 값이 DRAM을 거치므로 전체 시험은 찾습니다.

A13 고장은 캐시의 구조에 따라 결과가 갈렸습니다. 한 자리(set)에 8줄을 담는 256 KB 캐시에서는 찾았고, 16줄을 담는 512 KB 캐시에서는 놓쳤습니다. 시험이 쓰는 주소는 2의 거듭제곱이라 큰 주소들이 모두 같은 자리에 몰립니다. 8줄로는 모자라 일부가 DRAM으로 밀려났고, 16줄에는 모두 들어갔습니다. 고장을 찾은 것이 운이었던 셈입니다.

그래서 캐시를 끄고 시험합니다. TF-A는 이 시험들을 돌리기 전에 DDR을 캐시하지 않는 영역으로 매핑합니다(`stm32mp_map_ddr_non_cacheable()`). U-Boot 명령줄에서는 `dcache off`를 먼저 칩니다.

`volatile`은 캐시를 끄지 않습니다. 컴파일러가 읽기를 지우는 것만 막습니다. 그것도 필요합니다. `m[0]`에 쓰고 `m[1 << 26]`에 쓴 다음 `m[0]`이 그대로인지 비교하는 함수를 `arm-none-eabi-gcc -mcpu=cortex-a7 -O2`로 빌드하면, `volatile`이 없을 때는 다시 읽는 명령이 사라지고 항상 정상(`mov r0, #0`)을 돌려줍니다.

## 보드에서 돌리기

> ⚠️ `memprobe_report()`는 넘긴 크기 전체를 덮어씁니다. 초기화가 끝난 직후, 아직 아무것도 DRAM에 올리지 않은 때에만 부릅니다. 부르는 코드와 스택은 칩 안의 SRAM에 있어야 합니다. U-Boot 본체의 명령줄에서는 U-Boot 자신이 DRAM에 있으므로 이 함수를 쓰지 않습니다. 명령줄까지 오는 보드라면 [BSP 5장의 `mw.l`과 `md.l`](/blog/embedded/bsp/chapter05-ddr-params#겹침을-찾는-시험-놓치는-시험)로 두 주소가 겹치는지 봅니다.

부를 자리는 부트로더의 DDR 초기화 함수가 돌아온 바로 다음입니다. U-Boot STM32MP1 SPL이라면 `stm32mp1_ram.c`의 `stm32mp1_ddr_setup()`에서 `get_ram_size()`를 부르기 직전입니다. 이 SPL은 DDR의 캐시를 이 함수가 끝난 뒤에 켭니다(`stm32mp1/spl.c`의 `board_init_f()`). 다른 SoC에서는 `memprobe.h`의 `DRAM_BASE`를 바꾸고 그 시점에 캐시가 꺼져 있는지 확인합니다.

```c
if (memprobe_report(0x20000000 / 4))       /* 512 MB in 32-bit words */
    hang();
```

모델에 고장 번호를 주면 보드에서 나올 출력을 미리 볼 수 있습니다. 정상(0), DQ5 끊김(2), A13이 0에 붙음(4), 칩 0에서만 A13 끊김(5), 약한 byte lane(10)입니다.

```text
[none]
data lines: ok
address lines: ok
whole range: 0 errors, first index 00000000, data bits 00000000
[DQ5 open]
data lines: bad bits 00000020
[A13 stuck at 0]
data lines: ok
address lines: index bits 04000000, data bits aeaaaaaa
[A13 open at chip 0]
data lines: ok
address lines: index bits 04000000, data bits 0000aaaa
[byte lane 2 weak]
data lines: ok
address lines: ok
whole range: 16 errors, first index 004b1b21, data bits 00ff0000
```

처음의 보드로 돌아갑니다. 부트로더의 짧은 시험이 `data_quick()`과 `addr_quick()` 같은 방식이었다면 통과는 별로 말해 주는 것이 없습니다. 표의 4, 5, 8, 9, 10행이 모두 그 두 시험을 통과하기 때문입니다. `memprobe_report()`를 넣어 첫 실패 줄을 얻고, 다음과 같이 움직입니다.

| 첫 실패 | 의심할 곳 | 확인 |
|---|---|---|
| `data lines`에 비트 한두 개 | 그 데이터선의 납땜, 이웃 선과의 단락 | 회로도에서 DQ 번호를 찾아 저항 측정. 보드에 따라 DQ 순서를 바꿔 배선하므로 대응표를 봄 |
| `data lines`에 8개나 16개 | byte lane의 DQS, 칩 하나의 전원 | PHY training 결과와 그 칩의 전원 |
| `data lines`에 32개 모두 | 초기화 실패, 또는 두 칩이 함께 쓰는 클록과 명령선(CK, CS#, RAS#, CAS#, WE#) | 초기화가 끝났는지, DRAM 주소가 맞는지, 함께 쓰는 배선의 파형 |
| `address lines` | [주소 비트를 핀으로 옮기기](#address-test--0번-셀을-빼먹지-않기) | 다른 보드에서 같은 펌웨어 실행 |
| `whole range`에서 한 lane만 | 그 lane의 타이밍이나 전기적 여유 | 속도를 낮춰 다시. 사라지면 여유 부족 |
| 모두 통과 | 아래 절 | 바퀴 수를 늘리고 온도를 바꿈 |

`whole range`는 캐시를 끈 채 메모리에 약 5억 4천만 번(2^29) 접근하고, 끝날 때까지 아무것도 찍지 않습니다. 접근 한 번을 100 ns로 잡으면 한 바퀴에 약 54초입니다(계산한 값). 그동안 조용한 것은 멈춘 것이 아닙니다. watchdog이 켜져 있으면 끄거나 시험 도중에 갱신합니다.

고친 뒤에는 `memprobe_report()`를 다시 돌려 세 줄이 모두 통과하는지 봅니다. 고장이 둘이면 첫 번째를 고쳐야 두 번째가 보입니다. 확인이 끝나면 제품 빌드에서는 뺍니다.

## 시험이 모두 통과하는데 죽는다면

모델에 없는 것, 곧 시간과 온도를 볼 차례입니다. 먼저 refresh입니다. DRAM은 전하가 새므로 주기적으로 다시 채워야 하고, 그 평균 간격이 tREFI입니다. 2 Gb DDR3 부품의 데이터시트(IM2G16D3)는 칩 표면 온도로 85 °C까지 7.8 µs, 95 °C까지 3.9 µs를 요구합니다. 간격이 7.8 µs로 설정된 보드는 상온 시험을 모두 통과하고 뜨거울 때만 틀릴 수 있습니다.

설정값은 레지스터에서 확인합니다. 두 STM32MP15 보드의 `DDR_RFSHTMG`를 풀어 봤습니다. 비트 27:16이 32클록 단위의 간격이고, 533 MHz에서 한 클록은 1.875 ns입니다.

| 보드 설정 파일 | `DDR_RFSHTMG` | 계산한 간격 | 맞는 온도 |
|---|---|---|---|
| ST `2x4Gb` | `0x0081008B` | `0x81` × 32 × 1.875 ns = 7.74 µs | 85 °C까지 |
| DH electronics의 DHSOM 모듈 `2x2Gb` | `0x0040008B` | `0x40` × 32 × 1.875 ns = 3.84 µs | 95 °C까지 |

DHSOM 파일에는 `Tc > + 85C : J`라는 주석이 있습니다. ST 파일을 복사해 고온 제품을 만들면 이 차이를 놓칩니다. 같은 레지스터의 비트 9:0은 refresh 한 번에 걸리는 시간 tRFC이고, `0x8B`는 139클록입니다. 4 Gb 부품의 260 ns를 1.875로 나누면 138.7이므로 올린 값입니다. 2 Gb 부품은 160 ns면 되므로 DHSOM의 값은 느릴 뿐 틀리지 않습니다.

반올림의 방향은 값의 종류를 따릅니다. tRFC처럼 **적어도** 기다려야 하는 값은 올리고, tREFI처럼 **넘으면 안 되는** 값은 내립니다. 데이터시트의 모든 값을 레지스터와 비교하는 도구는 [BSP 5장](/blog/embedded/bsp/chapter05-ddr-params#evk-파일을-데이터시트와-비교하기)에 있습니다.

<details>
<summary>DDR3-1600K(11-11-11)의 기본 타이밍 값</summary>

레지스터 값이 터무니없는지 견줄 때 씁니다. JESD79-3F의 값이며, 실제 설정은 보드에 달린 부품의 데이터시트를 따릅니다. 11-11-11은 CL, tRCD, tRP를 클록 수로 적은 표기입니다.

| 파라미터 | 값 (ns) | 의미 |
|---|---|---|
| tCK | 1.25 | 클록 한 주기 |
| tRCD | 13.75 | 행을 연 뒤 열 명령까지 |
| tRP | 13.75 | precharge(행 닫기) 시간 |
| tRAS | 35 | 행을 연 뒤 닫을 수 있기까지의 최소 시간 |
| tRC | 48.75 | tRAS + tRP |
| tRFC | 260 | refresh 한 번에 걸리는 시간(4 Gb. 512 Mb 90, 1 Gb 110, 2 Gb 160, 8 Gb 350) |
| tREFI | 7800 | refresh 명령 사이 평균 간격(칩 표면 온도 0~85 °C) |
| CL | 11클록 | 읽기 명령 뒤 데이터가 나오기까지 |

레지스터에는 이 시간을 tCK로 나눈 클록 수를 넣습니다. tRCD와 tRP는 13.75 ÷ 1.25 = 11, tRAS는 28, tRC는 39클록입니다.

</details>

refresh가 맞다면 온도와 부하를 주며 오래 돌립니다. U-Boot와 Linux에서 쓸 도구는 [BSP 5장의 stress test](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test)에 있습니다. 그래도 오류가 0이면 DDR 말고 커널이나 드라이버의 메모리 침범을 의심할 차례입니다.

### 초기화 단계에서 확인할 부품과 값

DDR3의 초기화 순서는 표준으로 정해져 있고 컨트롤러와 PHY가 실행합니다. 펌웨어 개발자가 순서를 바꿀 일은 거의 없습니다. 대신 단계마다 기대는 부품과 설정이 있어서, 초기화가 실패할 때 확인할 목록이 됩니다. 값은 앞의 데이터시트 2.3.1절, 3.8절, 8장에서 가져왔습니다.

| 단계 | 하는 일 | 실패하면 볼 것 |
|---|---|---|
| 전원과 리셋 | 전원이 안정된 뒤 RESET#을 200 µs 이상 낮게 유지. 풀고 나서 500 µs 뒤 CKE를 올림 | 전원 순서, RESET#과 CKE 파형 |
| 모드 레지스터 설정 | MR2, MR3, MR1, MR0 순서로 지연 클록 수, 종단 저항 등을 주소 핀으로 전달 | A0~A12와 BA 핀, 속도에 맞는 CL(읽기 지연 클록 수) |
| ZQ calibration | 출력 세기와 종단 저항을 기준 저항에 맞춤 | ZQ 핀의 240 Ω ±1% 저항이 칩마다 있는지 |
| write leveling | 칩마다 클록과 DQS가 도착하는 시점의 차이를 맞춤 | 클록과 DQS의 배선 길이. 보정 범위를 넘으면 보드 수정 |
| gate training | 읽기에서 DQS가 도착하는 때를 찾음 | DQS 배선, 종단 저항, `PGSR` |

write leveling이 필요한 까닭은 클록과 주소 배선이 칩을 차례로 지나가기 때문입니다. 뒤쪽 칩일수록 클록이 늦게 도착합니다. STM32MP1의 두 드라이버는 이 단계를 요청하지 않습니다. `PIR` 레지스터에 쓰는 training 명령은 DDR3에서 `QSTRN`(gate training) 하나입니다. SoC마다 실행하는 training이 다르므로 자기 드라이버에서 확인합니다. i.MX 8M의 training은 [Bootloader 26장](/blog/embedded/bootloader/chapter26-ddr-training)에서 다룹니다.

## 전체 코드

세 파일을 한 폴더에 두고 빌드합니다. macOS(Apple clang)에서 실행했고 메모리 512 MB를 씁니다. 전체 표는 1~2분이 걸립니다.

```bash
cc -O2 -Wall -Wextra -DDRAM_MODEL -o ddr_model dram_model.c memprobe.c
./ddr_model          # every fault
./ddr_model 5        # one fault, printed as on the board
```

<details>
<summary><code>memprobe.h</code>와 <code>memprobe.c</code> — 보드에도 쓰는 시험</summary>

```c title="memprobe.h"
/* memprobe.h: DRAM wiring tests. "i" is a 32-bit word index, not a byte address. */
#ifndef MEMPROBE_H
#define MEMPROBE_H
#include <stddef.h>
#include <stdint.h>

#ifdef DRAM_MODEL
uint32_t rd(size_t i);
void wr(size_t i, uint32_t v);
#else
#define DRAM_BASE 0xC0000000u              /* STM32MP15 DDR; change it for your SoC */
static inline uint32_t rd(size_t i) { return ((volatile uint32_t *)DRAM_BASE)[i]; }
static inline void wr(size_t i, uint32_t v) { ((volatile uint32_t *)DRAM_BASE)[i] = v; }
#endif

struct result {
    uint32_t index_bits;                   /* word-index bits that select the wrong cell */
    uint32_t data_bits;                    /* data bits that read back wrong */
    size_t errors, first;                  /* range_test only */
};

uint32_t data_quick(void);                 /* mask of bad data bits */
uint32_t data_lines(void);                 /* mask of bad data bits */
struct result addr_quick(size_t words);
struct result addr_lines(size_t words);
struct result range_index(size_t words);
struct result range_test(size_t words);
int memprobe_report(size_t words);         /* 0 = nothing found; overwrites all "words" words */
#endif
```

```c title="memprobe.c"
#include "memprobe.h"

int printf(const char *fmt, ...);

/* Write and read back at once: a floating line can still hold what we just drove. */
uint32_t data_quick(void) {
    uint32_t bad = 0;
    for (int bit = 0; bit < 32; bit++) {
        wr(0, 1u << bit);
        bad |= rd(0) ^ (1u << bit);
    }
    return bad;
}

/* Drive the opposite value on every line before reading back. */
uint32_t data_lines(void) {
    uint32_t bad = 0;
    for (int bit = 0; bit < 32; bit++) {
        for (int inv = 0; inv < 2; inv++) {
            uint32_t v = inv ? ~(1u << bit) : 1u << bit;
            wr(0, v);
            wr(3, ~v);                     /* word 3: two index bits away from word 0 */
            bad |= rd(0) ^ v;
        }
    }
    return bad;
}

static void check(struct result *r, size_t i, uint32_t got, uint32_t want) {
    if (got == want) return;
    r->index_bits |= (uint32_t)i;
    r->data_bits |= got ^ want;
}

/* Common version: never touches word 0. */
struct result addr_quick(size_t words) {
    struct result r = { 0, 0, 0, 0 };
    for (size_t i = 1; i < words; i <<= 1) wr(i, (uint32_t)i);
    for (size_t i = 1; i < words; i <<= 1) check(&r, i, rd(i), (uint32_t)i);
    return r;
}

/* Word 0 is the reference: writing any other word must not change it. */
struct result addr_lines(size_t words) {
    const uint32_t ref = 0xAAAAAAAAu;
    struct result r = { 0, 0, 0, 0 };
    wr(0, ref);
    for (size_t i = 1; i < words; i <<= 1) {
        wr(i, (uint32_t)i);
        check(&r, i, rd(0), ref);
        wr(0, ref);
    }
    for (size_t i = 1; i < words; i <<= 1) check(&r, i, rd(i), (uint32_t)i);
    return r;
}

static void count(struct result *r, size_t i, uint32_t diff) {
    if (!diff) return;
    if (r->errors++ == 0) r->first = i;
    r->data_bits |= diff;
}

/* Common version: every word holds its own index. */
struct result range_index(size_t words) {
    struct result r = { 0, 0, 0, 0 };
    for (size_t i = 0; i < words; i++) wr(i, (uint32_t)i);
    for (size_t i = 0; i < words; i++) count(&r, i, rd(i) ^ (uint32_t)i);
    return r;
}

/* Both 16-bit halves depend on every index bit, so each x16 chip is checked alone. */
static uint32_t mix(size_t i) {
    uint32_t h = ((uint32_t)i ^ (uint32_t)i >> 16) & 0xFFFF;
    return h << 16 | h;
}

struct result range_test(size_t words) {
    struct result r = { 0, 0, 0, 0 };
    for (int pass = 0; pass < 2; pass++) {
        uint32_t inv = pass ? 0xFFFFFFFFu : 0;
        for (size_t i = 0; i < words; i++) wr(i, mix(i) ^ inv);
        for (size_t i = 0; i < words; i++) count(&r, i, rd(i) ^ mix(i) ^ inv);
    }
    return r;
}

/* Data first: a bad data line also makes every address test fail. */
int memprobe_report(size_t words) {
    uint32_t bad = data_lines();
    if (bad) { printf("data lines: bad bits %08x\n", (unsigned)bad); return 1; }
    printf("data lines: ok\n");
    struct result r = addr_lines(words);
    if (r.index_bits) {
        printf("address lines: index bits %08x, data bits %08x\n",
               (unsigned)r.index_bits, (unsigned)r.data_bits);
        return 1;
    }
    printf("address lines: ok\n");
    r = range_test(words);
    printf("whole range: %u errors, first index %08x, data bits %08x\n",
           (unsigned)r.errors, (unsigned)r.first, (unsigned)r.data_bits);
    return r.errors != 0;
}
```

</details>

<details>
<summary><code>dram_model.c</code> — 고장을 넣는 모델</summary>

```c title="dram_model.c"
/* dram_model.c: controller, wiring and two 2 Gb x16 DDR3 parts (512 MB), with faults.
   Models addresses and data only: no timing, no bursts, no voltage. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "memprobe.h"

enum { COL = 10, BANK = 3, ROW = 14 };                 /* A0-A9, BA0-BA2, A0-A13 */
static uint16_t *cell[2];

static struct fault {
    const char *name;
    uint32_t dq_open, dq_low;                          /* data line masks */
    uint32_t a_low;                                    /* address pin mask: stuck at 0 */
    int only_chip0;                                    /* a_low is open at chip 0 only */
    int short_a, short_b;                              /* two address pins shorted, 0 wins */
    int swap_a, swap_b;                                /* two address pins swapped */
    int row13_from;                                    /* index bit for row bit 13; 0 = 26, correct */
    uint32_t weak;                                     /* data bits that sometimes flip */
    int ways;                                          /* data cache: 0 = off */
    int gb;                                            /* software is configured for 1 GB */
} f;

static uint32_t bus;                                   /* last value driven on the data lines */
static uint64_t rng = 1;
static uint32_t next_random(void) {                    /* fixed seed: every run is the same */
    rng = rng * 6364136223846793005u + 1442695040888963407u;
    return (uint32_t)(rng >> 33);
}

/* The same pins carry the row first and the column later. */
static uint32_t pins(uint32_t a, int chip) {
    if (!(f.only_chip0 && chip == 1)) a &= ~f.a_low;
    if ((a >> f.short_a ^ a >> f.short_b) & 1) a &= ~(1u << f.short_a | 1u << f.short_b);
    if ((a >> f.swap_a ^ a >> f.swap_b) & 1) a ^= 1u << f.swap_a | 1u << f.swap_b;
    return a;
}

static size_t locate(size_t i, int chip) {
    uint32_t col = i & 0x3FF, bank = i >> COL & 7, row = i >> (COL + BANK) & 0x1FFF;
    row |= (uint32_t)(i >> (f.row13_from ? f.row13_from : 26) & 1) << 13;
    return (size_t)(pins(row, chip) & 0x3FFF) << (COL + BANK) | (size_t)bank << COL
         | (pins(col, chip) & 0x3FF);
}

/* Chip 0 holds DQ0-DQ15, chip 1 holds DQ16-DQ31. */
static void dram_wr(size_t i, uint32_t v) {
    uint16_t *c0 = &cell[0][locate(i, 0)], *c1 = &cell[1][locate(i, 1)];
    uint32_t old = (uint32_t)*c1 << 16 | *c0;
    bus = v;
    v = (v & ~(f.dq_open | f.dq_low)) | (old & f.dq_open);
    *c0 = (uint16_t)v;
    *c1 = (uint16_t)(v >> 16);
}

static uint32_t dram_rd(size_t i) {
    uint32_t v = (uint32_t)cell[1][locate(i, 1)] << 16 | cell[0][locate(i, 0)];
    v &= ~f.dq_low;
    v = (v & ~f.dq_open) | (bus & f.dq_open);          /* an open line keeps its charge */
    if (f.weak && (next_random() & 0xFFFFFF) == 0) v ^= f.weak & next_random();
    return bus = v;
}

/* f.ways x 32 KB, 64-byte lines, write-back, evicts the least recently used line. */
enum { SETS = 512, MAX_WAYS = 16, LW = 16 };
static struct { size_t tag; int valid, dirty; uint64_t used; uint32_t w[LW]; } cache[SETS][MAX_WAYS];
static uint64_t now;
static uint32_t *cached(size_t i, int write) {
    size_t tag = i / LW, set = tag % SETS;
    int way = 0;
    for (int k = 0; k < f.ways; k++) {
        if (cache[set][k].valid && cache[set][k].tag == tag) { way = k; goto hit; }
        if (cache[set][k].used < cache[set][way].used) way = k;
    }
    if (cache[set][way].valid && cache[set][way].dirty)
        for (int k = 0; k < LW; k++) dram_wr(cache[set][way].tag * LW + k, cache[set][way].w[k]);
    for (int k = 0; k < LW; k++) cache[set][way].w[k] = dram_rd(tag * LW + k);
    cache[set][way].tag = tag; cache[set][way].valid = 1; cache[set][way].dirty = 0;
hit:
    cache[set][way].used = ++now;
    cache[set][way].dirty |= write;
    return &cache[set][way].w[i % LW];
}

uint32_t rd(size_t i) { return f.ways ? *cached(i, 0) : dram_rd(i); }
void wr(size_t i, uint32_t v) { if (f.ways) *cached(i, 1) = v; else dram_wr(i, v); }

static const struct fault faults[] = {
    { .name = "none" },
    { .name = "DQ5 stuck at 0",       .dq_low = 1u << 5 },
    { .name = "DQ5 open",             .dq_open = 1u << 5 },
    { .name = "A3 stuck at 0",        .a_low = 1u << 3 },
    { .name = "A13 stuck at 0",       .a_low = 1u << 13 },
    { .name = "A13 open at chip 0",   .a_low = 1u << 13, .only_chip0 = 1 },
    { .name = "A11 shorted to A12",   .short_a = 11, .short_b = 12 },
    { .name = "A11 and A12 swapped",  .swap_a = 11, .swap_b = 12 },
    { .name = "ADDRMAP row 13 wrong", .row13_from = 25 },
    { .name = "configured as 1 GB",   .gb = 1 },
    { .name = "byte lane 2 weak",     .weak = 0x00FF0000 },
    { .name = "A13, 8-way cache",     .a_low = 1u << 13, .ways = 8 },
    { .name = "A13, 16-way cache",    .a_low = 1u << 13, .ways = 16 },
    { .name = "DQ5=0, 8-way cache",   .dq_low = 1u << 5, .ways = 8 },
};

int main(int argc, char **argv) {
    const size_t mb512 = (size_t)1 << (COL + BANK + ROW), n = sizeof faults / sizeof faults[0];
    cell[0] = calloc(mb512, 2);
    cell[1] = calloc(mb512, 2);
    if (!cell[0] || !cell[1]) { perror("calloc"); return 1; }
    if (argc > 1 && (size_t)atoi(argv[1]) < n) {       /* one fault: what the board would print */
        f = faults[atoi(argv[1])];
        printf("[%s]\n", f.name);
        return memprobe_report(f.gb ? 2 * mb512 : mb512);
    }
    puts(" #  fault                 data_q   data_l   addr_q   addr_l   range_i   range_t   bits");
    for (size_t k = 0; k < n; k++) {
        f = faults[k];
        memset(cache, 0, sizeof cache);
        size_t words = f.gb ? 2 * mb512 : mb512;
        unsigned dq = data_quick(), dl = data_lines();
        struct result aq = addr_quick(words), al = addr_lines(words);
        struct result ri = range_index(words), rt = range_test(words);
        printf("%2zu  %-20s  %08x %08x %08x %08x %9zu %9zu %08x\n", k, f.name, dq, dl,
               (unsigned)aq.index_bits, (unsigned)al.index_bits, ri.errors, rt.errors,
               (unsigned)rt.data_bits);
        fflush(stdout);
    }
    return 0;
}
```

</details>

## 정리

- UART의 마지막 줄로 "멈춤", "스스로 멈춤", "값이 틀림"을 나누고 그에 맞는 곳부터 봅니다.
- STM32MP1의 U-Boot SPL은 training 오류를 버리고, TF-A는 이유 없이 `PANIC`만 찍습니다. `PGSR`을 직접 읽습니다.
- 데이터선은 읽기 전에 반대 값을 쓰고, 주소선은 0번 셀을 기준으로 봅니다. 전체 시험은 칩마다 값이 달라야 합니다.
- 주소 비트가 하나만 틀리면 핀, ADDRMAP, 용량을 시험만으로 나눌 수 없습니다. 다른 보드에서 같은 펌웨어를 돌려 나눕니다.
- 캐시를 끄지 않은 짧은 시험의 통과는 근거가 되지 않습니다. 온도와 시간에 따른 오류는 배선 시험이 모두 통과한 뒤에 봅니다.

다음 편 [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)부터는 Part 5로 넘어가, 다시 STM32F407에서 타이머로 LED 밝기와 모터 속도를 조절합니다.

## 관련 항목

- [4-13: Flash 프로그래밍](/blog/embedded/modern-recipes/part4-13-flash-programming) — 칩 안 Flash를 지우고 쓰는 앞 편
- [Bootloader Internals: DDR Controller 프로그래밍과 PHY Training](/blog/embedded/bootloader/chapter09-dram-init) — SPL이 멈춘 단계를 PC 값으로 찾기
- [BSP Development: DDR 매개변수 결정](/blog/embedded/bsp/chapter05-ddr-params) — 레지스터 값을 데이터시트에서 계산하고 비교하기
- [TF-A v2.15.0 `stm32mp_ddr_test.c`](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/drivers/st/ddr/stm32mp_ddr_test.c), [U-Boot v2024.04 `cmd/mem.c`](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/mem.c) — 본문에서 비교한 시험 코드
- [IM2G16D3 데이터시트 5.0](https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/7283/IM2G16D3FDBG-125.pdf) — 2 Gb x16 DDR3의 주소 핀, 초기화 순서, refresh 간격
