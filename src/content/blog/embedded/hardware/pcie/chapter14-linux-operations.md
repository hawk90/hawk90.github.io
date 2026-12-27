---
title: "Ch 14: Linux Operations — Hot-plug·AER Recovery·DPC·ARI"
slug: "embedded/hardware/pcie/chapter14-linux-operations"
date: 2026-05-19T09:14:00
description: "운영 중에 PCIe 장치가 사라졌을 때 누가 뺀 것인지 link가 끊긴 것인지 커널 로그로 구분합니다. hot-plug가 진행되는 단계와 멈춘 곳을 찾는 법, AER·DPC 복구와의 관계, PF 제거와 ARI까지 따라갑니다."
series: "PCIe Deep Dive"
seriesOrder: 14
tags: [pcie, hotplug, aer-recovery, dpc, ari, linux-operations]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **Linux는 link가 끊긴 것과 카드를 뺀 것을 똑같이 "제거"로 처리합니다.** 그래서 장치가 사라졌다는 사실만으로는 원인을 알 수 없습니다. `Button press`가 찍혔는지 `Link Down`이 찍혔는지로 먼저 나누고, 지금 slot에 카드가 있는지, 있다면 같은 카드인지를 따로 확인합니다.

## 어떤 문제를 푸는가

돌고 있던 서버에서 PCIe 장치가 `lspci`에서 사라졌습니다. 누군가 정상으로 뺐을까요, 예고 없이 뽑았을까요, 아니면 카드는 그대로인데 link가 끊겼을까요? 새로 꽂았는데 나타나지 않는다면 어디까지 가다 멈췄을까요?

답은 대부분 `dmesg`의 `pciehp` 줄에 있습니다. `pciehp`는 PCIe slot에서 일어나는 일을 맡는 커널 드라이버입니다. 이 글은 시리즈 VM의 빈 slot에 장치를 붙였다 떼며 로그를 한 줄씩 읽고, 정상 제거와 다른 경우를 커널 소스로 비교합니다.

VM은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM(QEMU 11.1.3 virt, Debian 13, 커널 6.12.116)이고, 장치는 QEMU monitor의 `device_add`와 `device_del`로 붙이고 뗐습니다. 예고 없이 뽑기와 DPC는 이 VM에서 실행하지 않았으므로 Linux v6.12 소스에서 확인한 동작으로 설명합니다.

## slot은 여섯 상태를 오갑니다

카드를 꽂을 수 있는 root port나 switch의 downstream port에는 slot 레지스터가 있습니다. `pciehp`는 여기서 세 가지 신호를 받습니다.

| 신호 | Slot Status 비트 | 언제 켜지나 |
|---|---|---|
| Attention Button | `PCI_EXP_SLTSTA_ABP` | 사람이 slot 옆의 버튼을 누름 |
| Presence Detect Changed | `PCI_EXP_SLTSTA_PDC` | 카드가 꽂히거나 빠짐 |
| Data Link Layer State Changed | `PCI_EXP_SLTSTA_DLLSC` | link가 올라오거나 내려감 |

신호를 받으면 slot의 상태를 바꿉니다.

![pciehp의 slot 상태. 꺼짐에서 버튼을 누르면 켜기 예고로 5초 기다린 뒤 켜는 중, 켜짐으로 간다. 켜짐에서 버튼을 누르면 끄기 예고를 거친다. 카드나 link가 나타나거나 사라지면 예고 없이 바로 켜는 중이나 끄는 중으로 간다](/images/blog/hardware/pcie/diagrams/ch14-slot-states.svg)

바깥쪽 길은 사람이 버튼으로 예고한 경우입니다. 기다리는 5초 동안 slot의 전원 표시등(Power Indicator)이 깜빡입니다. 5초 안에 다시 누르면 취소되어 원래 상태로 돌아갑니다. 안쪽 길은 예고 없이 신호가 온 경우입니다. 주황색 화살표가 장애를 볼 때 중요합니다. **카드가 빠진 것과 link만 끊긴 것이 같은 길로 들어갑니다**(`pciehp_ctrl.c:226-253`).

slot이 무엇을 갖췄는지는 부팅 때 한 줄로 찍힙니다.

