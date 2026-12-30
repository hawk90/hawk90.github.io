---
title: "Ch 15: Tools — lspci·setpci·pcimem·protocol analyzer"
slug: "embedded/hardware/pcie/chapter15-tools"
date: 2026-05-19T09:15:00
description: "손에 없는 PCIe 카드의 오류를 파일 하나로 읽고, 같은 오류를 내 장비에 넣어 드라이버가 복구하는지 시험합니다. lspci, setpci, aer_inject가 보여 주는 값이 장치의 것인지 커널이나 파일의 것인지 구분합니다."
series: "PCIe Deep Dive"
seriesOrder: 15
tags: [pcie, lspci, setpci, pcimem, debug-tools]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **도구의 출력을 읽기 전에 그 값이 어디에서 왔는지부터 봅니다.** 같은 `lspci`라도 장치를 읽을 때가 있고 파일을 읽을 때가 있습니다. 오류를 주입한 뒤라면 커널이 꾸며 낸 값을 읽을 수도 있습니다.

## 어떤 문제를 푸는가

고객의 서버에서 네트워크 카드가 가끔 멎습니다. 카드는 고객에게 있고 나에게는 없습니다. 고객은 커널 로그는 깨끗하다고 하고, 파일 하나를 보내 줄 수 있다고 합니다. 알고 싶은 것은 두 가지입니다. 그 카드에 어떤 오류가 남았는가, 그리고 우리 드라이버가 그 오류를 만났을 때 살아나는가?

장치가 내 앞에 있을 때 무엇부터 물을지는 [Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting)에서 다룹니다. 이 장은 장치가 **없을 때** 도구로 어디까지 할 수 있는지 봅니다. 먼저 파일을 제대로 받아 읽고, 같은 오류를 내 시험 장비에 넣어 봅니다. 끝에는 소프트웨어로는 볼 수 없어 측정 장비가 필요한 경우를 정리합니다.

![도구마다 닿는 곳이 다르다. lspci -F는 저장된 파일, aer_dev_와 aer_inject는 커널, lspci와 setpci와 pcimem은 커널을 지나 장치의 레지스터, protocol analyzer는 link 위의 신호와 패킷에 닿는다](/images/blog/hardware/pcie/diagrams/ch15-where-values-come-from.svg)

그림의 `aer_dev_`는 커널이 장치마다 처리한 오류를 세어 두는 sysfs 파일들의 앞부분입니다. `/sys/bus/pci/devices/<장치>/aer_dev_nonfatal` 같은 이름이고, 장치의 레지스터가 아니라 커널이 센 값입니다. 카드가 보낸 치명적 오류는 카드의 `aer_dev_fatal`이 아니라 root port의 `aer_rootport_total_err_fatal`에서 셉니다. 실제 출력은 [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)에 있습니다.

파일을 읽는 실험은 pciutils 3.13.0을 macOS에서 빌드해 했습니다. 카드에 오류를 넣은 로그는 시리즈 VM(QEMU 11.1.3 virt, Debian 13, 커널 6.12)에서 얻었습니다. 커널 소스는 Linux v6.12입니다.

## 고객에게 무엇을 달라고 하나

`lspci -vv`의 결과를 붙여 달라고 하기 쉽습니다. 사람이 읽기에는 좋지만, 고객의 `lspci`가 모르는 항목은 거기서 사라집니다. 원본 바이트를 받으면 내 컴퓨터의 최신 `lspci`로 몇 번이든 다시 해석할 수 있습니다. 고객에게는 이 한 줄을 부탁합니다. 카드가 어느 port 아래에 있는지 보여 주는 `lspci -tv`의 결과와, 그 위 port들의 파일도 같은 방법으로 함께 받습니다. 오류가 커널까지 올라오는 길의 설정은 위쪽 port에 있기 때문입니다.

```bash
sudo lspci -s 03:00.0 -xxxx > nic.txt
```

> ⚠️ `lspci.man`은 config 공간을 끝까지 읽으면 멈추는 장치가 있다고 경고합니다. 운영 중인 서버라면 멈춰도 되는 시간에 실행합니다.

`sudo`와 `x` 네 개가 모두 중요합니다. 오류 비트 둘(`CmpltAbrt`, `MalfTLP`)을 켠 시험용 config 공간을 만들어 세 가지로 저장하고, 파일마다 `lspci -F nic.txt -vv`로 읽어 봤습니다.

