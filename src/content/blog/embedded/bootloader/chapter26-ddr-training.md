---
title: "DDR training 깊이 — PHY·컨트롤러·보드 파라미터 검증"
slug: "embedded/bootloader/chapter26-ddr-training"
date: 2026-05-19T09:26:00
description: "DDR 레지스터가 설정 표와 다르게 읽힐 때 고장인지 training 결과인지 구분합니다. i.MX8MM에서 training의 입력과 결과가 지나는 길을 따라가고, DRAMTMG2 값에서 보드의 지연 차이를 거꾸로 읽어 두 보드를 비교합니다."
series: "Bootloader Internals"
seriesOrder: 26
tags: [embedded, bootloader, ddr, training, phy, lpddr4]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **training이 끝나면 컨트롤러 레지스터 일부가 설정 표와 달라지는 것이 정상입니다.** i.MX8M Mini의 `DRAMTMG2`는 training이 잰 지연 차이만큼 커집니다. 그 차이를 거꾸로 계산하면 JTAG 없이도 보드마다 training 결과가 어떻게 달랐는지 비교할 수 있습니다.

## 어떤 문제를 푸는가

같은 설계로 만든 i.MX 8M Mini(이하 i.MX8MM) 보드 두 장이 있습니다. A는 멀쩡하고 B는 가끔 메모리 오류가 납니다. 두 장 모두 U-Boot까지는 부팅됩니다. DDR 컨트롤러의 레지스터 하나를 읽어 설정 파일과 비교했습니다.

```text
lpddr4_timing.c : { 0x3d400108, 0x70e1617 }
보드 A          : 3d400108: 070e191b
보드 B          : 3d400108: 070e1d21
```

둘 다 표와 다릅니다. **레지스터가 잘못 써진 것일까요? A와 B의 차이는 B의 고장과 관계가 있을까요?**

답은 DDR training에 있습니다. training은 부팅할 때마다 신호를 읽고 쓸 시점을 보드에 맞추는 보정입니다. SPL이 어느 단계에서 멈췄는지는 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init)에서, 설정 표를 만드는 방법은 [BSP Ch 5](/blog/embedded/bsp/chapter05-ddr-params)에서 다룹니다. 이 글은 training에 **무엇이 들어가고 무엇이 나와서 어디에 쓰이는지**를 봅니다.

코드는 U-Boot v2024.04와 TF-A v2.15.0입니다. A와 B의 값은 보드에서 읽은 것이 아닙니다. U-Boot의 계산 함수를 PC에서 컴파일하고 가정한 training 결과를 넣어 얻었습니다.

![training의 입력과 결과의 흐름. SPL이 firmware와 message block을 PHY의 PMU에 넣고, PMU가 신호를 재서 PHY 보정값과 지연 차이 CDD를 남긴다. CDD는 컨트롤러의 DRAMTMG2와 RANKCTL에 더해지고, PHY 보정값은 OCRAM_S에 저장돼 TF-A가 쓴다](/images/blog/bootloader/diagrams/ch26-training-flow.svg)

## training에 넣는 것

training은 SPL이 하지 않습니다. DDR PHY(신호를 내보내고 받는 회로) 안에 PMU라는 작은 프로세서가 있고, SPL은 여기에 두 가지를 넣은 다음 결과를 기다립니다. 하나는 프로그램인 firmware이고, 다른 하나는 그 프로그램에 줄 입력인 message block입니다.

### SPL은 firmware 위치를 어떻게 아나

NXP가 배포하는 firmware 파일은 SPL을 링크한 **다음에** 이미지 도구인 binman이 뒤에 붙입니다. SPL의 코드는 컴파일할 때 그 위치를 알 수 없습니다. 그래서 SPL은 위치와 크기를 적을 빈칸을 미리 만들어 둡니다.

```c title="drivers/ddr/imx/phy/helper.c"
binman_sym_declare(ulong, ddr_1d_imem_fw, image_pos);
binman_sym_declare(ulong, ddr_1d_imem_fw, size);
```

binman이 이미지를 조립한 뒤 이 빈칸을 채웁니다. firmware 없이 `BINMAN_ALLOW_MISSING=1`로 빌드한 이미지에서 앞뒤를 읽어 보면 이렇습니다.