```text
pcieport 0000:00:03.0: pciehp: Slot #1 AttnBtn+ PwrCtrl+ MRL- AttnInd+ PwrInd+ HotPlug+ Surprise+ Interlock+ NoCompl- IbPresDis- LLActRep+
```

| 표시 | 뜻 | 운영에서 달라지는 것 |
|---|---|---|
| `AttnBtn+` | 버튼이 있음 | 버튼으로 5초 예고를 할 수 있음. `-`면 꽂는 즉시 켬. `+`면 카드 감지 신호는 켜지 않음(`pciehp_hpc.c:793-802`) |
| `PwrCtrl+` | slot 전원을 소프트웨어로 끌 수 있음 | 제거할 때 전원까지 내림 |
| `MRL+` | 카드를 고정하는 걸쇠의 센서가 있음 | 걸쇠가 열려 있으면 켜지 않고 `Latch open`을 남김 |
| `HotPlug+` | hot-plug를 지원 | 없으면 `pciehp`가 맡지 않음 |
| `Surprise+` | 예고 없이 빠질 수 있다고 알림 | 뽑아도 데이터가 안전하다는 뜻은 아님 |
| `LLActRep+` | link가 살아 있는지 보고함 | Link Status의 `DLActive`를 믿을 수 있음 |

이 줄이 아예 없으면 `pciehp`가 그 port를 맡지 않은 것입니다. 펌웨어가 hot-plug 제어권을 넘겨주지 않았거나([Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)의 `_OSC`), port가 hot-plug를 지원하지 않는 경우입니다. 펌웨어가 ACPI로 hot-plug를 맡는 slot은 `acpiphp`라는 다른 드라이버가 처리하므로, 카드를 붙이고 떼도 `pciehp` 줄이 나오지 않습니다.

## 붙일 때 — 로그 한 줄이 한 단계입니다

비어 있던 7번 slot(root port `00:07.0`)에 virtio-net을 붙였습니다.

```text
(qemu) device_add virtio-net-pci,id=vn5,bus=rp5,packed=on,disable-legacy=on
```

```text
pcieport 0000:00:07.0: pciehp: Slot(7): Button press: will power on in 5 sec
pcieport 0000:00:07.0: pciehp: Slot(7): Card present
pcieport 0000:00:07.0: pciehp: Slot(7): Link Up
pci 0000:08:00.0: [1af4:1041] type 00 class 0x020000 PCIe Endpoint
pci 0000:08:00.0: BAR 4 [mem 0x00000000-0x00003fff 64bit pref]
pci 0000:08:00.0: BAR 4 [mem 0x8000c00000-0x8000c03fff 64bit pref]: assigned
pcieport 0000:00:07.0: PCI bridge to [bus 08]
virtio-pci 0000:08:00.0: Adding to iommu group 13
virtio-pci 0000:08:00.0: enabling device (0000 -> 0002)
virtio_net virtio3 ens7: renamed from eth0
```

QEMU는 `device_add`를 받으면 카드를 꽂고 버튼까지 누른 것으로 slot에 알립니다(`hw/pci/pcie.c`의 `pcie_cap_slot_plug_cb()`). 그래서 명령이 성공했다고 나온 직후의 `lspci`에는 장치가 없습니다. 5초를 기다려야 합니다.

장치가 끝내 나타나지 않으면 마지막으로 찍힌 줄을 찾습니다. 다음에 나와야 할 줄 대신 무엇이 찍혔는지가 멈춘 이유입니다.

| 단계 | 정상일 때 | 멈췄을 때의 줄 | 볼 곳 |
|---|---|---|---|
| 신호 | `Button press` 또는 `Card present` | 아무 줄도 없음 | 부팅 로그의 `Slot #7` 줄이 있는지. `AttnBtn+ PwrCtrl+`면 버튼을 눌렀는지 |
| 카드 확인 | `Card present` | `Card not present`, `Latch open` | 카드가 끝까지 꽂혔는지, 걸쇠가 닫혔는지 |
| link | `Link Up` | `No link`, `Cannot train link` | 카드 접점, slot 전원, 배선, [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer) |
| 응답 | `[1af4:1041] type 00` | `No device found` | link는 살았지만 카드가 config 읽기에 답하지 않음 |
| 전원 | (줄 없음) | `Power fault` | slot 전원, 카드의 소비 전력 |
| 주소 | `BAR 4 [...]: assigned` | `can't assign; no space` | 아래의 bridge window |
| 드라이버 | `enabling device` | `probe ... failed` 또는 줄 없음 | [Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics) |