| 고객이 보낸 것 | 파일의 줄 수 | `lspci -F -vv`에 보이는 것 |
|------|------|------|
| `-x`, 또는 `sudo` 없이 `-xxxx` | 6 | `Capabilities: <access denied>` |
| `sudo`로 `-xxx` | 18 | `DevCtl`까지 보임. **오류 기록 `UESta` 줄이 없음** |
| `sudo`로 `-xxxx` | 258 | `UESta: ... CmpltAbrt+ ... MalfTLP+` |
| `-vv`의 글자 출력 | 제각각 | `Unassigned class [ffff]: Illegal Vendor ID Device ffff (rev ff)` |

둘째 줄과 넷째 줄이 위험합니다. 오류를 기록하는 AER(Advanced Error Reporting)은 256바이트 뒤에 있습니다. `-xxx`는 256바이트까지만 저장하므로 `lspci`는 AER이 있는지도 모르고, 빠졌다는 말도 하지 않습니다. 오류가 없는 카드로 잘못 읽게 됩니다. 넷째는 더 그럴듯합니다. `ffff`는 장치가 응답하지 않을 때 나오는 값과 똑같습니다. 카드가 죽은 것이 아니라 바이트가 없는 파일을 읽은 것입니다.

그래서 파일을 받으면 **줄 수부터 셉니다.** PCIe 장치 하나를 끝까지 저장했다면 258줄입니다. 제목 한 줄, 16바이트씩 256줄, 빈 줄 하나입니다.

