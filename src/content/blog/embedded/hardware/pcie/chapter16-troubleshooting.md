---
title: "Ch 16: Troubleshooting — 실무 시나리오북"
slug: "embedded/hardware/pcie/chapter16-troubleshooting"
date: 2026-05-19T09:16:00
description: "PCIe 장치가 말을 듣지 않을 때 묻는 다섯 가지 질문의 순서입니다. 응답, 드라이버, 주소, link, 오류를 한 번에 읽는 스크립트로 확인하고, dmesg는 조용한데 장치에는 오류가 남은 경우를 끝까지 따라갑니다."
series: "PCIe Deep Dive"
seriesOrder: 16
tags: [pcie, troubleshooting, debugging, scenarios]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **PCIe 장치가 동작하지 않으면 응답, 드라이버, 주소, link, 오류의 순서로 묻습니다.** 앞의 답이 "아니요"면 뒤의 값은 대개 그 결과이기 때문입니다. 그리고 답은 커널 로그가 아니라 레지스터에서 확인합니다. 로그는 커널이 하려고 한 일이나 커널에 도착한 일만 적습니다.

## 어떤 문제를 푸는가

네트워크 카드를 쓰는 프로그램이 가끔 실패합니다. `lspci`에는 카드가 있고 드라이버도 붙어 있습니다. `dmesg`에는 오류가 한 줄도 없습니다. 카드 문제일까요, 드라이버 문제일까요, 아니면 PCIe와 상관없는 문제일까요?

증상 이름으로 검색하면 후보가 수십 개 나옵니다. 이 글은 증상 대신 **순서**를 씁니다. 다섯 질문을 차례로 확인해 어느 장으로 가야 하는지 정하고, 위의 "조용한 실패"를 예로 끝까지 가 봅니다. 뒤에는 시리즈를 쓰면서 만난 증상을 두 묶음으로 정리했습니다. 멀쩡해 보이지만 고장인 것과, 고장처럼 보이지만 정상인 것입니다.

