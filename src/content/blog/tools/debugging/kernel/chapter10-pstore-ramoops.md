---
title: "보드가 혼자 재부팅했다 — pstore와 ramoops로 마지막 커널 로그 찾기"
slug: "tools/debugging/kernel/chapter10-pstore-ramoops"
date: 2026-12-31T12:00:00
description: "패닉으로 재부팅한 보드의 마지막 커널 로그를 RAM에 남겨 다음 부팅에서 읽습니다. QEMU에서 패닉과 웜 리셋을 일으켜 기록을 되찾고, 기록이 없을 때 패닉이 없었던 것인지 지워진 것인지 가릅니다."
tags: [kernel, pstore, ramoops, panic, device-tree]
series: "Kernel Debugging"
seriesOrder: 10
draft: true
topics: ["tools", "tools/debugging"]
---

아침에 와 보니 보드의 가동 시간이 3분입니다. 밤사이 혼자 재부팅했습니다. `dmesg`를 열면 이번 부팅의 로그뿐이고, 시리얼 케이블은 꽂혀 있지 않았습니다. 디스크의 로그에도 마지막 순간은 없습니다. 커널이 패닉으로 죽을 때는 파일 시스템에 글을 쓸 수 없기 때문입니다.

RAM은 조금 다릅니다. 전원을 끊지 않고 칩만 다시 시작하는 웜 리셋이라면 내용이 남을 수 있습니다. 커널의 **ramoops**는 RAM 한 구역을 떼어 두고 죽기 직전의 로그를 거기에 적습니다. 다음 부팅의 커널이 그 구역을 읽어 **pstore**라는 파일 시스템의 파일로 보여 줍니다. 이 글은 그 길을 끝까지 한 번 따라갑니다.

