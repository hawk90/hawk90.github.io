---
title: "CXL Link Training 디버깅 — LTSSM 상태와 Protocol Analyzer 활용"
slug: "tools/debugging/embedded/chapter08-cxl-link-debug"
date: 2026-06-18T09:01:00
description: "CXL 디바이스가 안 보일 때 링크, CXL 협상, 속도·폭, 커널 등록을 차례로 판정합니다. lspci 값을 읽는 법, LTSSM 상태별로 볼 곳, protocol analyzer로 잡을 것을 정리하고 판정 스크립트를 QEMU에서 돌려 봅니다."
series: "Embedded Debugging"
seriesOrder: 8
tags: [cxl, link-training, ltssm, protocol-analyzer, debugging]
draft: false
topics: ["tools", "tools/debugging"]
---

CXL 메모리 카드를 꽂았는데 메모리가 늘지 않습니다. `cxl list`는 일치하는 디바이스가 없다는 경고 한 줄과 빈 목록만 보여 줍니다. 카드가 죽었는지, 링크가 안 올라왔는지, 링크는 올라왔는데 CXL이 아니라 일반 PCIe로 붙었는지, 드라이버만 빠졌는지가 모두 같은 증상으로 보입니다.

CXL(Compute Express Link)은 PCIe의 물리 계층을 빌려 쓰는 연결 방식입니다. 그래서 PCIe 링크가 올라오는 것만으로는 부족하고, 그 과정에서 양쪽이 CXL로 동작하기로 합의해야 합니다.

CXL 링크에는 세 가지 프로토콜이 흐릅니다. CXL.io는 PCIe처럼 디바이스를 찾고 설정하는 데 쓰고, CXL.mem은 호스트가 디바이스의 메모리를 읽고 쓰는 데, CXL.cache는 디바이스가 호스트 메모리를 캐시하는 데 씁니다. CXL.io는 항상 있으므로, CXL로 붙었는지는 Cache나 Mem이 켜졌는지로 구분합니다. 디바이스 종류별 조합은 [Modern Embedded Recipes 11-15](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl)에 있습니다.

이 장은 원인을 네 질문으로 가릅니다. 순서대로 답하면 처음으로 "아니오"가 나온 곳이 고칠 자리입니다.

![CXL 디바이스가 안 보일 때의 네 질문 — 링크가 올라왔나, CXL로 협상됐나, 속도와 폭이 기대값인가, 커널에 등록됐나를 차례로 묻고, 아니오가 나온 단계마다 볼 곳이 다르다](/images/blog/debugging/embedded/diagrams/ch08-cxl-triage.svg)

:::tldr
판정은 디바이스가 아니라 **포트** 쪽에서 합니다. 포트의 `DLActive`가 `-`면 링크가 없는 것이니 LTSSM 상태를 봅니다. `DLActive+`인데 Flex Bus 상태(`FBSta`)의 Cache와 Mem이 모두 `-`면 PCIe로만 붙은 것입니다. 속도와 폭은 양쪽 능력의 최솟값과 비교합니다. 여기까지 정상인데 `cxl list`가 비면 `cxl_acpi` 모듈과 CEDT를 봅니다.
:::

앞 장까지는 MCU 안쪽을 디버거로 봤습니다. 이 장과 다음 장은 Linux가 도는 호스트에서 PCIe 너머의 디바이스를 봅니다. PCIe의 bus 번호와 열거(enumeration)가 낯설다면 [Bootloader Internals Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)를 먼저 읽는 편이 좋습니다.

## 이 장의 근거와 한계

명령 출력은 모두 QEMU의 CXL 에뮬레이션에서 받았습니다.

| 항목 | 값 |
|------|-----|
| 에뮬레이터 | QEMU 11.2.0, `-M virt,cxl=on`, TCG(CPU를 소프트웨어로 흉내 내는 방식) |
| 게스트 | Debian 13.8 arm64, 커널 6.12.122+deb13-arm64 |
| 도구 | pciutils 3.13.0, cxl-cli 81, Python 3.13.5 |

포트 네 개에 서로 다른 것을 꽂았습니다. CXL 부분의 옵션입니다.

```bash
qemu-system-aarch64 -M virt,gic-version=3,cxl=on -cpu max -smp 3 -m 2g,maxmem=8g,slots=4 ... \
  -object memory-backend-ram,id=vmem0,share=on,size=256M \
  -object memory-backend-ram,id=vmem2,share=on,size=256M \
  -object memory-backend-file,id=lsa0,share=on,mem-path=lsa0.raw,size=256M \
  -object memory-backend-file,id=lsa2,share=on,mem-path=lsa2.raw,size=256M \
  -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
  -device cxl-rp,port=0,x-256b-flit=off,bus=cxl.1,id=rp0,chassis=0,slot=2 \
  -device cxl-rp,port=1,x-256b-flit=off,bus=cxl.1,id=rp1,chassis=0,slot=3 \
  -device cxl-rp,port=2,x-256b-flit=off,bus=cxl.1,id=rp2,chassis=0,slot=4,x-speed=16,x-width=8 \
  -device cxl-rp,port=3,x-256b-flit=off,bus=cxl.1,id=rp3,chassis=0,slot=5 \
  -device cxl-type3,bus=rp0,volatile-memdev=vmem0,lsa=lsa0,id=cxl-vmem0,sn=0x5 \
  -device cxl-type3,bus=rp2,volatile-memdev=vmem2,lsa=lsa2,id=cxl-vmem2,sn=0x6 \
  -device virtio-rng-pci,bus=rp3,id=rng3 \
  -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G
```

| 포트 | 꽂은 것 | 보려는 것 |
|------|---------|-----------|
| `0c:00.0` | CXL 메모리 디바이스 | 정상 |
| `0c:01.0` | 없음 | 빈 슬롯 |
| `0c:02.0` | 같은 디바이스, 포트를 16 GT/s x8로 제한 | 느리지만 정상 |
| `0c:03.0` | virtio 난수 디바이스 | CXL이 아닌 PCIe 카드 |

`cxl-rp`가 root port(CPU 쪽 끝의 PCIe 포트)이고, `cxl-type3`가 메모리 확장용 CXL 디바이스입니다. `lsa`는 디바이스가 설정을 저장하는 영역(Label Storage Area), `cxl-fmw`는 CXL 메모리에 내줄 호스트 주소 구간입니다. 설치부터 따라 하려면 [Modern Embedded Recipes의 QEMU CXL 글](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)을 봅니다.

**QEMU는 링크 training을 흉내 내지 않습니다.** 링크는 처음부터 올라와 있고, 뒤에서 볼 CXL 협상 결과도 소스에 적힌 고정값입니다. 그래서 이 출력은 값을 읽는 법과 스크립트의 동작을 보여 줄 뿐, 실물 링크가 어떻게 실패하는지 보여 주는 증거가 아닙니다. 실물에서 일어나는 일은 CXL 4.0 명세와 Linux 커널 소스로 설명하고, protocol analyzer 캡처는 하지 않았습니다.

## 링크는 어떤 순서로 올라오나

