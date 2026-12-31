---
title: "Ch 18: Register Maps — Config Space·Capability 비트 reference"
slug: "embedded/hardware/pcie/chapter18-register-maps"
date: 2026-05-19T09:18:00
description: "PCIe 레지스터 16진수 한 줄을 필드 이름까지 풀고, 1을 쓰면 지워지는 W1C 비트를 건드리지 않게 고쳐 쓰는 방법과 함께 Type 0/1 header·PCIe Cap·AER·MSI·MSI-X·SR-IOV·ACS·LTR의 비트 표를 모았습니다."
series: "PCIe Deep Dive"
seriesOrder: 18
tags: [pcie, register-map, reference, configuration-space, bitfield]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **레지스터 값은 offset, 폭, 비트 순서로 풀고, 쓰기 전에는 그 비트가 1을 쓰면 지워지는 종류인지 확인합니다.** 앞부분에서는 16진수 dump 한 줄을 필드 이름까지 풀고 안전하게 고쳐 쓰는 방법을 봅니다. 뒷부분은 Linux v6.12 헤더의 이름을 그대로 옮긴 표입니다.

## 어떤 문제를 푸는가

[Ch 17](/blog/embedded/hardware/pcie/chapter17-performance)에서 MRRS(Max Read Request Size)를 바꿔 보기로 했다고 합시다. 장치가 메모리 읽기 요청 하나로 달라고 할 수 있는 양의 상한입니다. 손에 있는 것은 `lspci -xxxx`가 찍은 16진수입니다.

```text
80: 10 60 02 00 20 80 00 10 10 28 04 00 00 00 00 00
```

어디가 MRRS이고 지금 몇 바이트일까요? 그리고 그 비트만 바꾸려면 무엇을 써야 할까요? 이 글은 이 한 줄을 끝까지 따라간 뒤, 다른 레지스터에도 같은 방법을 쓸 수 있게 표를 모아 둡니다. 이 줄은 [Ch 15](/blog/embedded/hardware/pcie/chapter15-tools)에서 시험용으로 만든 것입니다. 시리즈 VM의 NVMe dump에서 두 바이트를 바꿨습니다.

찾는 것이 이미 정해졌다면 바로 표로 갑니다.

