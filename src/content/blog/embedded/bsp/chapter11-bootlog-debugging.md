---
title: "부트로그 디버깅 — earlyprintk·loglevel·serial 추적"
slug: "embedded/bsp/chapter11-bootlog-debugging"
date: 2026-05-18T09:11:00
description: "Starting kernel 뒤로 화면이 조용하면 커널이 죽은 것일까요, 콘솔만 안 보이는 것일까요. 조용한 부팅 하나를 earlycon과 keep_bootcon으로 풀고, watchdog reset과 멈춤을 가린 뒤 panic과 Oops의 원인을 로그에서 찾습니다."
series: "BSP Development"
seriesOrder: 11
tags: [embedded, bsp, debugging, bootlog]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **조용하다고 죽은 것은 아닙니다.** `Starting kernel ...` 뒤가 비면 `earlycon`에 UART 주소까지 적어 먼저 보이게 만듭니다. 그래도 비면 60초를 기다려 watchdog이 보드를 reset하는지 봅니다. U-Boot가 watchdog을 켰고, 커널에 그 드라이버가 들어 있고, 커널의 DT에도 켜져 있을 때만 통하는 방법입니다.

## 어떤 문제를 푸는가

[Ch 10](/blog/embedded/bsp/chapter10-first-boot)의 표를 따라가다 가장 답답한 줄을 만났습니다.

```text
Starting kernel ...


```

부트로더는 할 일을 마쳤고 그 뒤로 2분이 지나도록 한 글자도 없습니다. **커널이 죽었을까요, 살아 있는데 보이지 않는 것일까요?** 둘은 볼 곳이 전혀 다릅니다. 죽었다면 DTB와 커널 설정, DRAM을, 살아 있다면 콘솔 설정을 고칩니다.

이 로그의 답은 "살아 있다"입니다. i.MX 8M Plus EVK를 흉내 내는 QEMU 머신에서 일부러 다른 UART의 이름을 `console=`에 주었습니다. 이 글은 이것을 어떻게 알아내는지부터 시작해, 글자가 나온 뒤에 만나는 고장을 부팅 순서대로 봅니다.

