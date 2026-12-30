---
title: "Device Tree 실전 — DTS·DTB·Overlay·Phandle 추적"
slug: "embedded/modern-recipes/part7-03-device-tree-basics"
date: 2026-04-16T09:02:00
description: "Device Tree에 노드를 적었는데 장치가 생기지 않거나 엉뚱한 드라이버가 붙는 이유를 찾습니다. QEMU 보드에 노드를 더해 노드가 장치가 되는 조건, reg와 phandle 읽는 법, 드라이버가 정해지는 순서를 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 77
tags: [recipes, device-tree, dts, dtb, overlay, linux]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **Device Tree에 노드를 적었다고 모두 장치가 되지는 않습니다.** 커널은 `compatible`이 있는 노드를 주로 루트와 `simple-bus` 바로 아래에서 찾아 장치로 만듭니다. 그다음에는 `compatible`에 맞는 드라이버 가운데 먼저 등록된 쪽이 장치를 가져갑니다.

## 어떤 문제를 푸는가

FPGA에 레지스터 블록을 하나 넣었습니다. Linux가 이 블록을 알게 하려고 디바이스 트리(DT, Device Tree)에 노드를 적고 부팅했습니다. DT는 보드에 어떤 장치가 어느 주소에 있는지 적은 파일입니다. 커널 코드와 따로 두므로, 보드가 달라져도 같은 커널에 이 파일만 바꿔 줍니다. 그런데 드라이버의 probe 로그가 나오지 않습니다. 오류도 없습니다.

I2C 센서라면 버스를 읽어 칩이 있는지라도 확인합니다. CPU 주소에 바로 붙은 블록은 그럴 방법이 없어, 커널은 DT에 적힌 것만 믿습니다. 잘못 적으면 조용히 건너뜁니다. **노드가 장치가 되고 드라이버가 붙기까지 어디서 멈췄는지 어떻게 알까요?**

QEMU의 `virt` 보드에 가상의 블록 `demo`를 더해 따라갑니다. 보드의 DT를 회로도에서 옮겨 적는 일은 [BSP Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)이, I2C 칩이 붙지 않을 때는 [BSP Ch 12](/blog/embedded/bsp/chapter12-driver-add)가 다룹니다. 커널은 Linux v6.12 arm64입니다.

## 노드 하나를 더해 부팅하기

DT는 세 가지 파일로 다룹니다.

| 파일 | 내용 |
|---|---|
| `.dts`, `.dtsi` | 사람이 쓰는 소스. `.dtsi`는 여러 보드가 함께 쓰는 부분 |
| `.dtb` | 컴파일한 결과. 부트로더가 메모리에 올리고 그 주소를 커널에 넘김 |
| `.dtbo` | 이미 있는 DTB에 덧붙이는 조각(overlay) |

QEMU에서는 가상 보드의 DTB를 파일로 받을 수 있습니다. 이것을 소스로 되돌려 고칩니다. `dtc`는 DT 컴파일러입니다.

```bash
qemu-system-aarch64 -M virt,dumpdtb=virt.dtb -cpu cortex-a57 -m 1G -nographic
dtc -q -I dtb -O dts -o virt.dts virt.dtb
cp virt.dts virt-demo.dts      # add the node below before the last };
dtc -q -I dts -O dtb -o virt-demo.dtb virt-demo.dts
```

`virt-demo.dts`의 마지막 `};` 앞에 이 노드를 넣습니다. `0x9100000`은 이 보드의 다른 장치가 쓰지 않는 주소입니다. 드라이버는 이 주소를 매핑만 하고 읽지 않습니다.

```dts
	demo@9100000 {
		compatible = "myco,demo-v2", "myco,demo";
		reg = <0x0 0x09100000 0x0 0x1000>;
		clock-frequency = <24000000>;
		label = "status";
		status = "okay";
	};
```

`-q`는 경고를 숨깁니다. 덤프한 DT에서만 나오는 경고 다섯 줄 때문에 붙였습니다. 직접 쓴 보드 파일에는 쓰지 않습니다. 셀 수가 틀렸을 때 알려 주는 것이 그 경고입니다.

### `reg`의 숫자는 부모가 정합니다

`reg`는 주소와 크기입니다. 32비트 숫자 하나를 셀(cell)이라고 하고, 몇 셀씩 쓸지는 **부모 노드**의 `#address-cells`와 `#size-cells`가 정합니다. `virt`의 루트는 둘 다 2라서 주소 두 셀, 크기 두 셀을 적었습니다. 자기 노드에 적은 `#address-cells`는 자기 자식에게 적용됩니다.