| 알고 싶은 것 | 볼 레지스터 |
|---|---|
| 장치가 메모리 접근과 DMA를 해도 되는 상태인가 | [Command](#command-register-0x04) |
| 링크가 몇 GT/s, 몇 lane으로 잡혔나 | [Link Status](#link-status-0x12) |
| MPS(Max Payload Size, 패킷 하나에 싣는 데이터의 상한)와 MRRS가 얼마인가 | [Device Control](#device-control-0x08) |
| 오류가 난 적이 있나 | [Device Status](#device-status-0x0a), [AER](#aer-capability-extended-id-0x0001) |
| bridge 아래 장치가 왜 안 보이나 | [Type 1 Header](#type-1-header-bridge--차이점)의 bus 번호 |
| 인터럽트가 켜졌나 | [MSI](#msi-capability-id-0x05), [MSI-X](#msi-x-capability-id-0x11) |

## 16진수에서 필드까지

### 손으로 풀기

1. **capability를 찾습니다.** 0x80의 첫 바이트가 `10`입니다. ID 0x10은 PCI Express Capability입니다. 여기까지 오는 길은 0x34의 포인터에서 시작합니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)).
2. **offset을 더합니다.** Device Control은 capability 시작에서 +0x08입니다. `0x80 + 0x08 = 0x88`이므로 이 줄의 아홉 번째 바이트부터입니다.
3. **폭만큼 읽고 뒤집습니다.** Device Control은 2바이트입니다. `10 28`은 낮은 바이트가 먼저 온 것이므로 값은 0x2810입니다.
4. **mask를 씌우고 내립니다.** MRRS는 비트 14:12입니다. `(0x2810 & 0x7000) >> 12 = 2`이고, 2는 512바이트입니다.

세 번째 단계에서 자주 틀립니다. `setpci`에 `.w`를 붙이면 뒤집은 값을 바로 보여 주지만, dump는 바이트 순서 그대로입니다.

### 헤더로 풀기

비트마다 표를 찾는 대신 Linux 헤더를 읽어서 풀 수도 있습니다. 아래 스크립트는 [`pci_regs.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/pci_regs.h)에서 접두사가 같은 비트 정의를 모으고, 값에서 켜진 필드만 찍습니다. 볼 곳은 `last`입니다. 바로 앞 필드의 mask 안에 들어가는 정의(`PAYLOAD` 다음의 `PAYLOAD_256B`)는 새 필드가 아니라 그 필드의 값으로 봅니다.

```js title="pcidecode.mjs"
// node pcidecode.mjs pci_regs.h PCI_EXP_DEVCTL 2810
import { readFileSync } from 'node:fs';

const [file, prefix, hex] = process.argv.slice(2);
const value = parseInt(hex, 16);
// The header indents bits with two spaces and registers with one: "#define  " is a bit.
const define = /^#define[ \t]{2,}(\w+)\s+(0x[0-9a-f]+)\b(?:\s*\/\*\s*(.*?)\s*\*\/)?/gim;

const fields = [];
for (const [, name, num, note = ''] of readFileSync(file, 'utf8').matchAll(define)) {
  if (!name.startsWith(prefix + '_')) continue;
  const bits = Number(num), last = fields.at(-1);
  // PAYLOAD_256B fits inside the PAYLOAD mask above it: a value, not another field.
  if (last && (bits & ~last.mask) === 0) last.values.set(bits, note);
  else if (bits) fields.push({ name, mask: bits, note, values: new Map() });
}

for (const { name, mask, note, values } of fields) {
  const got = (value & mask) >>> 0;
  if (!got && !values.size) continue;                  // flag is 0: skip it
  const low = 31 - Math.clz32(mask & -mask), high = 31 - Math.clz32(mask);
  const where = high === low ? `${low}` : `${high}:${low}`;
  console.log(where.padStart(6), name.slice(prefix.length + 1).padEnd(12),
    `= ${got >>> low}`.padEnd(6), values.get(got) ?? note);
}
```

헤더 파일은 이렇게 받습니다.

```bash
curl -O https://raw.githubusercontent.com/torvalds/linux/v6.12/include/uapi/linux/pci_regs.h
```

커널 v6.12의 헤더로 실행한 결과입니다. 첫 번째는 위에서 푼 값이고, 두 번째는 [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 읽은 root port의 Link Status입니다. 세 번째는 [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)의 AER mask입니다. 네 번째는 Slot Control에 임의로 넣은 값 0x0540입니다.

```text
$ node pcidecode.mjs pci_regs.h PCI_EXP_DEVCTL 2810
     4 RELAX_EN     = 1    Enable relaxed ordering
   7:5 PAYLOAD      = 0    128 Bytes
    11 NOSNOOP_EN   = 1    Enable No Snoop
 14:12 READRQ       = 2    512 Bytes
$ node pcidecode.mjs pci_regs.h PCI_EXP_LNKSTA 2011
   3:0 CLS          = 1    Current Link Speed 2.5GT/s
   9:4 NLW          = 1    Current Link Width x1
    13 DLLLA        = 1    Data Link Layer Link Active
$ node pcidecode.mjs pci_regs.h PCI_ERR_UNC 02400000
    22 INTN         = 1    internal error
    25 TLPPRE       = 1    TLP prefix blocked
$ node pcidecode.mjs pci_regs.h PCI_EXP_SLTCTL 0540
   7:6 AIC          = 1    Attention Indicator on
   9:8 PIC          = 1    Power Indicator on
    10 PCC          = 1    Power Off
```

이름만 켜고 끄는 비트는 0이면 찍지 않습니다. 헤더에 없는 비트도 찍지 않으므로, 결과가 비었다고 값이 0이라는 뜻은 아닙니다. 레지스터의 offset과 비트가 같은 접두사를 쓰는 `PCI_ACS`나 `PCI_LTR`도 있습니다. 이 헤더는 `#define` 뒤에 비트는 공백 두 칸, offset은 한 칸을 두므로 두 칸인 줄만 읽어 구분합니다. 다른 헤더에는 이 방법이 통하지 않을 수 있습니다. `lspci -vv`가 이름을 붙여 주는 레지스터라면 그쪽이 편합니다. 이 스크립트는 `setpci` 값이나 커널 로그의 숫자 하나만 있을 때 씁니다.

## 고쳐 쓰기 전에

### 비트마다 쓰기의 뜻이 다릅니다

| 종류 | 1을 쓰면 | 0을 쓰면 |
|---|---|---|
| RO(읽기 전용) | 변화 없음 | 변화 없음 |
| RW(읽고 쓰기) | 1이 됨 | 0이 됨 |
| W1C(Write 1 to Clear) | **지워짐** | 변화 없음 |

W1C는 오류 기록처럼 하드웨어가 세우고 소프트웨어가 지우는 비트에 씁니다. 값을 읽어서 그대로 되쓰면 켜져 있던 기록이 모두 지워집니다. 문제는 Device Control과 Device Status가 나란히 있다는 점입니다. 하나는 RW이고 하나는 W1C인데, 32비트로 쓰면 둘을 함께 쓰게 됩니다. [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 Link Control과 Link Status를 나눠 쓴 것과 같은 이유이고, 그 글의 RW1C가 여기의 W1C입니다.

![32비트 한 칸에 Device Status와 Device Control이 나란히 있다. 오른쪽 절반에 MRRS가, 왼쪽 절반에 W1C인 오류 기록이 있다. .w는 오른쪽만 쓰고 .l은 오류 기록까지 함께 쓴다](/images/blog/hardware/pcie/diagrams/ch18-shared-word.svg)

숫자는 32비트로 읽었을 때의 비트 번호입니다. Device Status의 비트 3:0이 19~16에 놓입니다.

어떤 비트가 어느 종류인지는 Linux의 [`pci-bridge-emul.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-bridge-emul.c#L49-L323)에 있습니다. 하드웨어에 root port의 config 공간이 없을 때 커널이 흉내 내는 코드라서, 레지스터마다 `ro`·`rw`·`w1c` mask를 적어 두었습니다.

| 레지스터 | W1C 비트 | 같은 32비트 안의 다른 비트 |
|---|---|---|
| Status(0x06) | 8, 11~15 | Command |
| Bridge의 Secondary Status(0x1e) | 8, 11~15 | I/O Base·Limit |
| Bridge Control(0x3e) | 10 | **같은 레지스터의 RW 비트**, Interrupt Line |
| Device Status(+0x0a) | 3:0 | Device Control |
| Link Status(+0x12) | 15:14 | Link Control |
| Slot Status(+0x1a) | 8, 4:0 | Slot Control |
| Root Status(+0x20) | 16 | 없음 |
| Link Status 2(+0x32) | 15, 5 | Link Control 2 |
| PMCSR(PM Capability +0x04) | 15 | **같은 레지스터의 RW 비트** |

PMCSR(Power Management Control/Status Register)은 이 파일에 없고, `pci.c`가 비트 15에 1을 써서 지우는 것으로 확인할 수 있습니다([`pci.c:2466-2468`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L2466-L2468)). Device Status에는 하나가 더 있습니다. 커널 코드의 주석은 upstream port라면 비트 6도 W1C라고 적지만, 바로 아래의 mask에는 비트 6이 없습니다([`pci-bridge-emul.c:201-207`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-bridge-emul.c#L201-L207)). upstream port의 Device Status를 지울 때는 비트 6도 기록이라고 보고 다룹니다.

AER의 Uncorrectable·Correctable Status도 W1C입니다. QEMU가 두 레지스터를 그렇게 구현하고([`pcie_aer.c:113-129`](https://github.com/qemu/qemu/blob/v11.1.3/hw/pci/pcie_aer.c#L113-L129)), Linux도 지울 비트에 1을 써서 지웁니다([`aer.c:246-262`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aer.c#L246-L262)). Mask와 Severity는 RW입니다.

### 같은 뜻으로 보이는 네 명령

MRRS를 512바이트에서 1024바이트로 한 단계 올리는 명령 두 개와, 오류 기록 하나를 지우는 명령 두 개를 비교합니다. 실제 장치에 쓰는 대신 위 mask로 레지스터를 흉내 냈습니다. `setpci`에서 `값:mask`는 읽고, mask 비트만 바꾸고, 전체를 되쓰는 동작입니다([`setpci.c:158-187`](https://github.com/pciutils/pciutils/blob/v3.13.0/setpci.c#L158-L187)). 시작할 때 Device Status에는 Correctable(비트 0)과 Unsupported Request(비트 3)가 기록돼 있습니다.

```js title="w1c.mjs"
// Device Control (low half) and Device Status (high half) share one 32-bit word.
const RW = 0x00007fff, W1C = 0x000f0000;       // masks from pci-bridge-emul.c
let word;
const read = (at, width) => (word >>> (at * 8)) & (width === 4 ? -1 : 0xffff);
function write(at, width, value) {
  const lanes = (width === 4 ? 0xffffffff : 0xffff) << (at * 8);
  const v = value << (at * 8);
  word = (word & ~(RW & lanes)) | (v & RW & lanes);   // read-write bits take the value
  word &= ~(v & W1C & lanes);                         // a 1 clears a W1C bit
}
// setpci: "value" writes as is, "value:mask" reads, changes the masked bits, writes back
function setpci(at, width, value, mask) {
  write(at, width, mask === undefined ? value : (read(at, width) & ~mask) | value);
}

const h4 = (x) => (x & 0xffff).toString(16).padStart(4, '0');
for (const [text, ...args] of [
  ['CAP_EXP+8.w=3000:7000', 0, 2, 0x3000, 0x7000],
  ['CAP_EXP+8.l=3000:7000', 0, 4, 0x3000, 0x7000],
  ['CAP_EXP+a.w=0001', 2, 2, 0x0001],
  ['CAP_EXP+a.w=0001:0001', 2, 2, 0x0001, 0x0001],
]) {
  word = 0x00092810;                                  // DevSta 0009, DevCtl 2810
  setpci(...args);
  console.log(text.padEnd(24), 'DevCtl', h4(word), ' DevSta', h4(word >>> 16));
}
```

```text
$ node w1c.mjs
CAP_EXP+8.w=3000:7000    DevCtl 3810  DevSta 0009
CAP_EXP+8.l=3000:7000    DevCtl 3810  DevSta 0000
CAP_EXP+a.w=0001         DevCtl 2810  DevSta 0008
CAP_EXP+a.w=0001:0001    DevCtl 2810  DevSta 0000
```

- **1행**은 원하는 대로 됩니다. MRRS만 바뀌고 오류 기록은 남습니다.
- **2행**은 폭을 32비트로 썼습니다. MRRS는 바뀌지만 옆에 있던 오류 기록이 사라집니다.
- **3행**은 지울 비트에만 1을 씁니다. 비트 3의 기록은 남습니다.
- **4행**은 mask를 붙여 더 조심한 것처럼 보입니다. 그런데 읽은 값의 비트 3이 1이라 그대로 되쓰고, 두 기록이 모두 지워집니다.

여기서 규칙 세 가지가 나옵니다.

1. **RW 비트만 있는 레지스터**는 그 레지스터의 폭에 맞춰 `값:mask`로 씁니다.
2. **W1C 비트를 지울 때**는 mask 없이 지울 비트만 1로 씁니다. 지우기 전에 값을 적어 둡니다. 같은 레지스터에 RW 비트가 있으면 이 방법을 쓰지 않습니다. RW 비트가 모두 0이 되기 때문입니다. PMCSR의 기록이라면 `CAP_PM+4.w=8000:8000`으로 지웁니다.
3. **RW와 W1C가 한 레지스터에 섞여 있으면** 건드리지 않을 W1C 비트도 mask에 넣고 값은 0으로 둡니다.

PMCSR이 세 번째 경우입니다. 비트 1:0은 전원 상태이고 비트 15는 PME(Power Management Event) 기록입니다. 전원 상태를 D0으로 바꾸려고 `CAP_PM+4.w=0000:0003`을 쓰면, 읽은 값의 비트 15가 1일 때 그대로 되써서 기록이 지워집니다. `CAP_PM+4.w=0000:8003`은 비트 15에 0을 쓰므로 기록이 남습니다. Bridge Control도 `BRIDGE_CONTROL.w=0002:0402`처럼 비트 10을 mask에 넣습니다.

### `.w`로 써도 이웃을 건드리는 host

`.w`가 이웃을 지켜 주는 것은 host가 정말로 16비트 쓰기를 내보낼 때뿐입니다. 32비트 쓰기만 할 수 있는 host도 있습니다. 이때 커널의 `pci_generic_config_write32()`는 32비트를 읽어 16비트를 끼워 넣고 전체를 되씁니다([`access.c:147-185`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/access.c#L147-L185)). 위의 2행과 같은 일이 벌어져, `.w`로 MRRS만 바꿔도 Device Status의 기록이 지워집니다. 커널은 이런 쓰기를 bus마다 처음 한 번만 로그로 알립니다.

```bash
sudo dmesg | grep "may corrupt adjacent RW1C bits"
```

이 줄이 나오면 그 bus의 장치에서는 Control을 쓰기 전에 옆의 Status 값을 적어 둡니다. 줄이 없다고 안전이 증명되지는 않습니다. 로그가 밀려났을 수도 있고, 아직 좁은 쓰기가 없었을 수도 있습니다. 첫 시험에서 쓰기 전후의 Status를 비교하면 확실합니다.

### 실제 장치에 쓰기

> ⚠️ `setpci`는 커널과 드라이버 모르게 레지스터를 바꿉니다. 바꾸기 전 값을 적어 두고, 시험이 끝나면 되돌립니다. 저장 장치처럼 쓰고 있는 장치의 Command나 Link Control을 바꾸면 I/O가 끊길 수 있습니다.

> ⚠️ 다음 두 비트에는 1을 쓰지 않습니다. 쓰는 순간 장치가 리셋됩니다. endpoint의 Device Control 비트 15는 그 function을 리셋하고(FLR, Function Level Reset), Bridge Control 비트 6은 bridge 아래의 장치를 모두 리셋합니다. 값을 통째로 쓰지 말고 mask로 바꿀 비트만 고르는 이유이기도 합니다.

> ⚠️ MRRS를 올리기 전에 host가 큰 요청을 받을 수 있는지 봅니다. 256바이트까지만 받는 host가 있고, 128바이트로 줄이는 경우도 있습니다([`pci-keystone.c:554-590`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pci-keystone.c#L554-L590)). 커널은 host에 `no_inc_mrrs` 표시가 있으면 `pcie_set_readrq()`로 지금보다 올리는 것을 거절하지만([`pci.c:6060-6067`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L6060-L6067)), `setpci`는 이 검사를 거치지 않습니다.

커널이 이미 값을 줄였거나 올리기를 거절했다면 로그에 남습니다. 아래 명령에 한 줄이라도 나오면 `setpci`로 올리지 않습니다. 아무것도 나오지 않아도 host가 큰 요청을 받는다는 보증은 아니므로, SoC라면 PCIe 컨트롤러 문서에서 최대 읽기 요청 크기를 확인합니다.

```bash
sudo dmesg | grep -E "limiting MRRS|can't set Max_Read_Request_Size"
```

문제가 없으면 읽고, 쓰고, 다시 읽습니다. `-D`를 붙이면 쓰지 않고 무엇을 할지만 보여 줍니다. 한 번에 최대값으로 가지 않고 한 단계씩 올립니다.

```bash
sudo setpci -s 01:00.0 CAP_EXP+8.l                  # note Device Status and Control
sudo setpci -vD -s 01:00.0 CAP_EXP+8.w=3000:7000    # demo mode, no write
sudo setpci -s 01:00.0 CAP_EXP+8.w=3000:7000        # 1024 bytes
sudo setpci -s 01:00.0 CAP_EXP+8.l                  # read both back
sudo setpci -s 01:00.0 CAP_EXP+8.w=2000:7000        # restore: 2 was the old value here
```

첫 줄과 네 번째 줄은 읽기라서 `.l`을 써도 기록이 지워지지 않습니다. 마지막 줄의 `2`는 이 글의 예에서 읽은 값입니다. 자기 장치에서는 첫 줄에서 읽은 비트 14:12로 바꿉니다.

다시 읽는 단계를 빼면 안 됩니다. 장치가 쓰기를 무시해도 `setpci`는 오류를 내지 않습니다. [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 QEMU의 Link Control 2에 썼을 때도 다시 읽고서야 값이 그대로인 것을 알았습니다. MRRS도 QEMU의 공통 코드가 쓰기를 허용하는 비트에 들어 있지 않습니다([`pcie.c:369-371`](https://github.com/qemu/qemu/blob/v11.1.3/hw/pci/pcie.c#L369-L371)). 드라이버 코드라면 직접 읽고 쓰지 말고 `pcie_set_readrq()`나 `pcie_capability_clear_and_set_word()`를 씁니다. 뒤의 함수는 Link Control처럼 여러 곳에서 바꾸는 레지스터에 lock을 걸어 줍니다([`include/linux/pci.h:1271-1284`](https://github.com/torvalds/linux/blob/v6.12/include/linux/pci.h#L1271-L1284)).

## 표를 읽는 법

이름은 `pci_regs.h`의 `PCI_` 상수 그대로이고, 표 머리의 숫자는 그 파일의 줄 번호입니다. 헤더에 없는 비트는 출처를 따로 적었습니다. PCI Express Capability와 그 아래 절에서 `+`가 붙은 offset은 capability 시작에 더하는 값입니다. 예로 든 값은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM에서 읽었습니다.

## Type 0 Header (Endpoint)

| Offset | 크기 | `pci_regs.h` | 헤더 주석 / 비고 |
|------|------|------|------|
| 0x00 | 2 | `PCI_VENDOR_ID` | 16 bits |
| 0x02 | 2 | `PCI_DEVICE_ID` | 16 bits |
| 0x04 | 2 | `PCI_COMMAND` | 아래 비트 표 |
| 0x06 | 2 | `PCI_STATUS` | 아래 비트 표 |
| 0x08 | 1 | `PCI_REVISION_ID` | `PCI_CLASS_REVISION`(0x08)은 "High 24 bits are class, low 8 revision" |
| 0x09 | 1 | `PCI_CLASS_PROG` | Reg. Level Programming Interface |
| 0x0a | 2 | `PCI_CLASS_DEVICE` | Device class |
| 0x0c | 1 | `PCI_CACHE_LINE_SIZE` | |
| 0x0d | 1 | `PCI_LATENCY_TIMER` | |
| 0x0e | 1 | `PCI_HEADER_TYPE` | 하위 7비트 형식, 0x80 Multi-Function ([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)) |
| 0x0f | 1 | `PCI_BIST` | |
| 0x10~0x24 | 4×6 | `PCI_BASE_ADDRESS_0`~`_5` | [Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio) |
| 0x28 | 4 | `PCI_CARDBUS_CIS` | |
| 0x2c | 2 | `PCI_SUBSYSTEM_VENDOR_ID` | |
| 0x2e | 2 | `PCI_SUBSYSTEM_ID` | |
| 0x30 | 4 | `PCI_ROM_ADDRESS` | "Bits 31..11 are address, 10..1 reserved" |
| 0x34 | 1 | `PCI_CAPABILITY_LIST` | 첫 capability offset |
| 0x3c | 1 | `PCI_INTERRUPT_LINE` | |
| 0x3d | 1 | `PCI_INTERRUPT_PIN` | |
| 0x3e | 1 | `PCI_MIN_GNT` | |
| 0x3f | 1 | `PCI_MAX_LAT` | |

## Command Register (0x04)

| 비트 | `pci_regs.h:40-51` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_COMMAND_IO` | Enable response in I/O space |
| 1 | `PCI_COMMAND_MEMORY` | Enable response in Memory space |
| 2 | `PCI_COMMAND_MASTER` | Enable bus mastering (장치의 DMA 허용) |
| 3 | `PCI_COMMAND_SPECIAL` | Enable response to special cycles |
| 4 | `PCI_COMMAND_INVALIDATE` | Use memory write and invalidate |
| 5 | `PCI_COMMAND_VGA_PALETTE` | Enable palette snooping |
| 6 | `PCI_COMMAND_PARITY` | Enable parity checking |
| 7 | `PCI_COMMAND_WAIT` | Enable address/data stepping |
| 8 | `PCI_COMMAND_SERR` | Enable SERR |
| 9 | `PCI_COMMAND_FAST_BACK` | Enable back-to-back writes |
| 10 | `PCI_COMMAND_INTX_DISABLE` | INTx Emulation Disable |

시리즈 VM의 e1000e Command는 0x0406이었습니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)). 비트 1·2(Memory, Bus Master)와 비트 10(INTx Disable)이 켜진 값입니다. INTx를 껐다는 것이 MSI-X를 켰다는 뜻은 아닙니다. MSI-X는 그 capability의 Enable과 실제 IRQ 할당으로 확인합니다. [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)에서는 igb에 `COMMAND=0100:0100`으로 비트 8만 켰습니다.

## Status Register (0x06)

| 비트 | `pci_regs.h:53-69` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_STATUS_IMM_READY` | Immediate Readiness |
| 3 | `PCI_STATUS_INTERRUPT` | Interrupt status |
| 4 | `PCI_STATUS_CAP_LIST` | Support Capability List |
| 5 | `PCI_STATUS_66MHZ` | Support 66 MHz PCI 2.1 bus |
| 6 | `PCI_STATUS_UDF` | User Definable Features [obsolete] |
| 7 | `PCI_STATUS_FAST_BACK` | Accept fast-back to back |
| 8 | `PCI_STATUS_PARITY` | Detected parity error |
| 10:9 | `PCI_STATUS_DEVSEL_MASK` | DEVSEL timing |
| 11 | `PCI_STATUS_SIG_TARGET_ABORT` | Set on target abort |
| 12 | `PCI_STATUS_REC_TARGET_ABORT` | Master ack of target abort |
| 13 | `PCI_STATUS_REC_MASTER_ABORT` | Set on master abort |
| 14 | `PCI_STATUS_SIG_SYSTEM_ERROR` | Set when we drive SERR |
| 15 | `PCI_STATUS_DETECTED_PARITY` | Set on parity error |

비트 8과 11~15는 W1C입니다. QEMU는 오류 메시지가 SERR# 또는 DevCtl enable 검사를 통과할 때 비트 14를 세웁니다([`pcie_aer.c:200-209`](https://github.com/qemu/qemu/blob/v11.1.3/hw/pci/pcie_aer.c#L200-L209), [`pcie_aer.c:222-223`](https://github.com/qemu/qemu/blob/v11.1.3/hw/pci/pcie_aer.c#L222-L223)).

## Type 1 Header (Bridge) — 차이점

| Offset | `pci_regs.h:131-161` | 비고 |
|------|------|------|
| 0x18 | `PCI_PRIMARY_BUS` | |
| 0x19 | `PCI_SECONDARY_BUS` | |
| 0x1a | `PCI_SUBORDINATE_BUS` | "Highest bus number behind the bridge" |
| 0x1b | `PCI_SEC_LATENCY_TIMER` | |
| 0x1c / 0x1d | `PCI_IO_BASE` / `PCI_IO_LIMIT` | |
| 0x1e | `PCI_SEC_STATUS` | |
| 0x20 / 0x22 | `PCI_MEMORY_BASE` / `PCI_MEMORY_LIMIT` | 1 MB 단위 window |
| 0x24 / 0x26 | `PCI_PREF_MEMORY_BASE` / `PCI_PREF_MEMORY_LIMIT` | 하위 4비트 1이면 64-bit (`PCI_PREF_RANGE_TYPE_64`) |
| 0x28 / 0x2c | `PCI_PREF_BASE_UPPER32` / `PCI_PREF_LIMIT_UPPER32` | |
| 0x30 / 0x32 | `PCI_IO_BASE_UPPER16` / `PCI_IO_LIMIT_UPPER16` | |
| 0x38 | `PCI_ROM_ADDRESS1` | Type 0의 0x30과 같은 형식 |
| 0x3e | `PCI_BRIDGE_CONTROL` | 비트 6 `PCI_BRIDGE_CTL_BUS_RESET` = Secondary bus reset(1을 쓰면 아래 장치가 리셋됨), 비트 10은 W1C |

root port 00:03.0의 실제 값과 해석은 [Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)에 있습니다.

## PCIe Capability (ID 0x10) — Sub-register

| Offset | `pci_regs.h:474-705` | 헤더 주석 |
|------|------|------|
| +0x02 | `PCI_EXP_FLAGS` | Capabilities register (버전 비트 3:0, type 비트 7:4) |
| +0x04 | `PCI_EXP_DEVCAP` | Device capabilities |
| +0x08 | `PCI_EXP_DEVCTL` | Device Control |
| +0x0a | `PCI_EXP_DEVSTA` | Device Status |
| +0x0c | `PCI_EXP_LNKCAP` | Link Capabilities |
| +0x10 | `PCI_EXP_LNKCTL` | Link Control |
| +0x12 | `PCI_EXP_LNKSTA` | Link Status |
| +0x14 | `PCI_EXP_SLTCAP` | Slot Capabilities |
| +0x18 | `PCI_EXP_SLTCTL` | Slot Control |
| +0x1a | `PCI_EXP_SLTSTA` | Slot Status |
| +0x1c | `PCI_EXP_RTCTL` | Root Control |
| +0x1e | `PCI_EXP_RTCAP` | Root Capabilities |
| +0x20 | `PCI_EXP_RTSTA` | Root Status |
| +0x24 | `PCI_EXP_DEVCAP2` | Device Capabilities 2 |
| +0x28 | `PCI_EXP_DEVCTL2` | Device Control 2 |
| +0x2a | `PCI_EXP_DEVSTA2` | Device Status 2 |
| +0x2c | `PCI_EXP_LNKCAP2` | Link Capabilities 2 |
| +0x30 | `PCI_EXP_LNKCTL2` | Link Control 2 |
| +0x32 | `PCI_EXP_LNKSTA2` | Link Status 2 |
| +0x34 / +0x38 / +0x3a | `PCI_EXP_SLTCAP2` / `PCI_EXP_SLTCTL2` / `PCI_EXP_SLTSTA2` | Slot Capabilities·Control·Status 2 |

Slot 레지스터는 slot이 있는 port에서, Root 레지스터는 root port에서 의미가 있습니다. 이름이 2로 끝나는 레지스터는 capability 버전이 2일 때만 있습니다(`pci_regs.h:650-658`). `setpci`에서는 `CAP_EXP+10.w`처럼 capability 시작 기준 offset으로 씁니다([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)).

## Device Control (+0x08)

| 비트 | `pci_regs.h:502-525` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_EXP_DEVCTL_CERE` | Correctable Error Reporting En. |
| 1 | `PCI_EXP_DEVCTL_NFERE` | Non-Fatal Error Reporting Enable |
| 2 | `PCI_EXP_DEVCTL_FERE` | Fatal Error Reporting Enable |
| 3 | `PCI_EXP_DEVCTL_URRE` | Unsupported Request Reporting En. |
| 4 | `PCI_EXP_DEVCTL_RELAX_EN` | Enable relaxed ordering |
| 7:5 | `PCI_EXP_DEVCTL_PAYLOAD` | Max_Payload_Size, 0~5 = 128~4096 바이트 |
| 8 | `PCI_EXP_DEVCTL_EXT_TAG` | Extended Tag Field Enable |
| 9 | `PCI_EXP_DEVCTL_PHANTOM` | Phantom Functions Enable |
| 10 | `PCI_EXP_DEVCTL_AUX_PME` | Auxiliary Power PM Enable |
| 11 | `PCI_EXP_DEVCTL_NOSNOOP_EN` | Enable No Snoop |
| 14:12 | `PCI_EXP_DEVCTL_READRQ` | Max_Read_Request_Size, 0~5 = 128~4096 바이트 |
| 15 | `PCI_EXP_DEVCTL_BCR_FLR` | Bridge Configuration Retry / FLR (endpoint에 1을 쓰면 리셋) |

MPS(Max Payload Size)와 MRRS는 값 `n`이 `128 << n` 바이트입니다. 앞에서 푼 0x2810은 [Ch 15](/blog/embedded/hardware/pcie/chapter15-tools)에서 `lspci -F`로 해석했을 때도 같은 결과였습니다. 비트 3:0은 오류 보고를 켭니다. 메시지가 실제로 올라오려면 AER mask와 위쪽 port의 설정도 맞아야 합니다([Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)).

## Device Status (+0x0a)

| 비트 | `pci_regs.h:526-532` | 헤더 주석 | 쓰기 |
|------|------|------|------|
| 0 | `PCI_EXP_DEVSTA_CED` | Correctable Error Detected | W1C |
| 1 | `PCI_EXP_DEVSTA_NFED` | Non-Fatal Error Detected | W1C |
| 2 | `PCI_EXP_DEVSTA_FED` | Fatal Error Detected | W1C |
| 3 | `PCI_EXP_DEVSTA_URD` | Unsupported Request Detected | W1C |
| 4 | `PCI_EXP_DEVSTA_AUXPD` | AUX Power Detected | RO |
| 5 | `PCI_EXP_DEVSTA_TRPND` | Transactions Pending | RO |

AER Capability가 없는 장치에서도 비트 3:0으로 오류가 있었는지는 알 수 있습니다. 어떤 오류인지까지는 AER이 있어야 나옵니다.

## Link Control (+0x10)

| 비트 | `pci_regs.h:554-566` | 헤더 주석 |
|------|------|------|
| 1:0 | `PCI_EXP_LNKCTL_ASPMC` | ASPM Control (1 = L0s, 2 = L1) |
| 3 | `PCI_EXP_LNKCTL_RCB` | Read Completion Boundary |
| 4 | `PCI_EXP_LNKCTL_LD` | Link Disable |
| 5 | `PCI_EXP_LNKCTL_RL` | Retrain Link |
| 6 | `PCI_EXP_LNKCTL_CCC` | Common Clock Configuration |
| 7 | `PCI_EXP_LNKCTL_ES` | Extended Synch |
| 8 | `PCI_EXP_LNKCTL_CLKREQ_EN` | Enable clkreq |
| 9 | `PCI_EXP_LNKCTL_HAWD` | Hardware Autonomous Width Disable |
| 10 | `PCI_EXP_LNKCTL_LBMIE` | Link Bandwidth Management Interrupt Enable |
| 11 | `PCI_EXP_LNKCTL_LABIE` | Link Autonomous Bandwidth Interrupt Enable |

비트 4와 5는 쓰는 순간 링크에 영향을 줍니다. ASPM을 바꾸는 방법은 [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)에 있습니다.

## Link Status (+0x12)

| 비트 | `pci_regs.h:567-584` | 헤더 주석 |
|------|------|------|
| 3:0 | `PCI_EXP_LNKSTA_CLS` | Current Link Speed (1=2.5, 2=5, 3=8, 4=16, 5=32, 6=64 GT/s) |
| 9:4 | `PCI_EXP_LNKSTA_NLW` | Negotiated Link Width |
| 11 | `PCI_EXP_LNKSTA_LT` | Link Training |
| 12 | `PCI_EXP_LNKSTA_SLC` | Slot Clock Configuration |
| 13 | `PCI_EXP_LNKSTA_DLLLA` | Data Link Layer Link Active |
| 14 | `PCI_EXP_LNKSTA_LBMS` | Link Bandwidth Management Status |
| 15 | `PCI_EXP_LNKSTA_LABS` | Link Autonomous Bandwidth Status |

비트 15:14는 W1C이고 나머지는 RO입니다. 시리즈 VM root port의 Link Status 0x2011은 DLLLA·x1·2.5 GT/s입니다([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)). Link Status 2의 equalization 비트는 Linux v6.12에 정의가 없고 pciutils 3.13.0 `lib/header.h:933-937`에 있습니다.

## AER Capability (Extended ID 0x0001)

| Offset | `pci_regs.h:753-807` | 헤더 주석 |
|------|------|------|
| +0x04 | `PCI_ERR_UNCOR_STATUS` | Uncorrectable Error Status |
| +0x08 | `PCI_ERR_UNCOR_MASK` | Uncorrectable Error Mask |
| +0x0c | `PCI_ERR_UNCOR_SEVER` | Uncorrectable Error Severity |
| +0x10 | `PCI_ERR_COR_STATUS` | Correctable Error Status |
| +0x14 | `PCI_ERR_COR_MASK` | Correctable Error Mask |
| +0x18 | `PCI_ERR_CAP` | Advanced Error Capabilities & Ctrl |
| +0x1c | `PCI_ERR_HEADER_LOG` | Header Log Register (16 bytes) |
| +0x2c | `PCI_ERR_ROOT_COMMAND` | Root Error Command (root port) |
| +0x30 | `PCI_ERR_ROOT_STATUS` | Root Error Status (root port) |
| +0x34 | `PCI_ERR_ROOT_ERR_SRC` | Error Source Identification (root port) |

### Uncorrectable Error Status·Mask·Severity (+0x04/+0x08/+0x0c)

| 비트 | `pci_regs.h:755-771` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_ERR_UNC_UND` | Undefined |
| 4 | `PCI_ERR_UNC_DLP` | Data Link Protocol |
| 5 | `PCI_ERR_UNC_SURPDN` | Surprise Down |
| 12 | `PCI_ERR_UNC_POISON_TLP` | Poisoned TLP |
| 13 | `PCI_ERR_UNC_FCP` | Flow Control Protocol |
| 14 | `PCI_ERR_UNC_COMP_TIME` | Completion Timeout |
| 15 | `PCI_ERR_UNC_COMP_ABORT` | Completer Abort |
| 16 | `PCI_ERR_UNC_UNX_COMP` | Unexpected Completion |
| 17 | `PCI_ERR_UNC_RX_OVER` | Receiver Overflow |
| 18 | `PCI_ERR_UNC_MALF_TLP` | Malformed TLP |
| 19 | `PCI_ERR_UNC_ECRC` | ECRC Error Status |
| 20 | `PCI_ERR_UNC_UNSUP` | Unsupported Request |
| 21 | `PCI_ERR_UNC_ACSV` | ACS Violation |
| 22 | `PCI_ERR_UNC_INTN` | internal error |
| 23 | `PCI_ERR_UNC_MCBTLP` | MC blocked TLP |
| 24 | `PCI_ERR_UNC_ATOMEG` | Atomic egress blocked |
| 25 | `PCI_ERR_UNC_TLPPRE` | TLP prefix blocked |
| 26 | (v7.3) `PCI_ERR_UNC_POISON_BLK` | Poisoned TLP Egress Blocked |
| 27 | (v7.3) `PCI_ERR_UNC_DMWR_BLK` | DMWr Request Egress Blocked |
| 28 | (v7.3) `PCI_ERR_UNC_IDE_CHECK` | IDE Check Failed |
| 29 | (v7.3) `PCI_ERR_UNC_MISR_IDE` | Misrouted IDE TLP |
| 30 | (v7.3) `PCI_ERR_UNC_PCRC_CHECK` | PCRC Check Failed |
| 31 | (v7.3) `PCI_ERR_UNC_XLAT_BLK` | TLP Translation Egress Blocked |

비트 26 이상은 Linux v6.12에 없고 v7.3의 [`pci_regs.h:790-795`](https://github.com/torvalds/linux/blob/v7.3/include/uapi/linux/pci_regs.h#L790-L795)에 있습니다. v6.12 커널은 이 비트의 이름을 모르므로, 로그의 16진수에서 비트 26 이상이 켜져 있으면 이 표에서 이름을 찾습니다. [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)의 `error status/mask=00100000/02400000`은 비트 20(UR)이 status, 비트 22·25가 mask인 값입니다.

### Correctable Error Status·Mask (+0x10/+0x14)

| 비트 | `pci_regs.h:777-784` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_ERR_COR_RCVR` | Receiver Error Status |
| 6 | `PCI_ERR_COR_BAD_TLP` | Bad TLP Status |
| 7 | `PCI_ERR_COR_BAD_DLLP` | Bad DLLP Status |
| 8 | `PCI_ERR_COR_REP_ROLL` | REPLAY_NUM Rollover |
| 12 | `PCI_ERR_COR_REP_TIMER` | Replay Timer Timeout |
| 13 | `PCI_ERR_COR_ADV_NFAT` | Advisory Non-Fatal |
| 14 | `PCI_ERR_COR_INTERNAL` | Corrected Internal |
| 15 | `PCI_ERR_COR_LOG_OVER` | Header Log Overflow |

## MSI Capability (ID 0x05)

| Offset | `pci_regs.h:307-321` | 헤더 주석 |
|------|------|------|
| +0x02 | `PCI_MSI_FLAGS` | Message Control |
| +0x04 | `PCI_MSI_ADDRESS_LO` | Lower 32 bits |
| +0x08 | `PCI_MSI_ADDRESS_HI` | Upper 32 bits (if `PCI_MSI_FLAGS_64BIT` set) |
| +0x08 / +0x0c | `PCI_MSI_DATA_32` / `PCI_MSI_DATA_64` | data, 32-bit / 64-bit 장치 |
| +0x0c / +0x10 | `PCI_MSI_MASK_32` / `PCI_MSI_MASK_64` | Mask bits |
| +0x10 / +0x14 | `PCI_MSI_PENDING_32` / `PCI_MSI_PENDING_64` | Pending |

### Message Control

| 비트 | `pci_regs.h` | 헤더 주석 |
|------|------|------|
| 0 | `PCI_MSI_FLAGS_ENABLE` | MSI feature enabled |
| 3:1 | `PCI_MSI_FLAGS_QMASK` | Maximum queue size available |
| 6:4 | `PCI_MSI_FLAGS_QSIZE` | Message queue size configured |
| 7 | `PCI_MSI_FLAGS_64BIT` | 64-bit addresses allowed |
| 8 | `PCI_MSI_FLAGS_MASKBIT` | Per-vector masking capable |

`QMASK`는 장치가 지원하는 vector 수, `QSIZE`는 실제로 설정한 수입니다. 둘 다 값 `n`이 `2^n`개를 뜻합니다. Mask와 Pending은 비트 8이 1인 장치에만 있습니다. MSI가 최대 32개라는 제한은 [Linux v6.12 MSI HOWTO](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/PCI/msi-howto.rst)(120-127행)에 있습니다([Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)).

## MSI-X Capability (ID 0x11)

| Offset | `pci_regs.h:324-335` | 헤더 주석 |
|------|------|------|
| +0x02 | `PCI_MSIX_FLAGS` | Message Control |
| +0x04 | `PCI_MSIX_TABLE` | 비트 2:0 BAR index, 31:3 offset |
| +0x08 | `PCI_MSIX_PBA` | 같은 형식 |

### Message Control

| 비트 | `pci_regs.h` | 헤더 주석 |
|------|------|------|
| 10:0 | `PCI_MSIX_FLAGS_QSIZE` | Table size (N-1 인코딩, 최대 2048) |
| 14 | `PCI_MSIX_FLAGS_MASKALL` | Mask all vectors for this function |
| 15 | `PCI_MSIX_FLAGS_ENABLE` | MSI-X enable |

### Table Entry (16 byte)

| Offset | `pci_regs.h:338-343` |
|------|------|
| 0x0 | `PCI_MSIX_ENTRY_LOWER_ADDR` |
| 0x4 | `PCI_MSIX_ENTRY_UPPER_ADDR` |
| 0x8 | `PCI_MSIX_ENTRY_DATA` |
| 0xc | `PCI_MSIX_ENTRY_VECTOR_CTRL`, 비트 0 `PCI_MSIX_ENTRY_CTRL_MASKBIT` |

Table과 PBA(Pending Bit Array)는 config 공간이 아니라 BAR 안에 있습니다. 비트 2:0이 BAR 번호를, 나머지가 그 BAR 안의 위치를 정합니다. offset은 비트를 내리지 않고 아래 3비트만 0으로 지워서 씁니다.

`QSIZE + 1`은 table의 크기이지 지금 쓰는 vector 수가 아닙니다. 시리즈 VM의 NVMe는 table이 65개인데 Linux가 할당한 IRQ는 5개였습니다. 실제 table 내용은 [Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)에 있습니다.

## SR-IOV Capability (Extended ID 0x0010)

| Offset | `pci_regs.h:948-970` | 헤더 주석 | igb(03:00.0)에서 본 값 |
|------|------|------|------|
| +0x04 | `PCI_SRIOV_CAP` | SR-IOV Capabilities | |
| +0x08 | `PCI_SRIOV_CTRL` | SR-IOV Control | `ARIHierarchy+` |
| +0x0a | `PCI_SRIOV_STATUS` | SR-IOV Status | |
| +0x0c | `PCI_SRIOV_INITIAL_VF` | Initial VFs | 8 |
| +0x0e | `PCI_SRIOV_TOTAL_VF` | Total VFs | 8 |
| +0x10 | `PCI_SRIOV_NUM_VF` | Number of VFs | 0 → 2 |
| +0x12 | `PCI_SRIOV_FUNC_LINK` | Function Dependency Link | 0 |
| +0x14 | `PCI_SRIOV_VF_OFFSET` | First VF Offset | 128 |
| +0x16 | `PCI_SRIOV_VF_STRIDE` | Following VF Stride | 2 |
| +0x1a | `PCI_SRIOV_VF_DID` | VF Device ID | 0x10ca |
| +0x1c | `PCI_SRIOV_SUP_PGSIZE` | Supported Page Sizes | 0x553 |
| +0x20 | `PCI_SRIOV_SYS_PGSIZE` | System Page Size | 0x1 |
| +0x24~ | `PCI_SRIOV_BAR` | VF BAR0 부터 | VF BAR0·BAR3 각 16 KB |
| +0x3c | `PCI_SRIOV_VFM` | VF Migration State Array Offset | 0 |

config의 Total VFs는 8이지만 sysfs `sriov_totalvfs`는 7이었습니다. 드라이버가 쓸 수 있는 VF 수를 줄일 수 있기 때문입니다([Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)). 만들 수 있는 VF 수는 sysfs 쪽을 봅니다. 오른쪽 열은 [Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)의 `lspci -vv` SR-IOV 출력에서 옮겼습니다.

## ACS Capability (Extended ID 0x000d)

| Offset | `pci_regs.h:989-999` |
|------|------|
| +0x04 | `PCI_ACS_CAP` |
| +0x06 | `PCI_ACS_CTRL` |
| +0x08 | `PCI_ACS_EGRESS_CTL_V` |

### ACS Capability·Control 비트

| 비트 | `pci_regs.h` | 헤더 주석 | QEMU root port Cap / Ctl |
|------|------|------|------|
| 0 | `PCI_ACS_SV` | Source Validation | + / + |
| 1 | `PCI_ACS_TB` | Translation Blocking | + / - |
| 2 | `PCI_ACS_RR` | P2P Request Redirect | + / + |
| 3 | `PCI_ACS_CR` | P2P Completion Redirect | + / + |
| 4 | `PCI_ACS_UF` | Upstream Forwarding | + / + |
| 5 | `PCI_ACS_EC` | P2P Egress Control | - / - |
| 6 | `PCI_ACS_DT` | Direct Translated P2P | + / - |

오른쪽 열은 시리즈 VM root port의 `ACSCap`·`ACSCtl` 줄입니다([Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 `lspci -vv`). ACS 유무가 IOMMU group에 미친 영향은 [Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에 있습니다.

## PM Capability (ID 0x01) — PMCSR (+0x04)

| 비트 | `pci_regs.h:254-260` | 헤더 주석 | 쓰기 |
|------|------|------|------|
| 1:0 | `PCI_PM_CTRL_STATE_MASK` | Current power state (D0 to D3) | RW |
| 3 | `PCI_PM_CTRL_NO_SOFT_RESET` | No reset for D3hot->D0 | RO |
| 8 | `PCI_PM_CTRL_PME_ENABLE` | PME pin enable | RW |
| 15 | `PCI_PM_CTRL_PME_STATUS` | PME pin status | W1C |

쓰기 열은 QEMU의 e1000e 구현에서 옮겼습니다([`e1000e.c:386-392`](https://github.com/qemu/qemu/blob/v11.1.3/hw/net/e1000e.c#L386-L392)). 비트 3은 쓰기를 허용하는 mask에 들어 있지 않습니다. 비트 1:0을 바꾼 실험은 [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)에 있습니다.

## LTR Capability (Extended ID 0x0018)

| Offset | `pci_regs.h:979-985` |
|------|------|
| +0x04 | `PCI_LTR_MAX_SNOOP_LAT` |
| +0x06 | `PCI_LTR_MAX_NOSNOOP_LAT` |

### Latency Format

| 비트 | `pci_regs.h` | 뜻 |
|------|------|------|
| 9:0 | `PCI_LTR_VALUE_MASK` 0x3ff | Value |
| 12:10 | `PCI_LTR_SCALE_MASK` 0x1c00 | Scale |

LTR(Latency Tolerance Reporting)은 장치가 참을 수 있는 지연을 host에 알리는 기능이고, 이 두 레지스터에는 장치가 알릴 수 있는 값의 상한이 들어갑니다. Scale 값의 단위는 pciutils 3.13.0 `cap_ltr_scale()`(`ls-ecaps.c:53-56`)이 `PCI_LTR_*` 필드를 해석할 때 쓰는 `1 << (scale * 5)` ns이고, Linux v6.12 `encode_l12_threshold()`(`drivers/pci/pcie/aspm.c:514-545`)도 L1.2 threshold에 같은 단위를 씁니다. 0=1 ns, 1=32 ns, 2=1024 ns, 3=32768 ns, 4=1048576 ns, 5=33554432 ns입니다. 예를 들어 0x1003은 Scale이 `(0x1003 & 0x1c00) >> 10 = 4`, Value가 3이므로 약 3.1 ms입니다. Linux의 mask 0x1c00은 내리기 전 값에 씌우고, pciutils의 mask 0x7은 내린 뒤에 씌웁니다. 둘을 한 식에 섞으면 값이 틀립니다. 시리즈 VM에는 LTR 장치가 없습니다.

## ECAM 주소 계산

Linux v6.12 `include/linux/pci-ecam.h:23-34`의 정의입니다.

```c
#define PCIE_ECAM_BUS_SHIFT	20 /* Bus number */
#define PCIE_ECAM_DEVFN_SHIFT	12 /* Device and Function number */
#define PCIE_ECAM_REG_MASK	0xfff /* Limit offset to a maximum of 4K */
```

| 단위 | 크기 |
|------|------|
| function 하나 | 4 KB (offset 12비트) |
| bus 하나 (devfn 256) | 1 MB |
| bus 256개 | 256 MB |

주소는 `base + (bus << 20) + (device << 15) + (function << 12) + offset`입니다. device가 15비트 올라가는 것은 devfn 8비트가 device 5비트와 function 3비트로 이루어지기 때문입니다.

시리즈 VM의 ECAM base는 0x4010000000입니다. e1000e는 02:00.0이므로 config는 `0x4010000000 + (2 << 20) = 0x4010200000`에서 읽혔고, 그 Command 레지스터는 0x4010200004입니다([Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)).

## 각 레지스터를 실제로 읽은 장

| 장 | 이 글의 표와 연결되는 실험 |
|------|------|
| [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals) | Express Capability type, LnkCap·LnkSta |
| [Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp) | DevCtl Extended Tag, AER Header Log |
| [Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space) | Type 0·Type 1 header dump, ECAM |
| [Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio) | BAR sizing, SR-IOV |
| [Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts) | MSI·MSI-X |
| [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management) | PMCSR, ASPM Control |
| [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling) | AER 주입 |
| [Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp) | DLLLA, Data Link 오류 비트 |
| [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer) | Link Control·Link Status 2 |
| [Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics) ~ [Ch 17](/blog/embedded/hardware/pcie/chapter17-performance) | Linux 드라이버·운영·도구·성능 |

## 정리

- dump는 capability 시작, offset, 폭, 바이트 순서, mask 순서로 풉니다.
- RW 비트는 레지스터 폭에 맞춰 `값:mask`로, W1C 비트는 mask 없이 지울 비트만 1로 씁니다. 둘이 섞인 레지스터에서는 W1C 비트를 mask에 넣고 0을 씁니다.
- Control과 Status가 같은 32비트에 있으므로 `.l`로 쓰면 오류 기록이 지워질 수 있습니다. 32비트 쓰기만 하는 host에서는 `.w`도 마찬가지입니다.
- 쓴 뒤에는 다시 읽습니다. 장치가 받지 않은 쓰기는 오류를 내지 않습니다.
- 값이 가리키는 것이 최대치인지 지금 설정인지 구분합니다. Cap과 Control, `QMASK`와 `QSIZE`, Total VFs와 `sriov_totalvfs`가 그런 짝입니다.

## 다음 편

[Ch 19 고급 기능](/blog/embedded/hardware/pcie/chapter19-advanced-features)에서 Lane Margining·10-bit Tag·TPH·ACS·L0p를 이어 갑니다.

## 관련 항목

- [Ch 1: PCIe Fundamentals](/blog/embedded/hardware/pcie/chapter01-fundamentals) — 시리즈 VM 구성
- [Ch 3: Configuration Space](/blog/embedded/hardware/pcie/chapter03-config-space) — 실제 dump로 header와 capability 목록을 처음 따라갈 때
- [Ch 15: Tools](/blog/embedded/hardware/pcie/chapter15-tools) — `lspci -F`와 `setpci` 사용법
- [Ch 17: Performance](/blog/embedded/hardware/pcie/chapter17-performance) — MPS·MRRS를 언제 바꿀지
- [CXL Internals Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position) — PCIe 위 alternate protocol

## 시리즈 자료 출처 안내

이 글의 표는 Linux v6.12 `include/uapi/linux/pci_regs.h`의 정의와 주석을 옮긴 것이고, 헤더에 없는 비트는 출처를 따로 적었습니다. 관찰값은 Ch 1의 시리즈 VM에서 읽었습니다. 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.

> PCI Express® and PCIe® are registered trademarks of PCI-SIG.