`Card present`와 `Link Up`은 전원을 켜기 전에 읽은 상태라서 둘 중 하나만 찍힐 수도 있습니다. `Link Up`이 없다는 것만으로 실패라고 보지 말고 `No link`가 있는지를 봅니다.

### 주소가 모자라 멈추는 경우

BAR는 위쪽 port가 가진 주소 범위(bridge window) 안에 놓입니다. 이 VM은 slot이 비어 있을 때부터 `/proc/iomem`에 7번 slot 몫으로 `10a00000-10bfffff`와 `8000c00000-8000dfffff`를 잡아 두었습니다. 각각 2 MB입니다. 나중에 꽂을 카드를 위해 커널이 빈 slot마다 예약하는 [기본 크기](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L4604-L4609)와 같습니다.

virtio-net은 16 KB만 쓰므로 문제가 없었습니다. BAR가 수백 MB인 카드라면 2 MB에 들어가지 않습니다. 커널은 창을 키워서 한 번 더 시도하지만(`setup-bus.c:2230-2301`), 더 위쪽 port의 범위도 모자라면 `can't assign; no space`를 남깁니다. 부팅할 때 꽂혀 있으면 되고 나중에 꽂으면 안 되는 카드가 있다면 이 줄부터 찾습니다. 커널 인자 `pci=hpmmioprefsize=1G`처럼 예약을 늘리고 재부팅하는 방법이 있습니다.

## 정상으로 뗄 때 — 로그가 한 줄이거나 없습니다

같은 장치를 `device_del vn5`로 뗐습니다. 커널 로그는 한 줄뿐입니다.

```text
pcieport 0000:00:07.0: pciehp: Slot(7): Button press: will power off in 5 sec
```

5초 뒤 드라이버가 내려가고 slot의 전원이 꺼지지만, 성공했다는 줄은 없습니다. 전원을 끄면 link도 끊어지는데 `Link Down`도 찍히지 않습니다. `pciehp`가 스스로 끈 결과로 생긴 신호는 버리기 때문입니다(`pciehp_ctrl.c`의 `remove_board()`). 제거가 끝났는지는 레지스터로 확인합니다.

```bash
sudo lspci -s 00:07.0 -vv | grep -E "SltSta|LnkSta:" -A1
```

| | 꽂은 뒤 | 뗀 뒤 |
|---|---|---|
| Slot Status의 `PresDet` (카드가 있음) | `PresDet+` | `PresDet-` |
| Link Status의 `DLActive` (link가 살아 있음) | `DLActive+` | `DLActive-` |

실제 서버에서 버튼이 없거나 멀리 있으면 sysfs로 같은 일을 합니다. 디스크라면 먼저 unmount합니다.

> ⚠️ slot 번호를 잘못 고르면 돌고 있는 다른 장치의 전원이 꺼집니다. `address`에 나온 주소가 뗄 장치인지 확인한 뒤에 씁니다.

```bash
cat /sys/bus/pci/slots/7/address            # 0000:08:00, check before you cut power
echo 0 | sudo tee /sys/bus/pci/slots/7/power
```

이 길은 5초를 기다리지 않고, 명령은 제거가 끝난 뒤에 돌아옵니다(`pciehp_sysfs_disable_slot()`). **그리고 `pciehp` 줄을 하나도 남기지 않습니다.** 카드를 뽑지 않았다면 같은 파일에 1을 써서 다시 켭니다. 부팅 때 `Slot #` 줄이 있던 slot에서 로그 없이 장치가 사라졌다면, 누군가 이 파일이나 장치의 `remove` 파일에 쓴 것인지 셸 기록과 자동화 도구를 확인합니다. `remove`는 장치 객체만 지우고 slot 전원은 그대로 두므로 카드를 뽑을 준비가 된 것이 아닙니다([Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)).

## 예고 없이 사라질 때