32비트 보드의 예제에서 `reg = <0x09100000 0x1000>;`을 그대로 옮기면 두 셀뿐입니다. `dtc`는 경고만 하고 DTB를 만듭니다.

```text
Warning (reg_format): /demo@9100000:reg: property has invalid length (8 bytes) (#address-cells == 2, #size-cells == 2)
```

## 어떤 노드가 장치가 되나

커널은 부팅할 때 트리를 훑어 노드마다 플랫폼 장치(platform device)를 만듭니다. 플랫폼 장치는 PCI나 USB처럼 스스로 자기를 알리지 못하는 장치를 담는 커널의 틀입니다. 규칙은 [`of_platform_bus_create()`](https://github.com/torvalds/linux/blob/v6.12/drivers/of/platform.c#L335-L394)에 있습니다.

1. `compatible`이 없으면 그 노드와 아래를 모두 건너뜁니다.
2. `status`가 없거나 `"okay"`, `"ok"`인 노드만 장치로 만듭니다.
3. 만든 노드의 `compatible`에 `simple-bus`나 `simple-mfd`가 있을 때만 그 아래로 내려갑니다.

예외가 있습니다. `/firmware` 아래의 노드, `/reserved-memory`의 `ramoops` 같은 몇 가지, `/chosen`의 `simple-framebuffer`는 커널이 [따로 찾아 장치로 만듭니다](https://github.com/torvalds/linux/blob/v6.12/drivers/of/platform.c#L563-L578). 아래의 `dtwalk.sh`는 이 가운데 `/firmware`만 압니다.

블록이 여러 개라면 FPGA 영역을 부모로 두고 안쪽 오프셋만 적는 편이 읽기 쉽습니다. 이때 셋째 규칙에 걸리기 쉽습니다.

```dts
	fpga@9200000 {
		compatible = "simple-bus";
		#address-cells = <1>;
		#size-cells = <1>;
		ranges = <0x0 0x0 0x09200000 0x10000>;	/* child 0x0 is CPU 0x09200000 */

		demo@0 {
			compatible = "myco,demo-v2", "myco,demo";
			reg = <0x0 0x1000>;
			clock-frequency = <24000000>;
		};
	};
```

`ranges`는 자식 주소를 부모 주소로 옮기는 표입니다. 자식의 주소, 부모의 주소, 크기 순서로 적습니다. 여기서는 1셀, 2셀, 1셀입니다. 값 없이 `ranges;`만 적으면 자식 주소가 곧 부모 주소라는 뜻이라 정상으로 계산됩니다. 속성이 아예 없는 것과는 다릅니다.

![루트 바로 아래의 demo@9100000은 9100000.demo가 되고, simple-bus인 fpga@9200000 아래의 demo@0은 9200000.demo가 된다. compatible이 myco,fpga인 fpga@9300000 아래의 demo@0은 장치도 로그도 없다](/images/blog/modern-recipes/diagrams/part7-03-node-to-device.svg)

`simple-bus`를 지우고 `myco,fpga`만 적으면 그림의 맨 아래가 됩니다. `fpga` 노드는 장치가 되지만 `demo@0`은 만들어지지 않습니다. 안쪽 장치를 만드는 일은 `myco,fpga`를 맡은 드라이버의 몫이라고 보기 때문입니다. I2C 센서가 I2C 컨트롤러 드라이버가 붙은 뒤에야 생기는 것과 같습니다.

### 장치 이름이 실수를 알려 줍니다

장치의 이름은 커널이 계산한 CPU 주소로 시작합니다. 그래서 이름만 봐도 `reg`와 `ranges`가 뜻대로 읽혔는지 알 수 있습니다.

아래 표에서 `status` 줄은 부팅해서 보았고 나머지는 커널 소스를 따라간 결과입니다.

| 잘못 적은 것 | `/sys/bus/platform/devices/` | 커널 로그 |
|---|---|---|
| 없음 | `9200000.demo` | 드라이버의 로그 |
| `status = "disabled"` | 없음 | 없음 |
| `compatible`을 빼거나 속성 이름을 틀림 | 없음 | 없음 |
| 부모가 `simple-bus`가 아님 | 부모만 있음 | 없음 |
| `simple-bus`에 `ranges`를 뺌 | `fpga@9200000:demo@0` | `invalid resource (null)` |
| 루트에서 `reg`를 두 셀로 적음 | `910000000001000.demo` | `invalid resource (null)` |
| `compatible`의 값을 틀림 | `9200000.demo`, `driver` 링크 없음 | 없음 |

아래 세 줄은 장치가 생긴다는 점이 위와 다릅니다. `ranges`가 없으면 CPU 주소를 계산하지 못해 노드 이름을 이어 붙입니다. 두 셀만 적으면 `0x09100000`과 `0x1000`을 이은 64비트 숫자를 주소로 읽습니다. 두 경우 모두 장치에 메모리 자원이 없어, 드라이버가 `devm_platform_ioremap_resource()`를 부를 때 `-EINVAL`로 끝납니다.

`status` 줄은 아래의 VM에서 확인했습니다. 나머지는 v6.12의 [`platform.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/of/platform.c), [`address.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/of/address.c), [`device.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/of/device.c#L288-L318)를 따라간 결과이고 부팅해서 보지는 않았습니다.

장치가 다른 곳에 생기는 노드도 있습니다. `compatible`에 `arm,primecell`이 있으면 AMBA 장치가 되어 `/sys/bus/amba/devices/`에 나옵니다. `virt`의 콘솔 `pl011@9000000`이 그렇습니다. 인터럽트 컨트롤러와 일부 클록은 더 일찍 처리되어 플랫폼 장치로 보이지 않을 수 있습니다.

### 부팅하기 전에 DTB에서 확인하기

위의 규칙은 조용히 건너뛰는 것이 문제이므로 PC에서 먼저 묻습니다. 이 스크립트는 노드까지 가는 길을 한 층씩 내려가며 규칙에 걸리는 곳을 찾습니다. `fdtget`은 `dtc`와 함께 설치됩니다.

```bash title="dtwalk.sh"
#!/bin/sh
# dtwalk.sh board.dtb /path/to/node - would v6.12 make a platform device for this node?
dtb=$1; path=$2; node= stop=0
fdtget -l "$dtb" "$path" >/dev/null || exit 2
get() { fdtget -d '' "$dtb" "$1" "$2" 2>/dev/null; }
bad() { echo "STOP  $1: $2"; stop=1; }

rest=${path#/}
while [ -n "$rest" ]; do
    node=$node/${rest%%/*}
    case $rest in */*) rest=${rest#*/} ;; *) rest= ;; esac
    [ "$node" = /firmware ] && [ -n "$rest" ] && continue   # v6.12 walks /firmware by itself
    compat=$(get "$node" compatible)
    status=$(get "$node" status)
    [ -n "$compat" ] || bad "$node" "no compatible, the walk skips it and everything below"
    case $status in ''|ok|okay) ;; *) bad "$node" "status is \"$status\"" ;; esac
    [ -n "$rest" ] || break
    [ -z "$compat" ] || case " $compat " in
        *" simple-bus "*|*" simple-mfd "*) ;;
        *) bad "$node" "not a simple-bus: only its own driver can add the nodes below" ;;
    esac
    fdtget -p "$dtb" "$node" | grep -qx ranges ||
        echo "WARN  $node: no ranges, the reg below it gives no CPU address"
done
case " $compat " in *" arm,primecell "*) [ $stop -eq 0 ] && echo "note  AMBA device: look in /sys/bus/amba/devices" ;; esac
[ $stop -eq 0 ] && echo "ok    $path: $compat"
exit $stop
```

`fpga` 노드를 네 가지로 바꾼 DTB에 물어본 결과입니다.

```text
$ sh dtwalk.sh good.dtb /fpga@9200000/demo@0
ok    /fpga@9200000/demo@0: myco,demo-v2 myco,demo
$ sh dtwalk.sh not-a-bus.dtb /fpga@9200000/demo@0
STOP  /fpga@9200000: not a simple-bus: only its own driver can add the nodes below
$ sh dtwalk.sh no-ranges.dtb /fpga@9200000/demo@0
WARN  /fpga@9200000: no ranges, the reg below it gives no CPU address
ok    /fpga@9200000/demo@0: myco,demo-v2 myco,demo
$ sh dtwalk.sh no-compatible.dtb /fpga@9200000/demo@0
STOP  /fpga@9200000: no compatible, the walk skips it and everything below
```

`ok`는 장치가 만들어진다는 뜻이고, 주소와 `compatible`의 값이 맞다는 뜻은 아닙니다. `reg`의 셀 수는 `dtc`의 경고가, 이름은 [BSP Ch 3의 스키마 검사](/blog/embedded/bsp/chapter03-device-tree-design#이름은-스키마-검사가-봅니다)가 봅니다.

## 어떤 드라이버가 가져가나

장치가 생기면 커널은 `compatible`을 드라이버의 표와 맞춰 봅니다. 앞에는 정확한 이름, 뒤에는 호환되는 이름을 적습니다. `demo`에 맞는 드라이버를 둘 만들어 누가 붙는지 봅니다. 하나는 `"myco,demo"`만, 다른 하나는 더 정확한 `"myco,demo-v2"`만 압니다.

```c
// SPDX-License-Identifier: GPL-2.0
#include <linux/module.h>
#include <linux/of.h>
#include <linux/platform_device.h>

