---
title: "Multi-core SMP Bring-up — PSCI·Secondary CPU 깨우기"
slug: "embedded/bsp/chapter09-smp-bringup"
date: 2026-05-18T09:09:00
description: "4코어 보드에서 코어가 덜 올라올 때 possible·present·online 세 값으로 막힌 단계를 찾고, 커널 메시지에 따라 device tree와 BL31 가운데 어디를 고칠지 정합니다. 코어를 껐을 때 나는 커널 BUG도 다룹니다."
series: "BSP Development"
seriesOrder: 9
tags: [embedded, bsp, smp, psci, multicore]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **코어가 덜 올라오면 `possible`, `present`, `online`을 차례로 봅니다.** 처음으로 숫자가 줄어든 곳이 막힌 단계입니다. `possible`이 적으면 device tree를, `online`만 적으면 커널 메시지를 보고 BL31을 확인합니다.

## 어떤 문제를 푸는가

[Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에서 만든 커널로 i.MX 8M Plus 보드를 부팅했다고 해 봅시다. Cortex-A53이 네 개인데 `nproc`은 2나 3을 보여 줍니다. 시스템은 멀쩡히 돌아가므로 성능을 재기 전까지 모르고 지나갈 수도 있습니다.

원인은 여러 곳에 있을 수 있습니다. device tree에 코어가 빠졌을 수도, BL31이 코어를 켜지 못했을 수도, 켜진 코어가 Linux에 오는 길에 멈췄을 수도 있습니다. **커널, device tree, BL31 가운데 어디부터 봐야 할까요?** 다 올라온 뒤 코어 하나를 껐더니 시스템이 죽는 경우도 함께 봅니다.

코드는 Linux v6.12와 TF-A v2.15.0의 것입니다. 로그는 보드가 아니라 가상 머신 두 곳에서 받았습니다.

- **QEMU 체인**: QEMU virt에서 TF-A BL31, U-Boot, Linux를 차례로 실행합니다. 코어는 Cortex-A57 네 개입니다.
- **hvf guest**: [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)부터 쓴 Debian 13 가상 머신입니다. hvf는 macOS의 가상화 기능(Hypervisor Framework)이고, QEMU가 이것으로 guest를 실행합니다. BL31이 없고, PSCI 요청을 QEMU가 받습니다.

## 코어 하나가 올라오는 길

전원이 들어오면 코어 하나만 Linux를 시작합니다. 이 코어가 CPU0이고, 먼저 출근한 당직자와 같습니다. 나머지 코어는 당직자가 문을 열어 줘야 들어옵니다. 문을 여는 방법은 device tree의 CPU 노드마다 `enable-method`로 적습니다.

i.MX 8M Plus는 네 코어 모두 `"psci"`입니다. 코어의 전원은 Linux가 직접 켜지 못하고, [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)의 BL31에 `CPU_ON`이라는 PSCI 요청을 보냅니다. 요청에는 켤 코어의 번호와, 그 코어가 처음 실행할 Linux 코드의 주소(`secondary_entry`)가 들어갑니다. 코어 번호로는 CPU 노드의 `reg` 값을 씁니다.

그림의 왼쪽은 코어 하나가 거치는 순서이고, 오른쪽은 그 단계에서 막혔을 때 보이는 것입니다. 파란 칸은 Linux가, 노란 칸은 BL31이 실행합니다.

![코어 하나가 올라오는 다섯 단계. device tree 읽기에서 막히면 possible이, 준비 확인에서 막히면 present가 적다. BL31이 CPU_ON을 거절하면 failed to boot, 새 코어가 도중에 멈추면 5초 뒤 failed to come online이 나온다](/images/blog/bsp/diagrams/ch09-cpu-on-stages.svg)

새로 켜진 코어도 BL31을 먼저 거칩니다. i.MX 8M Plus의 [`imx_pwr_domain_on()`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8m_psci_common.c#L41-L52)은 코어의 시작 주소로 BL31의 시작 위치를 적고 전원을 켭니다. 그 코어는 EL3에서 자기 설정을 마친 뒤에야 `secondary_entry`로 넘어갑니다.

네 코어가 모두 올라오면 로그는 다음과 같습니다. QEMU 체인에서 받은 것이고, CPU0을 뺀 세 코어가 한 줄씩 남깁니다.

```text
[    0.051058] smp: Bringing up secondary CPUs ...
[    0.055742] CPU1: Booted secondary processor 0x0000000001 [0x411fd070]
[    0.077628] CPU2: Booted secondary processor 0x0000000002 [0x411fd070]
[    0.087828] CPU3: Booted secondary processor 0x0000000003 [0x411fd070]
[    0.088180] smp: Brought up 1 node, 4 CPUs
[    0.088710] SMP: Total of 4 processors activated.
```

`0x0000000001`은 하드웨어가 알려 준 코어 번호(MPIDR)이고, 대괄호 안은 코어의 종류를 나타내는 값(MIDR)입니다. 시간은 에뮬레이터의 것이라 보드와 비교할 수 없습니다.

## 먼저 세 숫자를 봅니다

Linux는 코어를 세 단계로 셉니다. login한 뒤 한 번에 읽습니다.

```bash
cd /sys/devices/system/cpu && grep . possible present online
```

네 코어가 모두 정상이면 셋 다 `0-3`입니다. 다르면 위에서부터 처음 줄어든 줄을 찾습니다.

| 처음 줄어든 값 | 뜻 | 볼 곳 |
|---|---|---|
| `possible` | 커널이 그 코어를 쓸 수 있다고 보지 않음 | device tree의 `enable-method`와 `cpu-release-addr`, `nr_cpus=` |
| `present` | 깨울 준비가 안 됐거나, Linux까지 온 코어가 스스로 빠짐 | PSCI 노드, `nosmp`, 로그의 `will not boot` |
| `online` | 깨우지 않았거나 깨우다 실패함 | `maxcpus=`, 커널 메시지, BL31 |

부트 인자부터 확인하는 편이 빠릅니다. `cat /proc/cmdline`에 `maxcpus=2`가 있으면 커널은 CPU1까지만 깨우고 오류를 남기지 않습니다. 이때는 고장이 아니므로 `online`에 1을 써서 나머지를 켤 수 있습니다. `nr_cpus=2`는 나중에도 켤 수 없습니다.

### `possible`이 적으면 device tree를 봅니다

`enable-method`가 없거나 값이 틀리면 커널은 그 코어를 처음부터 뺍니다. 부팅 로그 맨 앞, 시간이 `0.000000`인 줄에 이유가 남습니다. 속성을 일부러 지워 2코어로 부팅한 로그는 [Bootloader Ch 33](/blog/embedded/bootloader/chapter33-smp-secondary-cpu-bringup#계약을-깨면-커널이-거절한다)에 있습니다.

CPU 노드가 통째로 없으면 메시지도 없습니다. DTS에는 넷을 적었는데 노드가 사라지는 경우도 있습니다. i.MX 8M Plus에는 코어가 둘인 제품도 있어서, U-Boot는 칩의 fuse를 읽고 그런 제품이면 [`cpu@2`와 `cpu@3`을 지웁니다](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L1211-L1247). 이때 U-Boot 콘솔에는 `Delete node /cpus/cpu@2`가 찍힙니다. 코어가 정확히 둘이고 커널 오류가 없다면 칩의 품번부터 확인합니다.

커널이 실제로 받은 device tree는 소스 파일이 아니라 `/proc/device-tree`에서 봅니다.

```bash
ls -d /proc/device-tree/cpus/cpu@*
for c in /proc/device-tree/cpus/cpu@*; do
    printf '%s: ' "$c"; tr -d '\0' < "$c/enable-method"; echo
done
```

### `online`만 적으면 메시지가 둘로 갈립니다

깨우다 실패했을 때는 `failed`로 검색합니다. 비슷해 보이는 두 문장이 서로 다른 곳을 가리킵니다.

| 메시지 | 무슨 일이 있었나 | 볼 곳 |
|---|---|---|
| `CPU1: failed to boot: -22` | BL31이 요청을 거절했음 | 요청한 값, BL31의 반환값 |
| `CPU1: failed to come online` | BL31은 성공이라고 답했지만 5초 안에 코어가 오지 않음 | 코어 전원, BL31의 warm boot 경로 |

BL31이 거절하면 비슷한 메시지가 두 줄 나옵니다. 아래 함수가 `psci: failed to boot CPU1 (-22)`를 먼저 찍고, 이 함수를 부른 `__cpu_up()`이 표의 `CPU1: failed to boot: -22`를 찍습니다. `cpu_on()`이 돌려준 값에 따라 언제 메시지가 **안 나오는지**를 확인합니다.

```c
static int cpu_psci_cpu_boot(unsigned int cpu)
{
	phys_addr_t pa_secondary_entry = __pa_symbol(secondary_entry);
	int err = psci_ops.cpu_on(cpu_logical_map(cpu), pa_secondary_entry);
	if (err && err != -EPERM)
		pr_err("failed to boot CPU%d (%d)\n", cpu, err);

	return err;
}
```

`-EPERM`이면 조용히 넘어갑니다. PSCI의 `DENIED`가 이 값으로 바뀝니다. TF-A v2.15.0의 `CPU_ON`은 `DENIED`를 돌려주지 않지만, 가상 머신에서는 hypervisor가 정책에 따라 거절할 수 있습니다. 코어가 적은데 메시지가 없다면 이 경우도 생각합니다.

숫자를 볼 때 주의할 점이 하나 더 있습니다. 커널은 PSCI의 오류를 [Linux 오류 번호로 바꾸는데](https://github.com/torvalds/linux/blob/v6.12/drivers/firmware/psci/psci.c#L133-L148), 잘못된 번호, 이미 켜진 코어, 켜지는 중인 코어, 내부 오류가 모두 `-22`가 됩니다. `-22`만 보고 인자가 틀렸다고 판단하면 안 됩니다. 원래 값은 U-Boot에서 `smc` 명령으로 같은 요청을 직접 보내면 보입니다. 방법은 [Bootloader Ch 32](/blog/embedded/bootloader/chapter32-psci-smccc#cpu_on을-직접-보내기)에 있습니다.

### `failed to come online`은 코어가 어디까지 왔는지 봅니다

새 코어가 멈추면서 남긴 이유는 이 메시지의 앞이나 뒤에 나옵니다. [`__cpu_up()`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/smp.c#L119-L179)의 코드를 따라가면 다음과 같이 나뉩니다.

| 앞뒤의 줄 | 뜻 |
|---|---|
| 뒤에 `does not support 4K granule` | Linux까지 왔지만 커널의 페이지 크기를 코어가 지원하지 않음 |
| 앞에 `CPU1: will not boot` | Linux까지 왔지만 CPU0과 기능이 달라 스스로 멈춤. `present`에서도 빠짐 |
| 뒤에 `failed in unknown state : 0x0` | 남긴 이유가 없음. Linux에 오지 못했을 가능성부터 확인 |

표의 마지막 경우라면 BL31 쪽을 봅니다. `DEBUG=1`로 빌드한 BL31로 바꿉니다. release에서 빠지는 `assert()` 검사가 켜지고, Linux로 넘어간 뒤에도 BL31이 콘솔에 글자를 쓸 수 있습니다. BL31 안에서 조건이 어긋나 멈추면 `ASSERT: 파일:줄`이 남습니다. 코어를 켜는 과정을 단계마다 찍어 주지는 않으므로, 아무 말이 없다고 해서 이상한 것은 아닙니다. 그리고 코어가 셋 다 실패하는지 하나만 실패하는지 비교합니다. 셋 다라면 모두가 거치는 warm boot 경로를, 하나라면 그 코어의 전원과 번호를 의심합니다.

i.MX 8M Plus에는 메시지가 아예 안 나오는 경우도 있습니다. BL31은 [전원이 켜졌다는 표시가 나올 때까지](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/gpc_common.c#L64-L88) 제한 시간 없이 기다립니다. 표시가 오지 않으면 요청을 보낸 CPU0도 BL31에서 돌아오지 못합니다. 이때 화면은 `Bringing up secondary CPUs ...`에서 멈춥니다. 커널의 5초 제한은 BL31이 돌아온 뒤에 시작하므로 도움이 되지 않습니다.

## 코어를 깨우기 전에 죽으면 `method`를 봅니다

PSCI 노드의 `method`는 BL31을 부르는 명령을 정합니다. EL3의 BL31이 받는 보드는 `smc`, EL2의 hypervisor가 받는 가상 머신은 보통 `hvc`입니다. `imx8mp.dtsi`는 `smc`입니다. 가상 머신용 device tree를 참고하다가 `hvc`를 가져오면 어떻게 될까요? QEMU 체인에서 U-Boot로 값을 바꿔 부팅했습니다.

```text
=> fdt addr ${fdtcontroladdr}
=> fdt set /psci method hvc
=> booti ${kernel_addr_r} - ${fdtcontroladdr}
...
[    0.000000] psci: probing for conduit method from DT.
[    0.000000] Internal error: Oops - Undefined instruction: 0000000002000000 [#1] PREEMPT SMP
[    0.000000] pc : __arm_smccc_hvc+0x4/0x30
[    0.000000] lr : __invoke_psci_fn_hvc+0x40/0x70
...
[    0.000000] x2 : 0000000000000000 x1 : 0000000000000000 x0 : 0000000084000000
```

이 가상 머신에는 `hvc`를 받을 EL2가 없어서 정의되지 않은 명령으로 처리됐습니다. `x0`의 `0x84000000`은 PSCI 버전을 묻는 번호입니다. `CPU_ON`은 보내지도 못했습니다. 코어 수가 줄어드는 것이 아니라 커널이 맨 처음에 죽으므로, 코어를 켜는 문제와 구분할 수 있습니다. `faddr2line`으로 `pc`를 소스 줄로 바꾸면 `arch/arm64/kernel/smccc-call.S:43`이 나옵니다. 이 명령의 사용법은 [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)에 있습니다.

## 다 올라왔으면 한 번씩 꺼 봅니다

네 코어가 올라왔다고 PSCI 확인이 끝난 것은 아닙니다. 코어를 끄는 `CPU_OFF`는 부팅 중에 쓰이지 않습니다. DRAM만 켜 두는 suspend(`deep`)에 들어갈 때 Linux가 CPU0을 뺀 코어를 모두 끄므로, 확인하지 않으면 그때 처음 문제가 드러납니다. 실패하면 커널 전체가 멈출 수 있으므로 쓰던 파일을 저장하고 `sync`를 실행합니다. 그다음 serial 콘솔을 연결하고 root로 하나씩 껐다 켭니다.

```bash
for n in 1 2 3; do
    echo 0 > /sys/devices/system/cpu/cpu$n/online
    sleep 1
    echo 1 > /sys/devices/system/cpu/cpu$n/online
    cat /sys/devices/system/cpu/online
done
```

매번 `0-3`으로 돌아와야 합니다. 끈 뒤 1초를 기다리는 데는 이유가 있습니다. hvf guest에서 `cpu2`를 끄자 `online`은 곧바로 `0-1,3`이 됐습니다. 성공한 것처럼 보였지만, 로그에는 다음 줄이 이어졌습니다.

```text
[ 1791.633288] psci: CPU2 killed (polled 0 ms)
[ 1791.683646] ------------[ cut here ]------------
[ 1791.683859] kernel BUG at arch/arm64/kernel/smp.c:393!
[ 1791.684071] Internal error: Oops - BUG: 00000000f2000800 [#1] SMP
...
[ 1791.686927] pc : cpu_die+0x44/0x50
...
[ 1791.881605] Kernel panic - not syncing: Attempted to kill the idle task!
```

`CPU2 killed`가 찍히고 0.25초 안에 커널 전체가 멈췄습니다. BUG가 난 자리의 코드는 짧습니다. 끄는 요청 바로 다음 줄을 봅니다.

```c
	/*
	 * Actually shutdown the CPU. This must never fail. The specific hotplug
	 * mechanism must perform all required cache maintenance to ensure that
	 * no dirty lines are lost in the process of shutting down the CPU.
	 */
	ops->cpu_die(cpu);

	BUG();
```

`CPU_OFF`가 성공하면 그 코어는 꺼지므로 다음 줄을 실행할 수 없습니다. `BUG()`에 도착했다는 것은 **꺼졌어야 할 코어가 계속 실행됐다는 뜻**입니다. `CPU2 killed`도 증거가 되지 못합니다. PSCI를 제공하는 쪽이 "꺼졌다"고 답한 것을 커널이 그대로 옮긴 줄입니다.

그래서 이 BUG를 만나면 `smp.c`를 고치지 않고 `CPU_OFF`를 구현한 쪽을 봅니다. 이 guest에서는 QEMU이고, 보드에서는 BL31입니다. 고치기 전까지는 hotplug와 `deep` suspend를 쓰지 않습니다. suspend 시험은 [Ch 13](/blog/embedded/bsp/chapter13-power-management)에서 이어집니다.

## PSCI가 없는 보드라면

BL31이 없는 보드는 `enable-method = "spin-table"`을 쓸 수 있습니다. 나머지 코어가 부트로더가 마련한 메모리에서 기다리다가, CPU0이 `cpu-release-addr`에 주소를 쓰면 그곳으로 넘어가는 방식입니다. 다음은 CPU 노드의 모양이고, 주소는 예시입니다.

```dts
cpu1: cpu@1 {
	device_type = "cpu";
	compatible = "arm,cortex-a53";
	reg = <0x1>;
	enable-method = "spin-table";
	cpu-release-addr = <0x0 0x80000ff8>;
};
```

기다리는 코드와 이 주소는 `/memreserve/`로 커널이 쓰지 못하게 해야 합니다. 대기 코드의 예와 PSCI와의 비교는 [Bootloader Ch 33](/blog/embedded/bootloader/chapter33-smp-secondary-cpu-bringup#spin-table-방식--사물함과-wfe)에 있습니다.

보드를 새로 만든다면 PSCI를 고릅니다. Linux의 spin-table 코드에는 [켜는 함수만 있고 끄는 함수가 없어](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/smp_spin_table.c#L122-L127), 앞의 시험에서 쓴 `cpu1/online` 파일이 아예 생기지 않습니다. 코어를 꺼야 하는 `deep` suspend도 쓸 수 없습니다.

## 증상으로 찾기

부팅 로그나 증상에서 가장 가까운 줄을 찾아 오른쪽부터 확인합니다.

| 보이는 것 | 먼저 볼 곳 |
|---|---|
| `probing for conduit method` 뒤 undefined instruction | PSCI 노드의 `method` |
| `Bringing up secondary CPUs ...`에서 멈춤 | BL31의 코어 전원 코드 |
| `missing enable-method property` | 그 CPU 노드의 `enable-method` |
| 코어가 적고 U-Boot에 `Delete node /cpus/...`가 있음 | 칩의 품번과 fuse |
| 코어가 적고 메시지가 전혀 없음 | `/proc/cmdline`, `/proc/device-tree/cpus` |
| `failed to boot` | U-Boot에서 `CPU_ON`을 직접 보내 원래 반환값 확인 |
| `failed to come online` | 앞뒤의 줄. `0x0`이면 BL31의 warm boot 경로 |
| 코어를 끄면 `kernel BUG at arch/arm64/kernel/smp.c:393` | BL31의 `CPU_OFF` |

## 정리

- `possible`, `present`, `online` 가운데 처음 줄어든 값이 막힌 단계를 알려 줍니다.
- `failed to boot`는 BL31이 거절한 것이고, `failed to come online`은 BL31이 받아들였지만 코어가 Linux에 오지 못했거나 와서 멈춘 것입니다.
- `-22`에는 여러 PSCI 오류가 섞여 있으므로 원래 반환값을 확인합니다.
- 부팅에 성공한 뒤에도 코어를 하나씩 껐다 켜서 `CPU_OFF`까지 확인해야 합니다.

## 다음 편

[Ch 10: 첫 부팅 — 0%부터 login prompt까지](/blog/embedded/bsp/chapter10-first-boot)에서는 전원을 켠 순간부터 login이 뜰 때까지를 체크포인트로 나눠 따라갑니다.

## 관련 항목

- [Ch 7: TF-A·TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone) — `CPU_ON`과 `CPU_OFF`를 받는 BL31 만들기
- [Ch 11: 부트로그 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging) — Oops의 `pc`를 소스 줄로 바꾸는 법
- [Ch 13: Power Management](/blog/embedded/bsp/chapter13-power-management) — 코어를 끄는 기능을 쓰는 suspend와 cpuidle
- [Bootloader Ch 32: PSCI와 SMCCC](/blog/embedded/bootloader/chapter32-psci-smccc) — `CPU_ON`과 상태 조회를 손으로 보내기
- [Bootloader Ch 33: SMP Secondary CPU 시작](/blog/embedded/bootloader/chapter33-smp-secondary-cpu-bringup) — `enable-method`를 틀리게 적은 로그와 spin-table
- [Linux arm64 부팅 규약 (v6.12)](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/arm64/booting.rst)