카드를 그냥 뽑거나 link가 끊기면 5초 예고가 없습니다. `pciehp`는 `Link Down`이나 `Card not present`를 남기고 곧바로 장치를 지웁니다. 정상 제거와 다른 점은 순서입니다.

| | 정상 제거 | 예고 없는 제거 |
|---|---|---|
| 드라이버가 내려갈 때 장치는 | 아직 응답함 | 이미 없음 |
| 드라이버의 마지막 쓰기 | 장치에 도착함 | 사라짐 |
| 장치에서 읽은 값 | 정상 | 모든 비트가 1 (`0xffffffff`) |
| 처리하던 I/O | 끝내고 내려갈 수 있음 | 실패로 끝남 |

커널은 드라이버를 내리기 전에 장치마다 "연결 끊김" 표시를 합니다(`pciehp_pci.c`의 `pciehp_unconfigure_device()`). 이 표시가 있으면 config 읽기는 버스로 나가지 않고 바로 모두 1을 돌려줍니다. 드라이버가 BAR를 직접 읽는 것까지 막아 주지는 않습니다. 그래서 상태 레지스터의 특정 비트가 1이 되기를 기다리는 코드는 없는 장치를 보고도 "준비됐다"고 믿을 수 있습니다. 드라이버를 쓴다면 읽은 값 전체가 모두 1인지부터 확인합니다.

이제 처음 질문에 답할 수 있습니다. 사라진 장치의 바로 위 port에서 찍힌 줄을 봅니다.

| `pciehp` 로그 | 알 수 있는 것 | 다음에 할 일 |
|---|---|---|
| `Button press: will power off in 5 sec` | 버튼으로 정상 제거 | 누가 눌렀는지 확인 |
| 없음. 부팅 때 `Slot #` 줄은 있었음 | sysfs의 `power`나 `remove`로 제거, 또는 더 위쪽 port가 통째로 사라짐 | 셸 기록, 자동화 도구, 위쪽 port의 로그 |
| 없음. 부팅 때 `Slot #` 줄도 없었음 | `pciehp`가 맡지 않은 port라 이 로그로는 모름 | `acpiphp` slot인지, 카드가 꽂혀 있는지 |
| `Link Down`만 있고 끝 | 제거한 뒤 카드도 link도 보이지 않음. 뽑았을 때 흔한 모습 | slot을 눈으로 확인 |
| `Link Down`, `Card not present`로 끝 | 카드 감지 신호도 바뀌었고, 제거한 뒤 카드와 link가 보이지 않음 | 꽂힌 상태, 고정 장치 |
| 그 뒤에 `Card present`, 새 장치의 `[1af4:1041]` 같은 줄 | 카드가 있고 다시 등록됨. 같은 카드인지는 모름 | serial number 비교, AER 로그, 전원, 배선 |
| 그 뒤에 `Card present`, `No link` | 그 순간 카드는 감지됐는데 link가 없음 | 지금의 `PresDet`, 카드의 전원과 고장 |