LTSSM(Link Training and Status State Machine)은 PCIe 링크를 연결하는 상태 머신입니다. 포트와 디바이스는 전원이 들어오면 짧은 training 패턴(ordered set)을 주고받으며 아래 순서로 나아갑니다. L0가 데이터를 주고받는 정상 상태입니다.

![링크 training에서 CXL이 결정되는 지점 — Detect, Polling, Configuration을 지나 2.5 GT/s의 L0에 닿고 8 GT/s 이상으로 올라간다. CXL 협상은 Configuration에서 끝나며, 협상이 어긋나거나 8 GT/s에 못 미치면 Detect로 돌아간다](/images/blog/debugging/embedded/diagrams/ch08-cxl-training.svg)

그림에서 볼 곳은 Configuration입니다. PCIe로 쓸지 CXL로 쓸지를 여기서 정합니다. PCIe의 alternate protocol negotiation(PCIe가 아닌 규약으로 바꿔 쓰자는 협상)을 이용하며, 두 단계로 나뉩니다.

1. **Phase 1:** 포트가 modified TS1이라는 패턴으로 할 수 있는 CXL 기능을 알리고, 디바이스도 자기가 켜고 싶은 기능을 같은 패턴으로 답합니다.
2. **Phase 2:** 포트가 modified TS2로 최종 결정을 보내고, 디바이스가 같은 값을 되돌려 확인합니다.

명세의 규칙 세 가지가 디버깅 방법을 바꿉니다.

- **CXL은 8 GT/s 이상에서만 동작합니다.** CXL로 합의했는데 8 GT/s에 닿지 못하면 링크는 느리게 올라오는 것이 아니라 Detect로 돌아갑니다. "일단 Gen1(2.5 GT/s)로 낮춰 보자"는 PCIe의 흔한 시험이 CXL에서는 멀쩡한 카드도 실패하게 만들 수 있습니다.
- **Phase 2 확인이 어긋나도 Detect로 돌아갑니다.** 밖에서는 "카드를 못 찾는" 증상과 비슷해 보입니다. 다만 포트에 오류 비트가 남아 구분할 수 있습니다.
- **재훈련으로는 다시 협상하지 않습니다.** CXL이 동작할 수 있는 속도와 폭 안에서는, Recovery를 거쳐 속도가 바뀌어도 이미 정한 모드를 유지하도록 정해져 있습니다. 포트의 Flex Bus 설정을 바꿨다면 Detect부터 다시 시작해야 반영됩니다.

## 질문 1 — 링크가 올라왔나

`lspci -vvv`를 root 권한으로 실행하고 **포트**의 `LnkSta`(Link Status)를 봅니다. 정상 포트와 빈 포트입니다. 관련 없는 줄은 `...`로 줄였습니다.

```text
$ lspci -vvv -s 0c:00.0
		LnkCap:	Port #0, Speed 64GT/s, Width x32, ASPM L0s, Exit Latency L0s <64ns
			ClockPM- Surprise- LLActRep+ BwNot+ ASPMOptComp-
		...
		LnkSta:	Speed 32GT/s, Width x16
			TrErr- Train- SlotClk- DLActive+ BWMgmt- ABWMgmt-
		...
		SltSta:	Status: AttnBtn- PowerFlt- MRL- CmdCplt- PresDet+ Interlock-

$ lspci -vvv -s 0c:01.0
		LnkCap:	Port #1, Speed 64GT/s, Width x32, ASPM L0s, Exit Latency L0s <64ns
		...
		LnkSta:	Speed 64GT/s, Width x32
			TrErr- Train- SlotClk- DLActive- BWMgmt- ABWMgmt-
		...
		SltSta:	Status: AttnBtn- PowerFlt- MRL- CmdCplt- PresDet- Interlock-
```

빈 포트가 오히려 더 빠른 64 GT/s, x32로 보입니다. QEMU가 빈 포트의 상태 칸에 능력값을 그대로 넣기 때문입니다. **속도와 폭 숫자로 링크가 올라왔다고 판단하지 말고 `DLActive`(Data Link Layer Link Active)를 봅니다.**

디바이스 쪽 `LnkSta`에서는 이 비트를 보지 않습니다. 이 실험의 정상 디바이스 `0d:00.0`도 `DLActive-`로 나옵니다. 디바이스의 `LnkCap`이 `LLActRep-`, 즉 링크 활성 여부를 보고하지 않는다고 밝히고 있어서 고장이 아닙니다.

포트의 비트 네 개를 함께 읽으면 어디로 갈지가 정해집니다.

| `DLActive` | `PresDet` | 그 밖의 비트 | 뜻과 다음 행동 |
|---|---|---|---|
| `-` | `-` | | 슬롯이 비었거나 카드를 감지하지 못함. 장착, 슬롯 전원 확인 |
| `-` | `+` | `Train-` | 카드는 있는데 링크가 없음. LTSSM 확인 |
| `-` | `+` | `Train+` | training 중. 여러 번 읽어도 같으면 못 끝내고 맴도는 것 |
| `-` | `+` | `BWMgmt+` | 속도나 폭을 바꾼 흔적이 있는데 링크가 없음. 속도를 오가며 실패하는지 확인 |
| `+` | `+` | | 링크 정상. 질문 2로 |