| 빈칸 | 채우기 전 | 채운 뒤 |
|---|---|---|
| 1D firmware의 위치 | `0x0` | `0x806418` |
| 1D firmware의 크기 | `0x0` | `0x0` |
| 채웠다는 표시 | `0x0` | `0x4d595342` |

위치 `0x806418`은 SPL의 시작 `0x7E1000`에 SPL과 디바이스 트리의 크기 `0x25418`을 더한 값입니다. 파일이 없으니 크기는 0입니다. **SPL은 이 0을 그대로 믿습니다.** 복사할 것이 없으므로 복사도, 복사한 뒤의 비교도 건너뛰고 PMU를 실행합니다. 이 실수는 실행 중에 오류로 드러나지 않습니다. 빌드 로그의 `missing external blobs`에서 잡습니다.

firmware는 두 종류입니다. 1D는 신호를 읽고 쓰는 시점을, 2D는 기준 전압까지 함께 맞춥니다. EVK는 3000, 400, 100 MT/s에서 1D를 한 번씩, 3000 MT/s에서 2D를 한 번 실행합니다. 같은 종류를 이어서 쓸 때는 다시 올리지 않으므로 복사는 두 번입니다.

### message block — 속도마다 바뀌는 입력

message block은 PMU의 데이터 메모리 앞부분에 놓이는 구조체입니다. `lpddr4_timing.c`의 `ddr_fsp0_cfg` 같은 표가 여기에 값을 씁니다.

```c title="board/freescale/imx8mm_evk/lpddr4_timing.c"
struct dram_cfg_param ddr_fsp0_cfg[] = {
	{ 0xd0000, 0x0 },
	{ 0x54003, 0xbb8 },
	{ 0x54004, 0x2 },
	{ 0x54005, 0x2228 },
	{ 0x54006, 0x11 },
	{ 0x54008, 0x131f },
```

U-Boot의 표에는 숫자만 있습니다. 각 칸의 이름은 같은 회사(Synopsys)의 PHY를 쓰는 STM32MP2 코드가 TF-A에 공개한 [구조체](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/drivers/st/ddr/phy/firmware/include/mnpmusrammsgblock_lpddr4.h)에서 찾을 수 있습니다. EVK의 값을 이 이름으로 읽으면 앞뒤가 맞습니다.

| 주소 | 이름 | 3000 MT/s 1D의 값 | 뜻 |
|---|---|---|---|
| `0x54003` | `dramfreq` | `0xbb8` | 3000 MT/s |
| `0x54006` | `phyvref` | `0x11` | 읽을 때의 기준 전압. VDDQ의 17/128 |
| `0x54008` | `sequencectrl` | `0x131f` | 실행할 단계를 비트로 고름 |
| `0x54009` | `hdtctrl` | `0xc8` | 단계가 끝날 때만 메시지를 보냄 |
| `0x54012` | `cspresentcha` 등 | `0x110` | 채널 A에 CS0 하나, 데이터 16비트 |

400과 100 MT/s의 `sequencectrl`은 `0x121f`입니다. 비트 8, 즉 읽기 데이터 선 사이의 차이를 줄이는 단계(read deskew)를 하지 않습니다.