static int demo_probe(struct platform_device *pdev)
{
	struct device_node *np = pdev->dev.of_node;
	const char *label = "(none)";
	void __iomem *base;
	u32 freq = 0;
	int ret;

	ret = of_property_read_u32(np, "clock-frequency", &freq);
	if (ret)
		return dev_err_probe(&pdev->dev, ret, "no clock-frequency\n");
	of_property_read_string(np, "label", &label);

	base = devm_platform_ioremap_resource(pdev, 0);
	if (IS_ERR(base))
		return PTR_ERR(base);

	dev_info(&pdev->dev, "%s: probed, clock-frequency=%u label=%s\n",
		 KBUILD_MODNAME, freq, label);
	return 0;
}

static const struct of_device_id demo_of_match[] = {
	{ .compatible = DEMO_COMPAT },
	{ }
};
MODULE_DEVICE_TABLE(of, demo_of_match);

static struct platform_driver demo_driver = {
	.probe = demo_probe,
	.driver = {
		.name = KBUILD_MODNAME,
		.of_match_table = demo_of_match,
	},
};
module_platform_driver(demo_driver);
MODULE_LICENSE("GPL");
```

`MODULE_DEVICE_TABLE`은 이 이름표를 모듈 파일에도 적어, 장치가 나타났을 때 udev가 맞는 모듈을 찾아 올리게 합니다. `devm_`으로 시작하는 함수로 얻은 자원은 드라이버가 떨어질 때 커널이 대신 풀어 줍니다. 그래서 이 드라이버에는 `remove`가 없습니다.

같은 내용을 `demo_generic.c`와 `demo_v2.c` 두 이름으로 저장하고, 이름표만 바꿔 빌드합니다.

```makefile
obj-m += demo_generic.o demo_v2.o
CFLAGS_demo_generic.o := -DDEMO_COMPAT='"myco,demo"'
CFLAGS_demo_v2.o      := -DDEMO_COMPAT='"myco,demo-v2"'
KDIR ?= /root/linux-6.12