일반 사용자가 앞의 64바이트만 읽는 것은 Linux가 막기 때문입니다. sysfs의 `config` 파일은 관리자 권한(`CAP_SYS_ADMIN`)이 없으면 거기서 끊습니다([`pci-sysfs.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-sysfs.c#L670-L682)).

## 파일에서 오류 읽기

258줄짜리 파일에서 두 레지스터를 봅니다.

```bash
lspci -F nic.txt -vv | grep -E 'Control:|DevCtl:'
lspci -F nic.txt -vv | grep -A2 'UESta:'
```

```text
	Control: I/O- Mem+ BusMaster+ SpecCycle- MemWINV- VGASnoop- ParErr- Stepping- SERR- FastB2B- DisINTx-
		DevCtl:	CorrErr- NonFatalErr- FatalErr- UnsupReq-
		UESta:	DLP- SDES- TLP- FCP- CmpltTO- CmpltAbrt+ UnxCmplt- RxOF- MalfTLP+
			ECRC- UnsupReq- ACSViol- UncorrIntErr- BlockedTLP- AtomicOpBlocked- TLPBlockedErr-
			PoisonTLPBlocked- DMWrReqBlocked- IDECheck- MisIDETLP- PCRC_CHECK- TLPXlatBlocked-
```

`UESta`의 `+`는 카드가 기록한 오류입니다. 형식이 잘못된 패킷(`MalfTLP`)과 요청을 중간에 끊은 기록(`CmpltAbrt`)이 있습니다. `UESta`는 세 줄이라 첫 줄만 보면 둘째 줄의 `UnsupReq` 같은 오류를 놓칩니다. `DevCtl`의 `-` 넷과 `Control`의 `SERR-`가 함께 보이면 카드가 오류를 위로 알리도록 허락받지 못한 것입니다. 치명적인 오류(`FatalErr`)와 치명적이지 않은 오류(`NonFatalErr`)는 허락하는 자리가 둘입니다. `DevCtl`의 해당 비트나 `SERR` 가운데 하나만 켜져 있어도 알립니다. 여기서는 둘 다 꺼져 있습니다. 고객이 "커널 로그는 깨끗하다"고 한 것과 맞습니다. 이유는 [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)에 있습니다.

파일로는 알 수 없는 것도 있습니다. 두 오류가 언제 생겼는지, 지금도 생기는지는 모릅니다. 비트는 누가 지울 때까지 남기 때문입니다. 그래서 고객에게 지우고 다시 확인하는 절차([Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting#남은-기록은-언제-생긴-것인지-말해-주지-않습니다))를 부탁하고, 두 번째 파일을 받습니다.

레지스터 하나의 원래 숫자가 필요하면 `setpci`로도 같은 파일을 읽을 수 있습니다.

```bash
setpci -A dump -O dump.name=nic.txt -s 03:00.0 CAP_EXP+8.w ECAP_AER+4.l
```

```text
0000
00048000
```

`-A dump`를 빠뜨리면 내 컴퓨터의 `03:00.0`을 읽습니다. 파일에는 쓸 수 없고, 쓰려고 하면 `Writing to dump files is not supported.`로 거절합니다.

### 파일을 바꿔도 장치는 그대로입니다

`lspci -F`가 파일만 본다는 것은 바이트를 바꿔 보면 분명합니다. VM의 NVMe를 저장한 파일에서 Device Control 두 바이트만 `10 28`(0x2810)로 바꿨습니다. 이 장치의 PCI Express capability는 0x80에서 시작하고 Device Control은 거기서 8바이트 뒤인 0x88입니다. 그래서 `80:` 줄의 아홉째와 열째 바이트입니다. 낮은 바이트가 먼저 오므로 0x2810은 `10 28`로 적힙니다.

```text
80: 10 60 02 00 20 80 00 10 00 00 04 00 00 00 00 00
80: 10 60 02 00 20 80 00 10 10 28 04 00 00 00 00 00
--- lspci -F original
		DevCtl:	CorrErr- NonFatalErr- FatalErr- UnsupReq-
			RlxdOrd- ExtTag- PhantFunc- AuxPwr- NoSnoop- FLReset-
			MaxPayload 128 bytes, MaxReadReq 128 bytes
--- lspci -F edited
		DevCtl:	CorrErr- NonFatalErr- FatalErr- UnsupReq-
			RlxdOrd+ ExtTag- PhantFunc- AuxPwr- NoSnoop+ FLReset-
			MaxPayload 128 bytes, MaxReadReq 512 bytes
--- live device unchanged
0000
```

바꾼 파일에서는 Relaxed Ordering과 No Snoop이 켜지고 MaxReadReq가 512바이트로 보입니다. 같은 때 실제 장치의 값은 그대로 `0000`입니다. 파일을 여러 개 주고받을 때는 언제, 어느 장치에서 저장했는지 파일 이름에 적어 둡니다. `lspci`는 그 차이를 알려 주지 않습니다.

## 같은 오류를 내 장비에 넣기

이제 두 번째 질문입니다. 우리 드라이버는 `MalfTLP`를 만나면 살아나는가? 실제로 잘못된 패킷을 만드는 것은 어렵습니다. Linux의 `aer_inject` 모듈은 오류가 온 것처럼 커널을 속여 그 뒤의 복구를 진짜로 실행합니다.

> ⚠️ 치명적 오류를 넣으면 그 카드의 link가 정말로 reset됩니다. 루트 파일시스템이 있는 디스크나 원격 접속에 쓰는 카드에는 넣지 않습니다. 같은 port 아래의 다른 장치도 함께 영향을 받습니다. 시험용 장비나 VM에서만 합니다.

먼저 조건을 확인합니다.

- 커널에 모듈이 있어야 합니다. `CONFIG_PCIEAER_INJECT`가 `m`이나 `y`입니다. Debian 13의 6.12 커널은 `m`입니다.
- 카드와 root port에 모두 AER이 있고, 커널이 AER을 맡고 있어야 합니다.
- 넣으려는 오류가 카드의 mask에 막혀 있지 않아야 합니다. 막혀 있으면 쓰기가 `Invalid argument`로 실패하고 로그에 `The uncorrectable error(s) is masked by device`가 남습니다.

모듈은 구조체 하나를 받습니다. 커널 문서가 권하는 [`aer-inject`](https://github.com/intel/aer-inject) 도구를 써도 되고, 다음처럼 직접 써도 됩니다.

```c title="inject.c"
/* inject.c: fake one uncorrectable AER error. Run as root on a test machine only.
 * usage: inject DOMAIN:BUS:DEV.FN STATUS_HEX [FILE]   (FILE defaults to /dev/aer_inject) */
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

struct aer_error_inj {                  /* copied from drivers/pci/pcie/aer_inject.c, v6.12 */
    uint8_t bus, dev, fn;
    uint32_t uncor_status, cor_status;
    uint32_t header_log[4];
    uint32_t domain;
};
_Static_assert(offsetof(struct aer_error_inj, domain) == 28, "layout differs from the kernel");

int main(int argc, char **argv) {
    unsigned domain, bus, dev, fn;
    if (argc < 3 || sscanf(argv[1], "%x:%x:%x.%x", &domain, &bus, &dev, &fn) != 4) {
        fprintf(stderr, "usage: %s 0000:03:00.0 40000\n", argv[0]);
        return 2;
    }
    struct aer_error_inj e = { .bus = bus, .dev = dev, .fn = fn, .domain = domain };
    e.uncor_status = strtoul(argv[2], NULL, 16);

    int fd = open(argc > 3 ? argv[3] : "/dev/aer_inject", O_WRONLY);
    if (fd < 0) { perror("open"); return 1; }
    ssize_t n = write(fd, &e, sizeof(e));
    if (n != (ssize_t)sizeof(e)) { perror("write"); return 1; }
    return close(fd) == 0 ? 0 : 1;
}
```

이 구조체는 공식 인터페이스로 약속된 것이 아니라 모듈의 내부 정의입니다. 커널 버전을 바꾸면 그 버전의 `aer_inject.c`와 비교합니다. 세 번째 인자에 일반 파일을 주면 장치에 쓰지 않고 바이트만 확인할 수 있습니다. 장치에 쓰기 전에 이렇게 먼저 봅니다. `40000`은 16진수이고 Malformed TLP의 비트입니다. 아래 첫 실행은 32바이트를 씁니다. 앞 8바이트가 `0300 0000 0000 0400`이고 나머지가 모두 0이면 맞습니다.

```bash
gcc -Wall -o inject inject.c
: > out.bin && ./inject 0000:03:00.0 40000 out.bin && xxd out.bin
sudo modprobe aer_inject
sudo ./inject 0000:03:00.0 40000
sudo dmesg | tail
```

### 로그에서 볼 것

시리즈 VM의 igb에 같은 오류를 넣었을 때의 로그입니다.

```text
pcieport 0000:00:05.0: aer_inject: Injecting errors 00000000/00040000 into device 0000:03:00.0
pcieport 0000:00:05.0: AER: Uncorrectable (Fatal) error message received from 0000:03:00.0
igb 0000:03:00.0: AER: PCIe Bus Error: severity=Uncorrectable (Fatal), type=Inaccessible, (Unregistered Agent ID)
pcieport 0000:00:05.0: AER: Root Port link has been reset (0)
igb 0000:03:00.0: enabling device (0000 -> 0002)
pcieport 0000:00:05.0: AER: device recovery successful
igb 0000:03:00.0 ens3: igb: ens3 NIC Link is Up 1000 Mbps Full Duplex, Flow Control: RX/TX
```

네 줄을 확인합니다.

1. `Injecting errors`는 주입이 받아들여졌다는 뜻입니다.
2. `Root Port link has been reset (0)`은 커널이 link를 다시 세웠다는 뜻입니다. 괄호 안의 0이 성공입니다.
3. `enabling device`는 드라이버의 `slot_reset()`이 카드를 다시 켠 것입니다. 드라이버가 복구 함수를 갖고 있지 않으면 대신 `can't recover (no error_detected callback)`이 나옵니다.
4. `device recovery successful`은 드라이버가 끝까지 대답했다는 뜻입니다.

**여기서 합격이라고 하면 안 됩니다.** `recovery successful`은 함수들이 성공을 돌려줬다는 뜻이고, 카드가 일을 다시 한다는 뜻은 아닙니다. 시험할 때는 다른 컴퓨터와 데이터를 주고받는 중에 오류를 넣고, 몇 초 안에 전송이 이어지는지 봅니다. 위의 실험에서는 link가 다시 올라온 것까지만 봤고 데이터는 보내지 않았습니다.

치명적이지 않은 오류도 따로 넣어 봅니다. `40000` 대신 `100000`(Unsupported Request)을 주면 igb는 link를 reset하지 않고 `Non-correctable non-fatal error reported.`만 남기고 계속 돕니다. 드라이버 안에서 지나는 길이 다르므로 하나가 된다고 다른 하나도 되는 것은 아닙니다. 어떤 오류가 치명적인지는 카드의 `UESvrt` 레지스터가 정합니다.

### 시험이 끝나면 모듈을 내립니다

`aer_inject`는 오류를 넣은 카드의 config 읽기를 가로챕니다. `UESta`, `CESta`, `HeaderLog`를 읽으면 카드 대신 모듈이 기억하는 값을 돌려줍니다([`aer_inject.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aer_inject.c#L217-L246)). 복구 과정에서 이 값이 지워져도 가로채기는 그대로입니다. 그 뒤에 카드에 **진짜** 오류가 기록되어도 `lspci`에는 모듈의 값이 보입니다. `lspci`도 커널을 거쳐 읽기 때문입니다.

```bash
sudo rmmod aer_inject
sudo lspci -s 03:00.0 -vv | grep -A2 UESta
```

주입 뒤 `lspci`가 깨끗하다고 안심하지 말고, 모듈을 내린 뒤에 다시 읽습니다. 이 동작은 소스에서 확인한 것이고 VM에서 따로 재 보지는 않았습니다.

### 이 시험이 건너뛰는 것

`aer_inject`는 커널부터 시험합니다. 카드가 오류를 찾아내고 root port에 알리는 앞 단계는 건너뜁니다. 고객의 카드는 바로 그 단계가 막혀 있었습니다(`DevCtl`이 모두 `-`이고 `SERR-`). 그러니 이 시험을 통과해도 고객의 장애가 풀린 것은 아닙니다. 보고가 켜져야 복구도 시작됩니다.

앞 단계까지 시험하려면 QEMU monitor의 `pcie_aer_inject_error`를 씁니다. QEMU의 가상 카드가 오류를 기록하고 메시지를 보내는 데서 시작합니다. 다만 QEMU의 igb는 보고 비트를 켤 수 없어 커널까지 오지 않습니다. 이 과정은 [Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)에 있습니다.

## 장치의 레지스터를 직접 읽고 쓰기

config 공간의 레지스터는 `setpci`로 다룹니다. 이름, capability 기준 위치, 값과 mask를 줄 수 있습니다.

| 하는 일 | 예 |
|------|------|
| 이름으로 읽기 | `setpci -s 02:00.0 HEADER_TYPE` |
| capability에서 센 위치 읽기 | `setpci -s 00:03.0 CAP_EXP+10.w` |
| 일부 비트만 바꾸기(장치에 씀) | `setpci -s 03:00.0 COMMAND=0100:0100`. 비트 8인 `SERR`만 켬 |
| 쓰지 않고 미리 보기 | 위 명령에 `-vD`를 추가 |

장치가 쓰기를 무시해도 오류가 나지 않습니다. 쓴 뒤에는 다시 읽습니다. 옆의 오류 기록까지 지우는 실수와 되돌리는 방법은 [Ch 18](/blog/embedded/hardware/pcie/chapter18-register-maps#고쳐-쓰기-전에)에서 실제 명령으로 다룹니다.

BAR(Base Address Register)가 가리키는 메모리 구간에 있는 카드 고유의 레지스터는 `pcimem` 같은 도구로 봅니다. `sudo ./pcimem /sys/bus/pci/devices/0000:03:00.0/resource0 0x0 w`는 BAR 0의 첫 4바이트를 읽습니다([pcimem README](https://github.com/billfarrow/pcimem)). 이 도구는 sysfs의 `resource0` 파일을 메모리에 연결해 읽고 씁니다([`sysfs-pci.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/sysfs-pci.rst)). 드라이버가 아직 없는 새 카드에서 첫 레지스터를 읽을 때 유용합니다. 쓰기 전에 네 가지를 봅니다.

- **드라이버가 붙어 있지 않은 카드에서만 합니다.** 드라이버와 동시에 만지면 서로의 상태를 망가뜨립니다.
- **메모리 접근이 켜져 있어야 합니다.** 드라이버가 없으면 꺼져 있는 일이 많습니다. `lspci -vv`의 `Control:`에 `Mem-`가 보이면 읽은 값이 모두 `ffffffff`입니다.
- **읽기만 해도 값이 바뀌는 레지스터가 있습니다.** 인터럽트 상태나 FIFO가 그렇습니다. 데이터시트에서 먼저 확인합니다.
- **카드가 정한 폭으로 접근합니다.** 대개 4바이트입니다.

값을 믿을 수 있는지는 답을 아는 레지스터로 확인합니다. QEMU의 시험용 카드 EDU에서는 ID 레지스터가 `010000ed`이고, 쓴 값을 반전해 돌려주는 레지스터에 `12345678`을 쓰면 `edcba987`이 읽혔습니다. `pcimem` 대신 같은 파일을 쓰는 작은 C 프로그램으로 확인한 결과입니다.

## 소프트웨어로 볼 수 없는 것

커널과 레지스터에는 **결과**만 남습니다. 어떤 패킷이 어떤 순서로 오갔는지는 남지 않습니다. protocol analyzer는 slot과 카드 사이에 끼워 link의 패킷을 기록하는 장비입니다. 비싸고 연결 자체가 신호에 영향을 주므로, 다음을 먼저 해 본 뒤에 씁니다.

| 상황 | 장비 전에 할 일 | 그래도 필요한 때 |
|------|------|------|
| `MalfTLP`가 반복됨 | AER의 `HeaderLog` 네 숫자로 문제의 패킷 머리 부분을 확인([Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)) | 그 패킷 앞에 무엇이 오갔는지 알아야 할 때 |
| `BadTLP`, `BadDLLP`가 늘어남 | slot과 카드를 바꿔 어느 쪽을 따라가는지 확인([Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)) | 신호 품질 문제로 좁혀졌을 때. 이때는 analyzer보다 oscilloscope |
| link가 올라오지 않음 | 컨트롤러 드라이버의 LTSSM 상태([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)) | 양쪽 설정이 맞는데 같은 상태에서 되풀이될 때 |

이 장에서는 장비를 쓰지 않았습니다. 표는 레지스터로 어디까지 좁힐 수 있는지를 적은 것입니다.

## 도구가 이상한 값을 보일 때

| 보이는 것 | 먼저 의심할 것 | 확인 |
|------|------|------|
| `Illegal Vendor ID Device ffff (rev ff)` | `-F`로 읽었다면 바이트가 없는 파일. 장치에서 읽었다면 응답 없음 | 파일의 줄 수. 장치라면 [Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting) |
| `Capabilities: <access denied>` | root가 아니거나 64바이트짜리 파일 | `sudo`로 다시 |
| `UESta` 줄이 아예 없음 | `-xxx`로 저장한 파일, 또는 AER이 없는 카드 | `-xxxx`로 다시 받아 258줄인지 |
| 주입 뒤에도 `UESta`가 계속 깨끗함 | `aer_inject`가 값을 대신 답함 | `rmmod aer_inject` 뒤 다시 읽기 |
| `aer_dev_*`가 모두 0 | 보고되지 않은 오류는 세지 않음. 치명적 오류는 보고돼도 이 장치에는 세지 않음 | 카드의 `UESta`와 `DevCtl`, root port의 `aer_rootport_total_err_fatal`([Ch 16](/blog/embedded/hardware/pcie/chapter16-troubleshooting)) |
| `setpci`가 조용히 끝났는데 변화 없음 | 장치가 쓰기를 무시함 | 다시 읽기 |

## 정리

- 고객에게는 `sudo lspci -s <장치> -xxxx`의 파일을 받고, 258줄인지 셉니다.
- `lspci -F`와 `setpci -A dump`로 카드 없이 오류 비트와 보고 설정을 읽습니다. 언제 생긴 오류인지는 알 수 없습니다.
- `aer_inject`로 드라이버의 복구를 시험하되, 합격은 로그가 아니라 데이터 전송이 이어지는지로 정합니다.
- 시험이 끝나면 모듈을 내립니다. 그 전까지 `lspci`의 오류 기록은 카드의 것이 아닙니다.
- 주입은 카드가 오류를 알리는 단계를 건너뜁니다. 보고가 켜져 있는지는 따로 확인합니다.

## 다음 편

[Ch 16: Troubleshooting — 시나리오북](/blog/embedded/hardware/pcie/chapter16-troubleshooting)에서는 장치가 동작하지 않을 때 무엇부터 물을지 순서를 정하고, 그 순서대로 묻는 스크립트를 만듭니다.

## 관련 항목

- [Ch 7: Error Handling](/blog/embedded/hardware/pcie/chapter07-error-handling) — 카드가 오류를 기록하고도 알리지 않는 이유와 QEMU로 오류 넣기
- [Ch 14: Linux Operations](/blog/embedded/hardware/pcie/chapter14-linux-operations) — 드라이버의 대답에 따라 복구가 갈라지는 과정
- [Ch 18: Register Maps](/blog/embedded/hardware/pcie/chapter18-register-maps) — 읽은 숫자를 비트로 푸는 표
- [Modern Recipes: PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar) — BAR의 레지스터를 드라이버에서 읽고 쓰는 법

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12와 pciutils 3.13.0 기준입니다. igb 로그는 `inject.c`와 같은 바이트를 쓰는 프로그램을 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 시리즈 VM에서 실행해 얻었습니다. 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