사례는 모두 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM(QEMU 11.1.3 virt, Debian 13, 커널 6.12)에서 본 것이고, 근거는 Linux v6.12 소스입니다. VM에는 배선도 전원도 없습니다. 신호 품질과 전원 문제는 [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 다룹니다.

## 먼저 증거를 저장합니다

급하면 재부팅이나 remove, rescan부터 하게 됩니다. 그러면 원인이 함께 사라집니다. 커널은 장치를 새로 등록할 때마다 sysfs의 오류 개수를 0부터 다시 셉니다. 커널이 AER(Advanced Error Reporting)을 맡은 시스템이라면 레지스터의 오류 기록도 지웁니다(`drivers/pci/pcie/aer.c:315-321, 367-392`). 그래서 손대기 전에 장치부터 root port까지, 길에 있는 모든 장치의 상태를 파일로 남깁니다.

```bash
BDF=0000:03:00.0                             # your device
OUT=pcie-$(date +%Y%m%d-%H%M%S); mkdir "$OUT"
journalctl -k -b > "$OUT/kernel.txt"
lspci -tv        > "$OUT/tree.txt"
D=$(readlink -f /sys/bus/pci/devices/$BDF)   # then each port above it, up to the root port
while [ -e "$D/vendor" ]; do
  lspci -vv -s "${D##*/}" >> "$OUT/path.txt"
  find "$D/" -maxdepth 1 -name 'aer_*' -exec grep -H . {} + >> "$OUT/aer.txt"
  D=$(dirname "$D")
done
ls -l "$OUT"
```

root로 실행하고, 마지막에 파일 크기를 봅니다. `path.txt`에 `<access denied>`가 있으면 root가 아니었던 것입니다. `aer.txt`가 0바이트면 커널이 센 값이 하나도 없는 것입니다. 길에 있는 장치에 모두 AER이 없거나, 커널이 `CONFIG_PCIEAER` 없이 빌드된 경우입니다. 중간의 switch까지 저장하는 데는 이유가 있습니다. 치명적 오류는 장치가 아니라 root port의 개수에만 남기도 합니다.

## 다섯 질문을 차례로 묻습니다

![PCIe 장치를 진단하는 다섯 질문. 응답하는가, 드라이버가 붙었는가, 주소가 열려 있는가, link가 기대만큼인가를 차례로 묻고 아니면 해당 장으로 간다. 마지막으로 오류가 남았는지 보고 없으면 인터럽트, IOMMU, 드라이버의 요청을 본다](/images/blog/hardware/pcie/diagrams/ch16-five-questions.svg)

순서에는 이유가 있습니다. 장치가 응답하지 않으면 드라이버가 붙을 수 없고, 주소가 닫혀 있으면 드라이버가 읽는 값은 모두 의미가 없습니다. 반대로 link가 느린 것은 동작을 막지 않으므로 뒤에 둡니다. 오류 기록은 앞 질문의 원인일 때도 있습니다. 앞에서 걸렸다면 저장해 둔 파일에서 위쪽 port의 기록도 함께 봅니다.

`pcie_first_look.py`는 다섯 질문의 답을 한 번에 읽는 스크립트입니다. 전체 코드는 아래에 접어 두었습니다. 읽기만 하고 아무것도 바꾸지 않습니다. 오류는 두 곳을 나란히 보여 줍니다. `recorded`는 장치의 레지스터에 남은 기록이고, `kernel saw`는 커널에 도착해서 센 개수입니다.

<details>
<summary>pcie_first_look.py</summary>

```python title="pcie_first_look.py"
#!/usr/bin/env python3
"""pcie_first_look.py BDF: first look at one PCIe function. Read-only, run as root."""
import os
import sys

ROOT = os.environ.get("PCI_SYSFS", "/sys/bus/pci/devices")
UNC = {4: "DLP", 5: "SDES", 12: "TLP", 13: "FCP", 14: "CmpltTO", 15: "CmpltAbrt", 16: "UnxCmplt",
       17: "RxOF", 18: "MalfTLP", 19: "ECRC", 20: "UnsupReq", 21: "ACSViol", 22: "UncorrIntErr",
       23: "BlockedTLP", 24: "AtomicOpBlocked", 25: "TLPBlockedErr", 26: "PoisonTLPBlocked"}
COR = {0: "RxErr", 6: "BadTLP", 7: "BadDLLP", 8: "Rollover", 12: "Timeout",
       13: "NonFatalErr", 14: "CorrIntErr", 15: "HeaderOF"}


def text(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


def u(off, size): return int.from_bytes(cfg[off:off + size], "little")


def cap(want):
    off = cfg[0x34] & 0xfc
    for _ in range(48):
        if not off or cfg[off] == want:
            return off
        off = cfg[off + 1] & 0xfc
    return 0


def ecap(want, off=0x100):
    while off and off + 4 <= len(cfg):
        if u(off, 2) == want:
            return off
        off = u(off, 4) >> 20
    return 0


def names(table, status, mask):
    return ", ".join(table.get(b, f"bit {b}") + (" (masked)" if mask >> b & 1 else "")
                     for b in range(32) if status >> b & 1) or "none"


def link(where, kind):
    speed, width = text(f"{where}/{kind}_link_speed").split(), text(f"{where}/{kind}_link_width")
    try:
        return float(speed[0]), int(width)
    except (IndexError, ValueError):
        return None


def say(*parts): print(" ".join(p for p in parts if p))


def stop(message):
    print(message)
    sys.exit(1)


def rate(pair): return f"{pair[0]:g} GT/s x{pair[1]}" if pair else "unknown"


dev = f"{ROOT}/{sys.argv[1]}" if len(sys.argv) == 2 else sys.exit(__doc__)
if not os.path.isdir(dev):
    stop("1 present    NO, the kernel has no such device: start at the port above")
if os.path.exists(f"{dev}/physfn"):
    stop("this is a virtual function: run it on the physical function instead")
with open(f"{dev}/config", "rb") as f:
    cfg = f.read()
if len(cfg) < 256:
    stop(f"only {len(cfg)} bytes of config space: run as root")
if u(0, 4) == 0xffffffff:
    stop("1 present    listed, but config reads return ffffffff: the device does not answer")
power, pm = text(f"{dev}/power_state") or "?", cap(0x01)
asleep = power[:2] in ("D1", "D2", "D3") or pm and u(pm + 4, 2) & 3
say(f"1 present    {u(0, 2):04x}:{u(2, 2):04x}, power state {power}",
    "<- ASLEEP: registers read as ffffffff until it is back in D0" if asleep else "")

driver = f"{dev}/driver"
override = text(f"{dev}/driver_override")
say("2 driver    ", os.path.basename(os.path.realpath(driver)) if os.path.exists(driver) else "NONE",
    f"(driver_override={override})" if override not in ("", "(null)") else "")

command = u(4, 2)
lost = [str(i) for i, line in enumerate(text(f"{dev}/resource").splitlines()[:6])   # memory, not fixed
        if int(line.split()[0], 16) and int(line.split()[2], 16) & 0x220 == 0x200
        and not u(0x10 + 4 * i, 4) & ~0xf
        and not (u(0x10 + 4 * i, 4) & 4 and u(0x14 + 4 * i, 4))]
say(f"3 access     memory {'on' if command & 2 else 'OFF'}, bus master {'on' if command & 4 else 'OFF'}",
    f"<- BAR {' '.join(lost)} EMPTY in the device" if lost else "")

port = os.path.dirname(os.path.realpath(dev))
now, limits = link(dev, "current"), [p for p in (link(dev, "max"), link(port, "max")) if p]
best = (min(p[0] for p in limits), min(p[1] for p in limits)) if limits else None
say(f"4 link       {rate(now)}, device and port allow {rate(best)}", "" if now == best else "<- LOOK")

exp, aer = cap(0x10), ecap(0x0001)
if not exp:
    stop("5 errors     no PCI Express capability")
if aer:
    print("5 recorded   uncorrectable:", names(UNC, u(aer + 4, 4), u(aer + 8, 4)))
    print("             correctable:  ", names(COR, u(aer + 0x10, 4), u(aer + 0x14, 4)))
else:
    print("5 recorded  ", "no AER;" if len(cfg) > 256 else "AER not readable: only 256 bytes of config;",
          f"Device Status {u(exp + 0xa, 2) & 0xf:04b} (UR, fatal, nonfatal, correctable)")
control = u(exp + 8, 2) | (6 if command & 0x100 else 0)      # SERR# also turns on nonfatal and fatal
print("  may report", *(f"{n} {'on' if control >> b & 1 else 'OFF'}"
                        for b, n in enumerate(("correctable", "nonfatal", "fatal"))))
totals = [f"{kind} {t.split()[-1]}" for kind in ("correctable", "nonfatal", "fatal")
          if (t := text(f"{dev}/aer_dev_{kind}"))]
print("  kernel saw", *(totals or ["nothing: no AER counters for this device"]))
```

</details>

```bash
sudo python3 pcie_first_look.py 0000:03:00.0
```

코드에서 판단하는 곳은 셋입니다. `asleep`은 장치가 저전력 상태인지, `lost`는 커널의 장부에는 주소가 있는데 장치의 BAR는 비었는지 봅니다. `best`는 장치와 위쪽 port의 최대값 가운데 낮은 쪽이고, 지금 값이 다르면 `LOOK`을 붙입니다. 출력은 줄마다 이렇게 읽습니다.

| 줄 | 정상 | 아니면 |
|---|---|---|
| `1 present` | ID가 나오고 전원이 `D0` | `NO`, `ASLEEP`, `ffffffff`는 표 아래에서 하나씩 설명 |
| `2 driver` | 기대한 이름 | `NONE`이면 `dmesg`의 `probe ... failed`. `driver_override`에 다른 이름이 있으면 그 드라이버만 붙음([Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)) |
| `3 access` | 둘 다 `on` | memory가 꺼졌으면 레지스터가 모두 `0xffffffff`로 읽힘. bus master가 꺼졌으면 DMA가 안 됨. `EMPTY`면 장치가 초기화됨([Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)) |
| `4 link` | 지금 값이 양쪽 한계 중 낮은 쪽과 같음 | [Ch 9의 판정표](/blog/embedded/hardware/pcie/chapter09-physical-layer#증상에서-원인으로-좁히기). 쉬는 동안 속도를 낮추는 장치도 있으니 부하를 주고 다시 봄 |
| `5 recorded` | `none` | 아래에서 `kernel saw`와 함께 읽음 |

`ASLEEP`이면 3번이 `on`이어도 레지스터가 모두 `0xffffffff`로 읽힙니다. 장치를 깨운 뒤에 다시 봅니다([Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management#d3hot을-직접-만들어-보기)). `ffffffff`는 등록된 뒤에 사라진 장치입니다([Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)).

`NO`가 나온 장치는 위쪽 port에서 찾습니다. 장치가 꽂힌 port를 `lspci -vv -s <port>`로 봅니다.

- `LnkSta`에 `DLActive-`가 있으면 link가 없습니다. 카드, 전원, 배선부터 봅니다([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer#증상에서-원인으로-좁히기)). port가 이 표시를 지원하지 않으면 늘 `-`이므로 `LnkCap`에 `LLActRep+`가 있는지도 봅니다.
- `DLActive+`면 `Bus: primary=.., secondary=.., subordinate=..` 줄을 봅니다. `secondary`가 0이면 port가 아래쪽 bus의 번호를 받지 못했습니다. config 요청이 아래로 내려가지 않아 장치가 있어도 보이지 않습니다. 펌웨어나 커널이 번호를 나눠 주다 실패한 것이므로 `dmesg`에서 그 port의 줄을 찾습니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space#configuration-access--type-0-vs-type-1)).
- 번호도 있으면 장치가 아직 준비되지 않았을 수 있습니다. port의 상태를 저장한 뒤 `echo 1 > /sys/bus/pci/rescan`으로 다시 찾습니다.

드라이버가 없는 장치라면 3번에 `OFF`가 있어도 정상입니다. 그 비트를 켜는 것이 드라이버이기 때문입니다. VM에서 e1000e 드라이버를 떼어 보니 memory는 `on`으로 남고 bus master만 `OFF`가 됐습니다. 그래서 2번부터 고칩니다.

## 사례: 오류는 있는데 로그가 없습니다

처음의 카드에 스크립트를 대 봅니다. 시리즈 VM의 igb(`03:00.0`)에 QEMU monitor로 오류를 넣고 root로 실행한 출력입니다. 마지막에 넣은 것은 Malformed TLP라는 치명적 오류입니다([Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)). VM이 없어도 같은 출력을 만들어 볼 수 있게 시험용 디렉터리를 만드는 코드를 [글 끝](#스크립트를-시험하는-디렉터리)에 두었습니다.

```text
1 present    8086:10c9, power state D0
2 driver     igb
3 access     memory on, bus master on
4 link       2.5 GT/s x1, device and port allow 2.5 GT/s x1
5 recorded   uncorrectable: CmpltAbrt, MalfTLP
             correctable:   none
  may report correctable OFF nonfatal OFF fatal OFF
  kernel saw correctable 0 nonfatal 0 fatal 0
```

네 질문은 통과했습니다. port는 16 GT/s x16까지 되지만 카드가 2.5 GT/s x1이므로 link도 정상입니다. 문제는 5번입니다. **장치에는 오류가 둘 남았는데 커널은 하나도 보지 못했습니다.**

이유는 `may report` 줄에 있습니다. 장치는 오류를 발견하면 레지스터에 적고, 허락을 받았을 때만 위로 알립니다. 허락은 Device Control 레지스터의 비트입니다. nonfatal과 fatal은 Command 레지스터의 `SERR#` 비트로도 켜지므로, 스크립트는 둘 중 하나라도 켜졌으면 `on`으로 적습니다. 여기서는 모두 꺼져 있습니다. 메시지가 나가지 않으니 `dmesg`도, 복구 절차도 조용합니다. 이 VM에서는 QEMU의 igb 모델이 이 비트를 쓸 수 없게 만들어 둔 탓입니다. 실제 시스템에서는 다음 순서로 봅니다.

1. 커널 인자에 `pci=noaer`가 있는지 봅니다.
2. 펌웨어가 AER을 직접 맡았는지 봅니다. ACPI를 쓰는 시스템이면 부팅 로그의 `_OSC: OS now controls [...]` 목록에 `AER`이 없으면 커널은 이 비트를 켜지 않습니다. 이때 오류는 펌웨어의 기록에 남습니다.
3. 장치에 AER이 없는지 봅니다. 없으면 Linux는 보고를 켜지 않고, 스크립트는 `no AER`라고 적습니다. 이 VM의 NVMe가 그렇습니다. `AER not readable`은 다른 뜻입니다. AER은 config 공간의 256바이트 뒤에 있는데, 시스템이 앞의 256바이트만 읽게 해 줘서 있는지조차 모르는 경우입니다.

### 남은 기록은 언제 생긴 것인지 말해 주지 않습니다

바로 카드를 의심하기 전에 확인할 것이 있습니다. 오류 비트는 누가 지울 때까지 남습니다. 위의 `CmpltAbrt`는 `MalfTLP`보다 먼저 따로 넣은 오류인데, 출력만 봐서는 언제 생겼는지 알 수 없습니다. 지금의 실패와 관계있는지 알려면 지우고 다시 일으켜야 합니다. 켜진 비트에 1을 쓰면 지워집니다.

> ⚠️ 앞 절의 증거를 저장한 뒤에 지웁니다. 되돌릴 수 없습니다.

```bash
setpci -s 03:00.0 ECAP_AER+4.l               # read: 00048000 means CmpltAbrt and MalfTLP
setpci -s 03:00.0 ECAP_AER+4.l=00048000      # write the value you just read
setpci -s 03:00.0 ECAP_AER+4.l               # must be 00000000 now
```

그다음 실패하던 작업을 다시 하고 스크립트를 돌립니다. 비트가 다시 켜지면 지금의 실패와 함께 생기는 오류입니다. 켜지지 않았고 `kernel saw`의 개수도 그대로인데 작업은 또 실패했다면 이 오류는 원인이 아닙니다. 개수까지 보는 것은, 보고가 켜진 장치에서는 커널이 오류를 처리하면서 비트를 지우기 때문입니다. 작업이 성공했다면 아직 아무것도 모릅니다. 가끔 생기는 실패이니 실패할 때까지 되풀이합니다.

처음의 질문에는 이렇게 답합니다. 실패할 때마다 오류가 새로 남으면 카드와 link를 봅니다. 오류 없이 실패하면 [인터럽트와 IOMMU](#다섯-질문을-모두-통과했다면), 그다음 드라이버와 프로그램을 봅니다.

### 두 줄을 함께 읽습니다

| 장치의 기록 | 커널의 개수 | 뜻 | 다음 |
|---|---|---|---|
| 없음 | 0 | 마지막으로 등록하거나 지운 뒤로 기록된 오류가 없음 | [인터럽트와 IOMMU](#다섯-질문을-모두-통과했다면) |
| 없음 | 1 이상 | 보고됐고 커널이 처리하면서 지움 | `dmesg`의 `AER:` 줄 |
| 있음 | 0 | 커널이 이 장치의 오류로 세지 못함 | `may report`, `(masked)`, root port의 `aer_rootport_total_err_*` |
| 있음 | 1 이상 | 보고됐지만 지워지지 않았거나, 그 뒤에 또 생김 | `dmesg`에서 복구가 실패했는지 확인 |

셋째 줄에는 예외가 하나 있습니다. 장치가 치명적 오류를 제대로 보고해도 이 장치의 개수는 0입니다. 커널은 link를 믿을 수 없다고 보고 장치의 레지스터를 읽지 않기 때문입니다(`aer.c:1208-1250`). 이때는 `dmesg`에 `type=Inaccessible`이 남고 root port의 `aer_rootport_total_err_fatal`이 올라갑니다. 이 파일은 root port와 RCEC(Root Complex Event Collector)에만 있습니다(`aer.c:591-608`). 바로 위가 switch의 port라면 거기에는 없으므로, 앞에서처럼 root port까지 올라가며 저장합니다.

## 멀쩡해 보이지만 아닌 것

로그나 설정 파일이 성공이라고 말하는데 실제로는 아닌 경우입니다. 공통점은 **커널이 요청한 일과 장치가 한 일을 구분하지 않은 것**입니다.

| 보이는 것 | 실제 | 확인 |
|---|---|---|
| 로그에 `enabling Extended Tags` | 커널이 비트를 썼을 뿐 다시 읽지 않음. 이 VM의 장치는 받아들이지 않았음 | `lspci -vv`의 `ExtTag`([Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)) |
| sysfs의 `link/l0s_aspm`이 1 | 커널의 정책. 레지스터는 그대로였음 | `lspci -vv`의 `LnkCtl: ASPM`([Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)) |
| 오류가 나자 커널이 link를 reset함 | 드라이버에 `error_detected`가 없으면 `device recovery failed`로 끝남. 장치는 `lspci`에 남아 있음 | `dmesg`의 마지막 `AER:` 줄([Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)) |
| `vfio-pci`가 붙음 | IOMMU 연결은 따로 실패할 수 있음. `VFIO_SET_IOMMU`가 `Operation not permitted` | `dmesg`의 `No interrupt remapping support` |
| 가상 머신에 줄 장치가 하나 | 같은 IOMMU group에 다른 장치가 있음. 위 port에 ACS가 없을 때 생김 | `/sys/kernel/iommu_groups/<N>/devices`([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)) |

VFIO의 거절은 고장이 아니라 보호입니다. 장치는 메모리에 값을 써서 인터럽트를 냅니다. 하드웨어가 이 쓰기를 장치별로 걸러 주지 못하면, 가상 머신에 넘긴 장치가 다른 장치의 인터럽트를 흉내 낼 수 있습니다. 그래서 커널이 막습니다. `allow_unsafe_interrupts`로 푸는 것은 이 위험을 받아들이겠다는 뜻이므로 시험용 장비에서만 씁니다.

reset 범위도 함께 봅니다. `reset_method`에 `bus`밖에 없는 장치는 그 bus에 혼자 있을 때만 VFIO가 열면서 reset합니다. 이웃이 있으면 커널이 이 reset을 거절하고 장치는 앞 상태 그대로 열립니다([Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)).

## 고장처럼 보이지만 정상인 것

| 보이는 것 | 왜 정상인가 |
|---|---|
| port는 16 GT/s x16인데 link는 2.5 GT/s x1 | 장치가 거기까지만 됨. 기대값은 양쪽 중 낮은 쪽([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)) |
| 빈 port에 속도와 폭이 적혀 있음 | link가 없으면 이 값에 의미가 없음. `DLActive`부터 봄 |
| 꽂은 직후 `lspci`에 없음 | 버튼이 있는 slot은 5초를 기다림([Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)) |
| MSI-X table의 주소가 인터럽트 컨트롤러의 물리 주소와 다름 | IOMMU가 바꾼 주소([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)) |
| NVMe 인터럽트가 한 CPU에만 옴 | 드라이버가 queue마다 인터럽트를 두고 그 queue를 쓰는 CPU에 고정함. 읽기를 낸 CPU를 봄([Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)) |

## 다섯 질문을 모두 통과했다면

아직 PCIe가 정상이라고 말할 수는 없습니다. 다섯 질문은 CPU가 장치를 읽는 길을 주로 봅니다. 장치가 메모리에 쓰고 CPU를 부르는 길은 따로 확인합니다.

**인터럽트가 오는가.** 실패하는 작업의 앞뒤로 장치의 인터럽트 횟수를 비교합니다.

```bash
DEV=/sys/bus/pci/devices/$BDF
irqs() {   # this device's lines of /proc/interrupts
  for n in $(ls $DEV/msi_irqs 2>/dev/null || cat $DEV/irq); do grep "^ *$n:" /proc/interrupts; done
}
irqs > before.txt
[ -s before.txt ] || echo "this device has no interrupt set up"
# run the job that fails, then:
irqs | diff before.txt - && echo "no new interrupt"
```

`msi_irqs`가 없는 장치는 INTx를 쓰므로 `irq` 파일의 번호로 찾습니다. INTx는 여러 장치가 한 줄을 나눠 쓰므로 횟수가 늘어도 다른 장치의 것일 수 있습니다. 횟수가 그대로라면 드라이버가 시킨 일이 끝났다는 소식을 받지 못한 것입니다. 장치가 일을 하지 않았거나, 인터럽트를 보내지 못했거나, 드라이버가 인터럽트 대신 폴링을 쓰는 경우입니다([Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)).

**IOMMU가 DMA를 막았는가.** `dmesg`에서 찾을 말은 IOMMU마다 다릅니다.

| IOMMU | 로그에 남는 말(Linux v6.12) |
|---|---|
| Intel VT-d | `DMAR: [DMA Write NO_PASID] Request device [03:00.0] fault addr ...` |
| AMD | `AMD-Vi: Event logged [IO_PAGE_FAULT ...` |
| Arm SMMUv3 | `arm-smmu-v3 ...: event 0x10 received:` |
| Arm SMMUv2 | `Unhandled context fault: fsr=...` |

```bash
dmesg | grep -E 'DMAR: .*Request device|Event logged|event 0x[0-9a-f]+ received|Unhandled context fault'
```

줄이 있으면 장치가 허락받지 않은 주소에 접근한 것이므로 드라이버의 DMA 매핑을 봅니다. **줄이 없다고 막힌 적이 없다는 뜻은 아닙니다.** [Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)의 실험에서는 SMMU가 DMA를 1024번 막았는데 게스트의 로그에는 한 줄도 없었습니다.

**그 순간에도 깨어 있는가.** 스크립트를 돌릴 때는 `D0`였어도 쉬는 동안 잠드는 장치가 있습니다. 실패한 직후에 `power_state`를 다시 읽습니다.

셋 다 정상이면 위쪽을 봅니다. 시리즈에서 만난 두 가지는 다음과 같았습니다.

**드라이버의 `probe()`가 `-5`로 실패했습니다.** 28비트 주소만 쓸 수 있는 `edu`의 IOMMU group을 `identity`로 바꾼 뒤였습니다. `identity`는 주소를 바꾸지 않으므로 장치가 RAM의 실제 주소를 써야 합니다. 이 VM의 RAM은 `0x40000000`에서 시작해 28비트로는 닿지 않고, `dma_set_mask()`가 `-EIO`를 돌려줍니다. group을 `DMA`로 되돌리니 정상이었습니다. DMA가 안 되면 장치의 DMA mask, `/sys/kernel/iommu_groups/<N>/type`, RAM의 시작 주소를 함께 봅니다([Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)).

**`dd`가 `No space left on device`로 끝났습니다.** NVMe의 끝을 넘어 쓰는 요청이었고, 커널의 block 계층이 장치에 보내기 전에 막았습니다. 장치도 link도 관계가 없습니다. NVMe라면 `nvme_setup_cmd` trace로 명령이 장치까지 갔는지 봅니다. trace가 비어 있다는 것만으로 판단하지 말고, 정상 요청이 먼저 찍히는지 확인합니다([Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics#용량-밖-요청의-실패도-확인하기)).

## 스크립트를 시험하는 디렉터리

진단 도구는 고장 난 장치 앞에서 처음 돌리면 믿기 어렵습니다. 아래 코드는 sysfs의 필요한 파일만 흉내 낸 디렉터리를 만듭니다. PCIe 장치가 없는 PC에서도 되고, macOS와 Linux 어디서나 돕니다. 장치 이름과 오류 비트는 앞의 사례에서 가져왔고, BAR의 주소와 capability의 위치는 시험을 위해 정한 값입니다.

<details>
<summary>make_case.py</summary>

```python title="make_case.py"
#!/usr/bin/env python3
"""make_case.py quiet|gone|reset|asleep|slow DIR: a small copy of sysfs to try the script on."""
import os
import sys

case, top = sys.argv[1:]
port = f"{top}/tree/0000:00:05.0"
dev = f"{port}/0000:03:00.0"
os.makedirs(dev)
os.makedirs(f"{top}/drivers/igb")
os.symlink("tree/0000:00:05.0/0000:03:00.0", f"{top}/0000:03:00.0")
os.symlink("../../../drivers/igb", f"{dev}/driver")

cfg = bytearray(4096)
def put(off, value, size=4): cfg[off:off + size] = value.to_bytes(size, "little")

put(0x00, 0x10c98086); put(0x04, 0x0006, 2); put(0x10, 0x10400000); put(0x34, 0x40, 1)
put(0x40, 0xa001, 2)                            # Power Management capability, next at 0xa0
put(0xa0, 0x0010, 2)                            # PCI Express capability
put(0xaa, 0x0006, 2)                            # Device Status: nonfatal, fatal
put(0x100, 0x00010001)                          # AER
put(0x104, 1 << 15 | 1 << 18)                   # CmpltAbrt, MalfTLP
if case == "gone": cfg[:] = b"\xff" * 4096
if case == "reset": put(0x04, 0, 2); put(0x10, 0)
if case == "asleep": put(0x44, 3, 2)

speed, width = ("2.5 GT/s PCIe", 1) if case != "slow" else ("8.0 GT/s PCIe", 4)
files = {
    "power_state": "D3hot" if case == "asleep" else "D0", "driver_override": "(null)",
    "resource": "0x0000000010400000 0x000000001041ffff 0x0000000000040200\n",
    "current_link_speed": "2.5 GT/s PCIe", "current_link_width": 1,
    "max_link_speed": speed, "max_link_width": width,
    "aer_dev_correctable": "RxErr 0\nTOTAL_ERR_COR 0",
    "aer_dev_nonfatal": "DLP 0\nTOTAL_ERR_NONFATAL 0", "aer_dev_fatal": "DLP 0\nTOTAL_ERR_FATAL 0",
}
for name, value in files.items():
    with open(f"{dev}/{name}", "w") as f: f.write(f"{value}\n")
for name, value in (("max_link_speed", "16.0 GT/s PCIe"), ("max_link_width", 16)):
    with open(f"{port}/{name}", "w") as f: f.write(f"{value}\n")
with open(f"{dev}/config", "wb") as f: f.write(cfg)
```

</details>

```bash
for c in quiet gone reset asleep slow; do
  python3 make_case.py $c case-$c
  echo "== $c"
  PCI_SYSFS=case-$c python3 pcie_first_look.py 0000:03:00.0
done
rm -r case-quiet case-gone case-reset case-asleep case-slow
```

`quiet`는 앞에서 본 출력입니다. 나머지 넷에서 달라지는 줄은 다음과 같습니다.

```text
== gone
1 present    listed, but config reads return ffffffff: the device does not answer
== reset
3 access     memory OFF, bus master OFF <- BAR 0 EMPTY in the device
== asleep
1 present    8086:10c9, power state D3hot <- ASLEEP: registers read as ffffffff until it is back in D0
== slow
4 link       2.5 GT/s x1, device and port allow 8 GT/s x4 <- LOOK
```

이 스크립트가 보지 않는 것도 있습니다. 위로 올라가는 길에 switch가 여럿이면 link는 바로 위 port하고만 비교합니다. BAR는 memory BAR만 보고 I/O BAR는 건너뜁니다. 커널이 자리를 주지 못한 BAR도 표시하지 않으므로 `dmesg`의 `can't assign`은 따로 찾습니다([Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)). SR-IOV의 VF는 레지스터가 비어 있는 것이 정상이라 PF에서 실행하라고 하고 끝냅니다. VM의 igb, e1000e, NVMe에서는 돌려 봤지만 실제 하드웨어에서는 돌려 본 적이 없으므로, 처음 쓸 때는 정상인 장치에 먼저 대 보고 `lspci -vv`와 맞는지 비교합니다.

## 정리

- 응답, 드라이버, 주소, link, 오류 순서로 묻고, 처음 걸린 곳부터 고칩니다.
- reset이나 rescan을 하기 전에 장치부터 root port까지의 상태를 저장합니다. 다시 등록하면 오류 개수가 0이 되고, 커널이 AER을 맡았다면 기록도 지워집니다.
- `dmesg`가 조용하면 장치의 레지스터를 직접 읽습니다. 기록이 있는데 커널의 개수가 0이면 보고가 꺼졌는지 봅니다.
- 다섯 질문을 통과해도 인터럽트의 횟수와 IOMMU의 로그를 봅니다. 로그가 없다는 것만으로 막힌 적이 없다고 하지 않습니다.
- 오류 비트는 쌓입니다. 지우고 다시 일으켜야 지금의 문제인지 압니다.
- 커널이 "켰다"고 한 설정은 레지스터로 다시 확인합니다.

## 다음 편

[Ch 17: Performance — Bandwidth·Latency·Tuning](/blog/embedded/hardware/pcie/chapter17-performance)에서는 동작은 하는데 느린 장치를 다룹니다. 여기서 4번 질문을 통과한 link가 실제로 얼마를 보낼 수 있는지 계산합니다.

## 관련 항목

- [Ch 7: Error Handling](/blog/embedded/hardware/pcie/chapter07-error-handling) — 사례의 오류를 넣은 방법과 오류 종류별 처리
- [Ch 9: Physical Layer](/blog/embedded/hardware/pcie/chapter09-physical-layer) — 1번이나 4번에서 걸렸을 때 link를 단계별로 보는 스크립트
- [Ch 14: Linux Operations](/blog/embedded/hardware/pcie/chapter14-linux-operations) — 있던 장치가 사라졌을 때 로그로 이유를 가리는 법
- [Ch 15: Tools](/blog/embedded/hardware/pcie/chapter15-tools) — `lspci`와 `setpci`가 보여 주지 않는 것

## 시리즈 자료 출처 안내

이 글의 사례는 Ch 1의 시리즈 VM에서 관찰한 것이고, 소스 인용은 Linux v6.12와 QEMU 11.1.3 기준입니다. sysfs 파일의 뜻은 [커널 ABI 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci)에 있습니다. 자료 정책은 [Ch 1의 시리즈 자료 출처 안내](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