all:
	$(MAKE) -C $(KDIR) M=$(PWD) modules
```

모듈 빌드는 [7-06](/blog/embedded/modern-recipes/part7-06-kernel-module), 커널 빌드는 [7-05](/blog/embedded/modern-recipes/part7-05-kernel-build)에 있습니다. busybox와 두 모듈을 담은 작은 루트 파일 시스템 `ird.cpio.gz`로 부팅합니다. 만드는 명령은 [7-01의 재현 절](/blog/embedded/modern-recipes/part7-01-linux-boot-flow#qemu-virt에서-커널-쪽-줄-재현하기)과 같고, 그 폴더에 `.ko` 파일 두 개를 더 넣습니다.

```bash
qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G -nographic -no-reboot \
  -kernel Image -dtb virt-demo.dtb -initrd ird.cpio.gz -append "console=ttyAMA0 quiet"
```

부팅한 뒤 모듈을 올리는 순서만 바꿔 두 번 확인했습니다.

```bash
insmod /demo_generic.ko; insmod /demo_v2.ko
basename $(readlink /sys/bus/platform/devices/9100000.demo/driver)
rmmod demo_v2; rmmod demo_generic
insmod /demo_v2.ko; insmod /demo_generic.ko
basename $(readlink /sys/bus/platform/devices/9100000.demo/driver)
```

| 올린 순서 | 붙은 드라이버 | 커널 로그 |
|---|---|---|
| `demo_generic` → `demo_v2` | `demo_generic` | `demo_generic: probed, clock-frequency=24000000 label=status` |
| `demo_v2` → `demo_generic` | `demo_v2` | `demo_v2: probed, clock-frequency=24000000 label=status` |

`compatible`의 첫 이름이 `myco,demo-v2`인데도 먼저 올린 `demo_generic`이 장치를 가져갔습니다. 앞쪽 이름이 이기는 것은 **드라이버 하나의 표 안에서** 고를 때입니다([`base.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/of/base.c#L291-L357)). 드라이버끼리는 비교하지 않습니다. 이미 주인이 있는 장치에는 나중에 온 드라이버의 probe를 부르지 않고, 로그도 남기지 않습니다([`dd.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L785-L786)).

