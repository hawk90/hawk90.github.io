---
title: "DDR Controller 프로그래밍과 PHY Training — SPL의 가장 어려운 작업"
slug: "embedded/bootloader/chapter09-dram-init"
date: 2026-05-09T09:09:00
description: "SPL이 UART 첫 줄만 찍고 멈췄을 때 DRAM 초기화의 어느 단계인지 찾는 방법을 설명합니다. U-Boot의 i.MX8M Mini SPL을 가짜 DDR controller 위에서 돌려 응답을 하나씩 막아 보고, 멈춘 PC를 단계로 바꾸는 도구를 만듭니다."
series: "Bootloader Internals"
seriesOrder: 9
tags: [embedded, bootloader, u-boot, ddr, dram]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **DRAM 초기화 코드에는 하드웨어의 응답을 끝없이 기다리는 곳이 아홉 군데 있습니다.** 조용히 멈춘 SPL이 그중 하나에 있다면, 멈춘 PC(Program Counter)가 곧 응답하지 않은 단계를 가리킵니다.

## 어떤 문제를 푸는가

새 보드에 SPL을 올렸더니 UART에 이 두 줄만 나오고 더는 아무 일도 없습니다.

```text
U-Boot SPL 2024.04 (Dec 23 2026 - 04:28:03 +0900)
No pmic
```

