---
title: "Ch 9: Physical Layer — LTSSM·Equalization·SerDes"
slug: "embedded/hardware/pcie/chapter09-physical-layer"
date: 2026-05-19T09:09:00
description: "PCIe 링크가 안 올라오거나 느리게 잡혔을 때 어느 단계까지 갔는지 Link Status와 LTSSM 상태로 좁히고, equalization이 필요한 이유를 계산해 봅니다."
series: "PCIe Deep Dive"
seriesOrder: 9
tags: [pcie, ltssm, physical-layer, equalization, serdes, pam4]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"링크가 어디까지 올라갔는지는 포트의 Link Status에서 좁히고, 상태 이름은 컨트롤러 레지스터에서 읽습니다."** 표준 레지스터만으로도 링크가 끊겼는지, 느린지, 좁은지, 보정이 어느 단계에서 멈췄는지를 가를 수 있습니다. 링크가 아예 올라오지 않을 때 어느 상태에 머물러 있는지는 컨트롤러마다 다른 레지스터와 번호로만 보입니다.

새 보드에 NVMe SSD를 꽂았는데 `lspci`에 나오지 않습니다. 옆 보드에서는 나오기는 하는데 16 GT/s x4여야 할 링크가 2.5 GT/s x4입니다. 두 보드 모두 SSD를 다시 꽂고 재부팅하는 것부터 하게 되지만, 그 전에 물을 것이 있습니다. 링크는 어느 단계까지 갔고, 그것을 무엇으로 알 수 있을까요?

이 장은 이 질문 하나를 따라갑니다. 먼저 링크가 올라가는 과정을 보고, 각 단계가 어느 레지스터에 흔적을 남기는지 나눈 뒤, 증상에서 원인으로 좁히는 스크립트를 만듭니다. 이어서 8 GT/s부터 왜 신호 보정(equalization)이 필요한지 계산해 보고, 손으로 재훈련을 거는 방법과 실제 불량 조합을 Linux가 처리하는 방법까지 봅니다.

속도별 encoding은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)에서, 데이터 링크 계층이 준비됐음을 알리는 `DLActive`는 [Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)에서 다뤘습니다.

### 이 장의 실행 환경

출력은 Ch 1의 시리즈 VM과 같은 장치 구성을 QEMU 11.2.0(virt, HVF), Debian 13, 커널 6.12.122, pciutils 3.13.0으로 띄워 얻었습니다. QEMU 11.2.0에서는 `pcie-root-port`의 속도·폭 속성 이름이 `x-speed`·`x-width`에서 `speed`·`width`로 바뀌었으므로, 이 판을 쓴다면 Ch 1의 실행 명령에서 두 이름을 고칩니다.

**QEMU에는 물리 계층(PHY)이 없어서 link training이 일어나지 않습니다.** 그래서 이 장에서 VM은 레지스터를 읽고 쓰는 연습에 쓰고, 고장 난 링크의 모습은 레지스터 덤프의 값을 고쳐서 만듭니다. 고친 덤프는 판정 스크립트를 시험하는 입력이며 실제 고장을 측정한 것이 아닙니다.

## 링크는 어떤 순서로 올라가는가

PCIe의 물리 계층은 lane마다 SerDes(Serializer/Deserializer)를 둡니다. 보내는 쪽은 바이트를 한 줄의 비트로 늘어놓아 차동쌍으로 보내고, 받는 쪽은 그 비트를 다시 바이트로 묶습니다. 데이터 옆에 클럭 선이 따로 없으므로 받는 쪽은 들어오는 신호의 변화에서 상대의 클럭을 알아내야 합니다. 어디서부터가 한 바이트인지, 몇 개의 lane이 이어져 있는지도 처음에는 모릅니다.

처음 만난 두 사람이 무전기로 교신을 시작하는 상황과 비슷합니다. 상대가 있는지 부르고, 천천히 말하며 서로 알아듣는지 확인하고, 채널을 정한 다음에야 용건을 빠르게 말합니다. PCIe에서 이 순서를 정해 둔 상태 기계가 LTSSM(Link Training and Status State Machine)이고, 데이터를 주고받을 수 있을 때까지의 과정을 link training이라고 부릅니다.

![LTSSM 상태 전이. Detect, Polling, Configuration을 거쳐 L0에 도달하고, 속도 변경이나 오류가 있으면 Recovery로 갔다가 L0로 돌아온다. Polling, Configuration, Recovery에서 실패하면 Detect로 돌아간다](/images/blog/hardware/pcie/diagrams/ch09-ltssm.svg)

