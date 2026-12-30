---
title: "Ch 6: Power Management — D-state·L-state·ASPM"
slug: "embedded/hardware/pcie/chapter06-power-management"
date: 2026-05-19T09:06:00
description: "PCIe 절전을 켰는데 켜지지 않을 때 장치의 D-state와 링크의 L-state를 나눠 보고, ASPM 요청이 정책·지원·지연·비활성 이력 중 어디서 막혔는지 레지스터로 찾습니다."
series: "PCIe Deep Dive"
seriesOrder: 6
tags: [pcie, power-management, aspm, l1-substates, clkreq, pme]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **절전을 켰다는 커널의 대답과 레지스터의 값은 다를 수 있습니다.** 장치의 상태(D-state)와 링크의 상태(L-state)를 따로 읽고, 링크는 양쪽 끝의 LnkCtl로 확인합니다.

[Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)에서 Capability 목록을 따라가는 법을 봤습니다. 이 장은 그 가운데 전원 관리(Power Management, PM) Capability와 PCI Express Capability를 씁니다.

## 어떤 문제를 푸는가

보드가 쉬는 동안에도 NVMe 쪽 전류가 줄지 않습니다. 그래서 root 셸에서 링크 절전을 켰습니다. 커널은 켜졌다고 답합니다. `policy`는 시스템의 모든 링크를 바꾸므로, 실물에서는 [뒤의 경고](#이력-누가-꺼-두지-않았어야-한다)를 먼저 읽습니다.

```bash
echo powersave > /sys/module/pcie_aspm/parameters/policy
echo 1 > /sys/bus/pci/devices/0000:01:00.0/link/l0s_aspm
cat /sys/bus/pci/devices/0000:01:00.0/link/l0s_aspm
```

```text
1
```

그런데 `lspci -vv`로 읽은 레지스터는 장치도 root port도 꺼져 있습니다.

```text
		LnkCtl:	ASPM Disabled; RCB 64 bytes, LnkDisable- CommClk-
		LnkCtl:	ASPM Disabled; RCB 64 bytes, LnkDisable- CommClk-
```

[Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM(QEMU 11.1.3 virt, Debian 13, 커널 6.12.116)에서 나온 결과입니다. 이 글은 이 어긋남의 원인을 찾고, 실물 보드에서 같은 순서로 확인할 수 있는 스크립트를 만듭니다. VM에서는 전력과 깨어나는 시간을 잴 수 없으므로 그 수치는 다루지 않습니다.

## 장치와 링크는 따로 잔다

절전 상태는 두 가지입니다. D-state는 장치가, L-state는 두 장치를 잇는 링크가 얼마나 깊이 쉬는지를 나타냅니다. 장치가 완전히 켜진 D0여도 링크는 쉴 수 있습니다. 이 동작이 ASPM(Active State Power Management)입니다.

| 상태 | 무엇이 쉬나 | 알아 둘 점 |
|------|------|------|
| D0 | 없음 | 정상 동작 |
| D1·D2 | 장치. D3보다 얕음 | 지원이 선택이라 없을 수 있음 |
| D3hot | 장치. 소프트웨어가 넣을 수 있는 가장 깊은 상태 | config는 답하지만 BAR의 레지스터는 답하지 않음 |
| D3cold | 장치 전원이 빠짐 | 돌아올 때 전원을 새로 켠 것처럼 초기화됨 |
| L0s | 링크의 한 방향 | 깨는 시간 표기가 64 ns부터 |
| L1 | 링크의 양방향 | 깨는 시간 표기가 1 µs부터. 더 깊은 L1.1·L1.2가 있음 |

D-state의 설명은 [Linux PCI 전원 관리 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/power/pci.rst#L85-L137)에서, L0s와 L1의 차이는 커널이 두 상태를 다루는 코드([`aspm.c:453-492`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L453-L492), [`825-838`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L825-L838))에서 가져왔습니다.

어느 쪽이 안 자는지부터 가릅니다. 관리자 권한이 없으면 `lspci`는 Capability를 다 보여 주지 못하므로 `sudo`를 씁니다.

```bash
B=0000:01:00.0
cat /sys/bus/pci/devices/$B/power_state
sudo lspci -s $B -vv | grep -E 'Status: D|DevCap:|Latency L|LnkCap:|LnkCtl:'
UP=$(basename "$(dirname "$(readlink -f /sys/bus/pci/devices/$B)")")
sudo lspci -s "$UP" -vv | grep -E 'LnkCap:|LnkCtl:'
```

`UP`은 장치 바로 위 포트입니다. 링크에는 끝이 둘이라 포트의 값도 필요합니다. `Status: D0`이면 장치가 깨어 있고, `LnkCtl: ASPM Disabled`면 그쪽 끝에서 링크 절전이 꺼져 있습니다.

## ASPM 요청이 레지스터까지 가는 길

`policy`에 쓴 값은 요청입니다. 커널은 링크마다 세 가지를 확인하고, 남은 상태만 양쪽 LnkCtl에 씁니다.

![ASPM 요청이 지나는 길. policy의 요청은 양쪽 LnkCap의 지원, LnkCap과 DevCap으로 비교한 깨는 시간, 사용자나 드라이버가 끈 이력을 차례로 통과해야 한다. 남은 상태를 LnkCtl 레지스터에 쓰고 커널의 기록에도 남긴다](/images/blog/hardware/pcie/diagrams/ch06-aspm-gates.svg)

### 요청: 정책이 default면 새로 켜지지 않는다

| 정책 | 커널이 요청하는 상태 |
|------|------|
| `default` | 부팅 때 펌웨어가 켜 둔 상태 그대로 |
| `performance` | 없음. ASPM을 모두 끔 |
| `powersave` | L0s와 L1 |
| `powersupersave` | L0s와 L1에 L1.1·L1.2까지 |

`link/l1_aspm`에 1을 쓰면 켜질 것 같지만, 이 파일은 요청을 만들지 않습니다. 끈 이력을 지우고 현재 정책을 다시 적용할 뿐입니다([`aspm.c:1545-1576`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L1545-L1576)). 정책이 `default`이고 펌웨어가 L1을 켜 두지 않았다면 1을 써도 0으로 남습니다.

반대로 커널 명령줄의 `pcie_aspm=off`는 ASPM을 끄지 않습니다. 커널이 손대지 않겠다는 뜻이라 펌웨어가 켠 ASPM이 그대로 남습니다([커널 파라미터 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L4682-L4688)). 끄려면 이 옵션을 **빼고** 부팅해 정책을 `performance`로 바꿉니다. 옵션이 있으면 정책 쓰기도 거부됩니다.

### 지원: 양쪽이 모두 할 수 있어야 한다

LnkCap의 `ASPM L0s L1`은 그 끝이 지원하는 상태입니다. 한쪽이 L1만, 다른 쪽이 L0s만 지원하면 켤 수 있는 상태가 없습니다. 커널은 두 값의 공통 부분만 씁니다.

### 지연: 깨는 시간을 장치가 견뎌야 한다

지원하는데도 `link/l1_aspm` 파일이 없다면 이 단계를 의심합니다. 링크가 자는 동안 장치는 데이터를 보내지 못하므로, 장치마다 견딜 수 있는 시간을 DevCap에 적어 둡니다. 커널은 링크 양쪽의 깨는 시간 중 긴 쪽을 이 값과 비교합니다([`aspm.c:546-611`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L546-L611)).

예를 들어 양쪽 LnkCap 중 긴 쪽이 `Exit Latency L1 <64us`이고 장치의 DevCap이 `Latency L1 <8us`라면 L1은 제외됩니다. 고장이 아닙니다. 장치가 견딘다고 적은 시간보다 링크가 늦게 깨기 때문입니다. 장치와 root port 사이에 switch가 있으면 위쪽 링크를 검사할 때마다 1 µs를 더합니다.

### 이력: 누가 꺼 두지 않았어야 한다

`link/l1_aspm`에 0을 쓴 기록은 정책을 바꿔도 남습니다. 시리즈 VM에서 `l0s_aspm`에 0을 쓴 다음 정책을 `powersave`로 바꾸자 L0s는 켜지지 않았습니다. 1을 써야 기록이 지워집니다.

드라이버도 `pci_disable_link_state()`로 같은 자리에 기록을 남깁니다. 다만 **이미 꺼져 있으면 기록하지 않는 드라이버도 있습니다.** 시리즈 VM의 네트워크 카드인 82574L이 그렇습니다. e1000e 드라이버는 이 칩에서 L0s와 L1을 모두 끄도록 정해 두었지만([`82571.c:2003-2016`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/82571.c#L2003-L2016)), LnkCtl에서 둘 다 꺼져 있으면 로그도 기록도 없이 돌아갑니다([`netdev.c:6778-6821`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/netdev.c#L6778-L6821)).

그 결과는 정책을 바꿀 때 나타납니다. VM에서 정책을 `powersave`로 바꾸자 이 카드의 `l0s_aspm`도 1이 됐습니다. 펌웨어가 ASPM을 꺼 둔 실물이라면, 꺼 두어야 할 링크를 커널이 켜는 셈입니다. 정책을 바꾸기 전에 `l0s_aspm`에 0을 써 두었을 때는 0으로 남았습니다.

> ⚠️ `l1_aspm`에 1을 쓰면 드라이버가 끈 기록까지 지워집니다. `policy`는 시스템의 모든 링크에 적용됩니다. 쓰기 전에 `dmesg | grep -iE 'aspm|disabling l0s'`를 보고, **줄이 없더라도** 드라이버 소스와 `drivers/pci/quirks.c`에서 `pci_disable_link_state`와 `ASPM`을 찾습니다. 칩의 결함을 피하려고 끄는 장치가 있으면 정책을 바꾸기 전에 그 장치의 `l0s_aspm`과 `l1_aspm`에 0을 써 둡니다. 원격으로만 접속하는 장비에서는 시험하지 않습니다.

### 그래도 어긋난 이유

처음의 NVMe는 세 단계를 모두 통과했습니다. 그런데 커널은 LnkCtl에 쓴 뒤 다시 읽어 보지 않고 `aspm_enabled`에 결과를 기록합니다([`aspm.c:908-962`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L908-L962)). `l0s_aspm`이 보여 주는 값은 이 기록입니다.

QEMU는 LnkCtl에서 두 비트만 쓰기를 받고 ASPM 비트는 버립니다([`pcie.c:385-390`](https://github.com/qemu/qemu/blob/v11.1.3/hw/pci/pcie.c#L385-L390)). 그래서 기록은 1, 레지스터는 0이 됐습니다. [Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)의 Extended Tag에서도 같은 일이 있었습니다. **가상 장치의 결과를 실물의 ASPM이 켜졌다는 증거로 쓰면 안 됩니다.**

## 어디서 막혔는지 찾는 스크립트

위 단계를 손으로 대조하면 포트 쪽 값을 빠뜨리기 쉽습니다. `pmcheck.py`는 sysfs와 양쪽 config를 읽어 L0s와 L1마다 한 줄로 답합니다. 읽기만 하고 아무것도 바꾸지 않습니다.

<details>
<summary>pmcheck.py</summary>

```python title="pmcheck.py"
#!/usr/bin/env python3
"""Usage: sudo python3 pmcheck.py 0000:01:00.0 [sysfs root]"""
import os
import sys

BITS = {"l0s": 1, "l1": 2}          # same bit order in LnkCap[11:10] and LnkCtl[1:0]


def text(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return None                 # the kernel does not offer this file


class Function:
    def __init__(self, path):
        with open(path + "/config", "rb") as f:
            self.raw = f.read()
        if self.raw[:2] == b"\xff\xff":
            sys.exit(f"{path}: config reads all ones: no answer from the device")
        if len(self.raw) <= 64:
            sys.exit(f"{path}: only {len(self.raw)} bytes of config: run as root")
        self.pm, self.pcie = self.find(0x01), self.find(0x10)

    def word(self, pos, size=2):
        return int.from_bytes(self.raw[pos:pos + size], "little")

    def find(self, cap_id):
        pos = self.raw[0x34] & 0xFC
        for _ in range(48):
            if pos < 0x40:
                return None
            if self.raw[pos] == cap_id:
                return pos
            pos = self.raw[pos + 1] & 0xFC
        return None

    def link(self):
        """LnkCap ASPM bits, LnkCtl ASPM bits, L0s and L1 exit latency in ns"""
        cap = self.word(self.pcie + 0x0C, 4)
        l0s, l1 = cap >> 12 & 7, cap >> 15 & 7
        return (cap >> 10 & 3, self.word(self.pcie + 0x10) & 3,
                5000 if l0s == 7 else 64 << l0s,
                65000 if l1 == 7 else 1000 << l1)

    def accepts(self):
        """L0s and L1 latency the endpoint accepts, in ns"""
        cap = self.word(self.pcie + 0x04, 4)
        l0s, l1 = cap >> 6 & 7, cap >> 9 & 7
        return (float("inf") if l0s == 7 else 64 << l0s,
                float("inf") if l1 == 7 else 1000 << l1)


def names(bits):
    return "+".join(n for n, b in BITS.items() if bits & b) or "none"


def judge(name, bit, up, dev, says, limit):
    if not up[0] & dev[0] & bit:
        return "not supported by both ends"
    on = (up[1] | dev[1]) & bit if name == "l0s" else up[1] & dev[1] & bit
    if on:
        return "ON in the registers"
    slot = 2 if name == "l0s" else 3
    slowest = max(up[slot], dev[slot])
    if says is None and limit is not None and slowest > limit:
        return f"kernel refuses: wakes in {slowest} ns, device accepts {limit} ns"
    if says is None:
        return "off, and the kernel offers no switch"
    if says == "1":
        return "MISMATCH: kernel says 1, registers say 0"
    return "off: check policy, then the switch"


def main():
    bdf = sys.argv[1]
    root = sys.argv[2] if len(sys.argv) > 2 else "/sys"
    path = os.path.realpath(f"{root}/bus/pci/devices/{bdf}")
    state = text(path + "/power_state")            # before config: reading config can wake it
    print(f"device  kernel={state} control={text(path + '/power/control')}"
          f" runtime={text(path + '/power/runtime_status')}")
    if state == "D3cold":
        sys.exit("D3cold: reading config would wake the device, stopped here")
    dev = Function(path)
    if dev.pm:
        print(f"        PMCSR=D{dev.word(dev.pm + 4) & 3}")
    parent = os.path.dirname(path)
    if not dev.pcie or not os.path.exists(parent + "/config"):
        sys.exit("link    no PCIe port above this device")
    up = Function(parent).link()
    policy = text(f"{root}/module/pcie_aspm/parameters/policy")
    print(f"link    policy: {policy}")
    for who, side in (("port", up), ("device", dev.link())):
        print(f"        {who:6} supports={names(side[0])} enabled={names(side[1])}")
    kind = dev.word(dev.pcie + 2) >> 4 & 15
    limits = dev.accepts() if kind in (0, 1) else (None, None)
    for (name, bit), limit in zip(BITS.items(), limits):
        says = text(f"{path}/link/{name}_aspm")
        print(f"        {name:3} {judge(name, bit, up, dev.link(), says, limit)}")


main()
```

</details>

실물 장비에서는 `sudo python3 pmcheck.py 0000:01:00.0`으로 실행합니다. PCIe 장치가 없는 PC에서도 판정을 연습할 수 있게, 정한 레지스터 값으로 작은 sysfs 모양의 디렉터리를 만드는 `fake.py`도 준비했습니다.

<details>
<summary>fake.py</summary>

```python title="fake.py"
#!/usr/bin/env python3
"""Write small sysfs trees with known register values. Usage: python3 fake.py DIR"""
import os
import sys


def config(kind, d_state, support, enabled, l1_exit=0, l1_accept=0):
    raw = bytearray(256)
    raw[0:4] = bytes.fromhex("36120110")            # any ID that is not ffff
    raw[0x34] = 0x40
    raw[0x40:0x42] = bytes([0x01, 0x50])            # PM, next at 0x50
    raw[0x44] = d_state
    raw[0x50:0x52] = bytes([0x10, 0x00])            # PCI Express, last
    raw[0x52:0x54] = (kind << 4 | 2).to_bytes(2, "little")
    raw[0x54:0x58] = (l1_accept << 9).to_bytes(4, "little")
    raw[0x5C:0x60] = (support << 10 | l1_exit << 15).to_bytes(4, "little")
    raw[0x60] = enabled
    return bytes(raw)


def tree(root, policy, port, dev, switches, state="D0"):
    parent = f"{root}/devices/pci0000:00/0000:00:01.0"
    path = f"{parent}/0000:01:00.0"
    files = {
        f"{parent}/config": port, f"{path}/config": dev,
        f"{path}/power_state": state, f"{path}/power/control": "on",
        f"{path}/power/runtime_status": "active",
        f"{root}/module/pcie_aspm/parameters/policy": policy,
        **{f"{path}/link/{k}_aspm": v for k, v in switches.items()}}
    for name, value in files.items():
        os.makedirs(os.path.dirname(name), exist_ok=True)
        with open(name, "wb") as f:
            f.write(value if isinstance(value, bytes) else value.encode() + b"\n")
    os.makedirs(f"{root}/bus/pci/devices")
    os.symlink(os.path.abspath(path), f"{root}/bus/pci/devices/0000:01:00.0")


out = sys.argv[1]
DEFAULT = "[default] performance powersave powersupersave"
SAVE = "default performance [powersave] powersupersave"
PORT, END = 4, 0
tree(f"{out}/off", DEFAULT, config(PORT, 0, 3, 0), config(END, 0, 3, 0, 3, 6), {"l0s": "0", "l1": "0"})
tree(f"{out}/on", SAVE, config(PORT, 0, 2, 2), config(END, 0, 2, 2, 3, 6), {"l1": "1"})
tree(f"{out}/ignored", SAVE, config(PORT, 0, 1, 0), config(END, 0, 1, 0), {"l0s": "1"})
tree(f"{out}/slow", SAVE, config(PORT, 0, 2, 0), config(END, 0, 2, 0, 6, 3), {})
tree(f"{out}/asleep", SAVE, config(PORT, 0, 2, 2), config(END, 3, 2, 2, 3, 6), {"l1": "1"})
tree(f"{out}/cold", SAVE, config(PORT, 0, 2, 2), b"\xff" * 256, {"l1": "1"}, "D3cold")
tree(f"{out}/user", SAVE, config(PORT, 0, 2, 2), config(END, 0, 2, 2)[:64], {"l1": "1"})
```

</details>

```bash
python3 fake.py cases
for c in off slow ignored on; do
  echo "== $c"
  python3 pmcheck.py 0000:01:00.0 cases/$c | sed -n '3,$p'
done
```

```text
== off
link    policy: [default] performance powersave powersupersave
        port   supports=l0s+l1 enabled=none
        device supports=l0s+l1 enabled=none
        l0s off: check policy, then the switch
        l1  off: check policy, then the switch
== slow
link    policy: default performance [powersave] powersupersave
        port   supports=l1 enabled=none
        device supports=l1 enabled=none
        l0s not supported by both ends
        l1  kernel refuses: wakes in 64000 ns, device accepts 8000 ns
== ignored
link    policy: default performance [powersave] powersupersave
        port   supports=l0s enabled=none
        device supports=l0s enabled=none
        l0s MISMATCH: kernel says 1, registers say 0
        l1  not supported by both ends
== on
link    policy: default performance [powersave] powersupersave
        port   supports=l1 enabled=l1
        device supports=l1 enabled=l1
        l0s not supported by both ends
        l1  ON in the registers
```

`sed`는 장치 상태를 적은 앞의 두 줄을 뺍니다. 값은 `fake.py`에 적은 것이고, 실제 장치를 잰 결과가 아닙니다.

- `off`는 양쪽이 지원하지만 정책이 `default`입니다. 1을 쓰는 것으로는 켜지지 않고 정책부터 봐야 합니다.
- `slow`는 정책이 `powersave`인데도 L1이 꺼져 있습니다. 깨는 데 64 µs가 걸리는 링크와 8 µs만 견디는 장치의 조합입니다.
- `ignored`는 처음의 NVMe와 같은 모양입니다. 커널의 기록과 레지스터가 다릅니다.
- `on`은 L1이 양쪽에서 켜졌습니다.

장치 쪽 두 줄은 `asleep`과 `cold`에서 봅니다.

```bash
python3 pmcheck.py 0000:01:00.0 cases/asleep | head -2
python3 pmcheck.py 0000:01:00.0 cases/cold
```

```text
device  kernel=D0 control=on runtime=active
        PMCSR=D3
device  kernel=D3cold control=on runtime=active
D3cold: reading config would wake the device, stopped here
```

`asleep`은 커널은 D0로 알지만 레지스터는 D3인 경우입니다. `cold`는 읽으면 깨어나므로 거기서 멈춥니다.

이 스크립트는 장치 바로 위 링크 하나만 봅니다. 한 카드에 기능이 여러 개면 지연 제한이 더 엄격한 기능이 L1을 막을 수 있으므로 기능마다 실행합니다. `ON`도 링크가 자도 된다는 허가이지 실제로 잔 시간은 아닙니다. 전류가 그대로라면 다음은 전류계로 확인할 차례입니다.

## 장치가 D0에서 내려오지 않을 때

링크가 아니라 장치가 깨어 있다면 runtime PM을 봅니다. runtime PM은 시스템이 켜진 채로 쓰지 않는 장치만 재우는 커널 기능입니다. PCI 장치는 `control`이 `on`인 채로 시작하고, 이 값은 재우지 말라는 뜻입니다([`pci.c:3190`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L3190)). 드라이버가 허용하거나 사용자가 `auto`를 써야 재울 수 있습니다.

그런데 `runtime_status`가 `suspended`여도 D0일 수 있습니다. 시리즈 VM에서 드라이버를 뗀 e1000e의 `control`을 `auto`로 바꾼 결과입니다.

```text
control=on status=active state=D0
after auto: status=suspended state=D0
		Status: D0 NoSoftRst- PME-Enable- DSel=0 DScale=0 PME-
```

드라이버가 없는 장치는 커널이 config만 저장하고 D0에 둡니다([`pci-driver.c:1293-1301`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-driver.c#L1293-L1301)). 안 쓰는 장치의 드라이버를 떼면 전력이 줄 것 같지만, 드라이버가 해 주던 절전까지 없어질 수 있습니다. `runtime_status`가 아니라 `power_state`로 판단합니다.

D3cold는 읽는 행동이 결과를 바꿉니다. `lspci`처럼 config를 읽으면 커널이 D3cold 장치와 그 위 포트를 깨웁니다([`pci.c:2939-2959`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L2939-L2959)). 그래서 `power_state`를 먼저 읽고, `pmcheck.py`도 D3cold면 config를 읽지 않고 멈춥니다.

## D3hot을 직접 만들어 보기

절전에서 돌아온 드라이버가 레지스터에서 `0xffffffff`를 읽는다면 장치가 아직 D3hot일 수 있습니다. 그 모습을 미리 봐 두면 고장 난 카드와 구별할 수 있습니다.

> ⚠️ 시리즈 VM처럼 망가져도 되는 환경에서만 합니다. 드라이버가 붙은 채로 하면 드라이버가 갑자기 모두 1을 읽습니다. `NoSoftRst-`인 실물 장치는 D0로 돌아올 때 내부가 리셋되어 BAR 주소까지 잃을 수 있고, `setpci`로 되돌리면 커널의 복구 절차를 거치지 않습니다.

VM의 e1000e(02:00.0)에서 드라이버를 떼고 PMCSR(Power Management Control/Status Register)에 3을 썼습니다. 아래 2비트가 D-state이고, `CAP_PM+4`가 이 레지스터의 위치입니다.

```bash
echo 0000:02:00.0 > /sys/bus/pci/drivers/e1000e/unbind
setpci -s 02:00.0 CAP_PM+4.w=0003
```

QEMU 모니터에서 같은 장치의 BAR0와 config를 읽었습니다.

```text
(qemu) xp /4wx 0x10240000
10240000: 0xffffffff 0xffffffff 0xffffffff 0xffffffff
(qemu) xp /2wx 0x4010200000
4010200000: 0x10d38086 0x00100002
```

BAR0는 모두 1이지만 config의 ID `10d38086`은 그대로입니다. **config는 답하고 BAR만 모두 1이면 장치는 살아 있습니다.** `lspci -vv`가 `Status: D3`이면 자는 것이고, D0인데 `Control:`이 `Mem-`이면 메모리 접근이 꺼진 것입니다. config까지 모두 1이면 전원이 빠졌거나 링크가 끊긴 쪽을 봅니다. PMCSR에 0을 쓰자 BAR0가 다시 값을 돌려줬고, 그다음 드라이버를 붙였습니다.

```bash
setpci -s 02:00.0 CAP_PM+4.w=0000
echo 0000:02:00.0 > /sys/bus/pci/drivers/e1000e/bind
```

`setpci`로 바꾼 동안 `power_state`를 믿으면 안 됩니다. 이 파일은 레지스터가 아니라 커널이 기억하는 상태를 보여 줍니다([`pci-sysfs.c:153-159`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-sysfs.c#L153-L159)). `pmcheck.py`가 `kernel=`과 `PMCSR=`을 따로 찍는 이유입니다.

## L1.2와 LTR

L1.1과 L1.2는 L1보다 깊은 상태이고 L1 PM Substates Capability에서 켭니다. 그중 ASPM L1.2에는 조건이 하나 더 있습니다. 장치는 지금 견딜 수 있는 지연을 LTR(Latency Tolerance Reporting)로 알리고, 포트는 그 값이 `LTR_L1.2_THRESHOLD` 이상일 때만 L1.2에 들어갑니다([`aspm.c:506-514`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L506-L514)). 커널은 이 문턱값을 L1.2에 들어갔다 나오는 데 걸리는 시간으로 정합니다.

그래서 L1까지만 되고 L1.2가 안 되면 두 가지를 봅니다. root port부터 장치까지 LTR이 모두 켜져 있지 않으면 커널은 ASPM L1.2를 후보에서 뺍니다([`aspm.c:734-740`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L734-L740)). 켜져 있어도 장치가 짧은 지연만 견딘다고 계속 알리면 들어가지 않습니다. 시리즈 VM에는 이 Capability를 가진 장치가 없어 실행하지 않았습니다.

CLKREQ# 신호로 기준 클록을 끄는 Clock PM은 ASPM과 따로 켭니다. 링크 아래 모든 기능의 LnkCap이 지원해야 합니다(`lspci`의 `ClockPM+`, [`aspm.c:356-379`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aspm.c#L356-L379)). 시리즈 VM의 장치는 모두 `ClockPM-`입니다.

L1 자체가 문제를 일으키는 칩도 있습니다. [BSP Ch 2](/blog/embedded/bsp/chapter02-datasheet)에서 i.MX의 사례를 봅니다.

## 재운 장치를 깨우는 신호

장치가 스스로 깨워 달라고 보내는 신호가 PME(Power Management Event)입니다. `power/wakeup`이 `enabled`면 될 것 같지만, 이 값은 커널의 정책입니다. 시리즈 VM의 e1000e는 `wakeup=enabled`인데 PM Capability는 어느 상태에서도 PME를 내지 못한다고 말합니다.

```text
		Flags: PMEClk- DSI+ D1- D2- AuxCurrent=0mA PME(D0-,D1-,D2-,D3hot-,D3cold-)
```

e1000e 드라이버가 PME 지원과 별개로 이 값을 켜기 때문입니다([`netdev.c:7645-7651`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/netdev.c#L7645-L7651)). 깨어나려면 세 가지가 모두 맞아야 합니다.

1. 재울 상태에서 PME를 낼 수 있습니다. D3hot까지 재운다면 `D3hot+`여야 합니다. D3cold에서는 보조 전원(3.3Vaux)도 필요합니다.
2. OS가 PME를 맡았습니다. ACPI 시스템이면 부팅 로그의 `_OSC: OS now controls [...]`에 `PME`가 있어야 합니다.
3. `power/wakeup`이 `enabled`입니다.

## 증상에서 확인할 값으로

| 증상 | 먼저 볼 값 | 다음에 할 일 |
|------|------|------|
| `l1_aspm`에 1을 써도 0 | `policy`가 `default`인지 | 펌웨어 설정을 확인하거나 정책을 바꿔 시험 |
| `l1_aspm` 파일만 없음 | 양쪽 LnkCap, DevCap의 `Latency L1` | 지원이 없거나 지연이 길면 정상 |
| `link` 디렉터리에 파일이 하나도 없고 `policy` 쓰기도 거부됨 | `dmesg`의 ASPM 줄, `pcie_aspm=off` | OS에 ASPM 제어권이 없음. 펌웨어에서 설정 |
| 정책을 바꿔도 한 링크만 꺼져 있음 | `dmesg`의 `Disabling ASPM`, `Disabling L0s` | 드라이버나 커널이 끈 것이면 유지. 줄이 없어도 드라이버 소스를 확인 |
| 기록은 1, LnkCtl은 꺼짐 | 양쪽 LnkCtl | 쓰기를 받지 않는 장치. VM이면 정상 |
| `suspended`인데 `power_state`가 D0 | 드라이버가 붙어 있는지 | 드라이버를 붙이고 다시 확인 |
| ASPM을 켠 뒤 느려지거나 오류가 남 | `l0s_aspm`과 `l1_aspm`에 하나씩 0을 쓰고 비교 | 증상을 없앤 상태만 그 링크에서 끈 채로 둠 |
| 절전에서 돌아온 뒤 레지스터가 `0xffffffff` | config의 ID가 읽히는지, `Status:`가 D3인지 | ID가 읽히고 D3이면 드라이버의 복귀 순서를 확인. ID도 모두 1이면 전원과 링크 |
| `wakeup`이 `enabled`인데 깨어나지 않음 | PM Capability의 `PME(...)`, 부팅 로그의 `_OSC` | 재울 상태에 `+`가 없으면 그 장치로는 깨울 수 없음 |

시험이 끝나면 정책을 원래 값으로 되돌립니다. 이 설정은 재부팅하면 사라지므로, 계속 쓰려면 커널 명령줄에 `pcie_aspm.policy=powersave`처럼 적습니다.

## 정리

- 장치의 D-state와 링크의 L-state를 따로 읽어 어느 쪽이 깨어 있는지부터 정합니다.
- ASPM은 정책이 요청하고, 양쪽의 지원과 깨는 시간과 끈 이력을 통과해야 켜집니다. `l1_aspm`에 1을 쓰는 것은 끈 이력만 지웁니다.
- sysfs의 1은 커널의 기록입니다. 켜졌는지는 양쪽 LnkCtl로 확인합니다.
- `suspended`는 D3이 아닙니다. `power_state`를 읽고, 그 값은 `lspci`보다 먼저 읽습니다.
- config는 답하는데 BAR만 모두 1이면 `Status: D3`인지, `Mem-`인지 봅니다.
- 드라이버가 끈 ASPM은 이유를 확인하기 전에 켜지 않습니다.

## 다음 편

[Ch 7: Error Handling — Correctable·Uncorrectable·AER·DPC](/blog/embedded/hardware/pcie/chapter07-error-handling)에서 시리즈 VM에 오류를 주입하고 Linux가 복구하는 과정을 따라갑니다. ASPM을 켠 뒤 나타난 오류를 읽을 때도 필요한 내용입니다.

## 관련 항목

- [Ch 3: Configuration Space](/blog/embedded/hardware/pcie/chapter03-config-space) — `pmcheck.py`가 따라가는 Capability 목록과 LTR의 값 형식
- [Ch 9: Physical Layer](/blog/embedded/hardware/pcie/chapter09-physical-layer) — L0s에서 깨어날 때 링크가 다시 맞추는 과정
- [Ch 16: Troubleshooting](/blog/embedded/hardware/pcie/chapter16-troubleshooting) — 장치가 자는지, 사라졌는지부터 가르는 순서
- [BSP Ch 13: 전원 관리](/blog/embedded/bsp/chapter13-power-management) — 드라이버가 runtime PM을 쓰는 방법

## 시리즈 자료 출처 안내

소스 인용은 Linux v6.12와 QEMU 11.1.3 기준이고, VM 출력은 Ch 1의 시리즈 VM에서 얻었습니다. `pmcheck.py`는 `fake.py`가 만든 값과, 장치 구성이 같은 다른 VM(커널 6.12.123)에서 시험했습니다. 정책을 바꾸고 0과 1을 써 보는 일, D3hot, e1000e의 결과도 그 VM에서 확인했습니다. 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
