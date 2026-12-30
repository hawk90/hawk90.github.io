---
title: "DDR 매개변수 결정 — 보드별 Timing·Training 추출"
slug: "embedded/bsp/chapter05-ddr-params"
date: 2026-05-18T09:05:00
description: "6 GB EVK의 DDR 설정을 4 GB 보드에 복사하면 무엇이 틀리는지 찾습니다. 데이터시트의 380 ns가 레지스터 값 0x7a017c가 되는 과정을 따라가고, U-Boot의 DDR 표를 데이터시트와 비교하는 검사 도구와 주소 겹침을 재현하는 모델을 만듭니다."
series: "BSP Development"
seriesOrder: 5
tags: [embedded, bsp, ddr, dram, timing]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **EVK의 DDR 설정을 복사하면 값마다 다르게 틀립니다.** 느려지기만 하는 값, DRAM 규격을 어기는 값, 서로 다른 두 주소를 한 셀로 만드는 값이 섞여 있습니다. 데이터시트와 비교하면 셋을 보드에 올리기 전에 가려낼 수 있습니다.

## 어떤 문제를 푸는가

NXP의 i.MX 8M Plus EVK(평가 보드)는 LPDDR4 6 GB를 씁니다. 새로 받은 보드는 SoC가 같고 DRAM만 4 GB입니다. DRAM이 2 GB여서 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)의 `memory` 노드에 영역을 하나만 적은 `acme/cam`과는 다른 보드입니다. U-Boot의 EVK 폴더에는 DDR 설정 파일 `lpddr4_timing.c`가 있습니다. 이 파일을 새 보드 폴더에 복사했고, 부팅에도 성공했다고 해 봅시다. 이대로 써도 될까요?

파일을 열어 봐도 답이 보이지 않습니다. 안에는 이런 줄이 천 개 넘게 있습니다.

```c
	{ 0x3d400064, 0x7a017c },
```

이 글은 질문 하나를 따라갑니다. **데이터시트의 어느 숫자가 이 레지스터의 어느 비트가 되고, DRAM이 바뀌면 무엇을 고쳐야 하는가?** 먼저 위의 한 줄을 데이터시트에서 다시 계산합니다. 그다음 같은 계산을 하는 `ddrcheck.py`로 EVK 파일을 4 GB 부품의 데이터시트와 비교합니다. 마지막으로 틀린 설정이 만드는 주소 겹침을 재현해, 어떤 메모리 시험이 이것을 찾고 어떤 시험이 놓치는지 봅니다.