앞부분의 조용한 부팅은 QEMU 11.2.0의 `imx8mp-evk` 머신과 Debian 13의 커널 6.12.123으로 돌렸습니다. U-Boot 대신 작은 프로그램이 60초짜리 watchdog을 켜고 커널로 넘깁니다([전체 코드](#더-알아둘-규칙)). 뒷부분의 panic과 Oops 로그는 Ch 10과 같은 QEMU 구성에서 받았습니다. 실제 EVK에서는 실행하지 않았고, 보드에서만 보이는 동작은 U-Boot v2024.04와 Linux v6.12의 소스로 따라갑니다.

## 조용할 때 — 살아 있는지부터 봅니다

질문은 둘입니다. 둘째 질문은 watchdog을 커널이 넘겨받는 보드에서만 쓸 수 있으므로, 조건을 먼저 확인합니다.

![earlycon에 주소까지 넣고 부팅해 글자가 나오면 로그의 마지막 줄로 찾는다. 안 나오면 60초 뒤 U-Boot 배너를 본다. 다시 나오면 멈췄거나 panic이라 DTB, 커널 설정, DRAM을, 안 나오면 커널이 돌고 있으니 콘솔 이름과 root=을 본다](/images/blog/bsp/diagrams/ch11-silence-tree.svg)

### 첫째, `earlycon`을 넣습니다

`console=`에 적은 콘솔은 UART 드라이버가 올라온 뒤에야 글자를 냅니다. 그 전에 멈추면 아무것도 볼 수 없습니다. `earlycon`은 부트로더가 켜 둔 UART에 바로 글자를 쓰는 임시 콘솔이라 훨씬 일찍 나옵니다. EVK의 콘솔 UART2라면 이렇게 적습니다.

```text
earlycon=ec_imx6q,0x30890000,115200
```

앞의 이름은 UART 드라이버가 정합니다. i.MX는 `ec_imx6q`, QEMU의 PL011은 `pl011`입니다. `ec_imx6q0`처럼 숫자를 붙이면 [일치하는 이름이 없어](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/serial/earlycon.c#L186-L217) 조용히 무시됩니다. 옛 글에 나오는 `earlyprintk=`도 arm64에서는 소용이 없습니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L1389)의 지원 목록에 arm64가 없습니다.

값 없이 `earlycon`만 써도 DTB의 `stdout-path`가 가리키는 UART에 나옵니다. 다만 시작이 늦습니다. arm64 `defconfig`처럼 ACPI를 켠 커널은 [ACPI를 쓰는 기계인지 확인한 뒤에야](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/acpi.c#L230-L234) 이 콘솔을 켭니다. 메모리를 정리하는 단계가 그보다 앞에 있어, 거기서 멈추면 여전히 조용합니다. **값 없는 형태로 조용했다면 주소를 적어 한 번 더 부팅한 다음에 둘째 질문으로 갑니다.**

인자를 넣는 곳은 부팅 방법에 따라 다릅니다. U-Boot 프롬프트에서 `booti`를 직접 부른다면 환경 변수를 고칩니다.

```text
=> setenv bootargs ${bootargs} earlycon=ec_imx6q,0x30890000,115200
```

`extlinux.conf`로 부팅하는 보드에서는 이 값이 버려집니다. U-Boot가 [그 파일의 `append` 줄로 `bootargs`를 덮어쓰기](https://github.com/u-boot/u-boot/blob/v2024.04/boot/pxe_utils.c#L582-L605) 때문입니다. 파일의 `append` 줄에 `earlycon`을 넣고, 부팅할 때 U-Boot가 찍는 `append:` 줄에 들어갔는지 봅니다.

### 이 부팅에서는 이렇게 보였습니다

도입의 부팅에 `earlycon`을 더했습니다. 커널 인자는 `console=ttymxc0,115200 earlycon=ec_imx6q,0x30890000,115200`입니다. 이제 261줄이 나오고 다음에서 끊깁니다.

```text
[    0.796019] 30860000.serial: ttymxc0 at MMIO 0x30860000 (irq = 15, base_baud = 5000000) is a IMX
[    0.798361] printk: legacy console [ttymxc0] enabled
[    0.799129] printk: legacy bootconsole [ec_imx6q0] disabled
```

커널은 0.8초까지 멀쩡히 왔습니다. 마지막 줄은 임시 콘솔을 끄고 `ttymxc0`으로 옮겼다는 뜻입니다. 그런데 `ttymxc0`의 주소는 `0x30860000`이고, 지금 보고 있는 UART2는 `0x30890000`입니다. 여기서 콘솔 이름이 의심스럽지만, 하필 이 순간에 커널이 멈췄을 수도 있습니다.

그래서 임시 콘솔을 끄지 않게 하는 `keep_bootcon`을 더했습니다. 같은 자리를 지나 로그가 이어집니다.

```text
[    0.845273] printk: legacy console [ttymxc0] enabled
[    0.848683] 30880000.serial: ttymxc2 at MMIO 0x30880000 (irq = 16, base_baud = 5000000) is a IMX
[    0.850788] 30890000.serial: ttymxc1 at MMIO 0x30890000 (irq = 17, base_baud = 1500000) is a IMX
...
[    1.539455] init: up, watchdog0 state: inactive
```

커널은 살아 있었고 init까지 갔습니다. 마지막 줄의 `inactive`는 watchdog이 꺼졌다는 뜻이 아니라 `/dev/watchdog`을 연 프로그램이 없다는 뜻입니다. 신호는 커널이 대신 보냅니다([Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)). 셋째 줄이 고칠 값도 알려 줍니다. `0x30890000`의 이름은 `ttymxc1`입니다. `console=ttymxc1,115200`으로 바꾸자 `bootconsole [ec_imx6q0] disabled` 뒤로도 같은 화면에 로그가 끝까지 나왔습니다.

이 부팅은 `earlycon` 하나로 풀렸습니다. `earlycon`을 넣어도 조용하다면 다음 질문으로 갑니다.

### 둘째, 60초를 기다립니다

그래도 조용하면 화면 말고 다른 증거가 필요합니다. EVK에서는 watchdog이 그 역할을 합니다. U-Boot는 부팅하면서 60초짜리 watchdog을 켜 두고 끄지 않은 채 커널로 넘어갑니다. 돌고 있는 커널은 watchdog 드라이버(`imx2_wdt`)를 올려 신호를 이어 보냅니다([Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)).

**조건 셋이 모두 맞아야 합니다.** 첫째가 빠지면 죽은 커널이 그대로 남고, 둘째나 셋째가 빠지면 멀쩡한 커널도 60초 뒤에 reset됩니다.

1. U-Boot 로그에 `WDT:   Started ...` 줄과 `60s timeout`이 있습니다.
2. 커널에 `CONFIG_IMX2_WDT=y`가 있습니다. 모듈이면 rootfs에서 읽기 전에 reset될 수 있습니다.
3. **커널에 넘기는 DTB에서 `wdog1`이 켜져 있습니다.** SoC 파일 `imx8mp.dtsi`는 이 노드를 [`disabled`로 두고](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mp.dtsi#L590-L596), EVK의 보드 파일이 켭니다. 새 보드의 DTS에 `&wdog1`을 옮겨 적지 않았다면 커널은 이 watchdog을 모릅니다.

셋째는 U-Boot에서 확인합니다. `okay`가 나와야 합니다.

```text
=> fdt addr ${fdt_addr_r}
=> fdt print /soc@0/bus@30000000/watchdog@30280000 status
```

조건이 맞으면 60초를 넘겨 기다립니다.

- **`U-Boot SPL`이 다시 나온다.** 신호를 이어 보낼 커널이 없었습니다. 커널이 드라이버를 올리기 전에 멈췄거나, 그 뒤에 통째로 멈췄거나, panic으로 끝났습니다. panic이면 메시지가 있었을 텐데 `earlycon`의 이름이나 주소가 틀렸거나 커널에 `CONFIG_SERIAL_IMX_EARLYCON`이 없어 보이지 않았을 수 있습니다. 같은 `earlycon`으로 글자가 나오던 커널을 한 번 부팅해 인자부터 확인합니다.
- **2분이 지나도 그대로다.** 커널의 타이머와 스레드가 돌고 있다는 뜻입니다. 콘솔 설정부터 봅니다. **부팅이 끝났다는 뜻은 아닙니다.** `rootwait`로 나타나지 않는 디스크를 기다리는 커널도 신호를 계속 보냅니다. 네트워크가 되는 보드라면 `ping`이나 `ssh`로 어디까지 왔는지 확인합니다.

조건이 맞지 않는 보드라면 이 결과로 판단하지 않습니다. DTS에 `&wdog1`을 켠 뒤 다시 하거나, JTAG으로 코어가 실행 중인 주소를 봅니다.

### 같은 침묵 다섯 가지를 기다려 봤습니다

조건이 왜 필요한지 `earlycon` 없이 `console=ttymxc0`으로 부팅해 비교했습니다. 화면에는 다섯 모두 `Starting kernel ...`만 나옵니다. 잘린 파일만은 `earlycon`을 넣었는데도 조용했습니다.

| 커널의 상태 | 60초 뒤 | 맞는 판단인가 |
|---|---|---|
| 살아 있음, 콘솔 이름만 틀림 | 135초 동안 그대로 | 예. 살아 있음 |
| `Image`의 뒤가 잘려 멈춤 | reset | 예. 죽음 |
| root가 없어 panic | reset | 예. 죽음 |
| 살아 있음, DTB의 `wdog1`이 `disabled` | reset | **아니요. 멀쩡한데 reset** |
| 살아 있음, `imx2_wdt` 모듈을 올리지 않음 | reset | **아니요. 멀쩡한데 reset** |

아래 두 줄이 조건 2와 3이 빠진 경우입니다. 다른 UART에 나간 로그를 보면 두 커널 모두 init까지 갔고 31초에도 글을 남겼는데, 60초에 reset됐습니다. 조건을 확인하지 않고 커널이 죽었다고 판단했다면 멀쩡한 DRAM을 의심했을 것입니다.

**언제 reset됐는지도 봅니다.** `Starting kernel ...`부터 다음 배너까지가 60초 안팎이면 watchdog입니다. 배너부터 재면 U-Boot가 파일을 읽은 시간이 더해집니다. 커널이 watchdog을 넘겨받은 뒤에 멈췄다면 마지막 신호부터 60초를 세므로 그보다 늦습니다. 몇 초 만에 되풀이된다면 `panic=` 인자로 재부팅했거나 전원이 떨어진 것입니다. reset 원인을 기록한 레지스터로는 이 둘이 잘 갈리지 않습니다. EVK의 `reboot`도 같은 watchdog을 쓰기 때문입니다([Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog#reset이-pmic까지-닿게-합니다)). QEMU는 reset할 때 이 기록을 지우므로 여기서는 보지 못했습니다.

### 멈췄다면 `booti`가 확인한 것부터 뺍니다

커널이 멈췄다면 DTB나 커널 파일이 깨졌다고 생각하기 쉽습니다. `Starting kernel ...`이 나왔다면 큰 실수 몇 가지는 이미 걸러졌습니다. U-Boot의 `booti`는 이 줄을 찍기 전에 커널과 DTB의 머리에 있는 표식을 보고, DTB의 시작 주소가 [커널이 차지할 자리 안에 있는지](https://github.com/u-boot/u-boot/blob/v2024.04/boot/bootm.c#L456-L546)도 봅니다. 문제가 있으면 다음 가운데 하나를 찍고 넘어가지 않습니다.

```text
Bad Linux ARM64 Image magic!
Could not find a valid device tree
ERROR: FDT image overlaps OS image (OS=...)
```

표식은 파일의 맨 앞에 있습니다. 뒤가 잘렸거나 내용이 틀린 파일은 통과합니다. 그래서 다음 순서로 확인합니다.

1. **파일을 끝까지 읽었는가.** U-Boot가 읽은 바이트 수를 PC에 있는 `Image`와 DTB의 크기와 비교합니다. `load`는 `38246912 bytes read`처럼, TFTP는 `Bytes transferred = 38246912`처럼 찍습니다.
2. **다른 보드의 DTB인가.** `fdt addr ${fdt_addr_r}`와 `fdt print / model`로 이름을 봅니다.
3. **이 CPU에서 돌 수 있는 커널인가.** 페이지 크기를 바꿔 빌드했는데 CPU가 그 크기를 지원하지 않으면, 커널은 [첫 글자를 찍기 전에 스스로 멈춥니다](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/head.S#L511-L519). 4 KB인 `defconfig`로 되돌려 비교합니다.
4. **DRAM이 맞는가.** U-Boot 로그의 `DRAM:` 크기를 회로도와 비교하고, 같은 이미지가 부팅마다 다르게 멈추는지 봅니다([Ch 5](/blog/embedded/bsp/chapter05-ddr-params)).

### 돌고 있다면 콘솔 이름을 봅니다

`console=`에 적은 이름과 보고 있는 UART가 다르면 도입의 화면이 됩니다. i.MX의 UART는 `ttymxc0`부터 세므로 EVK의 UART2는 `ttymxc1`입니다. QEMU의 PL011은 `ttyAMA0`입니다.

`earlycon`을 넣었을 때는 끊기는 자리가 단서입니다. 정식 콘솔이 등록되면 커널은 임시 콘솔을 [끄면서](https://github.com/torvalds/linux/blob/v6.12/kernel/printk/printk.c#L4062-L4080) `bootconsole [...] disabled`를 찍습니다. 이 줄이 마지막이라면 둘 중 하나입니다. 커널이 고른 정식 콘솔이 지금 보고 있는 UART가 아니거나, 콘솔을 바꾼 직후에 커널이 멈췄습니다. 반대로 커널 로그는 끝까지 나왔는데 `Warning: unable to open an initial console.`이 보이고 login이 없다면, `console=`의 이름에 맞는 장치가 하나도 없는 것입니다.

`bootconsole [...] disabled`에서 끊겼을 때의 두 경우는 앞에서처럼 `keep_bootcon` 인자로 가릅니다. 넣고 부팅했을 때 로그가 계속 이어지면 콘솔 이름이 문제이고, 같은 자리에서 멈추면 커널이 멈춘 것입니다. 콘솔이 제대로 바뀐 보드에서는 같은 줄이 두 번씩 나오므로 확인한 뒤에는 뺍니다.

## 중간에 멈출 때 — 끝나지 않은 함수를 찾습니다

로그가 잘 나오다가 어느 줄에서 멈추면, 그 줄이 아니라 **그다음에 하던 일**이 범인입니다. 문제는 다음 줄이 없으니 무엇을 하고 있었는지 모른다는 것입니다.

커널은 부팅하면서 드라이버와 하위 시스템의 초기화 함수를 차례로 부릅니다. 이 함수를 initcall이라고 하고, 커널에 넣은(`=y`) 드라이버의 probe도 대개 이 안에서 일어납니다. `initcall_debug`를 주면 함수를 부를 때와 끝날 때 한 줄씩 남깁니다.

```text
[    0.283749] calling  of_platform_default_populate_init+0x0/0x118 @ 1
[    0.329547] initcall of_platform_default_populate_init+0x0/0x118 returned 0 after 36000 usecs
```

정상이면 `calling`마다 `returned`가 짝을 이룹니다. 멈췄다면 마지막 `calling`에 짝이 없습니다. 그 함수가 끝나지 않은 것입니다. 위의 예는 DT를 읽어 장치를 만드는 함수이고, 이름이 `_driver_init`으로 끝나면 대개 드라이버입니다. 함수 이름을 커널 소스에서 찾아 어느 드라이버인지 확인하고, DT에서 그 장치의 클록과 전원을 봅니다. 꺼진 블록의 레지스터를 읽다가 멈추는 경우가 있기 때문입니다.

**`ignore_loglevel`을 꼭 함께 줍니다.** 이 줄들은 가장 낮은 등급(`KERN_DEBUG`)이라 평소에는 콘솔에 나오지 않습니다. 같은 커널에서 `initcall_debug`만 주면 `calling`이 1줄, 둘 다 주면 1,801줄이었습니다.

맨 처음 PSCI를 부르다 죽는 경우는 [Ch 9](/blog/embedded/bsp/chapter09-smp-bringup)에, 장치 하나만 붙지 않고 부팅은 계속되는 경우는 [Ch 12](/blog/embedded/bsp/chapter12-driver-add)에 있습니다.

## panic으로 끝날 때 — 메시지의 값을 읽습니다

panic은 커널이 더 갈 수 없어 스스로 멈춘 것입니다. 원인을 직접 말해 주므로 가장 쉬운 편입니다. 마지막의 `Kernel panic` 줄보다 **그 앞줄의 값**을 봅니다.

### root를 mount하지 못했습니다

`root=`를 주지 않고 부팅했습니다.

```text
[    0.603386] VFS: Cannot open root device "" or unknown-block(0,0): error -6
[    0.604370] Kernel panic - not syncing: VFS: Unable to mount root fs on unknown-block(0,0)
[    0.604734] CPU: 2 UID: 0 PID: 1 Comm: swapper/0 Not tainted 6.12.0 #1
[    0.604894] Hardware name: linux,dummy-virt (DT)
[    0.605068] Call trace:
...
[    0.606016]  mount_root_generic+0x1f8/0x2b0
[    0.606090]  mount_root+0x208/0x248
[    0.606150]  prepare_namespace+0x1d8/0x240
[    0.606214]  kernel_init_freeable+0x254/0x278
```

첫 줄의 따옴표 안이 커널이 받은 `root=` 값입니다. 여기서는 비어 있습니다. `-6`은 `ENXIO`(그런 장치가 없음)입니다. panic 줄은 어느 경우나 비슷하므로 앞줄로 가릅니다.

| panic의 앞줄 | 로그에 디스크가 보임 | 볼 곳 |
|---|---|---|
| `Cannot open root device ""` | 상관없음 | U-Boot의 `bootargs`, `append` 줄 |
| `Cannot open root device "..."` | 예 | 파티션 번호나 PARTUUID |
| `Cannot open root device "..."` | 아니요 | 저장 장치 드라이버가 `=y`인지, DT, `rootwait` |
| `No filesystem could mount root, tried: ...` | 예 | 그 파일 시스템의 드라이버가 `=y`인지, 파티션의 내용 |

"디스크가 보임"은 `mmcblk1: p1 p2`나 `vda: vda1 vda15` 같은 줄이 있다는 뜻입니다. 표의 마지막 줄은 장치를 열었지만 [아는 파일 시스템이 아니었다](https://github.com/torvalds/linux/blob/v6.12/init/do_mounts.c#L244-L250)는 뜻이고, `tried:` 뒤에 커널이 시도한 이름이 나옵니다. 어제까지 되던 보드라면 장치 번호가 바뀌었는지도 봅니다. `mmcblk1` 같은 번호는 장치를 찾은 순서에 따라 달라질 수 있어 `root=PARTUUID=...`로 적는 편이 안전합니다([Ch 17](/blog/embedded/bsp/chapter17-image-packaging)).

`rootwait`를 주면 장치가 나타날 때까지 끝없이 기다립니다. 그래서 드라이버가 없으면 panic 대신 `Waiting for root device ...`에서 멈춥니다. 원인은 같습니다. 빈 디스크를 주었을 때의 로그는 [Recipe 7-01](/blog/embedded/modern-recipes/part7-01-linux-boot-flow)에 있습니다.

### init을 실행하지 못했습니다

root는 mount됐지만 실행할 프로그램이 없는 경우입니다. `init=/sbin/nonexistent`를 줬습니다.

```text
[    0.694862] VFS: Mounted root (ext4 filesystem) readonly on device 254:1.
[    0.783406] Run /sbin/nonexistent as init process
[    0.786976] Kernel panic - not syncing: Requested init /sbin/nonexistent failed (error -2).
```

`-2`는 `ENOENT`(파일이 없음)입니다. 파일이 분명히 있는데 `-2`라면 그 프로그램이 쓰는 동적 링커가 rootfs에 없는지 봅니다. 다른 CPU용으로 빌드한 파일이면 `-8`(`ENOEXEC`)입니다. `init=`를 주지 않았을 때는 `/sbin/init`부터 `/bin/sh`까지 찾아보고 모두 실패하면 `No working init found.`로 끝납니다.

### Oops — PC를 소스 줄로

Oops는 커널 코드가 잘못된 주소나 명령을 만났을 때 남기는 기록입니다. `pc :` 줄이 문제가 난 자리입니다. `함수+오프셋/크기` 모양이라 그대로는 읽기 어렵습니다. 커널 소스에 든 `scripts/faddr2line`이 소스 줄로 바꿔 줍니다. Ch 9의 PSCI Oops에 써 본 결과입니다.

```text
$ ./scripts/faddr2line vmlinux __arm_smccc_hvc+0x4/0x30 __invoke_psci_fn_hvc+0x40/0x70
__arm_smccc_hvc+0x4/0x30:
__arm_smccc_hvc at arch/arm64/kernel/smccc-call.S:43

__invoke_psci_fn_hvc+0x40/0x70:
__invoke_psci_fn_hvc at drivers/firmware/psci/psci.c:120
```

`lr`은 마지막으로 부른 함수가 돌아갈 주소입니다. 대개 문제가 난 함수를 부른 자리이지만, 그 함수가 이미 다른 함수를 부르고 돌아온 뒤라면 자기 안의 주소일 수 있습니다. 부른 순서는 `Call trace`로 확인합니다.

인자의 `vmlinux`는 그 커널을 빌드할 때 함께 나온 파일이어야 합니다. 다시 빌드한 것을 쓰면 엉뚱한 줄이 나옵니다. 보드에 올린 이미지마다 `vmlinux`를 함께 보관합니다. 커널의 주소는 부팅마다 바뀔 수 있지만(KASLR, Kernel Address Space Layout Randomization), 함수의 시작에서 센 오프셋은 바뀌지 않아 이 방법은 그대로 됩니다. 모듈에서 난 Oops는 [커널 디버깅 Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops)에서 다룹니다.

## 글자가 깨질 때 — 어디서부터 깨지는지 봅니다

콘솔이 조용하지 않고 이상한 글자를 쏟는 경우입니다. QEMU의 가상 UART는 통신 속도를 흉내 내지 않아 재현할 수 없습니다. 대신 깨지기 시작하는 자리로 범위를 좁힙니다.

| 깨지는 자리 | 뜻 | 볼 곳 |
|---|---|---|
| 첫 글자부터 | PC와 보드의 속도나 전압이 다름 | 터미널의 115200 8N1, 어댑터의 전압과 GND, 보드의 오실레이터가 24 MHz인지 |
| U-Boot는 정상, 커널부터 | 케이블과 터미널은 맞음 | `console=ttymxc1,115200`의 속도, 커널이 UART에 주는 클록 |

U-Boot의 글자가 읽혔다면 케이블과 터미널은 더 볼 필요가 없습니다. 커널의 정식 드라이버는 DT의 클록 값으로 속도를 다시 계산합니다. 그 값이 실제와 다르면 `bootconsole ... disabled` 근처부터 글자가 깨집니다. 핀과 클록을 확인하는 방법은 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에 있습니다.

## login이 안 나올 때

`Run /sbin/init`까지 왔다면 커널은 끝났고 rootfs의 일입니다. 두 갈래입니다.

- **systemd의 글자가 나온다.** 마지막으로 시작한 서비스나 `A start job is running for ...` 줄이 기다리는 대상을 말해 줍니다. login만 없다면 `serial-getty@<콘솔>.service`의 이름이 콘솔과 같은지 봅니다.
- **아무 글자도 없다.** 커널 인자에 `init=/bin/sh`를 주고 부팅합니다. 셸이 뜨면 커널과 콘솔은 정상이고 init의 설정이 문제입니다.

셸까지 들어갔다면 커널이 실제로 받은 것을 확인합니다.

```bash
cat /proc/cmdline                          # arguments the kernel really got
tr -d '\0' < /proc/device-tree/model; echo # DT the kernel really got
dmesg -l err,warn                          # what the console may have hidden
```

`/proc/cmdline`이 U-Boot에서 넣은 `bootargs`와 다르면 셋을 봅니다. Ch 10의 부팅에서는 둘이 같았습니다.

- `extlinux.conf`의 `append` 줄이 `bootargs`를 덮어썼습니다.
- `bootargs`가 정의되지 않아 DTB의 `/chosen`에 [원래 적혀 있던 값](https://github.com/u-boot/u-boot/blob/v2024.04/boot/fdt_support.c#L311-L320)이 그대로 쓰였습니다.
- 커널을 `CONFIG_CMDLINE_FORCE`로 빌드해 [커널에 넣어 둔 값](https://github.com/torvalds/linux/blob/v6.12/drivers/of/fdt.c#L1061-L1072)만 씁니다.

`init=/bin/sh`로 들어왔다면 `/proc`이 아직 없으므로 `mount -t proc proc /proc`부터 합니다.

## 증상으로 찾기

앞의 갈래를 증상별로 모았습니다. 보드 앞에서는 이 표부터 봐도 됩니다.

| 보이는 것 | 먼저 할 일 |
|---|---|
| `Starting kernel ...` 뒤로 조용함 | `earlycon`에 주소까지 넣음 |
| `earlycon`을 넣어도 조용하고 60초 뒤 reset | DT에 `wdog1`이 켜져 있고 커널에 `CONFIG_IMX2_WDT=y`가 있는지부터. 둘 다 맞으면 읽은 바이트 수, DTB, 페이지 크기, DRAM |
| `earlycon`을 넣어도 조용하고 reset도 없음 | U-Boot 로그에 `WDT:   Started` 줄이 있는지부터. 있으면 `earlycon`과 `console=`의 이름, 기다리는 `root=` |
| `bootconsole ... disabled`에서 끊김 | `keep_bootcon`을 넣어 이어지는지 봄 |
| 중간에 멈추고 오류가 없음 | `initcall_debug ignore_loglevel` |
| `Unable to mount root fs` | 앞줄. `Cannot open root device`면 장치, `No filesystem could mount root`면 파일 시스템 |
| `Requested init ... failed` | 오류 번호. `-2`는 없음, `-8`은 다른 형식 |
| `Oops`나 `Internal error` | `pc`를 `faddr2line`으로 |
| 멈추는 자리가 부팅마다 다름 | DRAM([Ch 5](/blog/embedded/bsp/chapter05-ddr-params))과 전원 |

## 더 알아둘 규칙

<details>
<summary>콘솔을 두 곳에 띄우기</summary>

`console=`을 여러 번 적으면 커널 메시지는 모든 곳에 나오고, `/dev/console`은 [마지막에 적은 장치](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/serial-console.rst)가 됩니다. init과 서비스의 글자는 `/dev/console`로 나가므로 시리얼을 마지막에 둡니다.

```text
console=tty0 console=ttymxc1,115200
```

커널 로그는 시리얼에 다 나오는데 systemd의 글자만 없다면 이 순서가 거꾸로인지 봅니다.

</details>

<details>
<summary>조용한 부팅을 다시 해 보기: `wdboot.S`와 실행 명령</summary>

U-Boot 대신 쓴 프로그램입니다. watchdog에 쓰는 값 `0x773f`는 U-Boot의 드라이버가 60초로 켤 때와 같습니다.

```asm
/* wdboot.S: print a banner on UART2, start wdog1 with 60 s, jump to the kernel 2 MB above */
        .global _start
_start: b       1f                      /* arm64 Image header, so that qemu -kernel takes it */
        .word   0
        .quad   0                       /* text_offset */
        .quad   0x5000000               /* image_size: keeps initrd and DTB clear of the kernel */
        .quad   0xa                     /* flags: little endian, 4 KB pages, anywhere in DRAM */
        .quad   0, 0, 0
        .ascii  "ARM\x64"
        .word   0
1:      ldr     x1, =0x30890000         /* UART2 */
        mov     w2, #1                  /* UCR1: UARTEN */
        str     w2, [x1, #0x80]
        mov     w2, #0x4046             /* UCR2: IRTS | WS | TXEN | RXEN | SRST */
        str     w2, [x1, #0x84]
        adr     x3, msg
2:      ldrb    w4, [x3], #1
        cbz     w4, 3f
        str     w4, [x1, #0x40]         /* UTXD */
        b       2b
3:      ldr     x1, =0x30280000         /* wdog1 */
        mov     w2, #0x773f             /* WCR as imx_watchdog_init() writes it: (60 s / 0.5 s - 1) << 8 | bits */
        strh    w2, [x1]
        mov     w2, #0x5555
        strh    w2, [x1, #2]
        mov     w2, #0xaaaa
        strh    w2, [x1, #2]
        adr     x5, _start
        add     x5, x5, #0x200000
        br      x5                      /* x0 still holds the DTB address */
msg:    .asciz  "\r\n[wdboot] wdog1 started, 60 s\r\nStarting kernel ...\r\n\r\n"
        .balign 8
        .ltorg
```

initramfs의 `/init`입니다. BusyBox는 `/bin/busybox`에, 압축을 푼 `imx2_wdt.ko`는 `/mods`에 넣고, 빈 디렉터리 `/proc`, `/sys`, `/dev`도 만들어 둡니다. `/init`에 실행 권한을 주고, 그 디렉터리 안에서 `find . | cpio -o -H newc | gzip > ../initrd`로 묶습니다.

```sh
#!/bin/busybox sh
# PID 1: load the watchdog driver unless told not to, then stay alive
/bin/busybox --install -s /bin; export PATH=/bin
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev
grep -q nowdt /proc/cmdline || insmod /mods/imx2_wdt.ko
echo "init: up, watchdog0 state: $(cat /sys/class/watchdog/watchdog0/state 2>/dev/null || echo none)" > /dev/kmsg
while :; do sleep 30; echo "init: still running" > /dev/kmsg; done
```

커널은 압축하지 않은 `Image`이고, DTB는 같은 Debian 커널 패키지에 든 `imx8mp-evk.dtb`입니다. 화면은 UART2이고 UART1은 파일로 받습니다.

```bash
aarch64-elf-gcc -nostdlib -Wl,-Ttext=0 wdboot.S -o wdboot.elf
aarch64-elf-objcopy -O binary wdboot.elf wdboot.bin
truncate -s 2M wdboot.bin                       # the kernel starts at 2 MB
cat wdboot.bin Image > boot.img
qemu-system-aarch64 -M imx8mp-evk -m 1G -display none \
  -serial file:uart1.log -serial stdio \
  -kernel boot.img -dtb imx8mp-evk.dtb -initrd initrd \
  -append "console=ttymxc0,115200"
```

잘린 커널은 `Image`의 앞 20,000,000바이트만 이어 붙이고 앞의 `earlycon`도 주었습니다. panic은 `-initrd`를 뺐습니다. 모듈을 올리지 않은 경우는 인자에 `nowdt`를 더했습니다. `wdog1`을 끈 DTB는 `fdtput -t s imx8mp-evk.dtb /soc@0/bus@30000000/watchdog@30280000 status disabled`로 만들 수 있습니다.

</details>

<details>
<summary>멈춘 커널 안을 들여다보는 도구</summary>

아래 도구는 이 글에서 실행하지 않았습니다. 이름과 용도만 적습니다.

- **kgdb**: 시리얼로 gdb를 붙입니다. `kgdboc=ttymxc1,115200 kgdbwait`를 주면 커널이 부팅 중에 멈춰 gdb를 기다립니다. 쓰는 법은 [커널 디버깅 Ch 5](/blog/tools/debugging/kernel/chapter05-kdb-kgdb)에 있습니다.
- **부팅 중 ftrace**: `trace_event=`로 이벤트를, `ftrace=`로 추적기를 부팅 때부터 켭니다. 부팅이 끝난 뒤 읽으므로 끝까지 부팅하는 보드에서 느린 곳을 찾을 때 씁니다.
- **debugfs**: 부팅은 됐는데 장치가 이상할 때 `/sys/kernel/debug`에서 클록(`clk/clk_summary`), 전원(`regulator/regulator_summary`), 핀(`pinctrl/`), 붙지 못한 장치(`devices_deferred`)를 봅니다.
- **JTAG**: 콘솔도 watchdog도 단서를 주지 않을 때 코어를 세우고 지금 실행하는 주소를 읽습니다.

</details>

## 정리

- `earlycon`이 `bootconsole ... disabled`에서 끊기면 `keep_bootcon`을 더해 이어지는지 봅니다. 이어지면 콘솔 이름이 틀린 것입니다.
- 조용한 커널은 주소까지 적은 `earlycon`으로 보이게 합니다. 그래도 조용하면 watchdog의 reset으로 가르되, U-Boot가 watchdog을 켰는지, 커널에 드라이버가 들어 있는지, 커널의 DT에 켜져 있는지 먼저 봅니다.
- `Starting kernel ...`이 나왔다면 커널과 DTB의 표식은 `booti`가 이미 확인했습니다. 남은 것은 파일의 끝까지 읽었는지와 내용입니다.
- 중간에 멈추면 짝이 없는 `calling`을, panic이면 마지막 줄보다 앞줄의 값을 봅니다.
- 이미지마다 `vmlinux`를 보관해야 Oops를 소스 줄로 바꿀 수 있습니다.

## 다음 편 예고

[Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add)에서는 보드에 칩이 늘었을 때 드라이버를 새로 써야 하는지 판단하고, 부팅은 됐는데 붙지 않은 장치가 어디서 끊겼는지 추적합니다.

## 관련 항목

- [Ch 10: 첫 부팅 추적](/blog/embedded/bsp/chapter10-first-boot) — 정상 로그의 줄마다 무엇이 증명되는지
- [Ch 14: Thermal과 Watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog) — watchdog에 신호를 보내는 쪽이 바뀌는 과정
- [커널 디버깅 Ch 2: printk·dmesg](/blog/tools/debugging/kernel/chapter02-printk-dmesg) — 로그 등급과 콘솔에 나오는 조건
- [커널 디버깅 Ch 7: Panic·Oops 메시지 해석](/blog/tools/debugging/kernel/chapter07-panic-oops) — Oops의 나머지 줄 읽기