이 이름은 값을 **읽을 때** 씁니다. STM32MP2와 i.MX8MM의 firmware 판이 같다는 보장이 없으므로, 이름만 보고 값을 고쳐 쓰지 않습니다. 고칠 때는 NXP의 DDR 도구로 표를 다시 만듭니다. 도구와 만드는 순서는 [BSP Ch 5](/blog/embedded/bsp/chapter05-ddr-params#계산으로-정할-수-없는-값)에 있습니다.

## 기다리는 동안 오가는 것

SPL은 PMU를 깨운 다음 메시지를 하나씩 받습니다. [`wait_ddrphy_training_complete()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/ddrphy_utils.c#L88)가 아는 값은 셋입니다.

| 메시지 | 뜻 | 기본 빌드의 UART |
|---|---|---|
| `0x07` | 성공 | 출력 없음 |
| `0xff` | 실패 | `Training FAILED` |
| `0x08` | 진행 상황. 문장 번호와 인자가 이어짐 | 출력 없음 |

어느 것도 오지 않으면 SPL은 시간 제한 없이 기다립니다. 진행 상황까지 보려면 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init#pc를-볼-수-없으면-debug를-켭니다)의 방법으로 세 파일만 `DEBUG`로 빌드합니다. `0x08`의 문장 번호는 `PMU String index = ...`처럼 숫자로만 나옵니다. 번호를 문장으로 바꾸는 표는 U-Boot에 없고 firmware와 함께 배포됩니다.

U-Boot 프롬프트까지 왔고 UART에 `Training FAILED`가 없다면 네 번의 training은 모두 `성공`을 보낸 것입니다. 다만 성공은 신호를 읽고 쓸 시점을 **찾았다**는 뜻이지, 여유가 충분하다는 뜻은 아닙니다. B 보드도 여기까지는 A와 같습니다.

## training 결과가 컨트롤러로 돌아간다

결과는 두 곳에 남습니다. 신호마다 맞춘 시점은 PHY의 레지스터에 있습니다. 그리고 message block의 뒤쪽에 **CDD**(Critical Delay Difference, 명령 사이의 지연 차이)가 있습니다. 읽기 다음에 쓰기, 쓰기 다음에 읽기처럼 방향이 바뀔 때 데이터 선에서 신호가 겹치지 않게 얼마나 더 떨어져야 하는지를 나타냅니다.

컨트롤러는 명령의 간격을 정하지만 이 보드의 배선이 얼마나 긴지는 모릅니다. 그래서 1D training이 끝날 때마다 SPL이 [CDD를 읽어 두었다가](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx8m/ddr_init.c#L162-L219) 컨트롤러의 간격에 더합니다.

| 레지스터 | 자리 | 더하는 CDD | 한도 |
|---|---|---|---|
| `DRAMTMG2` | 비트 5:0 | 쓰기 → 읽기 | 63 |
| `DRAMTMG2` | 비트 13:8 | 읽기 → 쓰기 | 63 |
| `RANKCTL` | 비트 11:8 | 쓰기 → 쓰기(rank가 바뀔 때) | 15 |
| `RANKCTL` | 비트 7:4 | 읽기 → 읽기(rank가 바뀔 때) | 15 |

rank는 함께 선택되는 DRAM 묶음입니다. 이 EVK에는 하나뿐이라 처음에는 `DRAMTMG2`만 보면 됩니다.

더하는 식은 [`update_umctl2_rank_space_setting()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx8m/ddr_init.c#L221-L307)에 있습니다.

```text
새 값 = 표의 값 + (가장 큰 CDD ÷ 2, 나머지는 버림) + 1      한도를 넘으면 한도
```

A 보드의 쓰기 → 읽기를 따라가 봅시다. 표의 `0x70e1617`에서 비트 5:0은 `0x17`, 즉 23입니다. CDD의 최댓값이 6이면 23 + 3 + 1 = 27, 곧 `0x1b`입니다. A의 레지스터 끝자리가 바로 `1b`입니다.

이 식에서 세 가지를 알 수 있습니다.

- **i.MX8MM에서는 표와 같은 값이 나올 수 없습니다.** CDD가 0이어도 1을 더합니다. 표와 똑같다면 이 단계가 실행되지 않은 것입니다. i.MX8MP의 코드에는 `+ 1`이 없어서 같을 수도 있습니다.
- **음수는 쓰지 않습니다.** CDD는 부호가 있는 값이고, 음수면 더 떨어질 필요가 없다는 뜻이라 0으로 봅니다.
- **2D training의 CDD는 읽지 않습니다.** 1D가 끝난 뒤의 값만 씁니다.

이 계산은 LPDDR4일 때입니다. DDR4 보드는 쓰기 → 읽기 간격을 `DRAMTMG9`에 더하므로 아래 스크립트로 읽지 않습니다.

### 레지스터에서 CDD를 거꾸로 읽기

식을 뒤집으면 U-Boot에서 레지스터만 읽어 CDD를 알 수 있습니다. 컨트롤러는 속도마다 다른 주소를 쓰므로 세 번 읽습니다.

```text
md.l 3d400108 1
md.l 3d402108 1
md.l 3d403108 1
```

⚠️ `md`는 읽기만 합니다. `mw`로 이 주소에 쓰면 사용 중인 DRAM의 간격이 바뀝니다. 터미널에 나온 결과를 파일로 저장하고 다음 스크립트로 읽습니다.

```python title="cddread.py"
#!/usr/bin/env python3
"""What did DDR training add to DRAMTMG2? For LPDDR4 on i.MX 8M.
usage: python3 cddread.py lpddr4_timing.c CONSOLE_LOG [mp]
CONSOLE_LOG: output of  md.l 3d400108 1 ; md.l 3d402108 1 ; md.l 3d403108 1
mp: i.MX8MP, whose code does not add the extra 1"""
import re
import sys

if len(sys.argv) not in (3, 4):
    sys.exit(__doc__)
extra = 0 if sys.argv[3:] == ["mp"] else 1
source = open(sys.argv[1]).read()
table = {int(a, 16): int(v, 16) for a, v in
         re.findall(r"\{\s*(0x3d4\w+)\s*,\s*(0x\w+)\s*\}", source)}
log = {int(a, 16): int(v, 16) for a, v in
       re.findall(r"^\s*([0-9a-f]{8}): ([0-9a-f]{8})\b", open(sys.argv[2]).read(), re.M)}
status = 0
for speed, addr in enumerate((0x3d400108, 0x3d402108, 0x3d403108)):
    if addr not in table or addr not in log:
        print(f"speed {speed}: {addr:#x} missing in the table or the log")
        status = 1
        continue
    old, new = table[addr], log[addr]
    print(f"speed {speed}: table {old:08x}  now {new:08x}")
    if (old ^ new) & ~0x3f3f:
        print("  other bits differ: not the same table as this build")
        status = 1
        continue
    for name, shift in (("write->read", 0), ("read->write", 8)):
        a, b = old >> shift & 0x3f, new >> shift & 0x3f
        half = b - a - extra
        if b == 0x3f:
            text, status = "at the limit 63, real value unknown", 1
        elif half < 0:
            text, status = "training result was not added", 1
        elif half == 0:
            text = "largest CDD 0 or 1, or all negative"
        else:
            text = f"largest CDD {2 * half} or {2 * half + 1}"
        print(f"  {name}: {a} -> {b}, {text}")
sys.exit(status)
```

```bash
python3 cddread.py board/freescale/imx8mm_evk/lpddr4_timing.c B.log
```

두 보드의 결과에서 3000 MT/s 부분입니다.

```text
A  speed 0: table 070e1617  now 070e191b
     write->read: 23 -> 27, largest CDD 6 or 7
     read->write: 22 -> 25, largest CDD 4 or 5
B  speed 0: table 070e1617  now 070e1d21
     write->read: 23 -> 33, largest CDD 18 or 19
     read->write: 22 -> 29, largest CDD 12 or 13
```

나머지를 버리는 나눗셈이라 값은 두 개 중 하나로만 좁혀집니다. 스크립트는 U-Boot의 계산 함수를 PC에서 컴파일한 것과 맞춰 봤습니다. -4부터 127 사이에서 고른 CDD를 i.MX8MM과 i.MX8MP의 식에 넣어 비교했고, 모두 원래 CDD를 포함하는 답이 나왔습니다.

### 처음 질문에 답하기

레지스터는 잘못 써지지 않았습니다. 두 보드 모두 표의 값에 training 결과가 더해졌습니다. 그러면 B의 큰 CDD가 고장의 원인일까요? **이 값만으로는 말할 수 없습니다.** B의 컨트롤러는 큰 CDD에 맞춰 이미 간격을 더 벌렸습니다. 공개된 자료에는 "몇 이상이면 불량"이라는 기준도 없습니다.

이 값은 어디를 더 볼지 정하는 데 씁니다.

| 비교한 결과 | 뜻 | 다음에 할 일 |
|---|---|---|
| 같은 보드가 부팅할 때마다 크게 달라짐 | training이 매번 다른 답을 찾음 | 전원과 온도를 바꿔 가며 반복. DRAM 전압을 잼 |
| 한 보드만 계속 다름 | 그 보드의 부품이나 납땜이 다를 수 있음 | DRAM 부품 번호를 대조하고 [stress test](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test) |
| 모든 보드가 한도 63에 닿음 | 필요한 간격을 다 주지 못했을 수 있음 | 표와 firmware가 이 배선과 맞는지, DDR 도구로 다시 확인 |
| 모든 보드가 비슷한데 한 장만 오류 | CDD로는 구분되지 않음 | 특정 주소나 비트에 몰리는지 [Recipe 4-14](/blog/embedded/modern-recipes/part4-14-ddr-init-failure#증상으로-원인-좁히기)로 확인 |

쓸모 있는 비교가 되려면 기준이 있어야 합니다. 멀쩡한 보드 여러 장에서 같은 빌드로 여러 번 부팅해 값의 범위를 먼저 적어 둡니다. 두 장을 한 번씩 읽은 차이로는 B가 이상하다고 할 수 없습니다.

### rank가 둘인 보드에서는 RANKCTL을 믿기 전에

`RANKCTL`은 rank가 바뀔 때의 간격이라, rank가 하나인 EVK에서는 문제가 되지 않습니다. rank가 둘인 보드라면 U-Boot의 코드에서 걸리는 곳이 있습니다.

```c title="drivers/ddr/imx/imx8m/ddr_init.c"
			tmp = reg32_read(IP2APB_DDRPHY_IPS_BASE_ADDR(0) + (0x5402c + i) * 4);
			if (i == 0) {
				cdd_cha[0] = (tmp >> 8) & 0xff;
			} else if (i == 6) {
				cdd_cha[11] = tmp & 0xff;
			} else {
```

이 반복문은 채널 B를 읽습니다. 앞의 공개 구조체를 보면 `0x5402c`의 위쪽 바이트는 `cdd_chb_rr_1_0`, 즉 채널 **B**의 값입니다. 그런데 채널 A의 배열 `cdd_cha`에 넣습니다. 그 결과 A의 값 두 개는 덮여 사라지고, `cdd_chb[0]`과 `cdd_chb[11]`은 초기화되지 않은 채 최댓값을 구할 때 쓰입니다. 의도한 코드는 아닙니다. 같은 U-Boot의 [i.MX9용 함수](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx9/ddr_init.c#L125-L127)는 같은 자리에서 `cdd_chb`에 넣습니다. i.MX8M의 코드는 v2026.10에도 그대로입니다.

그래서 rank가 둘인 보드의 `RANKCTL`은 training 결과가 아닌 값의 영향을 받을 수 있습니다. 덮여 사라진 A의 값이 가장 컸다면, 부팅마다 똑같이 필요한 것보다 좁게 정해질 수도 있습니다. 값이 부팅마다 흔들린다면 하드웨어를 의심하기 전에 두 줄을 `cdd_chb`로 바꾼 SPL로 비교해 봅니다. `DRAMTMG2`가 쓰는 칸은 이 문제와 관계없습니다.

## 저장해서 TF-A에 넘긴다

DRAM은 부팅 뒤에도 다시 설정됩니다. Linux가 절전에서 깨어날 때와 DRAM 속도를 바꿀 때이고, 이 일은 EL3에 남아 있는 TF-A의 BL31이 합니다. 그때마다 training을 다시 할 수는 없으므로 SPL이 결과를 넘깁니다.

[`dram_config_save()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/helper.c#L177-L228)는 칩 안의 작은 메모리 OCRAM_S의 `0x180000`에 설정 표와 PHY 레지스터 719개의 값을 저장합니다. TF-A도 [같은 주소](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mm/include/platform_def.h#L170-L173)를 읽습니다. 두 저장소에 따로 적힌 값이므로 한쪽만 바꾸면 안 됩니다.

여기서 저장되는 컨트롤러 설정은 **표의 원래 값**입니다. CDD를 더한 값이 아닙니다. 대신 BL31이 시작할 때 [`DRAMTMG2`와 `RANKCTL`을 레지스터에서 직접 읽어](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/ddr/dram.c#L118-L139) 따로 갖고 있다가, 절전에서 돌아오면 표를 쓴 다음 [그 값을 다시 씁니다](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/ddr/dram_retention.c#L26-L49).

이 순서에서 확인할 것이 하나 나옵니다. 부팅 직후에는 멀쩡하고 **절전에서 돌아온 뒤에만** 메모리 오류가 난다면, 깨어난 뒤의 `DRAMTMG2`를 부팅 직후의 값과 비교합니다. 표의 값으로 돌아가 있다면 CDD가 빠진 것이므로, 이 복원 코드가 없는 TF-A를 쓰고 있는지 봅니다.

## 증상별로 볼 곳

지금까지의 내용을 증상에서 거꾸로 찾도록 모았습니다.

| 증상 | 먼저 볼 곳 |
|---|---|
| SPL 배너 뒤에 조용히 멈춤 | 빌드 로그의 `missing external blobs`, [Ch 9의 멈춘 PC](/blog/embedded/bootloader/chapter09-dram-init#멈춘-pc로-단계-찾기) |
| `Training FAILED` | 그 속도의 표와 DRAM 부품, 전압 |
| `check ddr_pmu_train_imem code fail=` | firmware를 PHY에 올리는 단계 |
| `DRAMTMG2`가 표와 똑같음(i.MX8MM) | training 결과를 더하는 단계가 빠졌는지, 읽은 주소가 맞는지 |
| 부팅은 되는데 가끔 오류 | 보드끼리 CDD를 비교한 다음 stress test |
| 절전에서 돌아온 뒤에만 오류 | 앞뒤의 `DRAMTMG2`, TF-A의 버전 |

## 정리

- training에는 firmware와 message block이 들어가고, PHY의 보정값과 CDD가 나옵니다.
- CDD는 컨트롤러의 명령 간격에 더해집니다. i.MX8MM의 `DRAMTMG2`가 표보다 1 이상 큰 것은 정상입니다.
- 레지스터와 표의 차이에서 CDD를 거꾸로 읽어 보드를 비교할 수 있습니다. 불량 기준은 아니므로 멀쩡한 보드의 범위와 견줍니다.
- `성공`은 시점을 찾았다는 뜻입니다. 여유는 stress test로 따로 확인합니다.
- 저장된 표에는 CDD가 들어 있지 않습니다. 절전 뒤의 문제는 TF-A가 이 값을 되돌려 쓰는지부터 봅니다.

## 다음 장 예고

[Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust)에서는 [Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)의 HAB부터 TF-A와 U-Boot의 서명 검사까지가 끊기지 않고 이어지는 조건을 봅니다.

## 근거 자료

- U-Boot v2024.04: [`drivers/ddr/imx/imx8m/ddr_init.c`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx8m/ddr_init.c), [`drivers/ddr/imx/phy/`](https://github.com/u-boot/u-boot/tree/v2024.04/drivers/ddr/imx/phy), [EVK의 `lpddr4_timing.c`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mm_evk/lpddr4_timing.c)
- TF-A v2.15.0: [`plat/imx/imx8m/ddr/`](https://github.com/TrustedFirmware-A/trusted-firmware-a/tree/v2.15.0/plat/imx/imx8m/ddr), STM32MP2용 [LPDDR4 message block 구조체](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/drivers/st/ddr/phy/firmware/include/mnpmusrammsgblock_lpddr4.h)
- 실제 보드에서 training을 돌리거나 레지스터를 읽지는 않았습니다. firmware의 위치와 크기는 firmware 없이 빌드한 이미지에서 읽었습니다.

## 관련 항목

- [Ch 9: DDR Controller 프로그래밍](/blog/embedded/bootloader/chapter09-dram-init) — training 앞뒤의 전체 순서와 멈춘 단계 찾기
- [BSP Ch 5: DDR 매개변수 결정](/blog/embedded/bsp/chapter05-ddr-params) — 데이터시트로 설정 표를 검사하고 stress test로 여유를 보는 방법
- [Recipe 4-14: DDR 초기화 실패](/blog/embedded/modern-recipes/part4-14-ddr-init-failure) — 메모리 오류의 모양으로 배선과 설정을 나누기
- [Ch 25: ARM Trusted Firmware-A 통합](/blog/embedded/bootloader/chapter25-tfa-optee) — 저장된 표를 읽는 BL31이 부팅에서 하는 일