코드는 U-Boot v2024.04의 것입니다. 비교와 재현은 PC에서 하므로 보드가 없어도 됩니다. 그 대신 신호 품질, 온도에 따른 여유처럼 보드에서만 알 수 있는 것은 [따로 모았습니다](#계산으로-정할-수-없는-값). SPL이 이 표를 어떤 순서로 쓰고 어디서 멈추는지는 [Bootloader Ch 9](/blog/embedded/bootloader/chapter09-dram-init)에서 다룹니다.

## 데이터시트에서 적어 올 값

DRAM은 셀을 네 단계로 찾아갑니다. 도서관에 비유하면 rank는 건물, bank는 서가, 행(row)은 선반, 열(column)은 책의 자리입니다. 실제로는 rank가 함께 선택되는 DRAM 묶음이고, bank마다 한 번에 행 하나만 열어 둘 수 있습니다. 다른 행을 읽으려면 열린 행을 닫고(precharge) 새 행을 열어야(activate) 합니다. 또 셀의 전하는 시간이 지나면 새므로 주기적으로 다시 채우는데, 이것이 refresh입니다.

이 동작마다 지켜야 할 시간이 있고, 데이터시트가 그 값을 정합니다. 처음 볼 때는 아래 표의 값이면 충분합니다. 숫자는 한 채널이 12 Gbit인 LPDDR4 부품(IM24G32L4JCB)의 것입니다.

| 기호 | 뜻 | 값 | 종류 |
|------|------|------|------|
| tREFI | refresh 명령 사이의 평균 간격 | 3904 ns | **최댓값** |
| tRFCab | 모든 bank의 refresh 한 번에 걸리는 시간 | 380 ns | 최솟값 |
| tRCD | activate부터 읽기, 쓰기까지 | 18 ns, 4클록 이상 | 최솟값 |
| tRPpb, tRPab | precharge부터 activate까지. bank 하나일 때와 전체일 때 | 18, 21 ns, 4클록 이상 | 최솟값 |
| tRAS | activate부터 precharge까지 | 42 ns, 3클록 이상 | 최솟값 |
| tRC | 같은 bank의 activate 간격. tRAS에 tRPpb나 tRPab을 더한 값 가운데 긴 쪽 | 63 ns | 최솟값 |
| tRRD | 다른 bank의 activate 간격 | 10 ns, 4클록 이상 | 최솟값 |
| tFAW | activate 네 번을 하나로 묶어 보는 구간 | 40 ns | 최솟값 |
| tXSR | self refresh(DRAM 스스로 하는 refresh)를 끝낸 뒤 명령까지. tRFCab + 7.5 ns | 387.5 ns | 최솟값 |

"18 ns, 4클록 이상"은 둘 중 긴 쪽을 지키라는 뜻입니다. 클록이 느리면 4클록이 18 ns보다 길어집니다.

데이터시트에는 tWR(쓰기 뒤 precharge까지), tWTR(쓰기 뒤 읽기까지), tRTP(읽기 뒤 precharge까지)도 있습니다. 읽기와 쓰기 명령 뒤 데이터가 나오기까지의 클록 수인 RL(Read Latency), WL(Write Latency)도 마찬가지입니다. RL은 다른 DRAM에서 CL(CAS Latency)이라고 부르는 값에 해당합니다. 이 값들은 여러 개가 합쳐져 한 필드가 되므로 이 글의 도구는 검사하지 않습니다.

용량을 정하는 값도 적습니다. **채널당 밀도, rank 수, 행 수**입니다. LPDDR4는 16비트 채널이 단위이고, i.MX 8M Plus는 채널 두 개를 묶어 32비트로 씁니다. 그래서 채널당 12 Gbit이고 rank가 두 개면 12 Gbit × 2채널 × 2 rank = 48 Gbit, 곧 6 GB입니다.

부품 번호는 칩의 마킹이 아니라 BOM(Bill of Materials, 부품 목록)에서 가져옵니다. 패키지가 작아 윗면에는 줄인 코드만 찍는 제조사가 있기 때문입니다. 끝의 speed grade까지 맞아야 최고 속도와 온도 범위를 알 수 있습니다.

DRAM 모듈을 꽂는 PC에서는 사람이 이 일을 하지 않습니다. 모듈에 붙은 작은 EEPROM에 SPD(Serial Presence Detect)라는 표가 있고, 펌웨어가 읽어 씁니다. 보드에 납땜한 LPDDR4에는 이런 칩이 없으므로 값을 소스 코드에 적습니다.

## DDR 설정 구조 — EVK의 실제 파일

그 소스 코드가 `board/freescale/imx8mp_evk/lpddr4_timing.c`입니다. 안에는 표가 여러 개 있고, 각각 다른 하드웨어에 들어갑니다. 컨트롤러는 CPU의 읽기와 쓰기를 DRAM 명령으로 바꾸고, PHY는 그 명령과 데이터를 전기 신호로 주고받습니다. 신호가 도착하는 시점은 보드의 배선마다 다르므로 부팅할 때 읽고 쓸 시점을 맞추는데, 이 보정이 training입니다.

| 표 | 받는 쪽 | 이 글에서 |
|------|------|------|
| `ddr_ddrc_cfg` | DDR 컨트롤러(DDRC). 명령의 간격과 주소 지도 | 데이터시트로 계산해 검사 |
| `ddr_ddrphy_cfg`, `ddr_fsp*_cfg`, `ddr_phy_pie` 등 | PHY와 training 펌웨어 | 도구가 만든 값을 그대로 사용 |
| `fsp_table` | 사용할 전송 속도 `{ 4000, 400, 100 }`. 실제 클록은 training 표의 `.drate`가 정하므로 둘이 같아야 함 | 클록 계산의 기준 |

표가 하는 일을 하나씩 보려면 [Bootloader Ch 9의 구조체 설명](/blog/embedded/bootloader/chapter09-dram-init#dram-앞에-있는-두-하드웨어)이 이어집니다.

속도가 세 개이므로 timing 레지스터도 세 벌입니다. 4000 MT/s의 refresh 레지스터가 `0x3d400064`라면 400 MT/s는 `0x3d402064`, 100 MT/s는 `0x3d403064`입니다. MT/s는 초당 전송 횟수(백만 번)입니다. 한 클록에 두 번 전송하므로 4000 MT/s의 DRAM 클록은 2000 MHz이고, 한 클록은 0.5 ns입니다.

## 380 ns가 `0x7a017c`가 되기까지

`0x3d400064`는 RFSHTMG라는 refresh 레지스터입니다. 하위 10비트에 tRFCab, 27:16비트에 tREFI가 들어갑니다.

![tREFI 3904 ns는 내림하며 7808클록, 3904클록, 122로 바뀌어 27:16비트에 들어가고, tRFCab 380 ns는 올림하며 760클록, 380클록으로 바뀌어 9:0비트에 들어가 0x3d400064의 값 0x007a017c가 되는 계산 과정](/images/blog/bsp/diagrams/ch05-trfc-to-register.svg)

두 값 모두 세 가지를 거칩니다.

1. **ns를 DRAM 클록 수로 바꿉니다.** 0.5 ns로 나눕니다.
2. **2로 나눕니다.** 이 컨트롤러는 DRAM 클록의 절반 속도로 돌면서 자기 클록으로 시간을 셉니다.
3. **필드의 단위로 바꿉니다.** tREFI 필드는 32클록이 한 칸입니다. tRFCab 필드는 1클록이 한 칸입니다.

나누어떨어지지 않을 때의 방향은 서로 반대입니다. **최솟값은 올리고 최댓값은 내립니다.** tRFCab은 적어도 380 ns를 기다려야 하므로 한 클록이라도 모자라면 규격 위반입니다. tREFI는 평균 간격이 3904 ns를 넘지 않아야 하므로 한 칸이라도 길면 위반입니다. 규칙을 하나로 외워 모두 올리면 tREFI가 틀립니다.

4000 MT/s에서는 0.5 ns로 딱 떨어져 차이가 잘 보이지 않습니다. 2400 MT/s로 바꾸면 한 클록이 0.833 ns이고 tREFI는 4684.8클록입니다. 내리면 4684, 반으로 나눠 2342, 32로 나눠 73입니다. 올렸다면 74칸이 되어 실제 간격이 3947 ns로 규격을 넘습니다.

나머지 값도 같은 방법으로 계산합니다. 4000 MT/s의 결과와 EVK 파일의 값입니다.

| 값 | 데이터시트 | DRAM 클록 | 필드 값 | 레지스터와 비트 | EVK의 레지스터 값 |
|------|------|------|------|------|------|
| tFAW | 40 ns | 80 | 40 = `0x28` | `0x3d400100` 21:16 | `0x2028222a` |
| tRAS | 42 ns | 84 | 42 = `0x2a` | `0x3d400100` 5:0 | `0x2028222a` |
| tRC | 63 ns | 126 | 63 = `0x3f` | `0x3d400104` 6:0 | `0x807bf` |
| tRCD | 18 ns | 36 | 18 = `0x12` | `0x3d400110` 28:24 | `0x12040a12` |
| tRRD | 10 ns | 20 | 10 = `0xa` | `0x3d400110` 11:8 | `0x12040a12` |
| tRPpb | 18 ns | 36 | 18 = `0x12` | `0x3d400110` 4:0 | `0x12040a12` |
| tXSR | 387.5 ns | 775 | 388 = `0x184` | `0x3d400138` 11:0 | `0x184` |

마지막 줄의 tXSR은 tRFCab에서 나온 값입니다. 그래서 tRFCab을 고칠 때는 레지스터 두 개를 함께 고쳐야 합니다. 속도가 세 개면 여섯 군데입니다.

비트의 위치와 반올림 규칙은 AMD가 공개한 Zynq UltraScale+ 레지스터 설명서에서 가져왔습니다. 두 칩 모두 Synopsys의 DDR 컨트롤러를 쓰고 Linux도 같은 드라이버(`synopsys_edac.c`)로 다루지만, 버전은 다릅니다. Zynq는 2.40a, i.MX 8M Plus는 3.80a입니다. 그래서 이 글에서 쓰는 필드가 맞는지는 다음 절에서 실제 파일로 확인합니다.

## EVK 파일을 데이터시트와 비교하기

손으로 한 계산을 `ddrcheck.py`에 넣었습니다. 데이터시트의 값은 이런 파일에 적습니다. EVK에 실제로 달린 부품의 데이터시트가 아니라, 채널당 밀도가 같은 부품의 값에 EVK의 rank 수를 넣은 것입니다.

```toml title="evk-6gb.toml"
# Data sheet of a 12 Gbit per channel part: IM24G32L4JCB, pages 2, 70 and 71
max_rate = 4266         # MT/s
bus_bits = 32           # DRAM bus width of the board
ranks = 2               # the EVK has two ranks, the part above has one
channel_gbit = 12       # density per 16-bit channel and rank
tREFI = 3904            # ns, a maximum
tRFCab = [380, 0]       # [ns, least number of clocks], all minimums
tRAS = [42, 3]
tRPpb = [18, 4]
tRPab = [21, 4]
tRCD = [18, 4]
tRRD = [10, 4]
tFAW = [40, 0]
```

먼저 EVK 파일을 6 GB 구성과 비교합니다. 계산 방법이 맞다면 같은 값이 나와야 합니다. 코드와 준비 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

```bash
EVK=u-boot/board/freescale/imx8mp_evk/lpddr4_timing.c
python3 ddrcheck.py evk-6gb.toml $EVK
```

```text
MT/s  field   register    file  need
27 of 27 fields are equal
part: 2 rank(s), 17 row bits, 6144 MB
file: 2 rank(s), address bits: row 15-29,31-32, rank 30, bank 12-14, col 2-11
result: 0 problem(s)
```

값 아홉 개를 세 속도에서 계산한 27개가 모두 같습니다. 레지스터 주소를 숫자로 적은 다른 i.MX 8M 보드의 LPDDR4 표에도 같은 계산을 했습니다. EVK를 포함한 43개 가운데 28개는 밀도와 rank 수만 맞추면 전체가 같았고, 11개는 refresh를 더 자주 하거나 여유를 조금 더 둔 표였습니다. 남은 4개는 값끼리 맞지 않았습니다. 예를 들어 Advantech의 6 GB 표는 주소 지도가 12 Gbit용인데 tRFCab은 280 ns입니다. 표마다 다른 점은 [글 끝](#전체-코드로-재현하기)의 `selftest.py`가 보여 줍니다.

### 4 GB 부품과 비교하기

이제 새 보드의 부품입니다. 채널당 8 Gbit, rank 두 개인 MT53E1G32D2를 예로 씁니다.

```toml title="board-4gb.toml"
# MT53E1G32D2, data sheet z42m Rev. I, pages 18, 253 and 254
max_rate = 4266
bus_bits = 32
ranks = 2
channel_gbit = 8
tREFI = 3906
tRFCab = [280, 0]
tRAS = [42, 3]
tRPpb = [18, 3]
tRPab = [21, 3]
tRCD = [18, 4]
tRRD = [10, 4]          # 7.5 is allowed on this part, see note 1 on page 254
tFAW = [40, 0]          # 30 is allowed on this part
```

```bash
python3 ddrcheck.py board-4gb.toml $EVK
```

```text
MT/s  field   register    file  need
4000  tRFCab  0x3d400064   380   280  longer than needed
4000  tXSR    0x3d400138   388   288  longer than needed
400   tRFCab  0x3d402064    38    28  longer than needed
400   tXSR    0x3d402138    39    29  longer than needed
100   tRFCab  0x3d403064    10     7  longer than needed
100   tRC     0x3d403104     4     3  longer than needed
100   tXSR    0x3d403138    10     8  longer than needed
20 of 27 fields are equal
part: 2 rank(s), 16 row bits, 4096 MB
file: 2 rank(s), address bits: row 15-29,31-32, rank 30, bank 12-14, col 2-11
BAD, the part ignores row 16: +0x0 and +0x100000000 are the same cell
result: 1 problem(s)
```

처음의 질문에 답이 나왔습니다. **검사한 timing은 필요한 것과 같거나 더 깁니다.** refresh할 때마다 100 ns를 더 기다리므로 느려지지만 최솟값은 지킵니다. **문제는 주소입니다.** 시작 주소와 그보다 4 GB 뒤가 같은 셀이 됩니다. 이 줄은 다음 절에서 풀어 봅니다.

U-Boot에는 DRAM이 4 GB인 보드도 있습니다. 같은 부품 파일로 DH electronics의 `dh_imx8mp/lpddr4_timing_4G_32.c`를 검사하면 다른 필드는 100 MT/s의 tRC 하나뿐이고 문제는 0개입니다. 새 보드라면 6 GB인 EVK보다 이쪽이 나은 출발점입니다. 다만 이 표의 최고 속도는 4000이 아니라 3600 MT/s입니다. 또 DH의 defconfig는 인라인 ECC(오류 정정 코드를 DRAM의 일부에 저장하는 기능)를 켜므로, 그 옵션으로 갈라진 표도 아래에서처럼 따로 검사합니다.

### 복사하는 방향이 반대라면

작은 DRAM의 설정을 큰 DRAM에 복사하면 timing이 위험해집니다. 채널당 8 Gbit의 tRFCab은 280 ns이고 12 Gbit는 380 ns이기 때문입니다. EVK 파일 자체에 그 흔적이 있습니다. 6 GB 보드인데 처음에는 280 ns에 해당하는 값이었고, 2021년에 고쳤습니다. 이유는 ["6 GB LPDDR4에 더 안전한 refresh 시간을 쓴다"](https://github.com/u-boot/u-boot/commit/d437230954ddd3a18a21eb0dfe5e5d302b526513)였습니다.

```diff
-	{ 0x3d400064, 0x7a0118 },
+	{ 0x3d400064, 0x7a017c },
-	{ 0x3d400138, 0x120 },
+	{ 0x3d400138, 0x184 },
```

`0x118`은 280, `0x17c`는 380입니다. tXSR도 함께 바뀌었고, 400과 100 MT/s까지 모두 여섯 줄을 고쳤습니다. 앞에서 센 여섯 군데와 같습니다.

그런데 이 파일에는 `CONFIG_IMX8M_LPDDR4_FREQ0_2400MTS`라는 옵션이 있습니다. 최고 속도를 2400 MT/s로 낮추고, 표에서 `#ifdef`로 갈라진 다른 값을 씁니다. 그쪽도 검사해 봅니다.

```bash
python3 ddrcheck.py evk-6gb.toml $EVK -DCONFIG_IMX8M_LPDDR4_FREQ0_2400MTS
```

```text
MT/s  field   register    file  need
2400  tRFCab  0x3d400064   168   228  BAD, too short
2400  tXSR    0x3d400138   173   233  BAD, too short
400   tRFCab  0x3d402064    28    38  BAD, too short
100   tRFCab  0x3d403064     7    10  BAD, too short
23 of 27 fields are equal
part: 2 rank(s), 17 row bits, 6144 MB
file: 2 rank(s), address bits: row 15-29,31-32, rank 30, bank 12-14, col 2-11
result: 4 problem(s)
```

세 속도의 tRFCab이 모두 280 ns에 해당합니다. 400과 100 MT/s의 tXSR은 380 ns에서 나온 값 그대로라서 파일 안에서도 서로 맞지 않습니다. 쓰려는 부품이 280 ns를 보장하지 않는다면 이 옵션을 켤 때 네 값을 고쳐야 합니다. 이렇게 **옵션으로 갈라진 표는 양쪽을 따로 검사합니다.**

같은 파일의 인라인 ECC 옵션도 검사해 봅니다. 이쪽은 문제가 없고 주소 지도만 다릅니다.

```bash
python3 ddrcheck.py evk-6gb.toml $EVK -DCONFIG_IMX8M_DRAM_INLINE_ECC
```

```text
MT/s  field   register    file  need
27 of 27 fields are equal
part: 2 rank(s), 17 row bits, 6144 MB
file: 2 rank(s), address bits: row 12-26,31-32, rank 27, bank 9-11, col 2-8,28-30
result: 0 problem(s)
```

여기서는 AMD의 설명서와 다른 곳이 하나 있습니다. ADDRMAP3의 열 필드가 설명서에는 4비트인데 이 표는 5비트가 필요한 `0x13`을 씁니다. 도구는 5비트로 읽습니다. 그렇게 읽어야 주소 비트가 빠지거나 겹치지 않기 때문이며, 공개 문서로 확인한 폭은 아닙니다.

### 속도만 바꾸는 경우

표는 그대로 두고 `fsp_table`과 `.drate`만 낮추면 안전할 것 같지만 그렇지 않습니다. EVK 파일의 4000을 2400으로만 바꿔 검사하면 이렇게 나옵니다.

```text
2400  tREFI   0x3d400064   122    73  BAD, refresh too rare
```

클록이 느려지면 같은 클록 수가 더 긴 시간이 됩니다. 최솟값은 여유가 늘지만 최댓값인 tREFI는 6.5 µs가 되어 3.9 µs를 넘습니다. 반대로 속도를 올리면 최솟값들이 모자라게 됩니다. 속도를 바꾸면 표 전체를 다시 계산합니다.

## 주소 지도가 틀리면 주소가 겹친다

`0x3d400200`부터 `0x3d40021c`까지는 ADDRMAP이라는 레지스터입니다. CPU가 보낸 주소의 어느 비트를 rank, bank, 행, 열로 쓸지 정합니다. 비트 번호는 주소에서 DRAM 시작인 `0x40000000`을 뺀 값에서 셉니다. 그래서 CPU 주소 `0x40000000`은 거리가 0이고, rank 0의 첫 셀입니다. EVK의 값은 이렇습니다.

| 레지스터 | EVK의 값 | 정하는 것 | 주소 비트(DRAM 시작 기준) |
|------|------|------|------|
| ADDRMAP0 `0x3d400200` | `0x16` | rank | 30 |
| ADDRMAP1 `0x3d400204` | `0x80808` | bank 0~2 | 12~14 |
| ADDRMAP5 `0x3d400214` | `0x7070707` | 행 0~11 | 15~26 |
| ADDRMAP6 `0x3d400218` | `0x68070707` | 행 12~14, 행 15 | 27~29, 31 |
| ADDRMAP7 `0x3d40021c` | `0xf08` | 행 16 | 32 |

필드에는 비트 번호가 아니라 **기본 위치에서 얼마나 옮길지**를 적습니다. rank를 예로 들면 기본 위치가 6이고 `0x16`은 22이므로 28입니다. 이 번호는 바이트가 아니라 DRAM 버스 폭인 4바이트 단위로 센 것이라 바이트 주소로는 2를 더해 30번 비트입니다. 행 16은 기본 위치 22에 8을 더하고 다시 2를 더해 32번입니다. 4비트 필드가 모두 1이면(rank와 bank는 5비트) 그 비트를 쓰지 않고 0으로 둔다는 뜻입니다.

ADDRMAP6의 맨 앞 자리 `6`은 행의 위치가 아니라 다른 설정입니다. 이 도구는 검사하지 않습니다. DH의 4 GB 표에서는 `0`이므로, 용량을 바꿀 때는 이 자리도 DDR 도구가 만든 값으로 바꿔야 합니다.

![EVK의 주소 지도에서 DRAM 시작부터 센 주소의 32번 비트는 행 16(row 16)이고 30번은 rank다. row 16이 있는 6 GB DRAM에서는 위쪽 2 GB가 따로 있지만, row 16이 없는 4 GB DRAM에서는 4~6 GB의 주소가 0~2 GB의 셀을 가리킨다](/images/blog/bsp/diagrams/ch05-address-map.svg)

행 수는 채널당 밀도를 행 하나의 크기로 나누어 구합니다. bank 8개에 열 1024개, 한 열이 16비트이므로 12 Gbit는 98,304행이고 8 Gbit는 65,536행입니다. 그래서 행 주소가 12 Gbit 채널은 17비트, 8 Gbit 채널은 16비트입니다. 8 Gbit 부품은 행 0~15 비트만 쓰므로 컨트롤러가 행 16을 1로 보내도 셀을 고르는 데 쓰이지 않습니다. 그래서 32번 비트만 다른 두 주소가 같은 셀에 도착합니다. 한쪽에 쓰면 다른 쪽의 값이 바뀝니다.

이 배치에는 까다로운 점이 하나 더 있습니다. 12 Gbit는 2의 거듭제곱이 아니라서 행 15와 16이 함께 1인 조합을 쓰지 못합니다. 두 비트가 주소의 맨 위에 있어야 못 쓰는 구간이 끝으로 밀려나고 6 GB가 한 덩어리로 이어집니다. EVK가 rank를 그 아래인 30번에 둔 이유입니다. rank를 맨 위로 옮기면 중간에 구멍이 생기며, `ddrcheck.py`는 이것도 검사합니다.

### 4 GB에 맞는 값

앞에서 본 DH의 4 GB 표는 주소 지도가 이렇게 다릅니다.

| 레지스터 | EVK 6 GB | DH 4 GB | 달라지는 것 |
|------|------|------|------|
| ADDRMAP0 | `0x16` | `0x17` | rank가 30번에서 31번으로 |
| ADDRMAP6 | `0x68070707` | `0x7070707` | 행 15가 31번에서 30번으로 |
| ADDRMAP7 | `0xf08` | `0xf0f` | 행 16을 쓰지 않음 |

겹침을 없애는 것은 마지막 줄입니다. EVK 파일에서 ADDRMAP7만 `0xf0f`로 바꿔도 `ddrcheck.py`의 문제는 0개가 됩니다. rank와 행 15의 순서는 둘 다 가능합니다. 여기에 tRFCab과 tXSR을 280 ns에서 계산한 값으로 바꾸면, 느려지는 것까지 없어집니다.

### rank 수까지 다르면

rank 수가 다르면 고칠 곳이 더 많습니다. Toradex의 Verdin i.MX 8M Plus 코드가 좋은 예입니다. 먼저 두 rank로 training을 시도하고, 실패하면 아래 값을 바꿔 한 rank로 다시 합니다.

```c
/* board/toradex/verdin-imx8mp/lpddr4_timing.c */
struct dram_cfg_param ddr_ddrc_cfg_single_rank_patch[] = {
	{ 0x3d400000, 0xa1080020},
	{ 0x3d400200, 0x1f},
	{ 0x3d40021c, 0xf07}
};

struct dram_cfg_param ddr_fsp0_cfg_single_rank_patch[] = {
	{ 0x54012, 0x110},
	{ 0x5402c, 0x1}
};
```

앞의 셋은 컨트롤러가 쓸 rank 수와 주소 지도이고, 뒤의 둘은 training 펌웨어에 주는 입력입니다. 컨트롤러의 표만 고쳐서는 안 됩니다. `ddrcheck.py`는 뒤의 둘을 읽지 않으므로, 이쪽을 빠뜨려도 문제가 0개로 나옵니다. 이 코드는 rank가 틀리면 training이 실패한다는 성질을 이용합니다. 하지만 행 수는 training으로 가리지 않고, 나중에 메모리에 직접 써 보며 크기를 잽니다. training을 통과했다고 주소 지도까지 맞는 것은 아닙니다.

## 겹침을 찾는 시험, 놓치는 시험

부팅이 되고 메모리 시험도 통과했는데 주소가 겹칠 수 있을까요? U-Boot의 메모리 검사 함수를 소스에서 그대로 잘라 내, 32번 주소 비트가 무시되는 메모리 위에서 실행했습니다. 메모리는 같은 파일을 두 주소에 연결해 만들었습니다. 이 모델은 주소의 겹침만 흉내 내고 DRAM의 timing은 다루지 않습니다. 시간을 줄이려고 `mtest`는 모든 크기를 1/64로 줄여 돌렸고, 아래 주소는 원래 크기입니다.

`mtest`는 방식이 두 가지입니다. 기본 방식은 구간 전체에 1씩 커지는 값을 쓰고 다시 읽습니다. `CONFIG_SYS_ALT_MEMTEST=y`로 켜는 대체 방식은 그 전에 데이터선과 주소선을 따로 검사합니다. 실제 U-Boot는 대체 방식 뒤에 비트를 뒤집는 검사도 하는데, 이 모델에서는 뺐습니다. 표의 주소는 DRAM 시작에서 떨어진 거리입니다.

| 검사 구간 | 기본 방식 | 대체 방식 |
|------|------|------|
| 0~1 GB | 0 errors | 0 errors |
| 0~4 GB | 0 errors | 4 errors |
| 4~6 GB | **0 errors** | **0 errors** |
| 0~5 GB | 오류 | 오류 |
| 0~6 GB | 오류 | 오류 |

**실제 셀이 없는 4~6 GB만 검사하면 오류가 없습니다.** 그 주소로 쓴 값이 0~2 GB의 셀에 들어갔다가 그대로 읽히기 때문입니다. 겹침은 두 주소가 한 번의 검사 구간에 함께 들어가야 드러납니다. bank를 나눠 "아래 3 GB 통과, 위 3 GB 통과"를 확인하는 것으로는 부족합니다. 대체 방식이 0~4 GB에서 찾은 것은 끝 주소의 다음 word까지 쓰는 구현 덕분이므로 기대하고 쓸 수는 없습니다.

그렇다고 실제 보드에서 6 GB를 한 번에 돌릴 수도 없습니다. 실행 중인 U-Boot가 그 안에 있습니다([검사해도 되는 범위](/blog/embedded/bootloader/chapter09-dram-init#dram이-열린-뒤의-시험-범위)). 대신 `ddrcheck.py`가 알려 준 거리만큼 떨어진 두 주소를 직접 봅니다. i.MX 8M Plus의 DRAM은 `0x40000000`에서 시작합니다.

```bash
dcache off
mw.l 0x50000000 11111111
mw.l 0x150000000 22222222
md.l 0x50000000 1
dcache on
```

마지막에 읽은 값이 `11111111`이면 두 주소는 다른 셀이고 `22222222`이면 같은 셀입니다. 이 두 주소는 EVK 설정을 복사한 상태를 진단할 때 씁니다. 4 GB로 고친 뒤에는 `0x150000000`이 DRAM 밖이므로 용량 안의 두 주소로 바꿉니다. `0x50000000`은 예이므로 OP-TEE나 읽어 둔 커널이 쓰는 곳이라면 다른 주소로 옮깁니다. 데이터 캐시를 끄는 이유는 두 값이 캐시에 따로 남으면 DRAM까지 가지 않고 맞는 값이 읽히기 때문입니다.

### 크기를 재는 `get_ram_size()`

같은 원리로 용량을 알아내는 함수가 U-Boot의 `get_ram_size()`입니다. 최대 크기의 절반, 4분의 1, 8분의 1 위치에 차례로 값을 쓰고 시작 주소에 0을 쓴 뒤, 작은 쪽부터 다시 읽어 처음으로 값이 바뀐 위치를 크기로 돌려줍니다. 캐시가 켜져 있으면 쓸 때마다 비우는 코드도 들어 있습니다.

| 넘긴 최대 크기 | 실제 4 GB, 겹침 있음 | 겹침 없음 |
|------|------|------|
| 4 GB (`0x100000000`) | 4 GB | 4 GB |
| **6 GB** (`0x180000000`) | **16바이트** | **16바이트** |
| 8 GB (`0x200000000`) | **4 GB** | 8 GB |

8 GB를 넘기면 4 GB에서 겹치는 것을 정확히 찾습니다. 6 GB를 넘기면 정상인 메모리에서도 16바이트가 나옵니다. 쓸 때는 6 GB를 반씩 나눈 위치를 쓰고 읽을 때는 2의 거듭제곱 위치를 읽어 서로 어긋나기 때문입니다. **최대 크기에는 2의 거듭제곱만 넘깁니다.** 6 GB나 3 GB처럼 그 사이의 용량은 이 함수로 구별하지 못합니다. 이런 보드는 다음 절의 방법을 씁니다.

## 이미지 하나로 여러 용량을 지원하려면

EVK의 `board_phys_sdram_size()`는 크기를 재지 않습니다. `imx8mp_evk.h`의 상수 두 개(3 GB + 3 GB)를 더해 돌려줍니다. 그래서 이 헤더까지 복사하면 4 GB 보드의 U-Boot가 6 GB라고 믿습니다. 4 GB라면 `PHYS_SDRAM_SIZE`는 3 GB(`0xC0000000`) 그대로 두고 `PHYS_SDRAM_2_SIZE`를 1 GB(`0x40000000`)로 줄입니다. U-Boot는 부팅 직전에 이 크기로 디바이스 트리(DT)의 `memory` 노드를 고쳐 쓰므로, DTS에 4 GB라고 적어도 커널은 6 GB로 압니다. 커널이 위쪽 2 GB를 쓰기 시작하면 아래쪽 데이터가 바뀝니다.

용량이 여러 가지인 제품은 크기를 알아내는 방법을 정해야 합니다.

| 방법 | 예 | 맞는 경우 |
|------|------|------|
| 상수 | i.MX 8M Plus EVK | 용량이 한 가지 |
| `get_ram_size()`로 측정 | Verdin i.MX 8M Plus(최대 8 GB를 넘김) | 용량이 모두 2의 거듭제곱 |
| 보드의 저항(strap)으로 표시 | DH electronics i.MX 8M Plus | timing 표까지 달라질 때 |

DH의 보드는 핀 세 개의 저항으로 용량 번호를 표시합니다. SPL은 그 번호로 timing 표를 고릅니다. 크기만 재는 방법과 달리 DRAM을 켜기 **전에** 표를 고를 수 있습니다. 다만 이 코드를 가져다 쓸 때는 표가 없는 번호를 조심해야 합니다.

```c
/* board/dhelectronics/dh_imx8mp/spl.c, spl_dram_init() */
	if (!dram_timing_info[memcfg]) {
		printf("Unsupported DRAM strapping, trying lowest supported. MEMCFG=0x%x\n",
		       memcfg);
		for (i = 0; i < ARRAY_SIZE(dram_timing_info); i++)
			if (dram_timing_info[i])	/* Configuration found */
				break;
	}

	ddr_init(dram_timing_info[memcfg]);
```

메시지는 지원하는 가장 작은 설정을 쓰겠다고 하지만, 찾은 번호 `i`를 쓰지 않고 비어 있는 `memcfg`번을 그대로 넘깁니다. `ddr_init()`에 NULL이 들어갑니다. 새 보드에서는 여기서 멈추게 합니다. `memcfg = i`로만 바꾸면 안 됩니다. U-Boot 본체의 `board_phys_sdram_size()`가 strap을 다시 읽어 크기를 정하므로, 작은 표로 켠 DRAM을 큰 용량으로 믿게 됩니다. 앞에서 본 고장이 다시 생깁니다. 멈추는 쪽이 생산 라인에서 잘못 조립한 보드를 찾기도 쉽습니다.

## 계산으로 정할 수 없는 값

여기까지 맞췄다면 DRAM의 규격과 주소가 맞는 것입니다. 보드에서 안정적으로 동작하는지는 다른 문제입니다. 다음은 데이터시트의 숫자만으로 정할 수 없습니다.

- **PHY와 배선.** 배선 길이와 종단 저항(ODT, On-Die Termination)에 따라 신호를 읽을 시점과 기준 전압이 달라집니다. NXP의 [DDR 도구](https://www.nxp.com/design/design-center/software/embedded-software/config-tools-for-i-mx-applications-processors:CONFIG-TOOLS-IMX)는 화면에서 부품과 보드 값을 입력받아 컨트롤러와 PHY를 설정하고, USB로 보드에 시험 이미지를 올려 검증한 뒤 U-Boot SPL용 C 코드를 만듭니다. Verdin의 파일 머리에도 `Generated code from MX8M_DDR_tool`이라고 적혀 있습니다. 실제 표는 이 도구로 만들고, `ddrcheck.py`는 **입력한 값이 데이터시트와 맞는지** 다시 볼 때 씁니다.
- **training 펌웨어의 판.** 표와 펌웨어는 짝입니다. EVK의 표는 펌웨어를 `202006`판으로 바꿀 때 [도구에서 다시 만들었습니다](https://github.com/u-boot/u-boot/commit/c0c78d24bd). 표를 만든 도구의 버전과 펌웨어 파일 이름을 함께 기록합니다. i.MX 8M Plus에는 NXP의 `firmware-imx-8.10`에 든 네 파일을 빌드 폴더에 넣습니다. `lpddr4_pmu_train_1d_imem_202006.bin`, `lpddr4_pmu_train_1d_dmem_202006.bin`과 이름의 `1d`가 `2d`인 두 파일입니다. SPL에 붙는 과정과 빠졌을 때의 모습은 i.MX8M Mini를 예로 든 [Bootloader Ch 9](/blog/embedded/bootloader/chapter09-dram-init#firmware-손실)에 있습니다.
- **온도.** 앞의 tREFI는 85°C를 기준으로 한 값입니다. 데이터시트는 그보다 뜨거우면 DRAM이 2분의 1이나 4분의 1 간격을 요구할 수 있다고 적습니다. DRAM은 필요한 간격을 MR4 레지스터로 알려 줍니다. MR4가 `110b`를 돌려주면 tRCD, tRAS, tRP, tRRD에도 1.875 ns씩 더해야 합니다. 먼저 부품의 온도 등급이 제품의 온도를 포함하는지 확인합니다. 제품이 이 온도까지 간다면 `board-4gb.toml`의 값을 바꿔 다시 검사하고, 그 온도에서 시험합니다.

PC에서 한 검사는 이 세 가지에 대해 아무것도 말해 주지 않습니다. 표가 규격과 맞아도 신호 여유가 부족하면 오류가 납니다.

## DDR stress test

그래서 마지막 확인은 실제 보드에서 합니다. 단계마다 쓸 수 있는 도구와 볼 수 있는 범위가 다릅니다.

| 단계 | 도구 | 범위와 주의할 점 |
|------|------|------|
| OS 없음 | NXP DDR 도구의 stress test | 밤새 돌리는 설정이 있음. 표를 확정할 때 씀 |
| U-Boot | `mtest 시작 끝 [패턴] [횟수]` | 시작과 끝을 꼭 적음. 기본 범위는 DRAM이 아님. 횟수가 없으면 Ctrl-C까지 반복. U-Boot가 있는 영역은 제외 |
| Linux | `memtester`, `stress-ng` | 커널이 내준 페이지만 검사. 오래 돌리기 쉽고 CPU 부하를 함께 줄 수 있음 |

`mtest`는 EVK의 기본 설정에 들어 있지 않으므로 `CONFIG_CMD_MEMTEST=y`를 켜고 빌드합니다. 인자가 없으면 `CONFIG_SYS_MEMTEST_START`와 `END`의 기본값인 `0x0`부터 `0x1000`까지 4 KB만 봅니다. i.MX 8M Plus에서 이 주소는 DRAM이 아니라 부트 ROM입니다. Verdin처럼 defconfig에서 범위를 바꾼 보드도 있지만, 시작과 끝을 항상 적습니다. 숫자는 횟수까지 모두 16진수로 읽습니다.

Linux 도구는 얼마나 잡았는지부터 확인합니다. `stress-ng`에 메모리의 50%를 쓰라고 하면 전체가 아니라 **그 순간 남아 있는** 메모리의 50%입니다. 메모리가 4 GB인 Debian 13 가상 머신에서는 이렇게 나왔습니다.

```text
$ stress-ng --vm 2 --vm-bytes 50% --verify --timeout 30s --metrics-brief
stress-ng: info:  [16665] vm: using 189.03M per stressor instance (total 378.07M of 754.54M available memory)
...
stress-ng: info:  [16664] passed: 2: vm (2)
stress-ng: info:  [16664] failed: 0
```

4 GB의 절반이 아니라 378 MB만 검사했습니다. 비율 대신 `free`로 남은 양을 보고 크기를 직접 줍니다. `memtester 2G 3`처럼 쓰면 2 GB를 잡아 세 바퀴 돕니다. 실제로 잡은 양은 시작할 때 나옵니다. 같은 가상 머신에서 `memtester 256M 1`은 `got  256MB (268435456 bytes), trying mlock ...locked.`라고 알려 줬습니다. 커널과 제품 프로그램이 쓸 몫만 남기고 나머지 메모리를 잡아, 제품이 쓰일 가장 낮은 온도와 높은 온도에서 반복합니다.

통과 기준은 "오류 0"과 함께 **검사한 용량, 시간, 온도, 속도**를 적어야 의미가 있습니다. 출고 전 시험 계획은 [Ch 19](/blog/embedded/bsp/chapter19-stability-testing)에서 이어집니다.

## 새 보드에서 DDR 값을 정하는 순서

| 순서 | 하는 일 | 다음으로 넘어가는 기준 |
|------|------|------|
| 1 | BOM의 부품 번호로 데이터시트를 받고 채널당 밀도, rank 수, tRFCab, 최고 속도를 적음 | 계산한 용량이 회로도와 같음 |
| 2 | 용량과 rank가 같은 보드의 파일을 U-Boot에서 찾아 비교 대상으로 둠 | `ddrcheck.py`에서 문제 0개. 없으면 3번으로 |
| 3 | DDR 도구에 부품과 배선을 입력해 `lpddr4_timing.c`를 만듦 | 도구의 검증 통과 |
| 4 | `ddrcheck.py`로 비교. `#ifdef`가 있으면 옵션마다 | `BAD` 0개, 길게 나온 값은 이유를 앎 |
| 5 | 보드 헤더의 `PHYS_SDRAM_SIZE`, `PHYS_SDRAM_2_SIZE`나 `board_phys_sdram_size()`를 고침 | `bdinfo`에 나온 bank 크기의 합이 1번과 같음(OP-TEE가 있으면 그만큼, 인라인 ECC를 켜면 8분의 1만큼 작음) |
| 6 | 첫 부팅에서 training 결과를 봄 | `Training FAILED`가 없음 |
| 7 | 용량 안에서 1 GB, 2 GB 떨어진 두 주소를 `mw`, `md`로 확인. 4 GB 보드라면 `0x50000000`과 `0x90000000`, `0x50000000`과 `0xd0000000` | 두 값이 따로 남음 |
| 8 | 온도와 부하를 주고 stress test | 정한 시간 동안 오류 0 |

4번과 7번이 이 글에서 더한 단계입니다. 부팅된다는 사실만으로는 알 수 없는 실수를 잡습니다.

## 증상에서 볼 곳으로

| 증상 | 먼저 볼 곳 |
|------|------|
| SPL 첫 줄 뒤에 아무것도 나오지 않음 | 멈춘 단계부터 찾기. [Bootloader Ch 9](/blog/embedded/bootloader/chapter09-dram-init#멈춘-pc로-단계-찾기) |
| `Training FAILED` | DRAM 전압, rank 수, 표와 펌웨어의 판, 배선 |
| `check ddr_pmu_train_imem code fail=` | 표가 아니라 training 펌웨어를 PHY에 올리는 단계 |
| `Unsupported DRAM strapping` | strap 저항과 용량 번호. 뒤에 NULL을 넘기지 않는지도 |
| U-Boot가 BOM보다 큰 용량을 표시 | `PHYS_SDRAM_SIZE`, `PHYS_SDRAM_2_SIZE` |
| 표시되는 용량이 몇 바이트뿐 | `get_ram_size()`에 2의 거듭제곱이 아닌 값을 넘겼는지 |
| 부팅은 되지만 메모리를 많이 쓴 뒤 데이터가 깨짐. 한 주소에 쓰면 멀리 떨어진 주소가 바뀜 | ADDRMAP과 부품의 행 수. 두 주소의 차이가 곧 틀린 비트 |
| `mtest` 도중 출력이 끊김 | DRAM보다 먼저 검사 구간이 U-Boot를 덮었는지 |
| 뜨거울 때나 오래 돌릴 때만 오류 | tREFI와 tRFCab을 다시 계산한 뒤 온도별 보정, 신호 여유 |

데이터선과 주소선이 끊기거나 붙은 고장은 설정이 아니라 배선 문제입니다. 찾는 방법은 [Recipe 4-14](/blog/embedded/modern-recipes/part4-14-ddr-init-failure)에 있습니다.

## 전체 코드로 재현하기

앞에 나온 `evk-6gb.toml`과 `board-4gb.toml`에 아래 세 파일을 더해 한 폴더에 둡니다. Python 3.11 이상과 C 컴파일러가 필요합니다.

<details>
<summary>ddrcheck.py — DDR 표와 데이터시트를 비교하는 도구</summary>

```python title="ddrcheck.py"
#!/usr/bin/env python3
"""Check a U-Boot lpddr4_timing.c for i.MX 8M against a DRAM data sheet.

usage: ddrcheck.py PART.toml lpddr4_timing.c [-DCONFIG_NAME ...] [--table NAME]
"""
import argparse, re, sys, tomllib
from fractions import Fraction
from math import ceil, floor

BASE = 0x3D400000
FIELDS = [  # name, register offset, lowest bit, width
    ("tREFI", 0x064, 16, 12), ("tRFCab", 0x064, 0, 10),
    ("tFAW", 0x100, 16, 6), ("tRAS", 0x100, 0, 6), ("tRC", 0x104, 0, 7),
    ("tRCD", 0x110, 24, 5), ("tRRD", 0x110, 8, 4), ("tRPpb", 0x110, 0, 5),
    ("tXSR", 0x138, 0, 12),
]


def active_lines(text, defines):
    """Drop comments and the branches that the preprocessor would skip."""
    text = re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S)
    stack = []
    for line in text.splitlines():
        if m := re.match(r"\s*#\s*(ifdef|ifndef|if|else|elif|endif)\b\s*(.*)", line):
            word, name = m[1], m[2].strip()
            if word == "if" and (call := re.fullmatch(r"IS_ENABLED\((\w+)\)", name)):
                word, name = "ifdef", call[1]
            if word in ("ifdef", "ifndef"):
                stack.append((name in defines) == (word == "ifdef"))
            elif word == "else":
                stack[-1] = not stack[-1]
            elif word == "endif":
                stack.pop()
            else:
                sys.exit("cannot evaluate: " + line.strip())
        elif all(stack):
            yield line


def load(path, defines=()):
    """Return ({table name: registers}, [data rate of each set point])."""
    source = open(path).read()
    for name in defines:
        if not re.search(r"#\s*if.*\b%s\b" % re.escape(name), source):
            sys.exit("no #if in this file uses " + name)
    text = "\n".join(active_lines(source, defines))
    tables = {}
    for name, body in re.findall(r"struct dram_cfg_param (\w+)\[\]\s*=\s*\{(.*?)\n\};",
                                 text, re.S):
        pairs = re.findall(r"\{\s*(0x\w+)\s*,\s*(0x\w+)\s*,?\s*\}", body)
        regs = {int(a, 16): int(v, 16) for a, v in pairs}
        if BASE + 0x064 in regs and BASE + 0x200 in regs:
            if len(pairs) != body.count("{"):
                sys.exit(name + ": a row is not two plain hexadecimal numbers")
            tables[name] = regs
    rates = re.search(r"\.fsp_table\s*=\s*\{([\d\s,]*)\}", text)
    rates = [int(r) for r in re.findall(r"\d+", rates[1])] if rates else []
    trained = {int(r) for r in re.findall(r"\.drate\s*=\s*(\d+)", text)}
    if tables and (not rates or trained != set(rates)):   # .drate sets the clock
        sys.exit("fsp_table %s and .drate %s differ" % (rates, sorted(trained)))
    return tables, rates


def needed(part, name, rate):
    """Data sheet value -> register field.

    The DRAM clock runs at rate/2 MHz and the controller at half of that.
    """
    if name == "tREFI":                         # a maximum: round down, unit is 32
        return floor(Fraction(str(part["tREFI"])) * rate / 2000) // 2 // 32
    if name == "tRC":
        ns, least = map(sum, zip(part["tRAS"], part["tRPab"]))
    elif name == "tXSR":
        ns, least = part["tRFCab"][0] + 7.5, 2
    else:
        ns, least = part[name]
    n = max(ceil(Fraction(str(ns)) * rate / 2000), least)
    return ceil(n / 2)                          # a minimum: round up


def timing(part, regs, rates):
    """Yield (rate, field, register, value in the file, needed value, verdict)."""
    for point, rate in enumerate(rates):
        for name, reg, low, width in FIELDS:
            addr = BASE + reg + (0x1000 * (point + 1) if point else 0)
            have = regs[addr] >> low & (1 << width) - 1
            need = needed(part, name, rate)
            if have == need:
                verdict = "ok"
            elif name == "tREFI" and (have < 2 or have * 32 <= regs[addr] & 0x3FF):
                verdict = "BAD, not longer than tRFCab"
            elif name == "tREFI":
                verdict = "BAD, refresh too rare" if have > need else "refresh more often"
            else:
                verdict = "BAD, too short" if have < need else "longer than needed"
            yield rate, name, addr, have, need, verdict


def address_map(regs, bus_bits):
    """Return {DRAM address bit: CPU address bit}, counted from the DRAM base."""
    def field(reg, low, width, base):
        value = regs.get(BASE + reg, 0) >> low & (1 << width) - 1
        unused = (15, 31) if reg in (0x208, 0x20C) else ((1 << width) - 1,)
        return None if value in unused else value + base

    bits = {"rank": field(0x200, 0, 5, 6), "col0": 0, "col1": 1}
    for i in range(3):
        bits["bank%d" % i] = field(0x204, 8 * i, 5, 2 + i)
    for i in range(2, 10):                      # 5 bits: inline ECC tables use 0x13
        bits["col%d" % i] = field(0x208 + (i - 2) // 4 * 4, (i - 2) % 4 * 8, 5, i)
    for i in range(12):                         # one field serves rows 2 to 10
        bits["row%d" % i] = field(0x214, 8 * i if i < 2 else 24 if i == 11 else 16,
                                  4, 6 + i)
    for i in range(12, 18):
        reg = 0x218 + (i - 12) // 4 * 4
        if BASE + reg in regs:                  # a table without ADDRMAP7: 16 rows
            bits["row%d" % i] = field(reg, (i - 12) % 4 * 8, 4, 6 + i)
    shift = (bus_bits // 8).bit_length() - 1    # the controller counts bus words
    return {k: v + shift for k, v in bits.items() if v is not None}


def ranges(numbers):
    """[2, 3, 4, 7] -> '2-4,7'"""
    text, numbers = [], sorted(numbers)
    while numbers:
        n = 1
        while n < len(numbers) and numbers[n] == numbers[0] + n:
            n += 1
        text.append(str(numbers[0]) if n == 1 else "%d-%d" % (numbers[0], numbers[n - 1]))
        numbers = numbers[n:]
    return ",".join(text) or "none"


def geometry(part, regs):
    """Return (description lines, problems) of the address map."""
    bits = address_map(regs, part["bus_bits"])
    file_ranks = (regs[BASE] >> 24 & 3).bit_count()
    rows = part["channel_gbit"] * 8192          # 8 banks, 1024 columns, 16 bits each
    row_bits = (rows - 1).bit_length()
    mb = part["ranks"] * part["channel_gbit"] * (part["bus_bits"] // 16) * 128
    info = ["part: %d rank(s), %d row bits, %d MB" % (part["ranks"], row_bits, mb),
            "file: %d rank(s), address bits: " % file_ranks + ", ".join(
                "%s %s" % (kind, ranges(v for k, v in bits.items() if k.startswith(kind)))
                for kind in ("row", "rank", "bank", "col"))]
    bad = []
    if regs[BASE] >> 12 & 3:
        bad.append("the file uses only a part of the data bus")
    if file_ranks != part["ranks"]:
        bad.append("the file enables %d rank(s)" % file_ranks)
    if part["ranks"] == 2 and "rank" not in bits:
        bad.append("no address bit selects rank 1, half of the DRAM is never used")
    if part["ranks"] == 1 and "rank" in bits:
        bad.append("address bit %d selects a rank that does not exist" % bits["rank"])
    ignored = {i: bits.pop("row%d" % i) for i in range(row_bits, 18) if "row%d" % i in bits}
    for i, bit in ignored.items():
        if bit not in bits.values():
            bad.append("the part ignores row %d: +0x0 and +%#x are the same cell"
                       % (i, 1 << bit))
    for i in range(row_bits):
        if "row%d" % i not in bits:
            bad.append("no address bit drives row %d, part of the DRAM is never used" % i)
    used = sorted(bits.values())
    for bit in range(used[0], used[-1] + 1):
        if used.count(bit) > 1:
            bad.append("address bit %d drives two DRAM address bits" % bit)
        if bit not in used and bit not in ignored.values():
            bad.append("address bit %d drives nothing: +0x0 and +%#x are the same cell"
                       % (bit, 1 << bit))
    if rows & rows - 1 and all("row%d" % (row_bits - n) in bits for n in (1, 2)):
        # The two top row bits are never both 1. Keep that hole at the very top.
        if used[-2:] != [bits["row%d" % (row_bits - 2)], bits["row%d" % (row_bits - 1)]]:
            bad.append("unusable rows leave a hole inside the address range")
    return info, bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("part")
    ap.add_argument("source")
    ap.add_argument("-D", action="append", default=[],
                    type=lambda d: re.sub(r"=(y|1)$", "", d))
    ap.add_argument("--table")
    args = ap.parse_args()
    part = tomllib.load(open(args.part, "rb"))
    tables, rates = load(args.source, args.D)
    if len(tables) == 1:
        args.table = list(tables)[0]
    if args.table not in tables:
        sys.exit("choose a table with --table: " + (" ".join(tables) or "none found"))
    regs, equal, bad = tables[args.table], 0, 0
    if max(rates) > part["max_rate"]:
        print("BAD, the part is rated for %d MT/s" % part["max_rate"])
        bad += 1
    print("MT/s  field   register    file  need")
    for rate, name, addr, have, need, verdict in timing(part, regs, rates):
        if verdict == "ok":
            equal += 1
        else:
            print("%-5d %-7s %#x  %4d  %4d  %s" % (rate, name, addr, have, need, verdict))
            bad += verdict.startswith("BAD")
    print("%d of %d fields are equal" % (equal, len(rates) * len(FIELDS)))
    info, problems = geometry(part, regs)
    print("\n".join(info + ["BAD, " + p for p in problems]))
    print("result: %d problem(s)" % (bad + len(problems)))
    return bad + len(problems) > 0


if __name__ == "__main__":
    sys.exit(main())
```

</details>

<details>
<summary>selftest.py — 틀린 값을 잡는지, 다른 보드에도 맞는지 시험</summary>

```python title="selftest.py"
#!/usr/bin/env python3
"""usage: selftest.py U_BOOT_DIR     test ddrcheck.py on the i.MX 8M tables with numeric addresses"""
import glob, sys, tomllib
from collections import Counter
from ddrcheck import BASE, FIELDS, geometry, load, needed, timing

board = sys.argv[1] + "/board/"
part = tomllib.load(open("evk-6gb.toml", "rb"))
tables, rates = load(board + "freescale/imx8mp_evk/lpddr4_timing.c")
good = tables["ddr_ddrc_cfg"]

# 1. Move one field by one step at a time and count what is reported as BAD.
for step in (-1, 1):
    caught = Counter()
    for point in range(3):
        for name, reg, low, width in FIELDS:
            addr = BASE + reg + (0x1000 * (point + 1) if point else 0)
            wrong = dict(good)
            wrong[addr] += step << low
            found = [f for *f, verdict in timing(part, wrong, rates) if "BAD" in verdict]
            caught[len(found)] += 1
    print("step %+d: %d of 27 changes reported" % (step, caught[1]))

# 2. Does some density and rank count explain each table in U-Boot?
tRFCab = {2: 130, 3: 180, 4: 180, 6: 280, 8: 280, 12: 380, 16: 380}
total, unequal = 0, []
for path in sorted(glob.glob(board + "*/*/lpddr4_timing*.c") +
                   glob.glob(board + "*/*/ddr/lpddr4_timing*.c")):
    tables, rates = load(path)
    for name, regs in tables.items():
        best = 99, None
        for gbit, rfc in tRFCab.items():
            for ranks in (1, 2):
                p = part | {"channel_gbit": gbit, "ranks": ranks, "tRFCab": [rfc, 0],
                            "bus_bits": 16 if "imx8mn" in path else 32}
                diff = [t for t in timing(p, regs, rates) if t[-1] != "ok"]
                diff = ["%d %s %d (need %d)" % (t[0], t[1], t[3], t[4]) for t in diff]
                diff += geometry(p, regs)[1]
                best = min(best, (len(diff), diff), key=lambda b: b[0])
        total += 1
        if best[0]:
            unequal.append("  %s %s: %s" % (path[len(board):], name, "; ".join(best[1])))
print("%d of %d tables are explained completely, the others:" % (total - len(unequal), total))
print("\n".join(unequal))
```

</details>

<details>
<summary>aliasmem.c — 주소가 겹치는 메모리에서 U-Boot의 검사 함수를 실행</summary>

```c title="aliasmem.c"
/* Run U-Boot's own memory checks on RAM whose top address bit is ignored.
 *
 * usage: aliasmem BIT size MAX           get_ram_size() with this maximum
 *        aliasmem BIT quick START END    mtest, default method
 *        aliasmem BIT alt   START END    mtest, CONFIG_SYS_ALT_MEMTEST=y
 *
 * Offsets +0x0 and +(1 << BIT) reach the same cell. BIT 33 means no fault.
 * Numbers are hexadecimal offsets from the DRAM base. The mtest cases run at
 * 1/64 of the real size. Only the address folding is modelled, not DRAM timing.
 */
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

typedef unsigned long ulong;
typedef volatile unsigned long vu_long;
#define BITS_PER_LONG 64
#define sync()
#define dcache_status() 0
#define dcache_flush_invalidate(p) ((void)(p))
#define schedule()
#define ctrlc() 0
#define debug(...)
#define printf(...) ((void)0)		/* keep mtest quiet, count the errors */
#define puts(s) ((void)0)
#include "uboot.inc"			/* cut out of the U-Boot source */
#undef printf

static long *map_ram(int top, int bit)
{
	size_t window = 1UL << top, block = 1UL << bit;
	FILE *f = tmpfile();
	char *ram = mmap(NULL, window, PROT_NONE, MAP_PRIVATE | MAP_ANON, -1, 0);

	if (!f || ram == MAP_FAILED || ftruncate(fileno(f), block))
		exit(2);
	for (size_t at = 0; at < window; at += block)
		if (mmap(ram + at, block, PROT_READ | PROT_WRITE,
			 MAP_SHARED | MAP_FIXED, fileno(f), 0) == MAP_FAILED)
			exit(2);
	return (long *)ram;
}

int main(int argc, char **argv)
{
	if (argc < 4)
		return 2;
	int bit = atoi(argv[1]);
	ulong a = strtoul(argv[3], NULL, 16);

	if (!strcmp(argv[2], "size")) {
		printf("get_ram_size(max %#lx) = %#lx\n", a,
		       get_ram_size(map_ram(33, bit), a));
		return 0;
	}
	ulong end = strtoul(argv[4], NULL, 16), errs, dummy;
	char *ram = (char *)map_ram(33 - 6, bit - 6);
	vu_long *buf = (vu_long *)(ram + (a >> 6));

	if (!strcmp(argv[2], "quick"))
		errs = mem_test_quick(buf, a >> 6, end >> 6, 0, 0);
	else
		errs = mem_test_alt(buf, a >> 6, end >> 6, &dummy);
	printf("mtest %-5s %#11lx %#11lx: %lu errors\n", argv[2], a, end, errs);
	return errs != 0;
}
```

</details>

먼저 소스를 받고 검사 도구를 시험합니다.

```bash
git clone -q --depth 1 -b v2024.04 https://github.com/u-boot/u-boot.git
python3 selftest.py u-boot
```

```text
step -1: 24 of 27 changes reported
step +1: 3 of 27 changes reported
28 of 43 tables are explained completely, the others:
...
```

정상 파일의 필드를 하나씩 1만큼 바꿔 본 결과입니다. 1을 뺐을 때는 최솟값 24개를, 더했을 때는 최댓값인 tREFI 3개를 잡습니다. 반대 방향은 규격을 지키므로 `BAD`가 아닙니다. 생략한 줄에는 계산과 다른 표 15개의 이유가 나옵니다.

겹침 모델은 U-Boot의 함수 세 개를 잘라 `uboot.inc`에 넣고 컴파일합니다.

```bash
sed -n '/^long get_ram_size/,/^}/p' u-boot/common/memsize.c > uboot.inc
sed -n '/^static ulong mem_test_alt/,/^}/p;/^static ulong mem_test_quick/,/^}/p' \
  u-boot/cmd/mem.c >> uboot.inc
cc -O1 -o aliasmem aliasmem.c

for max in 100000000 180000000 200000000; do
  ./aliasmem 32 size $max
done
for how in quick alt; do
  ./aliasmem 32 $how 0 40000000
  ./aliasmem 32 $how 0 100000000
  ./aliasmem 32 $how 100000000 180000000
  ./aliasmem 32 $how 0 140000000
  ./aliasmem 32 $how 0 180000000
done
```

```text
get_ram_size(max 0x100000000) = 0x100000000
get_ram_size(max 0x180000000) = 0x10
get_ram_size(max 0x200000000) = 0x100000000
mtest quick           0  0x40000000: 0 errors
mtest quick           0 0x100000000: 0 errors
mtest quick 0x100000000 0x180000000: 0 errors
mtest quick           0 0x140000000: 2097152 errors
mtest quick           0 0x180000000: 4194304 errors
mtest alt             0  0x40000000: 0 errors
mtest alt             0 0x100000000: 4 errors
mtest alt   0x100000000 0x180000000: 0 errors
mtest alt             0 0x140000000: 8388613 errors
mtest alt             0 0x180000000: 16777221 errors
```

첫 인자를 33으로 바꾸면 겹치지 않는 메모리가 됩니다. `mtest`는 모두 0 errors이고 `get_ram_size()`는 표의 오른쪽 열처럼 나옵니다. 속도만 바꾼 비교는 다음과 같이 합니다.

```bash
EVK=u-boot/board/freescale/imx8mp_evk/lpddr4_timing.c
sed 's/fsp_table = { 4000/fsp_table = { 2400/;s/drate = 4000/drate = 2400/' $EVK > slow.c
python3 ddrcheck.py evk-6gb.toml slow.c
```

## 정리

- 데이터시트의 ns는 DRAM 클록, 컨트롤러 클록, 필드 단위를 거쳐 레지스터 값이 됩니다. 최솟값은 올리고 최댓값인 tREFI는 내립니다.
- 큰 DRAM의 설정을 작은 DRAM에 쓰면 주소가 겹치고, 반대로 쓰면 tRFCab이 모자랍니다. 밀도를 바꿀 때는 tRFCab, tXSR, ADDRMAP, U-Boot의 용량을 함께 고칩니다.
- 겹침은 두 주소를 한 구간에서 봐야 드러납니다. `get_ram_size()`에는 2의 거듭제곱만 넘깁니다.
- 표가 데이터시트와 맞는 것은 출발점입니다. 신호 여유와 온도는 보드에서 시험해야 알 수 있습니다.

## 다음 편

DRAM이 준비되면 U-Boot 본체를 올릴 수 있습니다. [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에서는 평가 보드의 파일을 복사해 새 보드를 만들고, 빌드가 통과한 이미지에 옛 보드의 값이 남았는지 검사한 뒤 첫 프롬프트까지 확인합니다.

## 근거 자료

U-Boot는 v2024.04, Linux는 v6.12의 소스입니다.

- DRAM 데이터시트: [IM24G32L4JCB](https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/7283/IM24G32L4JCBG-046.pdf)(버전 0.1, 예비판. 2쪽 주소, 70쪽 refresh(tREFI의 단위 `us`는 `ns`의 오기), 71쪽 timing, MR4 표의 온도별 간격), [Micron MT53E1G32D2](https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/8606/z42m-embedded-lpddr4x-lpddr4.pdf)(Rev. I. 18쪽 구성, 131쪽 밀도별 tRFCab, 253~254쪽 timing)
- 레지스터의 비트와 반올림: AMD UG1087의 [RFSHTMG](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/RFSHTMG-DDRC-Register), [DRAMTMG0](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/DRAMTMG0-DDRC-Register), [DRAMTMG1](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/DRAMTMG1-DDRC-Register), [DRAMTMG4](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/DRAMTMG4-DDRC-Register), [DRAMTMG14](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/DRAMTMG14-DDRC-Register), [MSTR](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/MSTR-DDRC-Register)
- 주소 지도: UG1087의 [ADDRMAP0](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/ADDRMAP0-DDRC-Register)과 [ADDRMAP6](https://docs.amd.com/r/en-US/ug1087-zynq-ultrascale-registers/ADDRMAP6-DDRC-Register), 같은 기본 위치를 쓰는 [Linux `synopsys_edac.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/edac/synopsys_edac.c#L1141)
- i.MX 8M의 레지스터 주소: [`arch-imx8m/ddr.h`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/include/asm/arch-imx8m/ddr.h#L359)
- DDR 표: [EVK](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mp_evk/lpddr4_timing.c), [DH electronics 4 GB](https://github.com/u-boot/u-boot/blob/v2024.04/board/dhelectronics/dh_imx8mp/lpddr4_timing_4G_32.c), [Verdin](https://github.com/u-boot/u-boot/blob/v2024.04/board/toradex/verdin-imx8mp/lpddr4_timing.c)와 [두 rank를 먼저 시도하는 코드](https://github.com/u-boot/u-boot/blob/v2024.04/board/toradex/verdin-imx8mp/spl.c#L33)
- 겹침으로 행 수를 알아내는 다른 예: [Rockchip의 `sdram_detect_row()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ram/rockchip/sdram_common.c)
- 메모리 검사: [`get_ram_size()`](https://github.com/u-boot/u-boot/blob/v2024.04/common/memsize.c), [`mtest`](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/mem.c)
- 용량과 DT: [`board_phys_sdram_size()`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L226), [`arch_fixup_fdt()`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/bootm-fdt.c#L35), [DH의 strap을 다시 읽는 `board_phys_sdram_size()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/dhelectronics/dh_imx8mp/imx8mp_dhcom_pdk2.c#L31), [DH의 표 선택](https://github.com/u-boot/u-boot/blob/v2024.04/board/dhelectronics/dh_imx8mp/spl.c#L110)
- 오류 메시지: [`Training FAILED`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/ddrphy_utils.c#L101), [펌웨어 확인](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/helper.c#L133)
- Linux의 메모리 시험: [`memtester`](https://pyropus.ca/software/memtester/)

## 관련 항목

- [Ch 2: SoC 데이터시트 읽기](/blog/embedded/bsp/chapter02-datasheet) — 부품의 데이터 폭과 rank를 회로도와 대조하는 목록
- [Ch 4: Pin Mux와 Clock](/blog/embedded/bsp/chapter04-pinmux-clock) — DDR보다 먼저 되어야 하는 콘솔과 클록
- [Bootloader Ch 26: DDR training 깊이](/blog/embedded/bootloader/chapter26-ddr-training) — training 결과가 `DRAMTMG2`에 더해지는 방식과 보드끼리 비교하는 방법