굵은 초록 화살표가 정상 경로입니다. 2.5 GT/s보다 빠르게 갈 링크는 L0에서 Recovery를 거쳐 다시 L0로 돌아옵니다. 빨간 화살표는 맞추지 못해 처음으로 돌아가는 길입니다. 그림은 [Teledyne LeCroy의 LTSSM 그림](https://blog.teledynelecroy.com/2014/11/an-under-hood-view-of-pcie-30-link.html)에서 주요 전이만 옮겼습니다. L0s는 L0로 바로 돌아오기도 하고 Recovery를 거치기도 합니다. L2에서 Detect로 돌아가는 길과 Disabled·Loopback·Hot Reset 상태는 뺐습니다.

1. **Detect**는 lane마다 건너편에 수신기가 있는지 확인합니다. 전원과 기준 클럭(REFCLK, 100 MHz)이 먼저 안정되고 리셋 신호 PERST#가 풀려야 시작합니다.
2. **Polling**에서는 양쪽이 training sequence라는 정해진 패턴을 2.5 GT/s로 보냅니다. 받는 쪽은 이 패턴으로 상대의 클럭 주파수에 맞추고(bit lock), 이어서 심벌의 경계를 찾습니다(symbol lock).
3. **Configuration**은 lane 사이의 도착 시간 차이를 맞추고 링크 폭과 lane 번호를 정합니다.
4. **L0**는 데이터를 주고받는 정상 상태입니다.
5. **Recovery**는 L0에서 벗어나 다시 맞추는 상태입니다. 속도를 바꾸거나 오류에서 회복할 때 들어갑니다.

여기서 기억할 점은 **모든 링크가 2.5 GT/s로 시작한다**는 것입니다([TI SNLA415](https://www.ti.com/lit/pdf/snla415) 5.1절). 16 GT/s 링크도 일단 2.5 GT/s로 L0에 도달한 뒤 Recovery에서 속도를 올립니다. 그래서 더 빨라야 할 링크가 2.5 GT/s로 잡혔다면 Detect·Polling·Configuration은 통과했고, 그다음 속도를 올리는 단계에서 막혔거나 상한이 걸려 있다는 뜻입니다.

### 상태 사이를 오가는 패턴

이 과정에서 오가는 정해진 패턴을 ordered set이라고 부릅니다. 이름은 데이터시트와 분석기 화면에 자주 나오므로 하는 일을 알아 두면 좋습니다. 바이트 단위 형식은 비공개인 Base Specification에 있어 여기서는 역할만 봅니다.

| 이름 | 언제 | 하는 일 |
|------|------|------|
| TS1·TS2 (Training Sequence) | Polling, Configuration, Recovery | 극성, 링크·lane 번호, 지원 속도, equalization 설정을 서로 알림 |
| SKP (Skip) | 링크가 동작하는 동안 | 양쪽 클럭의 미세한 차이를 흡수 |
| FTS (Fast Training Sequence) | L0s에서 깨어날 때 | 짧게 bit lock과 symbol lock을 다시 잡음 |

SKP가 필요한 이유는 두 장치의 클럭이 정확히 같지 않기 때문입니다. 받는 쪽은 들어온 데이터를 작은 버퍼(elastic buffer)에 담았다가 자기 클럭으로 꺼내는데, 상대가 조금이라도 빠르면 버퍼가 언젠가 넘치고 느리면 바닥납니다. SKP는 버려도 되는 심벌이라서, PHY가 SKP를 더하거나 빼며 버퍼의 수위를 맞춥니다([PIPE 7.1](https://cdrdv2-public.intel.com/643108/643108_PIPE_Arch_Spec_Rev_7_1.pdf) 8.14절).

FTS가 몇 개 필요한지는 수신기마다 다르며, PHY 데이터시트에는 이 값이 `N_FTS`라는 이름으로 실립니다(같은 문서 표 8-4). L0s가 켜졌는지 확인하는 방법은 [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)에서 다룹니다.

### 배선이 뒤집혀 있어도 되는 경우

training은 배선의 실수나 편의도 일부 흡수합니다. 차동쌍의 +와 -가 바뀌어 연결됐다면 수신 PHY가 받은 데이터를 반전합니다. 이것이 polarity inversion입니다(PIPE 7.1 8.17절).

lane 순서가 거꾸로 이어진 경우를 처리하는 lane reversal은 조건이 까다롭습니다. AMD의 UltraScale+ PCIe 블록은 x4·x8·x16에서 lane reversal을 지원하지만, 협상 결과 폭이 줄어든 구성은 제외합니다. Endpoint로 쓸 때는 기본값이 꺼짐이고, 상대가 이미 이 기능을 쓰고 있다면 켜지 말라고 적습니다([PG213](https://www.amd.com/content/dam/xilinx/support/documents/ip_documentation/pcie4_uscale_plus/v1_3/pg213-pcie4-ultrascale-plus.pdf) v1.3, 285쪽). 회로도를 그릴 때 lane을 뒤집을 계획이라면 양쪽 칩의 문서에서 지원 조건을 먼저 확인해야 합니다.

## 무엇이 어디에 보이는가

지금 어느 상태인지 알려 주는 표준 레지스터가 있으면 좋겠지만, Linux의 표준 레지스터 정의(`pci_regs.h`)에도 "현재 LTSSM 상태" 필드는 없습니다. 표준 레지스터에는 과정의 결과만 남고, 상태 자체는 컨트롤러 안에 있습니다.

### 표준 레지스터: 결과와 흔적

아래 offset은 PCI Express Capability의 시작에서 잰 값입니다. 뜻은 Intel이 공개한 [13세대 Core 데이터시트](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/link-status-lsts-offset-52/)의 root port 레지스터 설명을 기준으로 적었습니다.

| 레지스터 | 비트 | `lspci` 표기 | 알려 주는 것 |
|------|------|------|------|
| Link Status (0x12) | 3:0, 9:4 | `Speed`, `Width` | 협상된 속도와 폭. 링크가 끊겨 있으면 값에 의미가 없음 |
| | 11 LT(Link Training) | `Train` | training이 진행 중 |
| | 13 DLLLA(Data Link Layer Link Active) | `DLActive` | 데이터 링크 계층까지 준비됨 |
| | 14 LBMS | `BWMgmt` | 재훈련이 끝났거나, 불안정한 링크를 고치려고 하드웨어가 속도·폭을 바꿈 |
| | 15 LABS | `ABWMgmt` | 불안정해서가 아닌 다른 이유로 하드웨어가 속도·폭을 바꿈 |
| Link Control 2 (0x30) | 3:0 TLS(Target Link Speed) | `Target Link Speed` | 협상할 속도의 상한 |
| Link Status 2 (0x32) | 1~4 | `Equalization...` | 8 GT/s 보정이 끝났는지와 성공한 phase. bit 5는 보정을 다시 요청하는 비트 |
| Lane Error Status | lane마다 1비트 | `LaneErrStat` | 오류를 감지한 lane |

보정은 phase 0~3의 네 단계로 진행되며, 단계마다 하는 일은 뒤에서 설명합니다.

LBMS(Link Bandwidth Management Status)는 이 표에서 가장 쓸모 있는 흔적입니다. 링크가 올라오지 못한 지금도 "속도나 폭을 바꾸려고 애썼다"는 사실이 남을 수 있기 때문입니다. Linux 커널도 이 비트로 상대가 없는 포트와 training에 실패한 포트를 구분합니다. 뒤의 실제 사례에서 그 코드를 봅니다. 다만 켜졌는지만 알려 줄 뿐, Recovery에 몇 번 들어갔는지 세어 주지는 않습니다. 커널도 재훈련 뒤에 이 비트를 지우므로, 꺼져 있다고 해서 시도가 없었다고 단정할 수는 없습니다.

Lane Error Status는 별도의 Secondary PCI Express Extended Capability(ID 0x19) 안, offset 0x08에 있습니다. 16 GT/s 보정 결과도 Link Status 2가 아니라 Physical Layer 16.0 GT/s Capability(ID 0x26)의 offset 0x0C에 따로 있습니다. 같은 capability의 offset 0x20부터는 lane마다 1바이트씩, 양쪽 포트가 쓸 16 GT/s용 송신 설정(preset)이 들어 있습니다([`pci_regs.h:1118-1125`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/pci_regs.h#L1118-L1125)). `lspci` 3.13.0은 0x26의 내용을 풀어 주지 않습니다.

시리즈 VM의 root port에서 이 값들을 읽어 봅니다. `lspci -vv`는 root 권한으로 실행해야 capability가 보입니다.

```bash
lspci -vv -s 00:03.0 | grep -A1 -E "Lnk(Cap|Sta|Ctl2|Sta2):"
```

```text
		LnkCap:	Port #0, Speed 16GT/s, Width x16, ASPM L0s, Exit Latency L0s <64ns
			ClockPM- Surprise- LLActRep+ BwNot+ ASPMOptComp-
--
		LnkSta:	Speed 2.5GT/s, Width x1
			TrErr- Train- SlotClk- DLActive+ BWMgmt- ABWMgmt-
--
		LnkCtl2: Target Link Speed: 16GT/s, EnterCompliance- SpeedDis-
			 Transmit Margin: Normal Operating Range, EnterModifiedCompliance- ComplianceSOS-
--
		LnkSta2: Current De-emphasis Level: -6dB, EqualizationComplete- EqualizationPhase1-
			 EqualizationPhase2- EqualizationPhase3- LinkEqualizationRequest-
```

포트는 16 GT/s x16까지 되는데 링크는 2.5 GT/s x1입니다. 고장처럼 보이지만 정상입니다. 아래에 달린 NVMe 장치의 `LnkCap`이 2.5 GT/s x1이기 때문입니다. **기대값은 포트와 장치의 `LnkCap` 중 작은 쪽**이므로 한쪽만 보고 느리다고 판단하면 안 됩니다.

### 컨트롤러 레지스터: 지금 머무는 상태

링크가 올라오지 않을 때 필요한 "지금 어디인가"는 SoC의 PCIe 컨트롤러 레지스터에 있습니다. Linux의 MediaTek Gen3 드라이버는 링크를 기다리다 시간이 끝나면 이 레지스터를 읽어 상태 이름을 로그에 남깁니다([`pcie-mediatek-gen3.c:427-439`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/pcie-mediatek-gen3.c#L427-L439)).

```c
dev_err(pcie->dev,
	"PCIe link down, current LTSSM state: %s (%#x)\n",
	ltssm_state, val);
```

괄호 안의 숫자는 레지스터 전체 값입니다. 상태 번호는 그중 bit 28:24이므로, 이름 없이 숫자만 있다면 그 다섯 비트를 꺼내 표와 비교합니다.

문제는 번호가 표준이 아니라는 점입니다. 두 컨트롤러 계열을 나란히 놓으면 차이가 보입니다. DesignWare 열은 이 IP를 쓰는 Baikal-T1 드라이버의 정의입니다. DesignWare의 0x13은 소스 이름이 `L123_SEND_IDLE`이고 L1과 L2 어느 한쪽에 속하지 않아 표에 넣지 않았습니다.

| 단계 | 하위 상태 | MediaTek Gen3 | DesignWare |
|------|------|------|------|
| Detect | quiet, active | 0x00~0x01 | 0x00~0x01, 0x05~0x06 |
| Polling | active, compliance, configuration | 0x02~0x04 | 0x02~0x04 |
| Configuration | linkwidthstart, linkwidthaccept, lanenumwait, lanenumaccept, complete, idle | 0x05~0x0A | 0x07~0x0C |
| Recovery | receiverlock | 0x0B | 0x0D |
| | equalization | 0x0C | 0x20~0x23 (phase 0~3) |
| | speed | 0x0D | 0x0E |
| | receiverconfig | 0x0E | 0x0F |
| | idle | 0x0F | **0x10** |
| L0 | | **0x10** | 0x11 |
| L0s | | 0x11 | 0x12 |
| L1 | entry, idle | 0x12~0x13 | 0x14 (idle) |
| L2 | idle, wake | 0x14~0x15 | 0x15~0x16 |
| Disabled | | 0x16 | 0x17~0x19 |
| Loopback | | 0x17~0x19 | 0x1A~0x1D |
| Hot Reset | | 0x1A | 0x1E~0x1F |

0x10은 MediaTek에서는 정상 동작인 L0이고 DesignWare에서는 아직 Recovery입니다. 인터넷에서 찾은 다른 보드의 표로 번호를 읽으면 링크가 정상인지부터 틀릴 수 있습니다. 로그에 숫자만 있다면 그 컨트롤러의 드라이버 소스나 데이터시트에서 표를 찾습니다.

DesignWare 계열은 Linux 6.15부터 debugfs의 `ltssm_status`로도 이 상태를 보여 줍니다. 다만 6.18까지는 번호를 5비트만 읽어서, equalization(0x20~0x23)이 Detect나 Polling으로 잘못 나옵니다. 읽는 방법은 [Embedded Debugging Ch 8](/blog/tools/debugging/embedded/chapter08-cxl-link-debug)에 있습니다.

## 증상에서 원인으로 좁히기

이제 레지스터 값을 단계에 연결할 수 있습니다. 포트에서 `DLActive`를 먼저 보고, 켜져 있으면 속도와 폭을 기대값과 비교합니다.

| 증상 | 어디까지 갔나 | 먼저 볼 것 |
|------|------|------|
| `DLActive-`, `BWMgmt-` | 표준 레지스터에는 흔적이 없음. Detect에서 멈췄는지는 컨트롤러로 확인 | `dmesg`의 `broken device, retraining`(커널이 LBMS를 이미 지웠을 수 있음), 카드가 꽂혔는지, 전원, PERST#, REFCLK, 컨트롤러의 LTSSM 상태 |
| `DLActive-`, `BWMgmt+` | 하드웨어가 속도나 폭을 바꿔 보았지만 연결하지 못했을 가능성이 큼 | Target Link Speed를 2.5 GT/s로 낮춰 재훈련 |
| 속도가 낮고 TLS도 낮음 | L0. 누군가 상한을 걸어 더 올라가지 않음 | 부트로더 설정, 커널 로그의 `broken device, retraining` |
| 속도가 낮고 보정이 끝나지 않음 | 첫 L0는 통과, Recovery에서 속도를 올리다 실패 | 배선 손실, 커넥터, riser 카드, 보정 설정 |
| 폭이 좁음 | 일부 lane만 살아 있음 | Lane Error Status, 해당 lane의 납땜·커패시터, 슬롯의 lane 분할 |
| `DLActive+`인데 장치가 안 보임 (아래 스크립트의 `NO ANSWER`) | 데이터 링크 계층까지 준비됨. 설정 요청에 답이 없음 | [Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting)의 enumeration 진단 |

커널 6.13부터는 대역폭 드라이버가 LBMS를 읽은 뒤 지울 수 있습니다. 그래서 `BWMgmt-`여도 `dmesg`에 `retraining non-functional downstream link`가 있는지 먼저 봅니다. 이 줄이 있으면 2.5 GT/s 재훈련은 커널이 이미 해 본 것입니다.

폭이 좁아질 때는 죽은 lane의 수만큼만 줄지 않습니다. PG213의 예에서 8-lane 블록은 lane 6을 잃으면 lane 0~3만 쓰는 x4가 되고, lane 1을 잃으면 lane 0만 남아 x1이 됩니다. lane 0을 잃으면 링크를 회복하지 못합니다(284쪽). x8이 x1로 떨어졌다고 일곱 lane이 모두 고장 난 것은 아니라는 뜻입니다.

### 판정 스크립트

같은 비교를 포트마다 손으로 하기는 번거롭습니다. 아래 스크립트는 `lspci -xxxx`가 찍는 config space 덤프를 읽어 포트마다 판정 한 줄을 냅니다. 덤프 파일만 받으면 되므로 동료의 보드에서 받은 파일도 볼 수 있고, 하드웨어에 쓰는 동작은 없습니다.

```python title="pcie_link_check.py"
#!/usr/bin/env python3
"""Say how far each PCIe link got, from the text of `lspci -xxxx`. Read-only."""
import re
import sys

SPEED = {1: "2.5", 2: "5", 3: "8", 4: "16", 5: "32", 6: "64"}


def parse(text):
    """Return {bdf: config space bytes} from lspci -xxxx output."""
    devices, cfg = {}, None
    for line in text.splitlines():
        if m := re.match(r"((?:[0-9a-f]{4,}:)?[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]) ", line):
            cfg = devices[m[1]] = bytearray()
        elif m := re.match(r"[0-9a-f]{2,3}:((?: [0-9a-f]{2})+)$", line):
            cfg += bytes.fromhex(m[1])
    return devices


def u16(cfg, off): return int.from_bytes(cfg[off:off + 2], "little")
def u32(cfg, off): return int.from_bytes(cfg[off:off + 4], "little")


def pcie_cap(cfg):
    off = cfg[0x34]
    while off and cfg[off] != 0x10:
        off = cfg[off + 1]
    return off


def ext_cap(cfg, want):
    off = 0x100
    while off and off + 4 <= len(cfg):
        head = u32(cfg, off)
        if head & 0xffff == want:
            return off
        off = head >> 20
    return None


def dead(cfg):
    """A device that stopped answering reads as all ones."""
    return cfg is None or u32(cfg, 0) == 0xffffffff


def rate(speed, width): return f"{SPEED.get(speed, '?')}GT/s x{width}"


def equalization(speed, status):
    """Bit 0 is complete, bits 1-3 are phases 1-3."""
    passed = [str(n) for n in (1, 2, 3) if status >> n & 1]
    state = "complete" if status & 1 else "not complete"
    return f"{SPEED[speed]}GT/s EQ {state}, phases passed: {' '.join(passed) or 'none'}"


def check(port, dev):
    p = pcie_cap(port)
    cap, sta = u32(port, p + 0x0c), u16(port, p + 0x12)
    if not cap >> 20 & 1:
        return "UNKNOWN", ["port cannot report link-active"]
    if not sta >> 13 & 1:
        notes = ["training" if sta >> 11 & 1 else "not training"]
        if sta >> 14 & 1:
            notes.append("LBMS set")
        if u16(port, p + 2) >> 8 & 1:
            notes.append("card present" if u16(port, p + 0x1a) >> 6 & 1 else "slot empty")
        return "DOWN", notes
    speed, width = sta & 15, sta >> 4 & 63
    if port[0x19] == 0:
        return "UNKNOWN", [rate(speed, width), "no bus number below this port"]
    if dead(dev):
        return "NO ANSWER", [rate(speed, width), "link is up but function 0 does not answer"]
    if not pcie_cap(dev):
        return "UNKNOWN", [rate(speed, width), "partner has no PCIe capability"]
    d = u32(dev, pcie_cap(dev) + 0x0c)
    best = min(cap & 15, d & 15), min(cap >> 4 & 63, d >> 4 & 63)
    if (speed, width) == best:
        return "OK", [rate(speed, width)]
    notes = [f"{rate(speed, width)}, expected {rate(*best)}"]
    target = u16(port, p + 0x30) & 15
    goal = min(best[0], target or best[0])
    if goal < best[0]:
        notes.append(f"Target Link Speed is {SPEED[goal]}GT/s")
    if speed < goal:
        if goal >= 3:
            notes.append(equalization(3, u16(port, p + 0x32) >> 1))
        if goal >= 4 and (e := ext_cap(port, 0x26)):
            notes.append(equalization(4, u16(port, e + 0x0c)))
    if sta >> 15 & 1:
        notes.append("LABS set")
    if len(port) < 4096:
        notes.append("no extended config in dump")
    if e := ext_cap(port, 0x19):
        bad = [str(n) for n in range(32) if u32(port, e + 8) >> n & 1]
        if bad:
            notes.append("lane errors: " + " ".join(bad))
    return "SLOW" if speed < best[0] else "NARROW", notes


def main():
    devices = parse(sys.stdin.read())
    for bdf, cfg in devices.items():
        if len(cfg) < 256:
            sys.exit(f"{bdf}: only {len(cfg)} bytes, run lspci -xxxx as root")
        p = 0 if dead(cfg) else pcie_cap(cfg)
        # Port type 4 is a root port, 6 is a switch downstream port.
        if not p or cfg[p + 2] >> 4 not in (4, 6):
            continue
        child = f"{bdf[:-7]}{cfg[0x19]:02x}:00.0"
        verdict, notes = check(cfg, devices.get(child))
        print(f"{bdf}  {verdict:<9} {'; '.join(notes)}")


if __name__ == "__main__":
    main()
```

읽을 때 볼 곳은 `check()`입니다. 포트가 `DLActive`를 보고할 수 있는지부터 확인하고, 링크가 끊겼으면 흔적(LBMS)을, 올라왔으면 기대값과의 차이를 봅니다. 링크가 Target Link Speed까지 올라왔다면 보정은 볼 필요가 없으므로 상한만 적습니다. 상한보다도 느리면 보정 결과를 함께 적습니다. Lane Error Status는 이 capability가 있고 오류가 기록돼 있을 때만 lane 번호를 덧붙입니다.

시리즈 VM에서 root로 실행합니다.

```bash
lspci -xxxx | python3 pcie_link_check.py
```

```text
00:03.0  OK        2.5GT/s x1
00:04.0  OK        2.5GT/s x1
00:05.0  OK        2.5GT/s x1
00:06.0  OK        2.5GT/s x1
00:07.0  DOWN      not training; slot empty
05:00.0  UNKNOWN   port cannot report link-active
05:01.0  UNKNOWN   port cannot report link-active
```

빈 포트 00:07.0의 `LnkSta`에는 `Speed 64GT/s, Width x16`이 적혀 있습니다. QEMU가 빈 포트의 Link Status를 Link Capabilities 값으로 채우기 때문입니다. 링크가 없을 때 속도·폭 값에는 의미가 없으므로 스크립트는 `DLActive`를 먼저 봅니다. switch의 downstream port 05:00.0과 05:01.0은 `LLActRep-`여서 판정하지 않습니다.

### 고장 난 링크로 시험하기

VM의 링크는 고장 나지 않으므로 덤프의 레지스터 값을 고쳐 다섯 가지 상황을 만듭니다. 16 GT/s x4여야 하는 링크라고 가정하고, VM에 없는 capability 두 개(0x19, 0x26)도 덤프에 심습니다.

<details>
<summary>make_dumps.py — 정상 덤프 하나를 다섯 가지 상황으로 바꾸는 코드</summary>

```python title="make_dumps.py"
#!/usr/bin/env python3
"""Turn one good dump into dumps of a pretend 16GT/s x4 link in five conditions."""
import sys
from pcie_link_check import parse, pcie_cap, u16, u32

PORT, DEV = "00:03.0", "01:00.0"
SEC, PL16 = 0x300, 0x340   # where the two extra capabilities are planted
UP, LBMS, TRAINING = 1 << 13, 1 << 14, 1 << 11


def put(cfg, off, value, size=2):
    cfg[off:off + size] = value.to_bytes(size, "little")


def pretend(devices, speed, width, flags, target=4, eq8=0xf, eq16=0xf, lanes=0):
    port, dev = bytearray(devices[PORT]), bytearray(devices[DEV])
    p, d = pcie_cap(port), pcie_cap(dev)
    put(dev, d + 0x0c, u32(dev, d + 0x0c) & ~0x3ff | 4 << 4 | 4, 4)
    put(dev, d + 0x12, width << 4 | speed)
    put(port, p + 0x12, flags | width << 4 | speed)
    put(port, p + 0x30, target)
    put(port, p + 0x32, eq8 << 1)
    # Append Secondary PCIe (0x19) and Physical Layer 16.0 GT/s (0x26).
    last = 0x100
    while u32(port, last) >> 20:
        last = u32(port, last) >> 20
    put(port, last, u32(port, last) | SEC << 20, 4)
    put(port, SEC, 0x19 | 1 << 16 | PL16 << 20, 4)
    put(port, SEC + 8, lanes, 4)
    put(port, PL16, 0x26 | 1 << 16, 4)
    put(port, PL16 + 0x0c, eq16)
    return {PORT: port, DEV: dev}


def write(path, devices, names):
    with open(path, "w") as f:
        for bdf, cfg in devices.items():
            print(names[bdf], file=f)
            for off in range(0, len(cfg), 16):
                print(f"{off:02x}: {cfg[off:off + 16].hex(' ')}", file=f)
            print(file=f)


text = open(sys.argv[1]).read()
devices = parse(text)
names = {line.split()[0]: line for line in text.splitlines() if line[2:3] == ":" and "." in line[:8]}
CASES = {
    "1-good":     dict(speed=4, width=4, flags=UP),
    "2-looping":  dict(speed=1, width=4, flags=LBMS | TRAINING, eq8=0, eq16=0),
    "3-capped":   dict(speed=1, width=4, flags=UP, target=1, eq8=0, eq16=0),
    "4-eq-stuck": dict(speed=3, width=4, flags=UP | LBMS, eq16=0b0010),
    "5-narrow":   dict(speed=4, width=2, flags=UP | LBMS, lanes=0b1100),
}
for name, case in CASES.items():
    write(f"{name}.txt", pretend(devices, **case), names)
```

</details>

두 파일을 같은 디렉터리에 두고 실행합니다.

```bash
lspci -xxxx > dump.txt
python3 make_dumps.py dump.txt
for f in [1-5]-*.txt; do echo "== $f"; python3 pcie_link_check.py < $f; done
```

```text
== 1-good.txt
00:03.0  OK        16GT/s x4
== 2-looping.txt
00:03.0  DOWN      training; LBMS set; card present
== 3-capped.txt
00:03.0  SLOW      2.5GT/s x4, expected 16GT/s x4; Target Link Speed is 2.5GT/s
== 4-eq-stuck.txt
00:03.0  SLOW      8GT/s x4, expected 16GT/s x4; 8GT/s EQ complete, phases passed: 1 2 3; 16GT/s EQ not complete, phases passed: 1
== 5-narrow.txt
00:03.0  NARROW    16GT/s x2, expected 16GT/s x4; lane errors: 2 3
```

네 가지 문제가 서로 다른 문장으로 갈립니다. 2번은 속도를 맞추다 반복해서 실패하는 링크이고, 3번은 누군가 상한을 걸어 둔 링크입니다. 4번은 8 GT/s 보정은 끝났지만 16 GT/s 보정이 phase 1 다음에 멈췄습니다. 5번은 lane 2와 3에 오류가 기록된 링크입니다.

고친 덤프는 `lspci`로도 읽을 수 있습니다. 5번 덤프에서 `lspci`가 같은 lane을 가리키는지 확인합니다.

```bash
lspci -F 5-narrow.txt -vv -s 00:03.0 | grep LaneErrStat
```

```text
		LaneErrStat: LaneErr at lane: 2 3
```

스크립트에는 한계가 있습니다. 32 GT/s 이상의 보정 결과는 읽지 않고, 128 GT/s는 `?`로 나옵니다. PCI-to-PCIe bridge는 검사하지 않으며, 장치가 function 0에 있다고 가정합니다. 포트와 장치 사이의 배선이 몇 lane인지도 알 수 없으므로 x16 슬롯에 x4만 배선한 보드는 `NARROW`로 나옵니다.

## 왜 빨라지면 보정이 필요한가

위 표에서 "속도를 올리다 실패"가 따로 있는 이유는 8 GT/s부터 할 일이 하나 늘기 때문입니다. 2.5 GT/s에서 멀쩡한 배선이 8 GT/s에서는 그대로 쓸 수 없을 만큼 신호를 뭉갭니다.

기판의 배선은 빠른 변화일수록 더 많이 깎습니다. 울림이 심한 강당에서 말하는 것과 비슷합니다. 천천히 말하면 앞 음절의 울림이 사라진 뒤 다음 음절이 들리지만, 빨리 말하면 앞 음절의 울림이 다음 음절을 덮습니다. 배선에서도 비트 간격이 짧아지면 앞 비트의 꼬리가 다음 비트에 섞입니다. 이것을 ISI(Inter-Symbol Interference)라고 부릅니다.

### 눈이 닫히는 것을 계산해 보기

받은 파형을 비트 하나의 길이로 잘라 겹쳐 그리면 가운데가 빈 눈 모양이 나옵니다. 눈이 열려 있으면 0과 1을 가를 여유가 있고, 닫혀 있으면 어떤 기준 전압을 골라도 일부 비트를 틀리게 읽습니다.

아래 스크립트는 배선을 저역 통과 필터 세 개로 흉내 내고, 같은 배선에 속도만 바꿔 신호를 흘립니다. 이어서 세 가지 보정을 차례로 넣습니다.

- **송신 FIR**(Finite Impulse Response) 필터: 보내는 쪽이 앞뒤 비트를 보고 전압을 미리 조절합니다. 같은 값이 이어질 때 전압을 낮춰(de-emphasis) 변하는 비트를 상대적으로 키웁니다.
- **CTLE**(Continuous Time Linear Equalizer): 받는 쪽이 깎여 나간 빠른 성분을 키웁니다.
- **DFE**(Decision Feedback Equalizer): 받는 쪽이 방금 판정한 비트가 남긴 꼬리를 계산해 뺍니다.

```python title="eye.py"
#!/usr/bin/env python3
"""Toy two-level link: a low-pass channel closes the eye, equalizers reopen it."""
import math

OS = 32      # waveform samples per bit
STAGES = 3   # the toy channel is three identical one-pole low-pass filters
LONG, SHORT = 2.0, 4.0   # pole frequency in GHz: lower means a lossier channel


def prbs7(n, state=0x7f):
    """Return n symbols (+1/-1) of the x^7 + x^6 + 1 test sequence."""
    out = []
    for _ in range(n):
        bit = (state >> 6 ^ state >> 5) & 1
        state = (state << 1 | bit) & 0x7f
        out.append(1 if bit else -1)
    return out


def low_pass(wave, pole_ghz, rate):
    """One-pole low-pass filter; rate is in GT/s, one bit per transfer."""
    k = 1 - math.exp(-2 * math.pi * pole_ghz / (rate * OS))
    y, out = 0.0, []
    for x in wave:
        y += k * (x - y)
        out.append(y)
    return out


def channel(symbols, pole_ghz, rate):
    wave = [s for s in symbols for _ in range(OS)]
    for _ in range(STAGES):
        wave = low_pass(wave, pole_ghz, rate)
    return wave


def loss_db(pole_ghz, rate):
    """Channel loss at half the transfer rate, the fastest 0101 pattern."""
    return STAGES * 10 * math.log10(1 + (rate / 2 / pole_ghz) ** 2)


def tx_fir(symbols, pre, post):
    """Three-tap FIR. pre + main + post = 1 keeps the peak swing fixed."""
    n = len(symbols)
    return [(1 - pre - post) * symbols[i] - pre * symbols[(i + 1) % n]
            - post * symbols[i - 1] for i in range(n)]


def ctle(wave, boost, rate):
    """Boost the fast part: the input minus its own low-passed copy."""
    slow = low_pass(wave, rate / 4, rate)
    return [w + boost * (w - s) for w, s in zip(wave, slow)]


def eye(wave, symbols, dfe=False):
    """Eye height in percent of the TX swing, at the best sampling point."""
    best = -100.0
    for at in range(OS, 5 * OS):
        rows = [(symbols[i], symbols[i - 1], wave[i * OS + at])
                for i in range(20, len(symbols) - 6)]
        # Ideal one-tap DFE: subtract what the previous bit left behind.
        tap = sum(p * w for _, p, w in rows) / len(rows) if dfe else 0.0
        ones = min(w - tap * p for s, p, w in rows if s > 0)
        zeros = max(w - tap * p for s, p, w in rows if s < 0)
        best = max(best, (ones - zeros) / 2 * 100)
    return best


def best_tx(symbols, pole_ghz, rate):
    """Try a grid of TX settings and keep the one with the tallest eye."""
    grid = [(a / 40, b / 40) for a in range(9) for b in range(17)]
    return max(grid, key=lambda c: eye(channel(tx_fir(symbols, *c), pole_ghz, rate), symbols))


def main():
    bits = prbs7(254)
    print("no equalization, long channel")
    for rate in (2.5, 5.0, 8.0):
        height = eye(channel(bits, LONG, rate), bits)
        print(f"  {rate} GT/s  loss {loss_db(LONG, rate):4.1f} dB  eye {height:+4.0f}%")

    rate = 8.0
    tuned = {name: best_tx(bits, pole, rate) for name, pole in (("long", LONG), ("short", SHORT))}
    print("8.0 GT/s, TX FIR only")
    for name, taps in {"off": (0, 0), **tuned}.items():
        heights = [eye(channel(tx_fir(bits, *taps), pole, rate), bits) for pole in (LONG, SHORT)]
        print(f"  tuned for {name:<5} pre={taps[0]:.3f} post={taps[1]:.3f}"
              f"  long {heights[0]:+4.0f}%  short {heights[1]:+4.0f}%")

    wave = ctle(channel(tx_fir(bits, *tuned["long"]), LONG, rate), 1.0, rate)
    print("8.0 GT/s, long channel, TX FIR tuned for long")
    print(f"  + CTLE       eye {eye(wave, bits):+4.0f}%")
    print(f"  + CTLE + DFE eye {eye(wave, bits, dfe=True):+4.0f}%")


if __name__ == "__main__":
    main()
```

표준 라이브러리만 쓰므로 PC에서 바로 실행할 수 있습니다.

```bash
python3 eye.py
```

```text
no equalization, long channel
  2.5 GT/s  loss  4.3 dB  eye  +80%
  5.0 GT/s  loss 12.3 dB  eye  +20%
  8.0 GT/s  loss 21.0 dB  eye  -19%
8.0 GT/s, TX FIR only
  tuned for off   pre=0.000 post=0.000  long  -19%  short  +41%
  tuned for long  pre=0.100 post=0.275  long   +9%  short  +25%
  tuned for short pre=0.050 post=0.100  long   -8%  short  +46%
8.0 GT/s, long channel, TX FIR tuned for long
  + CTLE       eye  +16%
  + CTLE + DFE eye  +19%
```

![같은 배선의 눈 그림 세 개. 2.5 GT/s는 보정 없이 눈 높이 +80%로 열려 있고, 8 GT/s는 보정 없이 -19%로 닫혀 있으며, 송신 FIR과 CTLE를 넣은 8 GT/s는 +16%로 다시 열린다](/images/blog/hardware/pcie/diagrams/ch09-eye.svg)

그림은 이 스크립트가 만든 파형을 그대로 겹쳐 그린 것입니다. 눈 높이는 송신 전압 폭에 대한 비율이고, 음수는 눈이 닫혔다는 뜻입니다. 같은 배선이 2.5 GT/s에서는 +80%인데 8 GT/s에서는 -19%입니다. 보정을 넣으면 +16%까지 다시 열립니다.

더 중요한 결과는 가운데 세 줄입니다. 수신 보정이 없을 때, 짧은 배선에 맞춘 송신 설정을 긴 배선에 쓰면 눈이 -8%로 닫힙니다. 긴 배선용 설정은 짧은 배선에서도 눈을 열지만, +46%까지 열릴 눈이 +25%에 그칩니다. **가장 좋은 값이 배선마다 다른 것입니다.** 송신 칩은 어떤 보드에서 어떤 카드와 연결될지 미리 알 수 없습니다. 그래서 PCIe는 링크를 올릴 때 양쪽이 값을 맞춰 봅니다([LeCroy](https://blog.teledynelecroy.com/2014/11/an-under-hood-view-of-pcie-30-link.html)). 이 과정이 link equalization입니다.

> ⚠️ 이 모델은 원리를 보이는 장난감입니다. 잡음, 지터, 누화, 반사가 없고 DFE는 판정이 항상 맞는다고 가정합니다. 송신 설정은 수신 보정 없이 골랐으므로, CTLE와 DFE까지 켜면 가장 좋은 송신 설정도 달라집니다. 필터의 주파수와 보정 세기는 차이가 잘 보이도록 고른 값이며, PCIe 규격의 채널이나 합격 기준이 아닙니다. 실제 채널은 측정한 S-parameter와 전용 시뮬레이터로 평가합니다. 동작 중인 16 GT/s 이상 링크의 여유는 수신기가 스스로 재는 Lane Margining으로 볼 수 있습니다([Ch 19](/blog/embedded/hardware/pcie/chapter19-advanced-features)).

### Phase 0~3에서 하는 일

equalization은 8 GT/s 이상으로 처음 올라갈 때 Recovery 안에서 네 phase로 진행됩니다. 송신 FIR 설정은 preset이라는 이름의 정해진 조합으로 준비되어 있고(8 GT/s와 16 GT/s에서는 11개, SNLA415), 양쪽은 preset에서 출발해 값을 다듬습니다. 아래 표에서 downstream port는 root port나 switch의 아래쪽 포트, upstream port는 장치 쪽 포트입니다.

| Phase | 하는 일 | 끝나면 |
|------|------|------|
| 0 | downstream port가 lane마다 쓸 preset을 알려 주고 새 속도로 올라감 | 장치가 그 preset으로 송신 |
| 1 | 정해진 패턴을 반복해 보내며 최소한 대화가 되는지 확인 | 비트 오류율 10⁻⁴ 미만 |
| 2 | 장치가 자기 수신을 조정하면서 downstream port의 송신을 바꿔 달라고 요청 | 내려오는 방향이 맞춰짐 |
| 3 | 역할을 바꿔 downstream port가 장치의 송신을 조정 | 올라가는 방향이 맞춰짐, 목표 오류율 10⁻¹² 미만 |

phase 0·1과 오류율은 TI SNLA415의 6절, phase 2·3에서 누가 누구를 조정하는지는 [AMD PG239](https://docs.amd.com/r/en-US/pg239-pcie-phy/Equalization-Sequences)와 LeCroy의 설명을 따랐습니다. 안경을 맞출 때 렌즈를 바꿔 끼우며 "이게 나아요, 저게 나아요"를 묻는 것과 같습니다. 보는 사람은 받는 쪽이고, 렌즈를 바꾸는 사람은 보내는 쪽입니다.

기본 방식에서는 이 과정을 속도 단계마다 한 번씩 합니다. 32 GT/s 링크라면 8, 16, 32 GT/s에서 세 번입니다. 다만 32 GT/s부터는 양쪽이 합의하면 중간 속도의 equalization을 건너뛰는 선택 모드도 있습니다([Synopsys](https://www.synopsys.com/blogs/chip-design/reduce-pcie-5-0-link-time.html)). 그런 링크에서는 8 GT/s 보정이 끝나지 않은 것으로 보여도 고장이 아닙니다.

멈춘 phase는 볼 방향을 좁혀 줍니다. phase 2에서 멈췄다면 내려오는 방향(포트 송신에서 장치 수신)을, 3에서 멈췄다면 올라가는 방향을 먼저 봅니다. phase 1도 통과하지 못했다면 두 방향 모두 후보입니다.

보정으로도 부족할 만큼 배선이 길면 중간에 신호를 되살리는 redriver나 retimer를 넣습니다. 64 GT/s부터는 한 번에 2비트를 싣는 PAM4 변조를 쓰며, encoding과의 관계는 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)에서 다룹니다.

## 손으로 재훈련 걸기

불안정한 링크를 만났을 때 가장 빨리 해 볼 수 있는 실험은 상한을 낮춰 다시 맞춰 보는 것입니다. 2.5 GT/s에서는 equalization을 거치지 않으므로, 낮춰서 링크가 살아난다면 연결 자체는 되어 있고 고속 신호가 문제라고 좁힐 수 있습니다.

> ⚠️ 재훈련하는 동안 그 링크의 통신이 멈추고, 실패하면 아래 장치가 사라집니다. 루트 파일시스템이 있는 디스크나 지금 접속 중인 네트워크 카드의 링크에서는 하지 마세요. 디스크라면 마운트를 해제하고, 장치의 드라이버를 먼저 뗍니다(`echo 0000:01:00.0 > /sys/bus/pci/devices/0000:01:00.0/driver/unbind`, 주소는 자기 장치의 것). 시리얼 콘솔처럼 그 링크를 거치지 않는 접속을 확보한 뒤에 합니다.

두 레지스터 모두 장치가 아니라 **포트**에 씁니다. Target Link Speed는 포트가 training sequence에서 알리는 속도를 제한하고, Retrain Link도 포트에 있는 비트이기 때문입니다. 첫 줄의 주소는 자기 보드의 포트 주소로 바꾸고 root로 `bash retrain.sh`를 실행합니다.

```bash title="retrain.sh"
P=00:03.0
setpci -s $P CAP_EXP+30.w                # read Link Control 2 and write it down
setpci -s $P CAP_EXP+12.w=4000           # clear LBMS, touch no other status bit
setpci -v -s $P CAP_EXP+30.w=0001:000f   # Target Link Speed = 2.5 GT/s
setpci -v -s $P CAP_EXP+10.w=0020:0020   # Retrain Link
sleep 1
setpci -s $P CAP_EXP+30.w CAP_EXP+12.w   # did the target stick, is LBMS set?
```

`값:마스크` 형식은 레지스터를 읽어 마스크에 해당하는 비트만 바꾼 뒤 전체를 다시 씁니다. 이 방식은 Link Control처럼 평범한 레지스터에는 알맞지만, Link Status에는 위험합니다. LBMS는 1을 쓰면 지워지는 RW1C(Read/Write 1 to Clear) 비트라서, 이미 켜져 있던 비트를 읽어 그대로 쓰는 순간 지워집니다. 그래서 LBMS를 지울 때는 마스크 없이 `4000`만 씁니다.

같은 이유로 `CAP_EXP+10.l=20:20`처럼 32비트로 읽고 쓰는 것도 피합니다. Link Control(0x10)과 Link Status(0x12)는 붙어 있어서, 켜져 있던 LBMS와 LABS가 함께 지워집니다.

`Train+`(Link Status의 0x0800)인 동안 Retrain Link를 쓰면 새 상한이 이번 training에 반영되지 않을 수 있습니다. 결과가 그대로면 한 번 더 겁니다.

시리즈 VM에서 실행한 결과입니다.

```text
0004
0000:00:03.0 (cap 10 @54) @84 0004->(0001:000f)->0001
0000:00:03.0 (cap 10 @54) @64 0000->(0020:0020)->0020
0004
2011
```

`-v`가 찍는 `0004->(0001:000f)->0001`은 성공했다는 뜻이 아니라 **쓰려고 한 값**입니다. 마지막 두 줄에서 다시 읽은 Link Control 2는 `0004`(16 GT/s) 그대로이고, Link Status `2011`에는 LBMS(0x4000)가 켜지지 않았습니다. QEMU가 두 쓰기를 모두 무시한 것입니다. QEMU는 장치마다 쓸 수 있는 비트를 `wmask`로 정하는데, `pcie-root-port`의 초기화 코드([`pcie_root_port.c:92-103`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/pci-bridge/pcie_root_port.c#L92-103))는 Link Control과 Link Control 2에 쓰기 허용 비트를 넣지 않습니다. Target Link Speed가 처음부터 16 GT/s인 것은 QEMU가 포트의 최고 속도로 채워 둔 값입니다.

실제 포트에서는 이 두 값으로 재훈련이 됐는지 판단합니다. Retrain Link는 읽으면 0이 나오는 비트이므로 그 비트로는 알 수 없습니다. 대신 링크가 끊기지 않은 채 재훈련이 끝나면 LBMS가 켜집니다. 처음부터 끊겨 있었거나 도중에 끊긴 링크에서는 켜지지 않을 수 있습니다. 미리 지워 둔 LBMS가 1이 됐다면 재훈련이 끝난 것이고, `DLActive`(0x2000)도 켜져 있으면 링크가 살아 있는 것입니다. 원하는 속도로 올라왔는지는 Link Status의 bit 3:0에서 따로 확인합니다. 2.5 GT/s라면 1입니다. 끊겨 있던 링크이거나 LBMS를 먼저 지울 수 있는 6.13 이후의 커널이라면 속도와 `DLActive`로 판단합니다.

끝나면 적어 둔 값으로 되돌리고 다시 재훈련합니다. 이 예에서는 처음 읽은 값이 `0004`였습니다.

```bash
setpci -s 00:03.0 CAP_EXP+30.w=0004:000f
setpci -s 00:03.0 CAP_EXP+10.w=0020:0020
sleep 1
setpci -s 00:03.0 CAP_EXP+30.w CAP_EXP+12.w   # first value back to the original?
```

되돌린 뒤에도 링크가 올라오지 않으면 장치의 전원을 껐다 켜거나 재부팅합니다. `setpci`로 쓴 값은 파일에 저장되지 않으므로 전원을 완전히 끊었다 켜면 펌웨어가 정한 값으로 돌아갑니다.

## 실제 사례: 두 속도 사이를 오가는 링크

이 실험을 커널이 자동으로 하는 경우가 있습니다. Linux v6.12의 `pcie_failed_link_retrain()`은 ASMedia ASM2824(Gen 3 switch) 아래에 Pericom PI7C9X2G304(Gen 2 switch)를 연결했을 때 생긴 문제를 다룹니다([`quirks.c:37-139`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/quirks.c#L37-L139)).

두 switch는 5.0 GT/s로 맞추거나, 안 되면 2.5 GT/s로 내려와야 합니다. 그런데 실제로는 두 속도 사이를 끝없이 오갔고, 데이터 링크 계층은 한 번도 준비되지 못했습니다. LT 비트는 약 84%의 시간 동안 켜져 있었습니다. 상한을 2.5 GT/s로 낮추자 통신이 됐고, 그 상태에서 상한을 다시 올려 재훈련하자 이번에는 5.0 GT/s로 잡혔습니다.

커널은 다음 순서로 처리합니다. 앞의 손 절차와 거의 같습니다.

1. downstream port이고, `DLActive`를 보고할 수 있으며, Link Control 2가 있는지 확인합니다.
2. LBMS는 켜지고 `DLActive`(DLLLA)는 꺼져 있으면 `broken device, retraining non-functional downstream link at 2.5GT/s`를 로그에 남깁니다.
3. Target Link Speed를 2.5 GT/s로 낮추고 재훈련합니다.
4. 실패하면 `retraining failed`를 남기고, 원래 값으로 되돌려 다시 재훈련한 뒤 끝냅니다.
5. `DLActive`가 켜져 있고 상한이 2.5 GT/s이며 **포트가 ASM2824이면**, 상한을 `LnkCap`의 최고 속도로 올려 재훈련합니다.

2~4번은 1번 조건을 만족하는 모든 포트에 적용되지만 5번은 ASM2824에만 적용됩니다. 펌웨어가 미리 2.5 GT/s로 낮춰 둔 링크도 5번에서 풀리는데, 이때도 포트가 ASM2824여야 합니다. 따라서 v6.12에서 다른 포트가 이 경로로 살아나면 **2.5 GT/s에 묶인 채로 남습니다.** 앞의 `3-capped.txt`가 바로 그 모습입니다. 느린 링크의 원인을 배선에서 찾기 전에 `dmesg`에서 `broken device`를 검색해 볼 이유입니다.

이 조건은 커널 버전에 따라 다릅니다. [v7.3의 같은 함수](https://github.com/torvalds/linux/blob/v7.3/drivers/pci/quirks.c)에는 ASM2824 ID 조건이 없습니다. 최고 속도가 2.5 GT/s보다 높은 포트에 2.5 GT/s 상한이 걸려 있으면 풀어 보고, 실패하면 원래 상한으로 되돌립니다.

재훈련 자체는 `pcie_retrain_link()`가 맡습니다([`pci.c:4715-4749`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L4715-L4749)). 손 절차와 비교하면 두 가지를 더 챙깁니다. 먼저 이미 진행 중인 training이 끝나기를 기다린 뒤 Retrain Link를 씁니다. 진행 중에 쓰면 새 설정이 이번 training에 반영된다는 보장이 없기 때문입니다. 이 대기가 실패하면 Retrain Link를 쓰지 않고 돌아갑니다. 또 일부 Pericom bridge처럼 Retrain Link 비트를 직접 지워 줘야 training이 끝나는 장치도 따로 처리합니다. 대기 한도는 각각 1초이며, 끝나면 LBMS를 지워 다음 문제의 흔적을 받을 준비를 합니다.

## 자주 하는 실수

### "느리게라도 잡혔으니 괜찮다"

기대값보다 느린 링크는 가장 쉬운 단계만 통과한 상태입니다. 양쪽 `LnkCap`이 더 빠른 속도를 지원하는데 2.5 GT/s로 잡혔다면, 고속 신호에 문제가 있거나, 누군가 상한을 걸어 두었거나, 하드웨어가 스스로 속도를 낮춘 것입니다. 마지막 경우에는 `ABWMgmt`가 켜질 수 있습니다. 장치가 동작하더라도 판정 스크립트로 이유를 확인합니다.

### "`EqualizationComplete-`이니 보정에 실패했다"

2.5 GT/s나 5 GT/s까지만 지원하는 링크는 equalization을 하지 않으므로 이 비트가 꺼져 있는 것이 정상입니다. 기대 속도가 8 GT/s 이상일 때만 의미가 있습니다. 16 GT/s 링크라면 Link Status 2가 모두 `+`여도 16 GT/s 보정은 실패했을 수 있습니다. 앞의 `4-eq-stuck.txt`가 그런 경우입니다.

### "장치 쪽 `LnkSta`만 봤다"

`DLActive`는 이를 보고할 수 있는 포트에서만 의미가 있고, 재훈련도 포트에서 겁니다. 링크가 끊기면 장치의 config space는 읽을 수조차 없습니다. 링크를 진단할 때는 항상 바로 위 포트에서 시작합니다.

## 정리

- 링크는 Detect → Polling → Configuration → L0 순서로 올라가고, 항상 2.5 GT/s로 시작해 Recovery에서 속도를 올립니다. 느린 링크는 앞 단계를 통과한 링크입니다.
- 표준 레지스터는 결과를, 컨트롤러 레지스터는 현재 상태를 보여 줍니다. 상태 번호는 컨트롤러마다 다릅니다.
- `DLActive`로 연결 여부를, LBMS로 실패의 흔적을, 양쪽 `LnkCap`의 작은 값으로 기대 속도·폭을 정합니다.
- 배선은 빠를수록 신호를 더 뭉개고, 알맞은 보정값은 배선마다 다릅니다. 그래서 8 GT/s부터는 링크마다 equalization을 합니다.
- 재훈련은 상한을 낮추고 Retrain Link를 쓰는 두 번의 쓰기입니다. 쓴 뒤에는 반드시 다시 읽어 확인합니다.

## 다음 편

[Ch 10: Linux PCI Basics — enumeration·driver model](/blog/embedded/hardware/pcie/chapter10-linux-basics)에서는 링크가 올라온 다음을 다룹니다. Linux가 그 링크 너머의 장치를 찾고, 자원을 나눠 주고, 드라이버를 붙이는 과정을 시리즈 VM에서 따라갑니다.

## 관련 항목

- [Ch 6: Power Management](/blog/embedded/hardware/pcie/chapter06-power-management) — L0s·L1이 켜지는 조건과 켜지지 않을 때 볼 값
- [Ch 8: Data Link Layer](/blog/embedded/hardware/pcie/chapter08-dllp) — `DLActive`와 링크 오류가 AER에 남는 방식
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 링크는 정상인데 장치가 보이지 않을 때
- [Ch 19: Advanced Features](/blog/embedded/hardware/pcie/chapter19-advanced-features) — 동작 중인 링크의 여유를 재는 Lane Margining
- [Embedded Debugging Ch 8: CXL 링크 디버깅](/blog/tools/debugging/embedded/chapter08-cxl-link-debug) — 같은 레지스터로 CXL 장치가 사라지는 단계를 찾는 방법

## 참고 자료

- [TI SNLA415, PCIe Link Training Overview](https://www.ti.com/lit/pdf/snla415) — 단계별 동작, equalization phase 0·1과 오류율
- Teledyne LeCroy: [An Under the Hood View of PCIe 3.0 Link Training](https://blog.teledynelecroy.com/2014/11/an-under-hood-view-of-pcie-30-link.html), [The Hows and Whys of PCIe 3.0 Dynamic Link Equalization](https://blog.teledynelecroy.com/2014/11/the-hows-and-whys-of-pcie-30-dynamic.html) — LTSSM 전이, 보정이 필요한 이유
- [AMD PG239, Equalization Sequences](https://docs.amd.com/r/en-US/pg239-pcie-phy/Equalization-Sequences)와 [PG213 v1.3](https://www.amd.com/content/dam/xilinx/support/documents/ip_documentation/pcie4_uscale_plus/v1_3/pg213-pcie4-ultrascale-plus.pdf) — phase 2·3의 역할, lane 손실과 lane reversal
- [Intel PIPE 7.1](https://cdrdv2-public.intel.com/643108/643108_PIPE_Arch_Spec_Rev_7_1.pdf) — SKP, FTS, polarity inversion
- Intel 13세대 Core 데이터시트 2권: [Link Status](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/link-status-lsts-offset-52/), [Link Control](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/link-control-lctl-offset-50/), [Link Control 2](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/link-control-2-lctl2-offset-70/), [Link Status 2](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/link-status-2-lsts2-offset-72/), [Lane Error Status](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/lane-error-status-les-offset-a38/), [16.0 GT/s Status](https://edc.intel.com/content/www/us/en/design/publications/13th-generation-core-processors-datasheet-volume-2-of-2/physical-layer-16-0-gt-s-status-pl16s-offset-aa8/)
- Linux v6.12: [`pcie-mediatek-gen3.c:197-226`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/pcie-mediatek-gen3.c#L197-L226), [`pcie-bt1.c:43-79`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pcie-bt1.c#L43-L79) — LTSSM 번호표
- pciutils v3.13.0: [`setpci.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/setpci.c), [`ls-ecaps.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-ecaps.c) — `값:마스크` 처리, `LaneErrStat` 출력
- [Xilinx PCIe Debug K-Map](https://xilinx.github.io/pcie-debug-kmap/pciedebug/build/html/docs/Link_Training/general_debug_checklist_reasons_questions.html) — 링크가 올라오지 않을 때의 점검 목록

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12, QEMU 11.2.0, pciutils 3.13.0 기준입니다. PCI Express Base Specification 본문은 인용하지 않으며, 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