회사에서 만든 드라이버가 붙지 않고 범용 드라이버가 붙어 있다면 이 경우입니다. `driver` 링크가 가리키는 이름부터 봅니다. 고치는 방법은 셋입니다.

- 두 이름을 한 드라이버의 표에 함께 넣습니다. 그러면 앞쪽 이름의 항목이 뽑힙니다.
- 범용 드라이버를 이 커널에서 끕니다. 다른 장치가 쓰지 않을 때만 가능합니다.
- 범용 드라이버로 동작하지 않는 하드웨어라면 `compatible`에서 범용 이름을 뺍니다. 호환된다는 말이 사실이 아니기 때문입니다.

두 모듈의 로드 순서에 기대는 방법은 커널 설정이 바뀌면 깨집니다.

### 드라이버가 맞는데 probe가 늦어질 때

`probed`가 나오지 않는데 이름은 맞다면 드라이버가 기다리는 중일 수 있습니다. `clocks`나 `gpios`가 가리키는 장치가 준비되지 않으면 커널은 probe를 미룹니다. `/sys/kernel/debug/devices_deferred`에서 이유를 보고, probe가 실패한 경우까지는 [7-08](/blog/embedded/modern-recipes/part7-08-platform-driver#로드-후-확인)에서 가릅니다.

핀 설정도 probe 앞에서 끝납니다. 노드에 `pinctrl-names = "default"`와 `pinctrl-0`이 있으면 [커널이 드라이버의 probe를 부르기 전에](https://github.com/torvalds/linux/blob/v6.12/drivers/base/dd.c#L636) 적용합니다. 드라이버에 핀 코드가 없는 이유입니다. 핀이 실제로 바뀌었는지는 [BSP Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에서 레지스터로 확인합니다.

## phandle을 거꾸로 따라가기

`clocks`가 가리키는 장치가 무엇인지 알려면 phandle을 읽어야 합니다. 소스에서는 `<&uart_clk>`처럼 이름으로 적지만, `dtc`가 대상 노드에 번호를 붙이고 그 번호로 바꿉니다. DTB를 되돌린 소스에는 번호만 남습니다. 앞에서 덤프한 `virt.dts`의 콘솔입니다.

```dts
	pl011@9000000 {
		clock-names = "uartclk", "apb_pclk";
		clocks = <0x8000 0x8000>;
		interrupts = <0x00 0x01 0x04>;
		reg = <0x00 0x9000000 0x00 0x1000>;
		compatible = "arm,pl011", "arm,primecell";
	};
```

`0x8000`이 누구인지는 같은 번호를 `phandle`로 가진 노드를 찾습니다.

```text
$ grep -B1 -A5 'phandle = <0x8000>' virt.dts
	apb-pclk {
		phandle = <0x8000>;
		clock-output-names = "clk24mhz";
		clock-frequency = <0x16e3600>;
		#clock-cells = <0x00>;
		compatible = "fixed-clock";
	};
```

24 MHz 고정 클록입니다. 번호 뒤에 숫자가 몇 개 더 붙는지는 **가리킨 노드**가 정합니다. 이 클록은 `#clock-cells`가 0이라 번호만 두 번 적혔습니다. GPIO 컨트롤러의 `#gpio-cells`가 2라면 번호 뒤에 핀 번호와 플래그가 붙어 세 셀이 하나입니다. 플래그는 높은 전압과 낮은 전압 가운데 어느 쪽이 켜짐인지를 적습니다.

인터럽트의 세 셀도 같은 방식으로 인터럽트 컨트롤러가 정합니다. `<0x00 0x01 0x04>`는 여러 코어가 함께 받는 인터럽트(SPI, Shared Peripheral Interrupt)의 1번, 높은 전압일 때 켜짐이라는 뜻입니다. SPI 버스와는 다른 말입니다. 매뉴얼의 번호에서 32를 빼야 하는 경우는 [BSP Ch 3](/blog/embedded/bsp/chapter03-device-tree-design#인터럽트-번호에-32를-더하지-않습니다)에 있습니다.

소스에 `GIC_SPI` 같은 이름을 쓰면 C 전처리기를 먼저 거쳐야 합니다. `dtc`에 바로 넣으면 `#include` 줄에서 `syntax error`로 멈춥니다. 커널의 `make dtbs`는 이 일을 대신 합니다.

## 커널이 받은 DT부터 확인합니다

지금까지의 확인은 커널이 그 DTB를 받았을 때만 뜻이 있습니다. 부트로더가 다른 파일을 읽었다면 아무리 고쳐도 그대로입니다. 부팅한 커널은 받은 트리를 `/proc/device-tree`에 폴더와 파일로 보여 줍니다. 앞의 VM에서 `demo` 노드를 본 결과입니다.

```text
--- compatible
myco,demo-v2
myco,demo
--- clock-frequency
00000000  01 6e 36 00                                       |.n6.|
00000004
```

문자열은 NUL로 나뉘어 있어 `tr '\0' '\n'`으로 풀었습니다. 숫자는 큰 자리 바이트가 먼저 나옵니다. `0x016e3600`은 24,000,000입니다. 트리 전체를 소스로 되돌리려면 `dtc -I fs -O dts /proc/device-tree`를 씁니다. `dtc`가 보드에 없으면 root 권한으로 `/sys/firmware/fdt`를 읽어 PC로 복사해 `dtwalk.sh`에 넣습니다. 부트로더가 고친 뒤 커널에 넘긴 DTB 파일입니다.

VM은 Debian 13 arm64에서 빌드한 v6.12 `defconfig` 커널과 QEMU 11.1.3이고, `dtwalk.sh`와 `dtc`의 경고는 PC의 dtc 1.8.1로 확인했습니다.

## 노드를 나중에 덧붙이려면 — overlay와 `-@`

옵션 보드처럼 있을 수도 없을 수도 있는 블록은 `.dtbo` 조각으로 떼어 놓습니다. 조각은 `&i2c1 { ... }`처럼 이름으로 자리를 가리키는데, 이름은 컴파일하면 사라집니다. 그래서 **받는 쪽 DTB**를 `dtc -@`로 컴파일해 이름표 `__symbols__`를 남깁니다. `fdtget -l base.dtb /`의 목록에 `__symbols__`가 없으면 조각을 붙일 수 없는 DTB입니다. 조각이 이름 대신 경로로 자리를 가리킬 때는 예외입니다.

합치는 곳은 부트로더나 빌드 단계입니다. U-Boot와 `fdtoverlay`로 적용하고 실패를 읽는 법은 [7-04](/blog/embedded/modern-recipes/part7-04-device-tree-overlay)에 있습니다. 합친 결과도 DTB이므로 `dtwalk.sh`로 똑같이 확인합니다.

## 정리

probe 로그가 나오지 않으면 이 순서로 봅니다.

| 확인할 것 | 다르면 |
|---|---|
| `/proc/device-tree`에 노드가 있나 | 부트로더가 읽는 DTB가 다름 |
| `/sys/bus/platform/devices/`에 장치가 있나 | `compatible`, `status`, 부모의 `simple-bus`. PC에서 `dtwalk.sh` |
| 장치 이름의 주소가 맞나 | `reg`의 셀 수, 부모의 `ranges` |
| `driver` 링크가 있나 | `compatible`의 값, 드라이버의 표, 모듈이 올라왔는지 |
| 링크가 내 드라이버를 가리키나 | 먼저 등록된 드라이버가 가져감 |

링크가 없는데 probe가 불린 로그는 있다면, 드라이버가 오류를 냈거나 다른 장치를 기다리는 것입니다([7-08](/blog/embedded/modern-recipes/part7-08-platform-driver#로드-후-확인)).

## 다음 편

[7-04: Device Tree Overlay](/blog/embedded/modern-recipes/part7-04-device-tree-overlay)에서는 보드의 DTB를 다시 만들지 않고 노드를 더하는 과정을 부트로더에서 따라 합니다.

## 관련 항목

- [7-02: U-Boot 활용](/blog/embedded/modern-recipes/part7-02-uboot-usage) — 고친 DTB를 네트워크로 받아 커널에 넘기는 방법
- [7-08: Platform 드라이버](/blog/embedded/modern-recipes/part7-08-platform-driver) — 붙은 드라이버가 probe에서 자원을 얻고 실패를 처리하는 방법
- [BSP Ch 3: Device Tree 설계](/blog/embedded/bsp/chapter03-device-tree-design) — 실제 SoC의 보드 파일을 회로도에서 옮겨 적는 방법