화면은 뒤에서 할 QEMU 실험에서 가져왔습니다. `No pmic`은 전원 칩을 찾지 못했다는 메시지이지만 SPL은 여기서 멈추지 않습니다. 왜 나오는지는 [뒤에서](#단계를-찾은-다음-볼-것) 봅니다.

SPL이 살아 있고 UART도 됩니다. 그다음 할 일은 DRAM 초기화입니다. [Ch 8](/blog/embedded/bootloader/chapter08-board-init)에서 U-Boot 본체는 DRAM으로 자신을 옮긴다고 했으니, DRAM은 그 전에 SPL이 준비해야 합니다. 의심할 곳은 전원, clock, 설정값, firmware, 배선까지 많습니다. 하나씩 바꿔 보기 전에 **어느 단계에서 멈췄는지**부터 알면 범위가 크게 줄어듭니다.

이 글은 U-Boot v2024.04의 i.MX8M Mini EVK용 SPL을 예로 씁니다. 실제 SPL 바이너리를 QEMU에서 돌리면서, 스크립트가 DRAM controller인 척 응답합니다. 응답을 하나씩 빼면 어디에서 멈추고 UART에 무엇이 남는지 볼 수 있습니다. 이 실험은 **코드의 흐름만** 확인합니다. DRAM의 전기 신호나 타이밍은 흉내 내지 않습니다.

training의 내부 동작은 [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)에서, 보드에 맞는 설정값을 만드는 일은 [BSP Ch 5](/blog/embedded/bsp/chapter05-ddr-params)에서 다룹니다.

## DRAM 앞에 있는 두 하드웨어

CPU는 DRAM에 직접 말을 걸지 못합니다. 사이에 두 하드웨어가 있고, SPL은 둘을 따로 설정합니다.

- **controller**는 CPU의 읽기와 쓰기를 DRAM 명령으로 바꾸고 순서를 정합니다. 물류센터의 배차 담당과 비슷합니다. i.MX8M Mini는 Synopsys의 uMCTL2를 쓰고, 설정은 `ddr_cfg_umctl2()`가 씁니다.
- **PHY**(물리 계층 회로)는 그 명령과 데이터를 전기 신호로 내보내고 받습니다. 배선 길이가 신호마다 달라서 언제 신호를 읽을지 맞춰야 하는데, 이 보정을 training이라고 합니다. 설정과 training은 `ddr_cfg_phy()`가 맡습니다.

training은 CPU가 직접 하지 않습니다. PHY 안에는 PMU라는 작은 프로세서가 따로 있습니다. SPL은 PMU에 firmware를 올려 실행시키고, 결과를 메시지로 받습니다. controller와 PHY가 서로 연결되는 통로의 이름은 DFI(DDR PHY Interface)입니다.

두 하드웨어에 쓸 값은 보드 폴더의 `lpddr4_timing.c`에 표로 들어 있습니다. NXP의 도구가 만든 파일이고, `struct dram_timing_info`가 표를 묶습니다.

| 필드 | 내용 | EVK의 개수 |
|---|---|---|
| `ddrc_cfg` | controller register의 주소와 값 | 103 |
| `ddrphy_cfg` | PHY register의 주소와 값 | 200 |
| `fsp_msg` | training 한 번마다 PMU에 줄 입력 | 4 |
| `ddrphy_pie` | training 뒤 PHY에 쓸 값 | 592 |
| `ddrphy_trained_csr` | training 결과를 저장할 PHY register 목록 | 719 |
| `fsp_table` | 사용할 전송 속도 | 3 |

`fsp_table`은 3000, 400, 100 MT/s입니다. MT/s는 초당 전송 횟수(백만 번)입니다. training은 세 속도에서 한 번씩 하고, 3000 MT/s에서 한 번 더 해서 모두 네 번입니다. 앞의 세 번은 신호를 읽고 쓰는 시점을 맞추는 1D training이고, 마지막은 기준 전압까지 함께 맞추는 2D training입니다.

`ddrphy_trained_csr`은 헷갈리기 쉽습니다. i.MX8M 코드는 보드 파일의 이 표를 읽지 않고, 드라이버의 `ddrphy_csr.c`에 있는 같은 이름의 배열을 씁니다. 표를 읽고 고치는 방법은 [BSP Ch 5](/blog/embedded/bsp/chapter05-ddr-params#ddr-설정-구조--evk의-실제-파일)에 있습니다.

## SPL이 기다리는 응답 아홉 가지

SPL의 `board_init_f()`는 UART를 켜고, PMIC(Power Management IC)로 전압을 맞춘 다음 `ddr_init()`을 부릅니다. UART가 먼저라서 뒤의 실패를 볼 수 있고, 전압이 먼저라서 DRAM이 맞는 전원으로 시작합니다.

![SPL이 DRAM PLL, controller, PHY에 차례로 설정을 쓰고 1번 PLL lock부터 9번 STAT 정상 동작까지 아홉 가지 응답을 기다린 뒤 PCTRL_0을 1로 써서 DRAM을 여는 순서](/images/blog/bootloader/diagrams/chapter09-ddr-init-waits.svg)

실선은 SPL이 쓰는 것이고, 번호가 붙은 붉은 점선은 SPL이 기다리는 응답입니다. 점선 하나가 오지 않으면 그 아래는 실행되지 않습니다. training 상자 안에서도 clock을 맞추느라 1번을 다시 기다릴 때가 있습니다.

| 번호 | 기다리는 응답 | register 주소 | 끝나는 조건 |
|---|---|---|---|
| 1 | DRAM PLL이 목표 주파수에 고정됨(lock) | `0x30360050` | bit 31 = 1 |
| 2, 6, 8 | controller가 설정 변경을 받아들임(`SWSTAT`) | `0x3d400324` | bit 0 = 1 |
| 3 | PMU가 메시지를 보냄 | `0x3c340010` | bit 0 = 0 |
| 4 | PMU가 메시지를 거둠 | `0x3c340010` | bit 0 = 1 |
| 5 | PHY 안의 calibrator가 일을 마침(`CalBusy`) | `0x3c08025c` | bit 0 = 0 |
| 7 | controller와 PHY가 연결됨(`DFISTAT`) | `0x3d4001bc` | bit 0 = 1 |
| 9 | controller가 정상 동작 상태가 됨(`STAT`) | `0x3d400004` | bit 1:0 = 1 |

1번은 clock입니다. PLL(Phase-Locked Loop)은 입력 clock으로 DRAM에 쓸 빠른 clock을 만드는 회로이고, 새 주파수에 안정되면 lock으로 알립니다.

3번과 4번은 PMU와 메시지를 주고받는 한 쌍입니다. PMU가 메시지를 놓으면 bit 0이 0이 됩니다. SPL이 읽었다고 알리면 PMU가 메시지를 거두면서 1로 돌아갑니다. 그래서 같은 주소인데 끝나는 값이 반대입니다.

5번은 training의 결과가 아니라 PHY 안에 따로 있는 calibrator라는 보정 회로가 일을 마쳤는지를 봅니다. 7번은 controller와 PHY의 연결이 끝났다는 신호이고, 9번은 controller가 초기화를 마치고 정상 동작으로 넘어갔다는 신호입니다.

2, 6, 8번이 같은 register인 이유는 controller의 일부 설정에 정해진 변경 절차가 있기 때문입니다. `SWCTL`에 0을 써서 변경을 시작하고, 값을 바꾼 뒤 1을 써서 끝냅니다. 그리고 `SWSTAT`이 1이 되면 반영된 것입니다. `ddr_init()`은 이 절차를 세 번 거칩니다.

DRAM은 저장한 전하가 새므로 주기적으로 다시 채워야 하는데, 이 일을 refresh라고 합니다. SPL은 2번 앞에서 자동 refresh를 꺼 두었다가 9번까지 끝나면 다시 켭니다. 그리고 `PCTRL_0`에 1을 써서 CPU가 DRAM에 접근할 길을 엽니다.

그림에는 없지만 6번 앞에서 training 결과의 일부가 controller 설정에 더해집니다. 읽기와 쓰기를 바꾸는 간격(`DRAMTMG2`)과 rank를 바꾸는 간격(`RANKCTL`)입니다. rank는 함께 선택되는 DRAM 묶음입니다. 디버거로 읽은 이 두 값이 표와 달라도 고장이 아닙니다. 계산은 [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training#training-결과가-컨트롤러로-돌아간다)에 있습니다.

기다리는 코드는 아홉 곳 모두 이런 모양입니다.

```c
/* drivers/ddr/imx/imx8m/ddr_init.c, step 18 */
do {
	tmp = reg32_read(DDRC_DFISTAT(0));
} while ((tmp & 0x1) == 0x0);
```

횟수도 시간도 제한하지 않습니다. 응답이 없으면 오류를 찍지 못하고 영원히 돕니다. 처음에 본 조용한 화면은 이렇게 만들어집니다. inline ECC를 켠 보드에는 이런 루프가 더 있습니다.

## 응답을 하나씩 막아 보기

QEMU 11.2.0에는 `imx8mm-evk` 보드가 있지만 DRAM controller와 PHY는 없습니다. 읽으면 0이 나오고 쓴 값은 버려집니다. `fakeddr.py`는 CPU가 이 register에 접근할 때마다 QEMU를 세우고, 아홉 가지 응답을 대신 줍니다. 모든 접근은 즉시 끝납니다. clock이나 reset 문제로 register 접근 자체가 끝나지 않는 고장은 흉내 내지 않습니다. 파일과 빌드 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

SPL 소스는 고치지 않았고 설정 하나만 바꿨습니다. EVK의 SPL은 칩 안의 TCM(Tightly Coupled Memory)에서 실행되는데 QEMU에는 TCM이 없어서, 실행 주소를 `0x48000000`으로 옮겼습니다. 먼저 모든 응답을 주면 이렇게 됩니다.

```bash
python3 fakeddr.py spl-qemu/spl/u-boot-spl.bin 48000000 ok
```

```text
writes  waits at    for
     0  0x48002db8  1 DRAM PLL lock
   111  0x48008db0  2 SWSTAT.sw_done_ack
   311  0x48002db8  1 DRAM PLL lock
   318  0x48008f60  3 PMU message
   319  0x48008f7c  4 PMU message taken back
   330  0x48008f60  3 PMU message
   331  0x48008f7c  4 PMU message taken back
   342  0x48008f60  3 PMU message
   343  0x48008f7c  4 PMU message taken back
   347  0x48002db8  1 DRAM PLL lock
   354  0x48008f60  3 PMU message
   355  0x48008f7c  4 PMU message taken back
   955  0x480093f0  5 CalBusy
   964  0x4800974c  6 SWSTAT.sw_done_ack
   964  0x48009760  7 DFISTAT.dfi_init_complete
   969  0x480097b0  8 SWSTAT.sw_done_ack
   969  0x480097c4  9 STAT.operating_mode
result: no DDR access for 3 s, ddr_init() returned
PCTRL_0 (AXI port 0): 1
--- UART ---
U-Boot SPL 2024.04 (Dec 23 2026 - 04:28:03 +0900)
No pmic
WDT:   Started watchdog@30280000 with servicing every 1000ms (60s timeout)
SPL: failed to boot from all boot devices
### ERROR ### Please RESET the board ###
```

`writes`는 그때까지 감시한 register에 쓴 횟수입니다. 그림의 순서가 그대로 나옵니다.

- **3번과 4번은 네 번 반복됩니다.** 가짜 PMU가 training마다 `성공` 하나만 보내기 때문입니다. 실제 PMU가 중간 단계도 알리면 같은 루프를 더 여러 번 돕니다.
- **PLL은 세 번 나옵니다.** 코드는 3000 MT/s를 설정할 때마다 이미 같은 값이어도 PLL을 다시 맞춥니다. `ddr_init()`의 처음에 한 번, 3000 MT/s의 1D와 2D training 앞에서 한 번씩입니다. 400과 100 MT/s에서는 PLL을 거치지 않는 clock을 쓰므로 기다리지 않습니다.

마지막 오류는 다음 이미지를 담은 SD 카드를 연결하지 않아서 생긴 것이고 DRAM과는 관계없습니다.

이제 `ok` 자리에 번호를 넣어 그 응답만 막습니다. `ff`는 training 실패 메시지를 보내고, `fw`는 PHY에 복사한 firmware가 사라지게 합니다. DEBUG 빌드는 [아래](#pc를-볼-수-없으면-debug를-켭니다)에서 설명합니다.

| 막은 응답 | 멈춘 소스 | 기본 빌드의 UART | DEBUG 빌드의 마지막 진행 메시지 |
|---|---|---|---|
| 1 PLL | `clock_imx8mm.c:124` | 추가 출력 없음 | `DDRINFO: cfg clk` |
| 2 `SWSTAT` | `ddr_init.c:385` | 추가 출력 없음 | `DDRINFO: ddrc config done` |
| 3 메시지 | `ddrphy_utils.c:20` | 추가 출력 없음 | `DRAM PHY training for 3000MTS` |
| 4 거둠 | `ddrphy_utils.c:31` | 추가 출력 없음 | `DRAM PHY training for 3000MTS` |
| 5 `CalBusy` | `ddr_init.c:405` | 추가 출력 없음 | `DDRINFO: ddrphy config done` |
| 6 `SWSTAT` | `ddr_init.c:422` | 추가 출력 없음 | `DDRINFO:ddrphy calibration done` |
| 7 `DFISTAT` | `ddr_init.c:427` | 추가 출력 없음 | `DDRINFO:ddrphy calibration done` |
| 8 `SWSTAT` | `ddr_init.c:447` | 추가 출력 없음 | `DDRINFO:ddrphy calibration done` |
| 9 `STAT` | `ddr_init.c:453` | 추가 출력 없음 | `DDRINFO:ddrphy calibration done` |
| `ff` 실패 메시지 | 멈추지 않음 | `Training FAILED` 뒤 계속 진행 | `[PMU Major message = 0x000000ff]` |
| `fw` firmware 손실 | 멈추지 않음 | `check ddr_pmu_train_imem code fail=8192` 뒤 계속 진행 | `DDRINFO: ddrmix config done` |

표에서 두 가지가 보입니다. 첫째, 아홉 경우의 기본 UART 출력이 똑같습니다. **UART만 봐서는 구별할 수 없습니다.** 둘째, 실패를 알리는 두 검사는 SPL을 멈추지 않습니다. 이 두 경우는 [뒤에서](#실패했는데도-계속-가는-두-경우) 따로 봅니다. 먼저 조용히 멈춘 경우의 위치를 찾습니다.

## 멈춘 PC로 단계 찾기

JTAG 디버거가 있으면 가장 정확합니다. SPL이 멈춘 상태에서 CPU를 세우고 PC를 읽습니다. 이 빌드는 LTO(Link Time Optimization)로 `ddr_init()`과 PHY 함수 대부분을 `board_init_f()` 하나에 합칩니다. 그래서 심볼 이름만 보여 주는 도구에서는 `board_init_f`로만 나옵니다. gdb에 같은 빌드의 ELF를 읽혔다면 `bt`가 합쳐지기 전의 함수와 줄 번호를 펼쳐 줍니다. PC 값만 있다면 `addr2line -i`가 같은 일을 합니다.

`ddrwhere.py`는 여기에 소스를 읽는 일을 더합니다. `ddr_init()` 안에서 그 줄 위의 `Step` 주석과 마지막 `debug()` 문장을 찾아 줍니다. 이번에는 QEMU용이 아니라 EVK 설정 그대로 빌드한 SPL의 ELF에 주소를 넣었습니다.

```bash
python3 ddrwhere.py spl-board/spl/u-boot-spl 0x7e9f60 0x7ea760 0x7e2b18 0x7e3db8
```

```text
0x7e9f60
  poll_pmu_message_ready         ddrphy_utils.c:20  reg = reg32_read(IP2APB_DDRPHY_IPS_BASE_ADDR(0) + ddrphy_addr_remap(0xd0004));
  get_mail                       ddrphy_utils.c:41  poll_pmu_message_ready();
  wait_ddrphy_training_complete  ddrphy_utils.c:93  mail = get_mail();
  ddr_cfg_phy                    ddrphy_train.c:65  ret = wait_ddrphy_training_complete();
  ddr_init                       ddr_init.c:394  ret = ddr_cfg_phy(dram_timing);
  step : Step8 ~ Step13: Start PHY initialization and training by
  debug: DDRINFO:ddrphy config start
  spl_dram_init                  spl.c:54  ddr_init(&dram_timing);
  board_init_f                   spl.c:141  spl_dram_init();
0x7ea760
  ddr_init                       ddr_init.c:427  tmp = reg32_read(DDRC_DFISTAT(0));
  step : Step18: Polling DFISTAT.dfi_init_complete = 1
  debug: DDRINFO:ddrphy calibration done
  spl_dram_init                  spl.c:54  ddr_init(&dram_timing);
  board_init_f                   spl.c:141  spl_dram_init();
0x7e2b18
  hang                           hang.c:33  for (;;)
  no ddr_init() here: run this again with the return addresses on the stack
0x7e3db8
  fracpll_configure              clock_imx8mm.c:124  while (!(readl(pll_base) & LOCK_STATUS))
  dram_pll_init                  clock_imx8mm.c:136  fracpll_configure(ANATOP_DRAM_PLL, pll_val);
  no ddr_init() here: run this again with the return addresses on the stack
```

- **첫째**는 PMU 메시지, **둘째**는 `DFISTAT`을 기다리는 자리입니다.
- **셋째**는 `hang()`이라 이 주소만으로는 누가 멈췄는지 모릅니다. 디버거의 backtrace에서 복귀 주소를 골라 다시 넣습니다.
- **넷째**는 1번, PLL입니다. 이 빌드에서 PLL 함수는 합쳐지지 않고 따로 남기 때문에 `ddr_init()`이 나오지 않습니다. `fracpll_configure`와 `clock_imx8mm.c:124`가 보이면 1번입니다.

PC는 루프 안의 어느 명령이든 됩니다. **ELF는 보드에 올린 이미지와 같은 빌드에서 나온 것**이어야 합니다. 다시 빌드하면 주소가 바뀝니다. 도구가 소스를 읽어 줄을 보여 주므로 소스도 빌드할 때 그대로여야 합니다.

PC만으로 알 수 없는 것도 있습니다. 네 번의 training은 같은 루프를 쓰므로 3번이나 4번에서 멈췄을 때 몇 번째 training인지는 나오지 않습니다. 이때는 아래의 DEBUG 출력에서 `DRAM PHY training for`가 몇 번 나왔는지 셉니다. PC가 아홉 루프 밖의 register 접근 명령에 머물러 있다면 응답 대기가 아니라 접근 자체가 끝나지 않은 것일 수 있습니다. 번호 표 대신 그 명령이 접근하던 주소부터 봅니다.

단계를 찾았으면 [응답 아홉 가지의 표](#spl이-기다리는-응답-아홉-가지)에서 주소를 골라 그 register를 읽어 봅니다. CPU가 이미 반복해서 읽던 주소라 안전하게 볼 수 있습니다. 다른 DDR register는 아직 clock이나 reset이 준비되지 않았을 수 있으므로 함부로 읽지 않습니다.

### PC를 볼 수 없으면 DEBUG를 켭니다

JTAG이 없으면 진행 메시지를 켭니다. `Training FAILED`는 `printf()`라서 늘 나오지만, 진행 상황은 모두 `debug()`입니다. `debug()`는 그 파일을 컴파일할 때 `DEBUG`가 정의되어 있어야 출력합니다. 필요한 파일은 셋이고, 소스를 고치지 않고 `make`에 넘길 수 있습니다.

| 파일 | 켜면 보이는 것 |
|---|---|
| `ddr_init.c` | `DDRINFO:` 단계 표시 |
| `ddrphy_train.c` | `DRAM PHY training for 3000MTS`처럼 시작한 속도 |
| `ddrphy_utils.c` | PMU가 보낸 메시지 값(`0x07` 성공, `0xff` 실패)과 `Training PASS` |

```bash
sh build.sh u-boot spl-debug imx8mm_evk_defconfig spl/u-boot-spl.bin \
  CFLAGS_ddr_init.o=-DDEBUG CFLAGS_ddrphy_train.o=-DDEBUG CFLAGS_ddrphy_utils.o=-DDEBUG
```

이 명령은 실험용 SPL만 만듭니다. 실제 보드에서는 평소 이미지를 만드는 `make` 명령 끝에 `CFLAGS_`로 시작하는 세 변수를 붙입니다. SPL 바이너리는 552 B 커졌습니다.

한계도 있습니다. 앞의 표처럼 3번과 4번, 그리고 6번부터 9번까지는 마지막 줄이 같습니다. 3번과 4번은 둘 다 PMU와 메시지를 주고받는 중이므로 볼 곳도 같습니다. 실제 PMU가 중간 메시지를 보낸다면 마지막 줄은 마지막으로 받은 메시지입니다. `DDRINFO:ddrphy calibration done`에서 멈췄다면 네 루프 앞에 `debug()`를 하나씩 넣어야 나눌 수 있습니다.

## 단계를 찾은 다음 볼 것

기다리는 응답을 찾았으면 **그 직전에 SPL이 한 일**부터 봅니다. 응답할 쪽이 준비되지 않았을 가능성을 먼저 지우는 방법입니다. 아래 표는 코드에서 각 대기 바로 앞에 있는 설정을 고른 점검 순서이며, 고장 통계나 실제 보드에서 재현한 원인 목록이 아닙니다.

| 멈춘 번호 | 먼저 볼 것 |
|---|---|
| 1 | PLL의 입력 clock. 속도 값이 목록에 없을 때는 1번에서 멈추지 않습니다(아래 clock) |
| 2 | controller의 clock과 reset, `ddrc_cfg` 표 |
| 3, 4 | firmware 네 파일이 이미지에 들어갔는지([확인 방법](#firmware-손실)), DRAM 전원, 어느 속도의 training인지 |
| 5 | `ddrphy_cfg`와 `ddrphy_pie` 표가 끝까지 쓰였는지 |
| 6, 7, 8 | PHY 설정이 끝까지 쓰였는지, 두 표의 속도 설정이 맞는지 |
| 9 | `ddrc_cfg`의 DRAM 종류와 초기화 설정 |
| `Training FAILED` | DRAM 부품과 표가 맞는지, 전압, 배선 |

표를 고치기 전에 표 밖의 두 가지를 확인합니다.

**전압.** EVK 코드는 PMIC에 `0x1C`를 써서 전원 `VDD_DRAM`을 0.95 V로 올리려 합니다. 소스 주석은 3000 MT/s를 위한 값이라고 설명합니다. 하지만 `No pmic`이 나왔다면 이 쓰기는 일어나지 않았습니다. v2024.04의 코드는 `pca9450@25`라는 이름을 찾는데 EVK의 디바이스 트리에는 `pmic@4b`만 있습니다. 그 노드는 다른 회사의 PMIC(`rohm,bd71847`)이고 SPL에는 그 드라이버가 켜져 있지 않아서, 이름만 고쳐도 결과는 같습니다. 그런데 코드는 설정을 건너뛰고도 정상처럼 지나갑니다. 코드에 전압 설정이 있다고 믿지 말고 보드에서 직접 잽니다.

**clock.** `ddrphy_init_set_dfi_clk()`는 정해진 속도만 압니다. 목록에 없는 값을 주면 오류 없이 돌아오고 clock은 이전 상태로 남습니다. 예를 들어 `fsp_msg`에 3100을 적으면 1번에서 멈추지도 않고 틀린 clock으로 다음 단계에 갑니다. 목록에 있다고 끝도 아닙니다. 2800은 목록에 있지만 i.MX8M Mini의 PLL 표에는 700 MHz가 없습니다. 그래서 `No matched freq table 700000000`을 찍고 역시 clock을 바꾸지 않은 채 진행합니다. 새 속도를 쓸 때는 [이 함수의 목록](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/ddrphy_utils.c#L107)과 [`clock_imx8mm.c`의 두 표](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L54)를 함께 봅니다.

초기화는 끝났는데 값이 틀린다면 이 글의 단계 문제가 아닙니다. [Recipe 4-14의 증상 표](/blog/embedded/modern-recipes/part4-14-ddr-init-failure#증상으로-원인-좁히기)로 넘어갑니다.

## 실패했는데도 계속 가는 두 경우

지금까지는 멈춘 경우였습니다. 화면에 오류가 있는데도 SPL이 계속 간다면 여기를 봅니다.

### training 실패

`ff`를 주면 `ddr_init()`은 오류를 돌려주고 바로 빠져나옵니다. 그런데 EVK의 `spl_dram_init()`은 반환값을 확인하지 않습니다.

```text
result: no DDR access for 3 s, ddr_init() returned
PCTRL_0 (AXI port 0): 0
--- UART ---
U-Boot SPL 2024.04 (Dec 23 2026 - 04:28:03 +0900)
No pmic
Training FAILED
WDT:   Started watchdog@30280000 with servicing every 1000ms (60s timeout)
SPL: failed to boot from all boot devices
### ERROR ### Please RESET the board ###
```

`PCTRL_0`이 0이므로 DRAM으로 가는 길은 열리지 않았습니다. 그래도 SPL은 다음 단계로 가서 DRAM 주소 `0x42200000`에 heap을 만들고 0으로 채웁니다. QEMU의 DRAM은 초기화 없이도 되므로 여기서는 통과했습니다. 실제 보드에서 이때 어떤 일이 생기는지는 이 실험으로 알 수 없습니다. 분명한 것은 뒤에 나온 오류가 진짜 원인이 아니라는 점입니다. 새 보드라면 반환값부터 확인하게 고칩니다.

```diff title="check-ddr-init.patch"
--- a/board/freescale/imx8mm_evk/spl.c
+++ b/board/freescale/imx8mm_evk/spl.c
@@ -51,7 +51,10 @@ int spl_board_boot_device(enum boot_device boot_dev_spl)
 
 static void spl_dram_init(void)
 {
-	ddr_init(&dram_timing);
+	if (ddr_init(&dram_timing)) {
+		printf("DRAM init failed\n");
+		hang();
+	}
 }
 
 void spl_board_init(void)
```

고친 SPL에 같은 실패를 주면 원인에서 멈춥니다.

```text
Training FAILED
DRAM init failed
### ERROR ### Please RESET the board ###
```

반환값을 확인하는 보드도 있습니다. Toradex Verdin i.MX8M Plus는 실패하면 메모리 구성을 바꿔 다시 시도합니다. 다만 두 번째도 실패하면 메시지만 찍고 계속 진행합니다.

### firmware 손실

`fw`의 숫자는 복사한 뒤 다시 읽어 비교했을 때 틀린 word 수입니다. 이 검사는 메시지만 찍고 오류를 돌려주지 않습니다. 가짜 PMU는 firmware 없이도 성공이라고 답하므로 끝까지 갔습니다.

firmware는 U-Boot 소스에 들어 있지 않습니다. NXP의 `firmware-imx` 패키지에서 `lpddr4_pmu_train_1d_imem.bin`을 비롯한 네 파일을 받아 빌드 폴더에 넣으면, U-Boot의 이미지 묶음 도구인 binman이 SPL 뒤에 붙입니다. 빠졌으면 빌드가 `missing external blobs`로 실패합니다. `BINMAN_ALLOW_MISSING=1`을 주면 경고만 남기고 firmware 길이가 0인 이미지가 만들어지므로, 보드에 올리기 전에 빌드 로그를 확인합니다. SPL이 이 파일을 찾는 방법은 [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training#spl은-firmware-위치를-어떻게-아나)에 있습니다.

더 조심할 경우는 firmware가 **처음부터 없을 때**입니다. 앞의 `ok` 실행에는 NXP firmware가 없었고 SPL은 그 자리의 0을 복사했습니다. 복사한 값과 읽은 값이 모두 0이니 검사도 통과했습니다. binman으로 만든 이미지에서 firmware가 빠졌다면 길이가 0이라 비교할 것조차 없습니다. 즉 `code fail`이 없다고 firmware가 들어 있다는 뜻은 아닙니다. 실제 PMU에 실행할 코드가 없다면 3번에서 멈추는 상황부터 의심합니다.

## 초기화가 끝난 뒤 — ECC와 저장된 표

`PCTRL_0`을 연 뒤에도 두 가지 일이 남아 있습니다. DEBUG 빌드의 마지막 줄이 `DDRINFO: ddrmix config done`이라면 아홉 응답은 모두 지났고, 여기나 그 뒤에서 멈춘 것입니다.

하나는 ECC(Error Correcting Code) 준비입니다. ECC 메모리는 데이터와 함께 검사 값을 저장합니다. 전원을 켠 직후에는 검사 값이 데이터와 맞지 않아 읽기만 해도 오류로 보일 수 있으므로, 먼저 전체를 한 번 씁니다. `ddr_init()`은 이 일을 `board_dram_ecc_scrub()`에 맡기는데 기본 함수는 비어 있습니다. i.MX8M Plus EVK처럼 inline ECC를 켤 수 있는 보드가 자기 함수로 바꿉니다. 이 단계는 메모리 크기만큼 쓰기를 하므로, ECC를 켠 뒤 부팅이 느려졌다면 여기를 봅니다.

다른 하나는 설정 저장입니다. `dram_config_save()`는 표와 training 결과를 칩 안의 SRAM에 복사합니다. 읽는 쪽은 U-Boot가 아니라 TF-A(Trusted Firmware-A)입니다. TF-A는 Linux가 절전에서 깨어날 때 이 표와 training 결과로 controller와 PHY를 다시 설정하고, 실행 중에 DRAM 속도를 바꿀 때는 `fsp_table`의 속도를 씁니다. 그래서 SPL의 표를 바꾸면 부팅뿐 아니라 **절전 복귀와 속도 전환도 달라집니다.** 주소와 형식은 [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training#저장해서-tf-a에-넘긴다)에 있습니다.

## DRAM이 열린 뒤의 시험 범위

멈춘 곳을 고쳐 U-Boot 명령줄까지 왔다면 `mtest`로 첫 확인을 합니다. 여기서부터는 보드가 바뀌어 QEMU의 `virt`를 씁니다. QEMU가 이미 쓸 수 있는 메모리를 주기 때문에, 이 보드의 `dram_init()`은 register를 하나도 쓰지 않고 디바이스 트리에서 주소와 크기만 읽습니다.

```text
=> fdt addr ${fdtcontroladdr}
Working FDT set to 7e595d90
=> fdt print /memory@40000000
memory@40000000 {
	reg = <0x00000000 0x40000000 0x00000000 0x40000000>;
	device_type = "memory";
};
```

시작 주소도 크기도 `0x40000000`(1 GB)입니다. 하지만 전체를 시험하면 안 됩니다. 실행 중인 U-Boot가 DRAM 위쪽에 있습니다. `bdinfo`에서 필요한 줄만 보면 이렇습니다.

```text
=> bdinfo
-> start    = 0x0000000040000000
-> size     = 0x0000000040000000
relocaddr   = 0x000000007f6d6000
 reserved[0]	[0x7d591000-0x7fffffff], 0x02a6f000 bytes flags: 0
sp start    = 0x000000007e595d80
```

`relocaddr`만 보고 그 아래를 모두 쓰면 stack과 디바이스 트리를 덮습니다. `reserved[0]`의 시작인 `0x7d591000`보다 아래에서 끝나야 합니다. 여유를 두고 `0x7d000000`까지 시험합니다.

```text
=> mtest 0x40000000 0x7d000000 0 1
Testing 40000000 ... 7d000000:
Iteration:      1Pattern 0000000000000000  Writing...            Reading...
Tested 1 iteration(s) with 0 errors.
```

경계를 넘겨 `mtest 0x7f000000 0x80000000 0 1`을 실행하면 `Writing...`에서 출력이 끊기고 프롬프트가 돌아오지 않습니다. DRAM 불량이 아니라 `mtest`가 자기 코드를 덮어쓴 것입니다. 실제 보드에서는 OP-TEE처럼 다른 firmware가 쓰는 영역도 빼야 합니다.

나머지 인자는 시작 pattern과 반복 횟수입니다. **숫자는 모두 16진수**라서 마지막에 `10`을 쓰면 열 번이 아니라 열여섯 번 돕니다.

```text
=> mtest 0x40000000 0x40100000 0 10
...
Tested 16 iteration(s) with 0 errors.
```

`mtest`는 word마다 1씩 커지는 값을 쓰고 나중에 다시 읽습니다. 값이 모두 달라서, 두 주소가 모두 검사 구간 안에 있으면 같은 칸을 가리키는 고장도 드러납니다. 다만 주소 핀이 칩 하나에서만 끊기면, 그 칩이 맡은 비트가 두 주소에서 같아 놓칠 수 있습니다. 시험마다 놓치는 고장은 [Recipe 4-14](/blog/embedded/modern-recipes/part4-14-ddr-init-failure)에서 비교합니다. 짝수 번째 반복에서는 pattern을 뒤집고 1씩 줄입니다. 다만 상온에서 한 번 통과했다고 여유가 충분하다는 뜻은 아닙니다. 오래 돌리는 시험은 [BSP Ch 5](/blog/embedded/bsp/chapter05-ddr-params#ddr-stress-test)에, 배선 고장을 찾는 pattern은 [Recipe 4-14](/blog/embedded/modern-recipes/part4-14-ddr-init-failure#address-test--0번-셀을-빼먹지-않기)에 있습니다.

## 전체 코드로 재현하기

macOS에서 `aarch64-elf-gcc` 16.2.0, GNU make, QEMU 11.2.0으로 실행했습니다. Linux에서는 `MAKE=make`와 `CROSS_COMPILE=aarch64-linux-gnu-`처럼 가진 도구 이름을 환경 변수로 넘기면 되도록 했지만, 실행해 보지는 않았습니다. NXP firmware는 필요 없습니다.

<details>
<summary>build.sh — U-Boot를 별도 폴더에 빌드</summary>

```bash title="build.sh"
#!/bin/sh
# usage: [CONFIG="scripts/config options"] build.sh SOURCE OUT DEFCONFIG TARGET [make arguments]
set -e
src=$(cd "$1" && pwd) defconfig=$3 target=$4
mkdir -p "$2"
out=$(cd "$2" && pwd)
shift 4
export CROSS_COMPILE=${CROSS_COMPILE:-aarch64-elf-} PATH="$PWD/venv/bin:$PATH"
make=${MAKE:-gmake}
# Mach-O linkers reject the unresolved Python symbols in U-Boot's pylibfdt.
[ "$(uname)" = Darwin ] && set -- "$@" HOSTLDFLAGS="-undefined dynamic_lookup"
$make -s -C "$src" O="$out" "$defconfig"
# These only affect host tools: they would need an OpenSSL with the ENGINE API.
"$src/scripts/config" --file "$out/.config" -d TOOLS_LIBCRYPTO -d TOOLS_KWBIMAGE \
  -d TOOLS_MKEFICAPSULE $CONFIG
$make -s -C "$src" O="$out" olddefconfig
$make -s -C "$src" O="$out" -j4 "$@" "$target" 2>"$out.log" ||
  { tail -n 20 "$out.log"; exit 1; }
```

</details>

<details>
<summary>fakeddr.py — QEMU에서 DDR controller와 PHY 역할을 하는 스크립트</summary>

```python title="fakeddr.py"
#!/usr/bin/env python3
"""Run a real i.MX8MM SPL in QEMU and play the DDR controller and PHY.

usage: fakeddr.py u-boot-spl.bin LOAD_ADDRESS CASE
CASE: ok, 1-9 (never give that answer), ff (training fails), fw (firmware lost)

QEMU's imx8mm-evk has no DDR controller: reads return 0, writes are dropped.
This script stops the CPU at every access to those registers through QEMU's
gdbstub and does the access itself. It models no DRAM and no timing, only the
answers that ddr_init() waits for.
"""
import re, socket, subprocess, sys, tempfile, time

PLL, CHIP_ID = 0x30360050, 0x30360800
DDRC, PHY, SUBSYS = 0x3D400000, 0x3C000000, 0x3D000000
ACK = PHY + 4 * 0xD0031
STUCK = 200                     # this many identical reads in a row: stuck


class FakeDdr:
    """Everything reads back as written, except what ddr_init() polls."""
    def __init__(self, case):
        self.case, self.mem, self.mail = case, {}, []

    def write(self, addr, value):
        self.mem[addr] = value
        reg = (addr - PHY) // 4
        if reg == 0xD0099 and value == 0:           # firmware started
            self.mail = [0xFF if self.case == "ff" else 0x07]
        elif reg == 0xD0031 and value == 0:         # SPL took the message
            self.mail = self.mail[1:]

    def wait(self, addr):
        """(number in the figure, name, polled bit, bit value that ends the wait)"""
        reg, dfimisc = (addr - PHY) // 4, self.mem.get(DDRC + 0x1B0, 0)
        if addr == PLL:
            return 1, "DRAM PLL lock", 31, 1
        if addr == DDRC + 0x324:
            number = 8 if dfimisc & 1 else 6 if dfimisc >> 5 & 1 else 2
            return number, "SWSTAT.sw_done_ack", 0, 1
        if reg == 0xD0004:
            return (3, "PMU message", 0, 0) if self.mem.get(ACK, 1) else \
                   (4, "PMU message taken back", 0, 1)
        if reg == 0x20097:
            return 5, "CalBusy", 0, 0
        if addr == DDRC + 0x1BC:
            return 7, "DFISTAT.dfi_init_complete", 0, 1
        if addr == DDRC + 0x004:
            return 9, "STAT.operating_mode", 0, 1

    def read(self, addr):
        if addr == CHIP_ID:
            return 0x00824110                       # i.MX8MM, revision 1.0
        if addr == PHY + 4 * 0xD0032:
            return self.mail[0]
        if waiting := self.wait(addr):
            number, _, bit, done = waiting
            return (done if self.case != str(number) else 1 - done) << bit
        return self.mem.get(addr, 0)


class Gdb:
    """The few gdb remote protocol commands we need."""
    def __init__(self, port):
        for _ in range(100):
            try:
                self.sock = socket.create_connection(("127.0.0.1", port))
                break
            except OSError:
                time.sleep(0.05)
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.buf = b""

    def send(self, text):
        self.sock.sendall(b"$%s#%02x" % (text.encode(), sum(text.encode()) & 255))

    def reply(self, timeout=None):
        self.sock.settimeout(timeout)
        while not (m := re.search(rb"\$([^#]*)#..", self.buf)):
            self.buf += self.sock.recv(4096)
        self.buf = self.buf[m.end():]
        self.sock.sendall(b"+")
        return m[1].decode()

    def ask(self, text):
        self.send(text)
        return self.reply()

    def reg(self, n):                               # 0-30: x0-x30, 32: pc
        return int.from_bytes(bytes.fromhex(self.ask("p%x" % n)), "little")

    def set_reg(self, n, value):
        self.ask("P%x=%s" % (n, value.to_bytes(8, "little").hex()))

    def insn(self, addr):
        return int.from_bytes(bytes.fromhex(self.ask("m%x,4" % addr)), "little")

    def address(self, insn):
        """Address of a single ldr/str. Also updates its base register."""
        kind, size, rn = insn >> 24 & 0x3B, insn >> 30, insn >> 5 & 31
        assert kind in (0x38, 0x39), "not a single ldr/str: %#x" % insn
        base = self.reg(rn)
        if kind == 0x39:                            # [xN, #imm]
            return base + ((insn >> 10 & 0xFFF) << size)
        if insn >> 21 & 1:                          # [xN, xM] or [xN, wM, ext]
            index, option = self.reg(insn >> 16 & 31), insn >> 13 & 7
            if not option & 1:
                index &= 0xFFFFFFFF
                index -= (index >> 31 << 32) if option == 6 else 0
            return base + (index << (size if insn >> 12 & 1 else 0))
        step, mode = (insn >> 12 & 0x1FF ^ 0x100) - 0x100, insn >> 10 & 3
        if mode:                                    # [xN], #step or [xN, #step]!
            self.set_reg(rn, base + step)
        return base if mode == 1 else base + step


def run(gdb, dev):
    # Reads of the PLL and chip ID, all accesses to the controller, and the PHY
    # except its firmware memory (0x50000-0x5ffff), which would take minutes.
    for spec in ("Z3,%x,4" % CHIP_ID, "Z3,%x,4" % PLL, "Z4,%x,4000" % DDRC,
                 "Z4,%x,140000" % PHY, "Z4,%x,e80000" % (PHY + 0x180000),
                 "Z4,%x,4" % SUBSYS):
        assert gdb.ask(spec) == "OK"
    writes, last, same, wait = 0, None, 0, None
    print("writes  waits at    for")
    while same < STUCK:
        gdb.send("c")
        try:
            gdb.reply(timeout=3)
        except TimeoutError:
            print("result: no DDR access for 3 s, ddr_init() returned")
            break
        pc = gdb.reg(32)                            # stopped before the access
        insn = gdb.insn(pc)
        rt, addr = insn & 31, gdb.address(insn)
        if insn >> 22 & 1:
            value = dev.read(addr)
            gdb.set_reg(rt, value)
            same = same + 1 if (addr, value) == last else 0
            last = (addr, value)
            if waiting := dev.wait(addr):
                if wait and wait[1] != waiting[0]:
                    print("%6d  %#x  %d %s" % (writes, *wait))
                wait = pc, *waiting[:2]
        else:
            if wait:
                print("%6d  %#x  %d %s" % (writes, *wait))
            wait = None
            dev.write(addr, 0 if rt == 31 else gdb.reg(rt) & 0xFFFFFFFF)
            writes, last = writes + 1, None
        gdb.set_reg(32, pc + 4)                     # skip it, we did it
    else:
        print("result: stuck at pc=%#x" % pc)
    print("PCTRL_0 (AXI port 0): %d" % dev.mem.get(DDRC + 0x490, 0))


def main():
    spl, base, case = sys.argv[1], int(sys.argv[2], 16), sys.argv[3]
    if case not in ("ok", "ff", "fw", *"123456789"):
        sys.exit(__doc__)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    uart, junk = tempfile.NamedTemporaryFile(), tempfile.NamedTemporaryFile()
    cmd = ["qemu-system-aarch64", "-M", "imx8mm-evk", "-m", "2G", "-S",
           "-display", "none", "-monitor", "none", "-serial", "null",
           "-serial", "file:" + uart.name, "-gdb", "tcp:127.0.0.1:%d" % port,
           "-device", "loader,file=%s,addr=%#x,force-raw=on" % (spl, base),
           "-device", "loader,addr=%#x,cpu-num=0" % base]
    if case == "fw":                                # non-zero "firmware" after SPL
        junk.write(b"\xa5" * 98304)
        junk.flush()
        end = base + (len(open(spl, "rb").read()) + 3 & ~3)
        cmd += ["-device", "loader,file=%s,addr=%#x,force-raw=on" % (junk.name, end)]
    qemu = subprocess.Popen(cmd)
    try:
        run(Gdb(port), FakeDdr(case))
    finally:
        qemu.kill()
        qemu.wait()
    text = open(uart.name, errors="replace").read()
    print("--- UART ---")
    print("\n".join(l.rstrip() for l in text.splitlines() if l.strip()))


main()
```

</details>

<details>
<summary>ddrwhere.py — PC를 초기화 단계로 바꾸는 도구</summary>

```python title="ddrwhere.py"
#!/usr/bin/env python3
"""Tell which step of ddr_init() a halted PC belongs to.

usage: ddrwhere.py u-boot-spl PC [PC ...]
The ELF must come from the same build as the image on the board.
"""
import os, re, subprocess, sys

ADDR2LINE = os.environ.get("CROSS_COMPILE", "aarch64-elf-") + "addr2line"


def source(path):
    try:
        return open(path, errors="replace").read().splitlines()
    except OSError:
        return []


def above(lines, line, pattern):
    """Nearest match at or above a line, inside the same function."""
    for text in reversed(lines[:line]):
        if m := re.search(pattern, text):
            return m[1].strip().removesuffix("*/").strip()
        if text.startswith("{"):
            break
    return "-"


def where(elf, pc):
    out = subprocess.run([ADDR2LINE, "-f", "-i", "-e", elf, pc],
                         check=True, capture_output=True, text=True).stdout.split("\n")
    print(pc)
    found = False
    for func, place in zip(out[0::2], out[1::2]):     # innermost frame first
        path, _, line = place.partition(" ")[0].rpartition(":")
        if path.endswith(".h"):
            continue
        if not line.isdigit():
            print("  %-30s no line information" % func)
            continue
        lines, line = source(path), int(line)
        text = lines[line - 1].strip() if line <= len(lines) else "?"
        print("  %-30s %s:%d  %s" % (func, os.path.basename(path), line, text))
        if func == "ddr_init":
            found = True
            print("  step : " + above(lines, line, r"(?i)\b(step\s*\d+.*)"))
            print("  debug: " + above(lines, line, r'debug\("(.*?)\\n"'))
    if not found:
        print("  no ddr_init() here: run this again with the return addresses on the stack")


for arg in sys.argv[2:]:
    where(sys.argv[1], arg)
```

</details>

<details>
<summary>sweep.sh — 모든 경우를 차례로 실행</summary>

```bash title="sweep.sh"
# usage: sweep.sh BUILD_DIR      runs every case and names the place it stops
for n in 1 2 3 4 5 6 7 8 9 ff fw; do
  python3 fakeddr.py $1/spl/u-boot-spl.bin 48000000 $n > case-$n.txt
  pc=$(sed -n 's/^result: stuck at pc=//p' case-$n.txt)
  echo "== $n ${pc:-returned}: $(tail -n 1 case-$n.txt)"
  if [ -n "$pc" ]; then python3 ddrwhere.py $1/spl/u-boot-spl $pc | sed -n 2p; fi
done
```

</details>

파일을 한 폴더에 두고 소스와 Python 패키지를 준비합니다. `spl-qemu`는 실험용, `spl-board`는 EVK 설정 그대로인 빌드입니다.

```bash
git clone -q --depth 1 -b v2024.04 https://github.com/u-boot/u-boot.git
python3 -m venv venv
./venv/bin/pip install -q setuptools "swig<4.3" pyelftools pyyaml jsonschema

sh build.sh u-boot spl-board imx8mm_evk_defconfig spl/u-boot-spl.bin
export CONFIG="--set-val SPL_TEXT_BASE 0x48000000"
sh build.sh u-boot spl-qemu imx8mm_evk_defconfig spl/u-boot-spl.bin
sh sweep.sh spl-qemu
```

`sweep.sh`는 경우마다 멈춘 PC와 UART의 마지막 줄, 소스 위치를 출력합니다. 앞의 두 경우만 옮기면 이렇습니다.

```text
== 1 0x48002db8: No pmic
  fracpll_configure              clock_imx8mm.c:124  while (!(readl(pll_base) & LOCK_STATUS))
== 2 0x48008db0: No pmic
  ddr_init                       ddr_init.c:385  tmp = reg32_read(DDRC_SWSTAT(0));
```

DEBUG 빌드는 `CONFIG`를 export한 같은 셸에서 앞의 명령으로 `spl-debug`를 만든 뒤 `sh sweep.sh spl-debug`로 돌립니다. 반환값을 확인하는 패치와 `virt` 보드는 이어서 시험합니다.

```bash
git -C u-boot apply ../check-ddr-init.patch
sh build.sh u-boot spl-checked imx8mm_evk_defconfig spl/u-boot-spl.bin
python3 fakeddr.py spl-checked/spl/u-boot-spl.bin 48000000 ff

CONFIG="-e CMD_MEMTEST" sh build.sh u-boot virt qemu_arm64_defconfig u-boot.bin
qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G -nographic -nic none -bios virt/u-boot.bin
```

## 정리

- `ddr_init()`은 아홉 가지 응답을 시간 제한 없이 기다립니다. 아홉 루프 중 어디서 멈추든 이 EVK 빌드의 기본 UART 출력은 같습니다.
- 멈춘 PC가 있으면 같은 빌드의 ELF로 단계를 찾습니다. 없으면 파일 셋에 `DEBUG`를 켭니다.
- 멈추지 않는 실패도 있습니다. EVK 코드는 `ddr_init()`의 반환값을 버리므로 새 보드에서는 확인을 넣습니다.
- 단계를 찾았으면 그 직전에 설정한 것을 봅니다. 표를 고치기 전에 전압과 clock을 먼저 확인합니다.
- `mtest`는 `bdinfo`의 `reserved` 영역 아래에서만 돌립니다.

## 다음 장 예고

DRAM이 열리면 SPL은 다음 이미지를 그곳에 올립니다. 이 글의 실험이 마지막에 `failed to boot from all boot devices`로 끝난 자리가 바로 그 단계입니다. [Ch 10](/blog/embedded/bootloader/chapter10-storage-boot)에서는 U-Boot 프롬프트까지 온 다음 저장 장치에서 커널을 읽는 과정을 다룹니다. `load`가 실패하면 다섯 단계 가운데 어디서 멈췄는지 찾습니다.

## 근거 자료

U-Boot는 v2024.04, TF-A는 v2.15.0의 소스입니다.

- 초기화 순서와 대기: [`ddr_init()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx8m/ddr_init.c#L314)(314~472행), [PLL lock 대기](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L124), [`SWCTL`로 변경을 시작하고 끝내는 주석](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/imx8m/ddr_init.c#L29)(29~93행)
- PHY와 PMU: [`ddr_cfg_phy()`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/ddrphy_train.c#L12), [메시지 대기와 속도별 clock](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/ddrphy_utils.c#L15)(15~174행), [firmware 복사와 검사, 설정 저장](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/imx/phy/helper.c#L43)(43~228행)
- 1D와 2D training의 차이: 같은 메시지 규약을 쓰는 [TF-A의 Layerscape PHY 드라이버](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/drivers/nxp/ddr/phy-gen2/phy.c#L2053)(2053~2130행)
- EVK 보드 코드: [`spl.c`의 전압 설정과 `spl_dram_init()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mm_evk/spl.c#L52)(52~144행), [`lpddr4_timing.c`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mm_evk/lpddr4_timing.c), [`struct dram_timing_info`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/include/asm/arch-imx8m/ddr.h#L685), [PMIC의 전압 단계](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/power/regulator/pca9450.c#L72), [firmware를 받는 방법](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/nxp/imx8mm_evk.rst)
- 반환값을 확인하는 보드: [Verdin i.MX8M Plus](https://github.com/u-boot/u-boot/blob/v2024.04/board/toradex/verdin-imx8mp/spl.c#L33)(33~52행)
- ECC: [i.MX8M Plus EVK의 `board_dram_ecc_scrub()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mp_evk/lpddr4_timing.c#L2022), [검사 값을 먼저 채우는 이유를 적은 Arria 10 드라이버](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/ddr/altera/sdram_arria10.c#L196)
- 절전 복귀: [TF-A의 `dram_exit_retention()`](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/plat/imx/imx8m/ddr/dram_retention.c)
- 실행 중 속도 전환: [TF-A의 `dram_dvfs_handler()`](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/plat/imx/imx8m/ddr/dram.c)
- 메모리 시험: [`mtest`](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/mem.c#L1002)(1002~1140행), [`virt`의 `dram_init()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/emulation/qemu-arm/qemu-arm.c#L125)
- QEMU: [i.MX8M Mini EVK 문서](https://www.qemu.org/docs/master/system/arm/imx8m.html)

## 관련 항목

- [Ch 22: 디버깅](/blog/embedded/bootloader/chapter22-debugging) — JTAG 연결과 `debug()` 출력 등 부트로더 전반의 디버깅
- [Ch 24: SPL 내부 구조](/blog/embedded/bootloader/chapter24-spl-deep) — DRAM이 없는 동안 SPL의 코드와 stack이 있는 곳
- [Ch 26: DDR training 깊이](/blog/embedded/bootloader/chapter26-ddr-training) — 3번과 4번 응답 안에서 일어나는 일
- [BSP Ch 5: DDR 매개변수 결정](/blog/embedded/bsp/chapter05-ddr-params) — 표를 새 DRAM 부품에 맞춰 만들 때
- [Recipe 4-14: DDR 초기화 실패 진단](/blog/embedded/modern-recipes/part4-14-ddr-init-failure) — 초기화는 끝났지만 값이 틀릴 때