실험은 QEMU 11.2.0의 arm64 `virt`에서 Debian 13(커널 `6.12.123+deb13-arm64`)으로 했습니다. 커널 소스 링크는 v6.12입니다. QEMU의 리셋은 RAM을 건드리지 않습니다. 실제 보드의 DRAM이 리셋을 견디는지는 이 실험으로 알 수 없으므로, [보드에서 확인할 것](#보드에서-먼저-확인할-것)에 따로 적었습니다.

## RAM 한 구역을 떼어 둡니다

디바이스 트리의 `/reserved-memory` 아래에 노드를 하나 넣습니다. 실험에 쓴 노드입니다.

```dts
reserved-memory {
	#address-cells = <2>;
	#size-cells = <2>;
	ranges;

	ramoops@b0000000 {
		compatible = "ramoops";
		reg = <0x0 0xb0000000 0x0 0x100000>;	/* 1 MB, inside RAM */
		record-size = <0x10000>;		/* 64 KB per crash */
		ecc-size = <16>;
	};
};
```

1 MB를 64 KB씩 나누므로 기록 칸이 16개 생깁니다. `ecc-size`는 리셋하는 동안 RAM의 몇 비트가 바뀌어도 고칠 수 있게 오류 정정 부호를 붙입니다. 주소는 보드마다 다릅니다. RAM 안이면서 부트로더, 커널, initrd가 놓이지 않는 곳을 고릅니다.

커널에는 `CONFIG_PSTORE`와 `CONFIG_PSTORE_RAM`이 필요합니다. 부팅해서 두 줄이 보이면 준비가 됐습니다.

```text
# dmesg | grep -E 'pstore|ramoops'
OF: reserved mem: 0x00000000b0000000..0x00000000b00fffff (1024 KiB) map non-reusable ramoops@b0000000
pstore: Registered ramoops as persistent store backend
ramoops: using 0x100000@0xb0000000, ecc: 16
```

UEFI로 부팅하는 장비라면 `backend 'efi_pstore' already loaded: ignoring 'ramoops'`가 나올 수 있습니다. pstore는 저장소를 하나만 쓰고 먼저 등록한 쪽이 이깁니다([`pstore_register()`](https://github.com/torvalds/linux/blob/v6.12/fs/pstore/platform.c#L494-L500)). 커널 명령줄의 `pstore.backend=ramoops`로 고릅니다.

## 패닉을 내고 다시 읽습니다

> ⚠️ 아래 마지막 줄은 커널을 그 자리에서 죽입니다. 저장하지 않은 데이터는 사라집니다. 시험용 보드나 VM에서만 칩니다.

`kernel.panic`은 패닉 뒤 몇 초를 기다려 재부팅할지 정합니다. Debian의 기본값은 0이고, 이때는 재부팅하지 않고 멈춰 있습니다. 나중에 찾을 표시도 하나 남깁니다.

```bash
sysctl kernel.panic=5
echo "pump: valve 3 opened" > /dev/kmsg
sync
echo c > /proc/sysrq-trigger
```

```text
sysrq: Trigger a crash
Kernel panic - not syncing: sysrq triggered crash
...
Rebooting in 5 seconds..
```

재부팅한 뒤 `/sys/fs/pstore`를 봅니다.

```text
# ls -l /sys/fs/pstore
-r--r--r-- 1 root root 30964 Dec 31 04:56 dmesg-ramoops-0
# head -2 /sys/fs/pstore/dmesg-ramoops-0
Panic#1 Part1
<6>[    0.000000] Booting Linux on physical CPU 0x0000000000 [0x610f0000]
# grep -E 'pump:|sysrq:|Kernel panic' /sys/fs/pstore/dmesg-ramoops-0
<12>[    2.963469] pump: valve 3 opened
<6>[    2.965950] sysrq: Trigger a crash
<0>[    2.966564] Kernel panic - not syncing: sysrq triggered crash
# tail -1 /sys/fs/pstore/dmesg-ramoops-0
ECC: No errors detected
```

지난 부팅의 로그가 호출 경로까지 들어 있습니다. 첫 줄의 `Panic#1`은 기록한 이유와 번호이고, 줄 앞의 `<0>`은 로그 등급입니다. 여기서부터는 [Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops)의 방법으로 읽습니다.

`Rebooting in 5 seconds..`는 파일에 없습니다. 커널은 호출 경로까지 찍은 뒤에 한 번 기록하고([`panic.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/panic.c#L387)), 그 뒤의 말은 담기지 않습니다. 시리얼 로그보다 끝이 조금 짧은 것은 정상입니다.

읽은 기록은 파일을 지워야 RAM에서도 지워집니다. 지우지 않으면 다음 부팅에도 같은 파일이 나와, 어제의 패닉을 오늘 것으로 읽게 됩니다.

## systemd-pstore가 옮기지 않을 때

Debian에는 이 일을 대신하는 `systemd-pstore.service`가 켜져 있습니다. 부팅할 때 `/sys/fs/pstore`의 파일을 `/var/lib/systemd/pstore`로 옮기고 RAM을 비웁니다. 그런데 앞의 실험에서는 파일이 옮겨지지 않았습니다.

```text
systemd-pstore.service - Platform Persistent Storage Archival skipped, unmet condition check ConditionDirectoryNotEmpty=/sys/fs/pstore
```

이 서비스는 부팅 아주 초기에 폴더가 비었는지 보고, 비었으면 건너뜁니다. Debian 커널의 ramoops는 모듈이라 그보다 늦게 올라왔습니다. 파일은 서비스가 지나간 뒤에 생겼습니다.

모듈을 먼저 올리도록 순서를 알려 줍니다.

```ini title="/etc/systemd/system/systemd-pstore.service.d/ramoops.conf"
[Unit]
Wants=modprobe@ramoops.service
After=modprobe@ramoops.service
```

한 번 더 패닉을 내자 이번에는 저절로 옮겨졌습니다.

```text
# ls -l /sys/fs/pstore /var/lib/systemd/pstore
/sys/fs/pstore:
total 0

/var/lib/systemd/pstore:
-rw------- 1 root root 32928 Dec 31 05:01 dmesg-ramoops-0
```

그러니 **`/sys/fs/pstore`가 비었다고 기록이 없는 것은 아닙니다.** `/var/lib/systemd/pstore`도 봅니다. 제품용 커널이라면 `CONFIG_PSTORE_RAM=y`로 커널에 넣는 편이 낫습니다. 순서 문제가 사라지고, 모듈이 올라오기 전에 난 패닉도 기록됩니다.

## 두 곳 다 비어 있을 때

보드는 분명 재부팅했는데 기록이 없습니다. 패닉이 없었던 것일까요, 있었는데 지워진 것일까요? 파일만 봐서는 구분되지 않습니다.

ramoops는 기록 칸마다 앞머리에 표시를 써 둡니다. 다음 부팅에서 표시가 살아 있으면 RAM은 리셋을 견딘 것입니다. 결과는 평소에는 숨은 디버그 메시지로 나옵니다([`persistent_ram_post_init()`](https://github.com/torvalds/linux/blob/v6.12/fs/pstore/ram_core.c#L503-L548)). 커널 명령줄에 `ramoops.dyndbg=+p`를 넣고 봅니다. 커널에 `CONFIG_DYNAMIC_DEBUG`가 있어야 하고, ramoops를 커널에 넣어 빌드했다면 `dyndbg="file fs/pstore/ram_core.c +p"`로 씁니다.

같은 VM을 네 가지로 다시 시작시켰습니다. 첫 칸의 메시지입니다.

| 어떻게 다시 시작했나 | 메시지 |
|---|---|
| 패닉 뒤 웜 리셋 | `found existing buffer, size 10002, start 10002` |
| `reboot` 명령, 또는 QEMU 모니터에서 갑자기 리셋 | `found existing empty buffer` |
| QEMU를 끄고 새로 켬(전원 차단) | `no valid data in buffer (sig = 0x00000000)` |
| 패닉 뒤 웜 리셋, 리셋할 때마다 그 구역을 0으로 덮어씀 | `no valid data in buffer (sig = 0x00000000)` |

마지막 줄은 RAM을 지우는 부트로더를 흉내 낸 것입니다. 이제 빈 폴더를 두 가지로 읽을 수 있습니다.

- **`empty buffer`**: RAM은 살아남았고, 커널은 아무것도 적지 않았습니다. 패닉 경로를 거치지 않은 재부팅입니다. 누가 `reboot`를 쳤거나, 리셋 버튼이나 watchdog이 멈춘 커널을 리셋했습니다. "문제가 없었다"는 뜻은 아닙니다.
- **`no valid data`**: 적은 것이 있었더라도 지워졌습니다. 전원이 끊겼거나, 부트로더가 RAM을 지웠거나, 이 구역을 처음 썼습니다. 패닉이 있었는지는 알 수 없습니다.

어느 쪽이든 SoC의 리셋 원인 레지스터를 함께 봅니다. `empty buffer`에 원인이 watchdog이면 커널이 패닉도 못 내고 멈춘 것입니다. `no valid data`인데 원인이 웜 리셋이면 부트로더를 의심합니다.

모듈로 쓰는 경우에는 빈틈이 하나 있습니다. ramoops가 올라오기 전에 난 패닉은 적히지 않으므로 `empty buffer`로 보입니다.

## 패닉 말고도 남기고 싶을 때

Debian 커널에는 아래 기능이 꺼져 있어 돌려 보지 못했습니다. 설명은 [ramoops 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/ramoops.rst)와 [binding](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/reserved-memory/ramoops.yaml), [Kconfig](https://github.com/torvalds/linux/blob/v6.12/fs/pstore/Kconfig)를 따랐습니다.

| 커널 설정 | 노드에 더할 속성 | 남는 것 |
|---|---|---|
| `CONFIG_PSTORE_CONSOLE` | `console-size` | 커널 메시지 전부. 패닉 없이 멈춘 경우에도 마지막 줄이 남음 |
| `CONFIG_PSTORE_FTRACE` | `ftrace-size` | 마지막에 불린 함수들. debugfs의 `pstore/record_ftrace`를 켠 동안만 |
| `CONFIG_PSTORE_PMSG` | `pmsg-size` | 프로그램이 `/dev/pmsg0`에 쓴 글 |

watchdog 리셋을 쫓고 있다면 console이 먼저입니다. 멈춘 커널은 패닉 기록을 남기지 못하지만 콘솔 기록은 그때까지의 것이 있습니다.

정상 재부팅까지 기록하려면 노드에 `max-reason = <4>`를 넣습니다. 4는 `KMSG_DUMP_SHUTDOWN`입니다([`kmsg_dump.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/kmsg_dump.h)). 이 설정도 돌려 보지는 않았습니다.

## 보드에서 먼저 확인할 것

제품에 넣기 전에 실제 보드에서 패닉을 한 번 냅니다. QEMU와 달리 여기서 갈립니다.

1. 위의 `sysrq` 패닉을 내고 웜 리셋 뒤 파일이 생기는지 봅니다.
2. 없으면 `ramoops.dyndbg=+p`로 메시지를 봅니다. `no valid data`면 부트로더의 DRAM 초기화나 메모리 테스트가 그 구역을 지우는지, 부트로더가 그 주소에 무언가를 올리는지 확인합니다.
3. 제품이 쓰는 watchdog으로도 리셋해 봅니다. 리셋의 종류에 따라 DRAM 전원이나 컨트롤러까지 꺼지는 보드가 있으면 결과가 다릅니다.

메모리 전체가 필요하면 kdump가 맞습니다([Ch 6](/blog/tools/debugging/kernel/chapter06-crash-drgn)). ramoops는 로그 몇십 KB만 남기는 대신 두 번째 커널도 디스크도 필요 없습니다.

## 정리

- 패닉 로그를 남기려면 예약한 RAM 한 구역, ramoops, 0이 아닌 `kernel.panic`이 필요합니다.
- 기록은 `/sys/fs/pstore`와 `/var/lib/systemd/pstore` 두 곳에서 찾고, 읽은 뒤에는 지웁니다.
- 기록이 없으면 `empty buffer`와 `no valid data`를 가릅니다. 앞은 패닉이 적히지 않은 것이고, 뒤는 기록이 지워졌는지 알 수 없는 것입니다.
- 전원이 끊기면 남지 않습니다. 전원이 의심되면 다른 증거를 준비합니다.

## 관련 항목

- [Ch 2: printk + dmesg + dynamic_debug](/blog/tools/debugging/kernel/chapter02-printk-dmesg) — 디버그 메시지를 켜는 방법
- [Ch 7: Kernel Panic·Oops 메시지 해석](/blog/tools/debugging/kernel/chapter07-panic-oops) — 되찾은 로그를 읽는 방법
- [BSP Ch 19: 안정성 시험](/blog/embedded/bsp/chapter19-stability-testing) — 밤새 돌리는 시험에서 로그를 모으는 방법