줄의 이름을 글자 그대로 믿으면 두 곳에서 틀립니다. 첫째, `Card not present`는 카드가 없다고 확인한 결과가 아닙니다. **켜져 있던 slot에서 카드 감지 신호가 바뀌었다는 뜻**이고, 실제로 있는지는 그다음에 읽습니다. 그래서 카드를 재빨리 바꿔 꽂으면 `Card not present` 바로 뒤에 `Card present`가 나올 수 있습니다. 둘째, 뽑아도 이 줄이 없을 수 있습니다. 버튼이 있는 slot은 카드 감지 신호를 켜지 않습니다. 커널 커밋에 남은 [뽑은 기록](https://github.com/torvalds/linux/commit/2ae8fbbe1cd4)도 `Link Down` 한 줄뿐입니다.

`Card present`도 "카드는 그대로였다"는 증거가 아닙니다. 커널 주석은 다시 채워진 slot을 두고 "we cannot assume the card is the same"이라고 적습니다(`pciehp_ctrl.c:230-233`). 뽑는 도중에 link가 먼저 끊기면 아직 닿아 있는 카드를 감지해 `Card present`와 `No link`를 남기기도 합니다. 같은 카드인지는 serial number로 가립니다. `lspci -vv`의 `Device Serial Number`나 NVMe의 serial을 평소에 적어 두고 비교합니다.

어느 쪽이든 커널은 link가 잠깐 끊겼다 돌아온 장치를 **지운 뒤 새 장치로 다시 등록합니다.** `lspci`에는 멀쩡하게 다시 보이지만 드라이버는 처음부터 시작했고, 열려 있던 파일과 연결은 이미 실패했습니다. 이때 `Link Up`이 없어도 이상하지 않습니다. `PwrCtrl+`인 slot은 제거하면서 전원을 끄므로, 다시 켜기 전에 읽는 link는 꺼져 있습니다. `Card present`만 찍히고 바로 장치가 나타납니다. `PwrCtrl-`인 slot에서는 읽는 순간 link가 돌아와 있으면 `Link Up`도 찍힙니다.

이 표의 순서는 v6.12의 `pciehp_ctrl.c`를 하드웨어를 읽고 쓰는 함수만 대역으로 바꿔 PC에서 실행해 확인했습니다. 어떤 신호가 함께 오는지는 손으로 골라 넣었습니다. 실제 slot에서 카드를 뽑은 기록은 아니므로, 한 번 뽑을 때 신호가 여러 번 나뉘어 오면 줄이 더 늘 수 있습니다.

## 장치가 보고한 오류는 복구를 먼저 시도합니다

장치가 치명적인 오류를 보고하면 제거하기 전에 복구를 시도합니다. 오류를 알리는 AER은 [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)에서 봤습니다. 커널은 장치마다 드라이버의 `error_detected()`를 불러 어떻게 할지 묻고, 대답을 모아 다음 단계를 고릅니다(`err.c:191-278`).

| 드라이버의 대답 | 다음 단계 |
|---|---|
| `CAN_RECOVER` | `mmio_enabled()`를 부름. 치명적이지 않은 오류라면 link를 다시 세우지 않음. 치명적 오류라면 이 대답과 상관없이 link를 이미 reset한 뒤임 |
| `NEED_RESET` | `slot_reset()`을 부름. 드라이버가 장치를 처음부터 설정 |
| `RECOVERED` | `resume()`을 부르고 다시 I/O 시작 |
| `DISCONNECT` | 포기. `device recovery failed` |
| 콜백이 없음 | 포기. 같은 port 아래 다른 장치까지 복구하지 못함 |

마지막 줄이 흔한 실패입니다. 이 VM에서도 콜백이 없는 virtio-net은 `can't recover (no error_detected callback)`과 `device recovery failed`로 끝났습니다. 콜백이 있는 igb가 끝까지 복구하는 로그는 [Ch 15](/blog/embedded/hardware/pcie/chapter15-tools)에 있습니다. 실패해도 장치가 바로 `lspci`에서 사라지지는 않습니다. 보이는데 동작하지 않는 장치가 있으면 이 줄을 찾습니다.

DPC(Downstream Port Containment)가 있는 port는 한발 더 나갑니다. 치명적 오류가 오면 하드웨어가 link를 먼저 끊어 잘못된 데이터가 퍼지지 않게 합니다. 그런데 link가 끊기면 `pciehp`에도 `Link Down` 신호가 갑니다. 그대로 두면 복구하려던 장치를 `pciehp`가 지워 버리므로 둘은 이렇게 맞춥니다.

| 상황 | 커널이 하는 일 | 로그 |
|---|---|---|
| DPC 뒤 link가 돌아옴 | `pciehp`가 최대 4초 기다렸다가 신호를 버림. 장치는 그대로 | `containment event`, `Link Down/Up ignored (recovered by DPC)` |
| DPC 뒤 link가 돌아오지 않음 | `pciehp`가 제거로 처리 | `containment event`, `Link Down` |
| 카드를 뽑아서 DPC가 걸렸고, 오류가 Surprise Down으로 기록됨 | 오류로 보지 않고 DPC만 해제한 뒤 제거 | `containment event` 없이 `Link Down` |

(`dpc.c:103-127, 177-183, 337-371`, `pciehp_hpc.c:732-740`.) 첫 줄의 기준은 link뿐입니다. 드라이버의 콜백이 실패해도 link가 돌아왔으면 `pciehp`는 신호를 버립니다. 이때 장치는 `lspci`에 남은 채 `device recovery failed`가 찍힙니다.

`Link Down` 앞에 `containment event`나 `AER:` 줄이 있으면 오류가 먼저 보고된 것입니다. 그래도 사람이 뽑지 않았다고 단정할 수는 없습니다. **뽑는 것 자체가 Surprise Down이라는 치명적 오류로 보고될 수 있기 때문입니다.** AER의 자세한 줄에 `SDES`가 있으면 이 오류입니다. 앞의 커널 커밋에는 이 처리를 넣기 전에 카드를 뽑았을 때 `containment event`와 `SDES`가 함께 찍힌 로그가 있습니다. 다른 오류가 적혀 있고 카드가 그대로 있다면 link 쪽 원인을 찾습니다.

시리즈 VM의 port에는 DPC가 없어 실행하지 못했습니다. IBM POWER 서버는 EEH라는 별도 하드웨어로 같은 일을 하고, 드라이버의 콜백은 같은 것을 씁니다.

## PF를 떼면 VF도 사라집니다

SR-IOV 장치는 실제 기능인 PF가 가상 기능 VF를 만듭니다([Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)). VF 두 개를 켠 igb(`03:00.0`)를 `device_del igb0`으로 뗐습니다.

```text
pcieport 0000:00:05.0: pciehp: Slot(3): Button press: will power off in 5 sec
igb 0000:03:00.0: removed PHC on ens3
igb 0000:03:00.0: IOV Disabled
```

(VF의 link·MAC filter 줄을 뺀 발췌입니다.) PF의 드라이버가 내려가면서 `pci_disable_sriov()`를 불렀고, VF `03:10.0`과 `03:10.2`도 함께 사라져 bus 3이 비었습니다.

VF를 `vfio-pci`로 가상 머신에 넘겼다면 순서가 달라집니다. `vfio`는 VF를 쓰는 프로그램에 내놓으라고 요청하고, 놓을 때까지 제거를 붙잡아 둡니다([`vfio_unregister_group_dev()`](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/vfio_main.c#L385-L429)). 가상 머신이 VF를 내놓으면 그 안의 네트워크 카드가 사라지고, 내놓지 않으면 PF 제거가 끝나지 않습니다. PF가 꽂힌 slot의 전원을 끄기 전에 VF를 쓰는 가상 머신부터 옮깁니다. 이 실험의 VF는 호스트가 쓰고 있었고, 가상 머신에 넘긴 상태로는 떼 보지 않았습니다.

다시 붙이면 VF를 켜지 않아도 PF를 열거할 때 VF 8개분의 주소를 함께 잡습니다.

```text
pci 0000:03:00.0: VF BAR 0 [mem 0x00000000-0x0001ffff 64bit pref]: contains BAR 0 for 8 VFs
pci 0000:03:00.0: VF BAR 0 [mem 0x8000400000-0x800041ffff 64bit pref]: assigned
```

앞에서 본 2 MB 예약이 SR-IOV 카드에서 더 빨리 모자라는 이유입니다. 카드 자신의 BAR에 VF 몫이 더해집니다.

## ARI — 꽂은 카드에 따라 port의 설정이 바뀝니다

장치 하나는 원래 function을 8개까지 가집니다. 주소에서 function이 3비트이기 때문입니다. ARI(Alternative Routing-ID Interpretation)는 device 5비트까지 function 번호로 써서 256개로 늘립니다. VF를 많이 만드는 카드에 필요합니다.

ARI는 카드와 위쪽 port가 모두 지원해야 켜집니다. 커널은 카드를 열거할 때마다 확인해 port의 ARI Forwarding을 켜거나 끕니다(`pci.c:3540-3565`의 `pci_configure_ari()`). 시리즈 VM에서 두 root port가 갈립니다.

```text
== 00:03.0
		DevCtl2: Completion Timeout: 50us to 50ms, TimeoutDis- ARIFwd-
== 00:05.0
		DevCtl2: Completion Timeout: 50us to 50ms, TimeoutDis- ARIFwd+
		ARICap:	MFVC- ACS-, Next Function: 0
		IOVCtl:	Enable- Migration- Interrupt- MSE- ARIHierarchy+ 10BitTagReq-
```

(`00:05.0` 아래의 `ARICap`과 `IOVCtl`은 그 slot에 꽂힌 igb의 값입니다.) NVMe가 꽂힌 `00:03.0`은 꺼져 있고 igb가 꽂힌 `00:05.0`은 켜져 있습니다. 같은 slot이라도 카드를 바꿔 꽂으면 이 값이 바뀝니다. SR-IOV 카드에서 VF가 기대한 수만큼 나오지 않으면 카드보다 먼저 위쪽 port의 `ARIFwd`를 확인합니다. port가 ARI를 모르면 그 slot에서는 켤 수 없습니다.

## 자주 하는 실수

### "lspci에 다시 보이니 괜찮다"

link가 잠깐 끊겨도 커널은 장치를 지우고 새로 등록합니다. `dmesg`에 `Link Down`이 있으면 그 시각에 장치를 쓰던 프로그램은 오류를 받았습니다. 반복되면 카드보다 link를 의심합니다.

### "Surprise+니까 그냥 뽑아도 된다"

slot이 예고 없는 제거를 알아챌 수 있다는 뜻입니다. 쓰던 데이터를 지켜 주지는 않습니다. 디스크는 unmount하고 slot 전원을 끈 뒤 뽑습니다.

### "device_del이 끝났으니 지워졌다"

QEMU의 `device_del`은 버튼을 누를 뿐이고, 켜져 있는 slot이라면 게스트가 slot 전원을 꺼야 실제로 빠집니다. 자동화한다면 QMP(QEMU에 명령을 JSON으로 보내는 통로)의 `DEVICE_DELETED` 이벤트를 기다립니다. 게스트가 응답하지 않으면 이 이벤트는 오지 않습니다.

## 정리

- 장치가 사라지면 바로 위 port의 `pciehp` 줄을 찾습니다. `Button press`면 정상 제거, `Link Down`이면 예고 없는 제거입니다. 줄이 없으면 부팅 때 `Slot #` 줄이 있었는지부터 봅니다. 있었다면 sysfs를, 없었다면 `pciehp`가 맡지 않은 slot인지를 확인합니다.
- `Link Down` 뒤에 `Card present`가 와도 같은 카드가 그대로 있었다는 뜻은 아닙니다. 지금의 `PresDet`과 serial number로 확인합니다.
- 앞에 `AER:`나 `containment event`가 있으면 오류 종류를 읽습니다. `SDES`라면 뽑아서 생긴 오류일 수 있습니다.
- 꽂은 장치가 나타나지 않으면 카드 확인, link, 응답, 주소, 드라이버 순서로 마지막에 찍힌 줄을 찾습니다.
- PF를 떼면 VF가 모두 사라집니다. VF를 쓰는 쪽부터 비웁니다.

## 다음 편

[Ch 15: Tools — lspci·setpci·pcimem·protocol analyzer](/blog/embedded/hardware/pcie/chapter15-tools)에서는 여기서 쓴 `lspci`와 오류 주입을 포함해 시리즈에서 쓴 도구를 정리합니다. 도구가 보여 주지 않는 것도 짚습니다.

## 관련 항목

- [Ch 7: Error Handling](/blog/embedded/hardware/pcie/chapter07-error-handling) — 오류가 AER 로그로 올라오기까지와 복구가 실패하는 경우
- [Ch 9: Physical Layer](/blog/embedded/hardware/pcie/chapter09-physical-layer) — `No link`가 찍혔을 때 link가 올라오는 과정
- [Ch 12: Virtualization I](/blog/embedded/hardware/pcie/chapter12-virtualization-1) — PF가 VF를 만들고 가상 머신에 넘기는 방법
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — hot-plug 밖의 증상까지 모은 진단 순서

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12와 QEMU 11.1.3 기준입니다. hot-plug 코드는 [`drivers/pci/hotplug/pciehp_ctrl.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/hotplug/pciehp_ctrl.c)에서 읽기 시작하면 됩니다. 자료 정책은 [Ch 1의 시리즈 자료 출처 안내](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