`PresDet`는 슬롯이 있는 포트에서만 뜻이 있습니다. `lspci`의 `Express (v2) Root Port (Slot+)`에서 `Slot-`라면, 예를 들어 디바이스를 보드에 납땜했다면 이 열은 건너뜁니다. `BWMgmt+`와 `DLActive-`의 조합은 Linux 6.12가 실패한 링크를 알아보고 2.5 GT/s로 재훈련할 때 쓰는 조건이기도 합니다. 6.13부터는 커널의 대역폭 드라이버(`bwctrl`)가 이 비트를 읽고 지울 수 있습니다. 그래서 `BWMgmt-`여도 dmesg에 `retraining non-functional downstream link at 2.5GT/s`가 있는지 함께 봅니다. 실제 사례는 [PCIe Deep Dive Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에 있습니다.

## 링크가 없다면 — LTSSM이 멈춘 곳

`lspci`에는 LTSSM 상태가 나오지 않습니다. 컨트롤러마다 자기 레지스터에 자기 번호로 보여 주므로, 먼저 어떤 컨트롤러인지 알아야 합니다. 많은 SoC가 쓰는 Synopsys DesignWare 컨트롤러라면 Linux 6.15부터 파일 하나로 읽습니다. 커널 설정 `CONFIG_PCIE_DW_DEBUGFS`가 켜져 있어야 합니다. 출력 형식은 Linux 7.3 기준입니다.

```bash
# Prints the state name and the raw value, e.g. DW_PCIE_LTSSM_L0 (0x11)
cat /sys/kernel/debug/dwc_pcie_*/ltssm_status
```

이 파일이 없는 커널에서는 컨트롤러 레지스터 `PCIE_PORT_DEBUG0`(오프셋 0x728)의 비트 [5:0]이 같은 값입니다. Linux 6.15~6.18의 파일은 비트 [4:0]만 읽으므로, equalization(0x20~0x23)이 Detect나 Polling으로 나옵니다. 이 버전이라면 레지스터를 직접 읽습니다. DesignWare가 아니라면 그 SoC의 레퍼런스 매뉴얼과 Linux 드라이버에서 해당 레지스터를 찾습니다. 서버 CPU라면 플랫폼 벤더의 진단 도구나 BIOS 로그가 필요합니다. 번호는 컨트롤러끼리 호환되지 않습니다. DesignWare의 L0는 0x11이지만 MediaTek Gen3 컨트롤러의 L0는 0x10이고, 거기서 0x11은 L0s입니다.

한 번만 읽지 말고 짧은 간격으로 수십 번 읽어 값이 머무는지 맴도는지를 봅니다. 아래 표의 번호는 DesignWare 기준입니다.

| 머무는 상태 | 번호 | 뜻 | 먼저 볼 것 |
|---|---|---|---|
| Detect | 0x00, 0x01, 0x05, 0x06 | 상대를 찾지 못함 | 카드 장착, 슬롯 전원, PERST#(PCIe 리셋), lane 배선 |
| Polling | 0x02~0x04 | 상대는 있는데 응답이 없음 | 디바이스 펌웨어 부팅, PERST# 해제 시점, REFCLK(100 MHz 기준 클록) |
| Configuration | 0x07~0x0c | 폭·lane 번호, CXL 협상 중 | lane 배선, Flex Bus 오류 비트, analyzer |
| Recovery | 0x0d~0x10, 0x20~0x23 | 속도 변경·신호 보정 중 | 신호 품질(REFCLK 지터, 배선 손실) |
| L0 | 0x11 | 링크 정상 | 질문 2로 |
| L2 | 0x15 | 전원을 낮춘 상태 | 시스템 suspend와 절전 설정 |

Detect와 Polling의 해석은 커널이 링크 대기에 실패했을 때 하는 분류를 따랐습니다. 그래서 Detect의 0x00·0x01과 Polling의 0x02·0x03은 dmesg만으로도 구분됩니다. 나머지 상태는 모두 `Link failed to come up`과 상태 이름으로 나옵니다. Linux 7.3의 `dw_pcie_wait_for_link()`에서 로그를 남기는 부분만 옮기면 이렇습니다.

```c
if (ltssm == DW_PCIE_LTSSM_DETECT_QUIET ||
    ltssm == DW_PCIE_LTSSM_DETECT_ACT) {
	dev_info(pci->dev, "Device not found\n");
	return -ENODEV;
} else if (ltssm == DW_PCIE_LTSSM_POLL_ACTIVE ||
	   ltssm == DW_PCIE_LTSSM_POLL_COMPLIANCE) {
	dev_info(pci->dev, "Device found, but not active\n");
	return -EIO;
}

dev_err(pci->dev, "Link failed to come up. LTSSM: %s\n",
	dw_pcie_ltssm_status_string(ltssm));
return -ETIMEDOUT;
```

"먼저 볼 것"의 신호는 오실로스코프로 봅니다. PERST#는 카드를 리셋 상태로 붙잡는 신호라서, high로 풀리지 않으면 카드가 시작하지 못합니다. NVIDIA의 Jetson 문서도 링크가 안 올라올 때 PERST#가 high로 올라가는지, 100 MHz REFCLK이 디바이스까지 가는지, TX·RX 배선과 슬롯 전원이 맞는지를 차례로 확인하게 합니다. 같은 문서는 속도를 Gen1, 폭을 x1로 줄여 보라고도 하는데, 이 시험은 카드를 PCIe로만 붙일 때 씁니다. CXL 협상을 켜 둔 채 Gen1로 묶으면 멀쩡한 카드도 올라오지 않거나 PCIe로만 붙을 수 있어서, 고장과 구별되지 않습니다.

**Configuration까지 갔다가 Detect로 되돌아가기를 반복하면** CXL 협상 실패도 의심합니다. 펌웨어 설정에서 그 포트의 CXL을 끄고 PCIe로만 올려 봅니다. PCIe로는 안정적이라면 배선보다 협상 쪽을 봐야 합니다.

## 질문 2 — CXL로 협상됐나

링크가 올라왔어도 PCIe로만 올라왔을 수 있습니다. 협상 결과는 DVSEC(Designated Vendor-Specific Extended Capability)에 남습니다. DVSEC은 PCIe 설정 공간에서 벤더나 단체가 자기 정보를 넣는 자리이고, CXL의 것은 `Vendor=1e98`로 시작합니다. 그중 ID `0007`이 Flex Bus Port입니다. Flex Bus는 PCIe와 CXL을 겸하는 물리 계층의 이름입니다.

```text
$ lspci -vvv -s 0c:00.0
	Capabilities: [188 v1] Designated Vendor-Specific: Vendor=1e98 ID=0007 Rev=2 Len=32: CXL
		PCIe DVSEC for Flex Bus Port
		FBCap:	Cache- IO+ Mem+ 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
		FBCtl:	Cache- IO+ Mem- SynHdrByp- DrftBuf- 68BFlit- MltLogDev- RCD- ...
		FBSta:	Cache- IO+ Mem+ SynHdrByp- DrftBuf- 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
		FBModTS:	Received FB Data: 0000ef
```

| 줄 | 뜻 |
|----|-----|
| `FBCap` | 이 포트가 할 수 있는 것 |
| `FBCtl` | 협상에 내놓으라고 설정한 것. 물리 계층은 Detect를 나갈 때만 이 값을 읽음 |
| `FBSta` | **협상 결과로 실제 켜진 것** |
| `FBModTS` | Phase 1에서 상대가 보낸 기능 비트 |

위 출력은 `FBCtl`에 Mem이 꺼져 있는데 `FBSta`에는 켜져 있습니다. 명세대로라면 협상은 `FBCtl`의 값에서 출발하므로, training 뒤에 `FBCtl`을 바꾸지 않았다면 나올 수 없는 조합입니다. QEMU가 두 값을 따로 고정해 두어서 생긴 차이이니 실물에서 기대하지 않습니다.

### 포트의 상태 네 가지

명세(9.12.3)는 포트가 어떤 상태인지 이 순서로 판정하게 합니다.

| 상태 | 판정 |
|------|------|
| 연결 없음 | 링크가 올라오지 않음. **이때 DVSEC 0003과 0007은 상태 판정에 쓰지 않음** |
| CXL | `FBSta`에 Cache나 Mem이 있고 `68BFlit+` |
| 옛 CXL(RCD) | `FBSta`에 Cache나 Mem이 있고 `68BFlit-` |
| PCIe | `FBSta`가 CXL로 동작하지 않는다고 표시. DVSEC 자체가 없을 수도 있음 |

첫 줄이 중요합니다. 앞의 빈 포트 `0c:01.0`도 `FBSta`에는 `Mem+`가 찍혀 있습니다. 링크를 먼저 보지 않으면 빈 슬롯을 CXL로 읽게 됩니다.

CXL은 데이터를 flit이라는 고정 크기 묶음으로 나르고, 묶음의 크기에 따라 68B Flit과 256B Flit 모드가 있습니다. 요청이 flit에 담기는 방식은 [CXL 4.0 Internals Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 다룹니다.

RCD(Restricted CXL Device)는 CXL 1.1 시절 방식으로 붙은 디바이스입니다. CXL 스위치의 포트는 이런 디바이스를 감지하면 링크가 올라왔다고 보고하지 않으므로(명세 9.12.4.1), 질문 1에서 "링크 없음"으로 보입니다. `68BFlit-`에는 다른 경우가 하나 더 있습니다. PCIe 6.0의 Flit 모드로 협상한 링크에서는 `68BFlit`을 켜지 않습니다. 그래서 `68BFlit-`를 봤다면 포트의 Link Status 2에서 Flit Mode 비트(0x0400)를 확인하고, 켜져 있으면 RCD가 아니라 256B Flit 모드로 읽습니다.

### CXL이어야 하는데 PCIe로 붙었다면

1. **양쪽 `FBCap`을 비교합니다.** 한쪽에 Cache와 Mem이 모두 없거나 디바이스에 DVSEC 0007이 없으면 애초에 CXL로 붙을 수 없는 조합입니다.
2. **포트의 `FBCtl`을 봅니다.** Mem과 Cache가 꺼져 있으면 포트가 그 기능을 내놓지 않습니다. 펌웨어의 CXL 설정을 확인합니다.
3. **`FBModTS`로 상대의 제안을 봅니다.** 비트 0이 PCIe, 1이 CXL.io, 2가 CXL.mem, 3이 CXL.cache, 4가 `68BFlit`에 해당합니다. 포트의 `FBCtl`이 Mem을 내놓았는데도 상대가 CXL.mem을 보내지 않았다면 디바이스 쪽 설정이나 펌웨어를 봅니다. 위 출력의 `0000ef`는 비트 4가 0이라 `FBSta`의 `68BFlit+`와 어긋나는데, 이 값도 QEMU의 고정값입니다. analyzer 없이 볼 수 있는 협상 기록이라 먼저 확인할 만합니다. 이 값은 포트가 32 GT/s Status 레지스터의 Modified TS Received 비트를 켰을 때만 유효합니다. `setpci -s 0c:00.0 ECAP002a+0c.l`로 읽어 비트 5(0x20)가 1인지 봅니다. QEMU에는 이 capability가 없어서 `Extended capability 002a not found`가 나옵니다.
4. **오류 비트를 읽습니다.** pciutils 3.13.0은 이 비트들을 출력하지 않으므로 `setpci`로 원래 값을 봅니다. 주소는 DVSEC의 위치 0x188에 0x0e를 더한 0x196입니다.

```text
$ setpci -s 0c:00.0 196.w
0026
```

0x0026은 IO, Mem, `68BFlit`이고 오류는 없습니다. 68B Flit 모드의 오류는 비트 8~12에 남습니다. 링크가 Detect로 돌아가도 지워지지 않으므로, **링크가 없는 포트에서도 이 비트는 읽어 볼 가치가 있습니다.**

| 비트 | 이름 | 뜻 |
|------|------|-----|
| 8, 9 | Protocol ID Framing 오류 | flit의 종류 표시가 깨짐. 8은 바로잡았고, 9는 바로잡지 못해 flit을 버림. 신호 품질을 의심 |
| 10 | Unexpected Protocol ID | 협상에서 켜지 않은 프로토콜의 flit이 와서 버림. 양쪽의 `FBSta`를 비교 |
| 11 | Retimers Present Mismatched | retimer(신호를 다시 만들어 주는 중계 칩) 개수가 Polling 때와 Configuration 때 다르게 보임. 포트는 sync header 생략 최적화를 끔 |
| 12 | Phase 2 Mismatch | 디바이스가 포트의 최종 결정을 그대로 되돌리지 않음 |

이 비트들은 1을 써야 지워집니다. 링크가 정상인데 켜져 있다면 이전 시도의 기록일 수 있으니, 값을 적어 두고 지운 뒤 다시 켜지는지 봅니다.

```bash
setpci -s 0c:00.0 196.w=1000   # clear bit 12 only
setpci -s 0c:00.0 196.w=1f00   # clear bits 8-12
```

`setpci`의 `값:마스크` 형식은 여기에 쓰지 않습니다. `196.w=1000:1000`이라고 쓰면 비트 12만 지울 것 같지만, `setpci`는 마스크 밖의 비트에 방금 읽은 값을 다시 씁니다. 이미 1인 다른 오류 비트에도 1을 쓰게 되어 함께 지워집니다. 같은 방식으로 지우는 디바이스의 AER 오류 레지스터에 오류 두 개를 넣고 시험했더니, 마스크를 쓴 명령은 둘 다 지웠고 마스크 없는 명령은 하나만 지웠습니다. 이 레지스터에서 0을 쓴 비트는 바뀌지 않으므로 마스크가 필요 없습니다. QEMU의 `FBSta`는 쓰기를 무시하기 때문에, `FBSta`에 쓰는 위 명령은 문법만 확인했습니다.

retimer를 쓰는 보드에서 `FBCtl`의 `Retimer1`과 `Retimer2`가 `-`인 것은 대개 문제가 아닙니다. 이 설정은 CXL 1.1 방식의 호스트 포트(RCH)만 쓰고, 그 뒤의 포트는 training 중에 받은 패턴으로 retimer를 스스로 찾습니다.

## 질문 3 — 속도와 폭이 기대값인가

기대값은 **양쪽 `LnkCap`의 최솟값**입니다. 포트를 16 GT/s x8로 제한한 `0c:02.0`과 그 아래 디바이스 `0f:00.0`입니다.

```text
0c:02.0 (root port)
		LnkCap:	Port #2, Speed 16GT/s, Width x8, ASPM L0s, Exit Latency L0s <64ns
		LnkSta:	Speed 16GT/s, Width x8
0f:00.0 (CXL device)
		LnkCap:	Port #0, Speed 32GT/s, Width x16, ASPM L0s, Exit Latency L0s <64ns
		LnkSta:	Speed 16GT/s (downgraded), Width x8 (downgraded)
```

`(downgraded)`가 두 개나 붙었지만 정상입니다. `lspci`는 디바이스 자신의 능력하고만 비교하고, 포트가 더 느리다는 사실은 따지지 않습니다. 반대 방향도 조심합니다. `lspci`는 root port와 스위치의 downstream port에는 이 표시를 붙이지 않습니다. 앞의 `0c:00.0`은 64 GT/s x32 능력에 32 GT/s x16으로 붙었지만 아무 표시가 없었습니다.

| 양쪽 능력 | `LnkSta` | 판정 |
|---|---|---|
| 64 GT/s x32, 32 GT/s x16 | 32 GT/s x16 | 정상 |
| 16 GT/s x8, 32 GT/s x16 | 16 GT/s x8 | 정상. 더 빠르게 쓰려면 다른 슬롯 |
| 64 GT/s x32, 32 GT/s x16 | 32 GT/s x4 | 문제. lane 일부가 빠짐 |
| 64 GT/s x32, 32 GT/s x16 | 8 GT/s x16 | 문제. 폭은 맞고 높은 속도에서 실패 |

폭이 줄었으면 어느 lane이 빠졌는지부터 확인합니다. 폭이든 속도든 기대보다 낮으면 lane 배선, 커넥터, REFCLK, 신호 품질을 함께 점검합니다. 고속 링크의 신호를 재고 조정하는 방법은 [Ch 18](/blog/tools/debugging/embedded/chapter18-highspeed-link-bringup)에 있습니다. 기대값보다 낮아도 8 GT/s 이상이면 CXL은 유지될 수 있어서, `cxl list`에는 정상으로 보이고 성능만 떨어집니다. 그래서 질문 2를 통과해도 이 확인을 건너뛰면 안 됩니다.

## 세 질문을 스크립트로

포트가 여러 개면 손으로 비교하다 실수합니다. 아래 `cxl_link_triage.py`는 설정 공간을 직접 읽어 질문 1, 2, 3을 순서대로 판정합니다. 명세의 순서대로 링크부터 보고, 링크가 없으면 DVSEC으로 CXL 여부를 판정하지 않습니다. 이때는 남아 있는 오류 비트만 함께 보여 줍니다. 쓰기는 하지 않습니다.

```python title="cxl_link_triage.py"
#!/usr/bin/env python3
"""Classify CXL downstream ports from PCI config space (sysfs or saved dumps)."""
import sys
from pathlib import Path

SPEED = {1: "2.5", 2: "5", 3: "8", 4: "16", 5: "32", 6: "64"}
CACHE, IO, MEM, VH = 1 << 0, 1 << 1, 1 << 2, 1 << 5
ERRORS = {8: "correctable-protocol-id", 9: "uncorrectable-protocol-id",
          10: "unexpected-protocol-id", 11: "retimer-mismatch",
          12: "phase2-mismatch"}


def u16(cfg, off): return int.from_bytes(cfg[off:off + 2], "little")
def u32(cfg, off): return int.from_bytes(cfg[off:off + 4], "little")


def pcie_cap(cfg):
    off = cfg[0x34]
    while off:
        if cfg[off] == 0x10:
            return off
        off = cfg[off + 1]
    return None


def flexbus(cfg):
    """Return the offset of the CXL DVSEC 0007h, or None."""
    off = 0x100
    while off and len(cfg) >= off + 16:
        head = u32(cfg, off)
        if (head & 0xffff) == 0x23 and u16(cfg, off + 4) == 0x1e98 \
                and u16(cfg, off + 8) == 7:
            return off
        off = head >> 20
    return None


def link(cfg):
    p = pcie_cap(cfg)
    cap, sta, slot = u32(cfg, p + 0x0c), u16(cfg, p + 0x12), u16(cfg, p + 0x1a)
    return {"cap": (cap & 15, cap >> 4 & 63), "sta": (sta & 15, sta >> 4 & 63),
            "reports_up": bool(cap & 1 << 20), "up": bool(sta & 1 << 13),
            "training": bool(sta & 1 << 11), "bwmgmt": bool(sta & 1 << 14),
            "slot": bool(u16(cfg, p + 2) & 1 << 8), "card": bool(slot & 1 << 6),
            "flit": bool(u16(cfg, p + 0x32) & 1 << 10)}


def offered(cfg, fb):
    """Decode symbols 12-14 of the partner's Phase 1 modified TS1."""
    ts = u32(cfg, fb + 0x10) & 0xffffff
    names = ["PCIe", "io", "mem", "cache", "VH"]
    return "+".join(n for i, n in enumerate(names) if ts >> i & 1) or "nothing"


def errors(cfg, fb):
    """Sticky error bits: they survive the return to Detect."""
    sta = u16(cfg, fb + 0x0e)
    return [name for bit, name in ERRORS.items() if sta >> bit & 1]


def show(pair): return f"{SPEED.get(pair[0], '?')}GT/s x{pair[1]}"


def triage(port, dev):
    """Follow CXL 4.0 section 9.12.3: link state first, DVSEC 0007h second."""
    lk, fb = link(port), flexbus(port)
    if not lk["reports_up"]:
        return "UNKNOWN", "port does not report link-active"
    if not lk["up"]:
        why = ["training" if lk["training"] else "not training"]
        if lk["bwmgmt"]:
            why.append("bandwidth changed before")
        if lk["slot"]:
            why.append("card present" if lk["card"] else "slot empty")
        return "LINK DOWN", ", ".join(why + errors(port, fb))
    if dev is None:
        return "NO CONFIG", "link is up but nothing answers on the bus"
    want = tuple(map(min, lk["cap"], link(dev)["cap"]))
    rate = show(lk["sta"])
    if lk["sta"] != want:
        rate += f" DEGRADED (expected {show(want)})"
    sta = u16(port, fb + 0x0e)
    rate += "".join(f", {e}" for e in errors(port, fb))
    if flexbus(dev) is None:
        return "NOT CXL", rate + ", device has no Flex Bus DVSEC"
    if not sta & (CACHE | MEM):
        return "PCIe MODE", f"{rate}, partner offered {offered(port, fb)}"
    mode = "68B VH" if sta & VH else "256B" if lk["flit"] else "RCD"
    return f"CXL {mode}", rate


def main(root):
    for path in sorted(root.iterdir()):
        cfg = (path / "config").read_bytes()
        if len(cfg) < 256:
            sys.exit(f"{path.name}: read only {len(cfg)} bytes of config space, run as root")
        p = pcie_cap(cfg)
        # Device/port type 4 = root port, 6 = switch downstream port.
        if p is None or cfg[p + 2] >> 4 not in (4, 6) or flexbus(cfg) is None:
            continue
        child = root / f"{path.name[:4]}:{cfg[0x19]:02x}:00.0" / "config"
        dev = child.read_bytes() if child.exists() else None
        verdict, detail = triage(cfg, dev)
        print(f"{path.name}  {verdict:<11} {detail}")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "/sys/bus/pci/devices"))
```

root port 바로 아래, 또는 스위치의 downstream port 아래에 있는 함수 0번만 봅니다. 일반 사용자는 설정 공간을 앞쪽 64바이트만 읽을 수 있어서, 스크립트가 root로 실행하라는 메시지를 내고 멈춥니다. 게스트에서 root로 실행한 결과입니다.

```text
# python3 cxl_link_triage.py
0000:0c:00.0  CXL 68B VH  32GT/s x16
0000:0c:01.0  LINK DOWN   not training, slot empty
0000:0c:02.0  CXL 68B VH  16GT/s x8
0000:0c:03.0  NOT CXL     2.5GT/s x1, device has no Flex Bus DVSEC
```

`VH`는 CXL 2.0부터의 방식(Virtual Hierarchy)입니다. 네 포트가 꽂은 것과 맞게 나왔습니다. 마지막 포트에는 QEMU의 한계도 드러납니다. 일반 PCIe 디바이스가 꽂혀 있는데도 포트의 `FBSta`는 `Mem+`였습니다. 실물이라면 CXL로 동작하지 않는다고 표시해야 하는 자리입니다. 스크립트가 디바이스 쪽 DVSEC까지 확인하는 이유입니다.

### 고장 값을 넣어 보기

QEMU는 고장 난 링크를 만들지 못합니다. 대신 정상 포트의 설정 공간을 저장하고, 고장일 때 달라질 비트만 고친 사본을 만들어 스크립트에 넣었습니다. 이 시험이 확인하는 것은 **스크립트의 판정**이고, 실물이 이렇게 고장 난다는 증거는 아닙니다.

먼저 게스트에서 설정 공간을 저장합니다.

```bash
for d in /sys/bus/pci/devices/*; do
    mkdir -p "dump/${d##*/}"
    cat "$d/config" > "dump/${d##*/}/config"
done
```

`make_faults.py`는 이 덤프에서 여섯 가지 사본을 만듭니다.

```python title="make_faults.py"
#!/usr/bin/env python3
"""Copy a healthy dump and edit only the registers a failed link would change."""
import shutil
import sys
from pathlib import Path
from cxl_link_triage import flexbus, pcie_cap, u16

src, out = Path(sys.argv[1]), Path(sys.argv[2])
PORT, DEV = "0000:0c:00.0", "0000:0d:00.0"
base = (src / PORT / "config").read_bytes()
LNKSTA, FB = pcie_cap(base) + 0x12, flexbus(base)
sta = u16(base, LNKSTA)
X4 = (sta & ~0x3f0) | 4 << 4
CASES = {  # name: {register offset in the root port: new 16-bit value}
    "1-link-down":    {LNKSTA: sta & ~0x2000},
    "2-training":     {LNKSTA: (sta & ~0x2000) | 0x0800},
    "3-retrain-loop": {LNKSTA: (sta & ~0x2000) | 0x4000},
    "4-narrow":       {LNKSTA: X4},
    "5-pcie-mode":    {FB + 0x0e: 0, FB + 0x10: 0x0001},
    "6-phase2-error": {LNKSTA: sta & ~0x2000, FB + 0x0e: 1 << 12},
}
for name, edits in CASES.items():
    for bdf in (PORT, DEV):
        shutil.copytree(src / bdf, out / name / bdf)
    cfg = bytearray(base)
    for off, value in edits.items():
        cfg[off:off + 2] = value.to_bytes(2, "little")
    (out / name / PORT / "config").write_bytes(cfg)
```

```text
$ python3 make_faults.py dump faults
$ for d in faults/*; do echo "== $d"; python3 cxl_link_triage.py "$d"; done
== faults/1-link-down
0000:0c:00.0  LINK DOWN   not training, card present
== faults/2-training
0000:0c:00.0  LINK DOWN   training, card present
== faults/3-retrain-loop
0000:0c:00.0  LINK DOWN   not training, bandwidth changed before, card present
== faults/4-narrow
0000:0c:00.0  CXL 68B VH  32GT/s x4 DEGRADED (expected 32GT/s x16)
== faults/5-pcie-mode
0000:0c:00.0  PCIe MODE   32GT/s x16, partner offered PCIe
== faults/6-phase2-error
0000:0c:00.0  LINK DOWN   not training, card present, phase2-mismatch
```

여섯 번째가 "링크 없음"에서 멈추지 않고 이유까지 보여 주는 경우입니다. 협상이 어긋나면 링크는 내려가지만 오류 비트는 남으므로, 첫 번째와 증상이 같아도 원인을 구분할 수 있습니다.

실물 서버에서 문제가 생기면 이 덤프부터 저장해 둡니다. 재부팅하면 사라지는 값이고, 저장해 두면 다른 자리에서도 같은 판정을 다시 할 수 있습니다.

## 질문 4 — 커널에 등록됐나

링크와 협상이 정상인데 `cxl list`가 비면 이제 소프트웨어 문제입니다. 먼저 PCIe 디바이스로 보이는지 확인합니다.

```text
$ lspci -nn
...
0c:00.0 PCI bridge [0604]: Intel Corporation Device [8086:7075]
0c:01.0 PCI bridge [0604]: Intel Corporation Device [8086:7075]
0c:02.0 PCI bridge [0604]: Intel Corporation Device [8086:7075]
0c:03.0 PCI bridge [0604]: Intel Corporation Device [8086:7075]
0d:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
0f:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
10:00.0 Unclassified device [00ff]: Red Hat, Inc. Virtio 1.0 RNG [1af4:1044] (rev 01)
```

CXL 메모리 디바이스의 클래스 코드는 0502입니다. 다음은 디바이스의 DVSEC입니다. 위에서 본 0007은 뺐습니다.

```text
$ lspci -vvv -s 0d:00.0
	Capabilities: [10c v1] Designated Vendor-Specific: Vendor=1e98 ID=0000 Rev=3 Len=60: CXL
		PCIe DVSEC for CXL Devices
		CXLCap:	Cache- IO+ Mem+ MemHWInit+ HDMCount 1 Viral-
		CXLCtl:	Cache- IO+ Mem+ CacheSFCov 0 CacheSFGran 0 CacheClean- Viral-
		...
		Range1: 0000000000000000-000000000fffffff [size=0x10000000]
			Valid+ Active+ Type=CDAT Class=CDAT interleave=0 timeout=1s
		...
	Capabilities: [148 v1] Designated Vendor-Specific: Vendor=1e98 ID=0008 Rev=0 Len=36: CXL
		Register Locator DVSEC
		...
		Block2: BIR: bar2, ID: CXL device registers, offset: 0000000000000000
	Capabilities: [16c v1] Designated Vendor-Specific: Vendor=1e98 ID=0005 Rev=0 Len=16: CXL
		GPF DVSEC for CXL Devices
		...
	Kernel driver in use: cxl_pci
```

| DVSEC ID | 있는 곳 | 내용 |
|---|---|---|
| 0000 | 디바이스 | CXL 디바이스의 능력. `Mem+`가 메모리(CXL.mem) 지원 |
| 0003 | 포트 | CXL 포트의 확장 설정 |
| 0005 | 디바이스 | GPF(Global Persistent Flush, 정전 때 남은 데이터를 메모리로 내보내는 기능) |
| 0007 | 양쪽 | Flex Bus Port. 협상 결과 |
| 0008 | 양쪽 | CXL 레지스터가 어느 BAR(디바이스 레지스터가 놓인 주소 구간)에 있는지 |

ID 0000이 없으면 `cxl_pci` 드라이버가 dmesg에 `Device DVSEC not present, skip CXL.mem init`을 남깁니다. `Range1`의 `Active+`는 디바이스가 메모리를 쓸 준비를 마쳤다는 표시입니다.

### 모듈마다 만드는 것이 다르다

CXL 드라이버는 모듈 여러 개로 나뉘고, `cxl_acpi`나 `cxl_mem`이 빠지면 `cxl list -M`이 비어 보입니다. 파란 화살표에 적은 모듈이 그 객체를 만듭니다.

![CXL 객체를 만드는 모듈 — cxl_acpi가 CEDT와 host bridge로 root0과 port1을, cxl_pci가 디바이스로 mem0을, cxl_mem이 mem0을 port1 아래의 endpoint2로 잇는다](/images/blog/debugging/embedded/diagrams/ch08-cxl-objects.svg)

Host bridge는 CPU의 메모리 쪽과 root port들을 잇는 다리이고, CEDT(CXL Early Discovery Table)는 펌웨어가 CXL host bridge와 주소 구간을 운영체제에 알리는 ACPI 표입니다. 모듈을 내려 가며 무엇이 남는지 봤고, 한 줄을 시험한 뒤에는 모듈을 모두 되돌리고 다음 줄로 넘어갔습니다. 이때는 디바이스가 하나만 꽂힌 상태였습니다.

| 내린 모듈 | `/sys/bus/cxl/devices/`에 남은 것 | `cxl list -M` |
|---|---|---|
| 없음 | `root0`, `port1`, `endpoint2`, `mem0`, 디코더 등 | 디바이스 1개 |
| `cxl_mem` | `endpoint2`와 그 디코더만 사라짐 | 비어 있음 |
| `cxl_acpi`, `cxl_pmem` | `mem0`뿐 | 비어 있음 |

`cxl_acpi`가 빠졌을 때의 출력입니다.

```text
$ ls /sys/bus/cxl/devices/
mem0
$ cxl list -M
  Warning: no matching devices found

[]
$ echo $?
0
```

`mem0`은 있는데 `cxl list`는 비어 있고, **종료 코드는 0**입니다. `cxl list`는 드라이버가 붙지 않은 디바이스를 꺼진 것으로 보고 숨깁니다. `-i`(include disabled devices)를 주면 숨긴 것까지 나옵니다. 아래는 디바이스 두 개를 모두 꽂고 같은 모듈을 내린 상태에서 받은 출력의 앞부분입니다.

```text
$ cxl list -M -i
[
  {
    "memdev":"mem0",
    "ram_size":268435456,
    "serial":5,
    "host":"0000:0d:00.0",
    "firmware_version":"BWFW VERSION 00",
    "state":"disabled"
  },
  ...
```

목록이 비면 `-i`를 붙여 한 번 더 봅니다. `"state":"disabled"`인 디바이스가 나오면 디바이스는 찾았고 드라이버 쪽이 빠진 것입니다. 스크립트에서 종료 코드로 확인하면 이 고장을 놓치니 출력의 `memdev` 개수를 셉니다. 이 Debian 게스트에서는 부팅할 때 모듈이 모두 자동으로 올라왔습니다. `lsmod | grep cxl`에서 빠진 것이 있다면 blacklist와 커널 설정을 확인합니다.

`cxl_acpi`가 host bridge를 찾았다면 dmesg에 `pci0000:0c: host supports CXL`이 남습니다. 모듈이 다 있는데 `root0`이 없으면 CEDT를 봅니다. `ls /sys/firmware/acpi/tables/CEDT`가 실패하면 펌웨어가 CXL 구성을 알리지 않은 것이니 BIOS의 CXL 설정과 버전을 확인합니다. 펌웨어가 CEDT를 만드는 과정은 [Bootloader Internals Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)에 있습니다.

### 정상일 때의 토폴로지

```text
$ cxl list -M -D -P -T -u
...
        "port":"port1",
        "host":"pci0000:0c",
        "depth":1,
        "decoders_committed":0,
        "nr_dports":4,
        ...
            "memdev":"mem0",
            "ram_size":"256.00 MiB (268.44 MB)",
            "serial":"0x5",
            "host":"0000:0d:00.0",
...
        "decoder":"decoder0.0",
        "resource":"0x10000000000",
        "size":"4.00 GiB (4.29 GB)",
        ...
            "target":"pci0000:0c",
```

`nr_dports`가 4인 것은 빈 포트까지 센 값이라, 이 숫자로 디바이스 수를 판단하지 않습니다. 디코더(decoder)는 호스트 주소를 어느 디바이스로 보낼지 정하는 하드웨어입니다. `decoder0.0`의 4 GB는 QEMU 명령의 `cxl-fmw.0.size=4G`이고, 대상은 host bridge `pci0000:0c`입니다.

`mem0`, `mem1`의 번호는 슬롯이 아니라 등록된 순서로 붙습니다. `serial` 0x6인 디바이스는 두 개를 꽂았을 때 `mem1`이었습니다. 다른 하나를 빼고 `cxl_pci`를 다시 올리니 `mem0`이 됐습니다. 디바이스를 가리킬 때는 `serial`이나 `host`를 씁니다.

`decoders_committed`가 0인 것은 아직 region(실제로 쓸 메모리 구간)을 만들지 않아서이고 고장이 아닙니다. region 생성이 커밋 단계에서 실패하는 과정은 [Postmortem Debugging Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)가 다룹니다.

## 레지스터로 부족할 때 — Protocol Analyzer

Protocol analyzer는 포트와 디바이스 사이에 끼워 오가는 신호를 모두 기록하고 해석하는 장비입니다. 레지스터에는 결과만 남지만, analyzer에는 누가 무엇을 언제 보냈는지가 남습니다. 비싼 장비이니 다음 경우에 꺼냅니다.

- LTSSM이 Configuration과 Detect를 오가는데 오류 비트가 없을 때
- `FBModTS`의 값과 디바이스 펌웨어의 설정이 다를 때
- retimer가 있는 구성에서만 실패할 때

**캡처는 PERST#가 풀리기 전에 시작합니다.** CXL 협상은 L0에 들어가기 전에 끝나므로, 링크가 올라온 뒤에 시작하면 볼 것이 이미 지나갔습니다. 협상은 modified TS1으로 시작하므로 첫 modified TS1을 트리거로 쓰면 그 앞뒤를 함께 볼 수 있습니다. 캡처를 얻으면 다음 순서로 확인합니다. 심벌은 ordered set 안의 바이트 위치입니다.

| 순서 | 볼 곳 | 정상 | 어긋나면 |
|---|---|---|---|
| 1 | modified TS1의 심벌 8~9 비트 [2:0], 심벌 10~11 | 010b, 1E98h | 그쪽이 CXL 협상을 시작하지 않음 |
| 2 | 양쪽 modified TS1의 심벌 12~14 | 양쪽 모두 CXL.io와, CXL.mem이나 CXL.cache를 켬 | 꺼진 쪽의 설정·펌웨어 |
| 3 | 같은 심벌의 비트 12(첫째 retimer), 14(둘째 retimer). 있는 retimer의 비트만 봄 | 1 | retimer가 CXL을 모름. sync header 생략 최적화를 쓸 수 없음 |
| 4 | 양쪽 modified TS2의 심벌 12~14 | 포트가 보낸 값과 디바이스가 되돌린 값이 같음 | Phase 2 불일치. 포트의 비트 12와 맞춰 봄 |
| 5 | 협상 뒤의 속도 변경 | 8 GT/s 이상으로 L0 진입 | 높은 속도의 신호 품질 |

심벌 12~14의 비트 순서는 `FBModTS`와 같고 `FBSta`와는 다릅니다. CXL.mem은 `FBSta`에서도 비트 2지만, CXL.cache는 `FBSta`에서 비트 0이고 여기서는 비트 3입니다. 캡처와 레지스터를 나란히 놓고 볼 때 헷갈리기 쉽습니다.

명세의 적합성 시험도 같은 방법을 씁니다. 링크 초기화 시험(14.6.5)은 analyzer로 있는 retimer의 비트 12와 14를 확인하고, 합격 기준을 `FBSta`의 IO와 함께 Cache나 Mem이 켜졌는지로 정합니다. 즉 이 장의 질문 2가 최종 판정이고, analyzer는 실패한 이유를 찾는 데 씁니다.

## 증상별로 바로 찾기

| 증상 | 원인 후보 | 볼 곳 |
|------|------|------|
| `lspci`에 디바이스가 없음 | 링크 없음 | 포트의 `DLActive`, 그다음 LTSSM |
| 포트 속도는 최고인데 디바이스가 없음 | 빈 포트의 상태값 | 속도 말고 `DLActive` |
| Gen1로 낮췄더니 안 올라오거나 PCIe로만 붙음 | CXL은 8 GT/s 이상 필요 | CXL을 끄고 다시 시험 |
| `lspci`에는 있는데 `FBSta`에 Cache와 Mem이 없음 | PCIe로 협상됨 | 양쪽 `FBCap`, 포트의 `FBCtl`, `FBModTS` |
| 디바이스에 `(downgraded)` | 포트가 더 느린 것일 수 있음 | 양쪽 `LnkCap`의 최솟값 |
| CXL로 붙었는데 느림 | lane이나 속도가 줄어듦 | `LnkSta`와 기대값 |
| `mem0`은 있는데 `cxl list`가 빔 | `cxl_acpi`나 `cxl_mem`이 없음 | `cxl list -M -i`, `lsmod`, CEDT |
| dmesg에 `Device DVSEC not present, skip CXL.mem init` | 디바이스에 DVSEC 0000이 없음 | 디바이스 펌웨어 |

## 정리

- 링크, 협상, 속도·폭, 등록 순서로 묻습니다. 앞이 "아니오"면 뒤의 값은 믿지 않습니다. 링크가 없는 포트의 DVSEC으로는 CXL 여부를 판정하지 않습니다. 오류 비트는 실패의 기록이므로 따로 읽습니다.
- 링크 여부는 포트의 `DLActive`로 판단합니다. 속도 숫자와 디바이스 쪽 `DLActive`는 근거가 되지 않습니다.
- CXL 협상은 Configuration에서 끝나고, 결과는 `FBSta`에, 실패의 흔적은 같은 레지스터의 오류 비트에 남습니다.
- `(downgraded)`는 고장 표시가 아닙니다. 양쪽 능력의 최솟값과 비교합니다.
- `cxl list`는 비어 있어도 0으로 끝나고, 드라이버가 없는 디바이스를 숨깁니다. `-i`로 다시 보고, `mem0`만 남아 있으면 `cxl_acpi`부터 봅니다.

## 다음 장 예고

[Ch 9](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot)에서는 링크와 등록이 모두 정상인 디바이스의 안쪽을 봅니다. 이벤트 기록과 poison list(손상된 주소 목록)를 QEMU에서 직접 주입하며 추적합니다.

## 관련 항목

- [Ch 7: RTOS-aware 디버깅과 트러블슈팅](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting) — 앞 장. MCU 쪽 디버깅의 마지막
- [PCIe Deep Dive Ch 9: Physical Layer](/blog/embedded/hardware/pcie/chapter09-physical-layer) — LTSSM 상태 이름과 컨트롤러별 번호, 재훈련 실패 사례
- [HBM·GDDR 심화 Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — CXL 메모리가 NUMA 노드로 보인 뒤 데이터가 놓이는 자리
- [Modern Embedded Recipes 11-15: PCIe에서 CXL로 — 프로토콜 조합과 포트 상태 읽기](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) — Flex Bus DVSEC의 바이트 배치와 CXL 디바이스 종류

## 공식 자료

- Compute Express Link Specification Revision 4.0, Version 1.0 (August 2025, 공개 evaluation copy) — 6.4.1(모드 협상, Table 6-9~6-13), 8.1.1의 Table 8-2(DVSEC ID), 8.2.1.3(Flex Bus Port 레지스터), 9.12.3(포트 상태 판정), 9.12.4.1(CXL 1.1 디바이스가 붙은 스위치 포트), 14.6.5(링크 초기화 시험), 14.6.9(8 GT/s 미만으로 낮출 때)
- Linux v7.3 [`pcie-designware.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/pci/controller/dwc/pcie-designware.c)(`dw_pcie_wait_for_link()`), [`pcie-designware.h`](https://github.com/torvalds/linux/blob/v7.3/drivers/pci/controller/dwc/pcie-designware.h)(LTSSM 번호), [`debugfs-dwc-pcie`](https://github.com/torvalds/linux/blob/v7.3/Documentation/ABI/testing/debugfs-dwc-pcie)(`ltssm_status`), [`pci_regs.h`](https://github.com/torvalds/linux/blob/v7.3/include/uapi/linux/pci_regs.h)(레지스터 비트)
- Linux v6.12 [`drivers/cxl/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c), [`acpi.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c), [`mem.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/mem.c), [`pcie-mediatek-gen3.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/pcie-mediatek-gen3.c)(MediaTek의 LTSSM 번호), [`memdev.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/memdev.c)(`mem` 번호 할당), [`quirks.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/quirks.c)(재훈련 조건), Linux v7.3 [`bwctrl.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/pci/pcie/bwctrl.c)(대역폭 비트를 지우는 드라이버)
- pciutils v3.13.0 [`ls-caps.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-caps.c)(`(downgraded)` 표시 조건), [`ls-ecaps.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-ecaps.c)(Flex Bus 출력), [`setpci.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/setpci.c)(마스크를 쓸 때의 동작)
- EDK2 edk2-stable202408 [`PciExpress50.h`](https://github.com/tianocore/edk2/blob/edk2-stable202408/MdePkg/Include/IndustryStandard/PciExpress50.h) — 32 GT/s Status의 오프셋과 Modified TS Received 비트
- ndctl v81 [`cxl/filter.c`](https://github.com/pmem/ndctl/blob/v81/cxl/filter.c) — `cxl list`가 꺼진 디바이스를 숨기는 조건
- QEMU v11.2.0 [CXL 문서](https://github.com/qemu/qemu/blob/v11.2.0/docs/system/devices/cxl.rst), [`cxl_root_port.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/pci-bridge/cxl_root_port.c)(고정된 Flex Bus 값), [`pcie.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/pci/pcie.c)(빈 포트의 `LnkSta`)
- [NVIDIA Jetson AGX Orin bring-up, "Debug PCIe Link-Up Failure"](https://docs.nvidia.com/jetson/archives/r36.4/DeveloperGuide/HR/JetsonModuleAdaptationAndBringUp/JetsonAgxOrinSeries.html) — PERST#, REFCLK, 배선 점검 순서
- [Microchip PolarFire PCI Express User Guide](https://ww1.microchip.com/downloads/aemDocuments/documents/FPGA/ProductDocuments/UserGuides/PolarFire_FPGA_and_PolarFire_SoC_FPGA_PCI_Express_User_Guide_VC.pdf) — analyzer로 양쪽 LTSSM을 나란히 보며 멈춘 곳을 찾는 방법
- [CXL Consortium, "Optimizing CXL implementations with Protocol Analyzers"](https://computeexpresslink.org/blog/optimizing-cxl-implementations-with-protocol-analyzers-3896/) — analyzer로 볼 수 있는 것
