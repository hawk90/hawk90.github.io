---
title: "I2C 센서 드라이버 처음부터 쓰기 — regmap과 hwmon, 칩 없이 시험하기"
slug: "embedded/modern-recipes/part7-16-i2c-sensor-driver"
date: 2026-12-31T11:00:00
description: "Linux v6.12에 드라이버가 없는 온도 센서 STTS22H의 드라이버를 씁니다. 영하에서 틀리고 오류를 온도로 내보내는 첫 버전을 regmap과 hwmon으로 고치고, 칩 없이 i2c-stub으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 155
tags: [recipes, linux, i2c, regmap, hwmon]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **레지스터 접근은 regmap에, 사용자에게 보여 주는 일은 hwmon이나 IIO에 맡깁니다.** 드라이버에 남는 일은 칩이 맞는지 확인하고, 값을 정해진 단위로 바꾸고, 실패를 실패로 돌려주는 것입니다.

## 어떤 상황에서 쓰나

보드에 온도 센서가 하나 있는데 커널에 드라이버가 없습니다. 데이터시트를 보면 레지스터 몇 개를 읽는 것이 전부입니다. 앱에서 `/dev/i2c-1`을 열어 직접 읽을 수도 있습니다. 하지만 그러면 `sensors` 명령이나 모니터링 프로그램은 이 센서를 모르고, 온도가 필요한 프로그램마다 변환식을 따로 갖게 됩니다.

드라이버를 새로 쓰기 전에 정말 없는지부터 봅니다. 찾는 방법과, 있는 드라이버를 보드에 붙이는 방법은 [BSP Ch 12](/blog/embedded/bsp/chapter12-driver-add#드라이버를-새로-써야-하나)에 있습니다. 이 글은 없다고 확인한 다음의 이야기입니다.

예로 쓰는 칩은 ST의 온도 센서 STTS22H입니다. v6.12의 `drivers/`와 `Documentation/`에서 이름을 찾으면 나오지 않습니다. 필요한 레지스터는 넷입니다. 이름과 값은 [ST가 공개한 드라이버의 헤더](https://github.com/STMicroelectronics/stts22h-pid/blob/master/stts22h_reg.h)에서 옮겼습니다.

| 주소 | 이름 | 내용 |
|---|---|---|
| `0x01` | WHOAMI | 항상 `0xa0` |
| `0x04` | CTRL | 비트 2 연속 측정, 비트 3 주소 자동 증가, 비트 6 BDU |
| `0x06` | TEMP_L_OUT | 온도의 아래쪽 바이트 |
| `0x07` | TEMP_H_OUT | 온도의 위쪽 바이트. 합치면 부호 있는 16비트, 단위는 0.01 °C |

BDU(Block Data Update)는 두 바이트를 읽는 사이에 새 측정값이 끼어들지 못하게 하는 비트입니다.

## 첫 버전은 상온에서 잘 됩니다

처음 떠오르는 코드는 바이트 둘을 읽어 합치고, sysfs 파일을 하나 만드는 것입니다.

```c title="first.c"
// SPDX-License-Identifier: GPL-2.0
/* first.c - a first attempt. It builds without warnings and is wrong. */
#include <linux/i2c.h>
#include <linux/module.h>

static ssize_t temperature_show(struct device *dev,
				struct device_attribute *attr, char *buf)
{
	struct i2c_client *client = to_i2c_client(dev);
	int lo = i2c_smbus_read_byte_data(client, 0x06);
	int hi = i2c_smbus_read_byte_data(client, 0x07);
	int raw = (hi << 8) | lo;

	return sysfs_emit(buf, "%d.%02d C\n", raw / 100, raw % 100);
}
static DEVICE_ATTR_RO(temperature);
static struct attribute *first_attrs[] = { &dev_attr_temperature.attr, NULL };
ATTRIBUTE_GROUPS(first);

static int first_probe(struct i2c_client *client)
{
	i2c_smbus_write_byte_data(client, 0x04, 0x4c);
	return 0;
}

static const struct i2c_device_id first_id[] = { { "stts22h-first" }, { } };
MODULE_DEVICE_TABLE(i2c, first_id);

static struct i2c_driver first_driver = {
	.driver   = { .name = "stts22h-first", .dev_groups = first_groups },
	.probe    = first_probe,
	.id_table = first_id,
};
module_i2c_driver(first_driver);
MODULE_DESCRIPTION("First attempt");
MODULE_LICENSE("GPL");
```

23.45 °C, -5.25 °C, 전송 실패를 차례로 만들어 읽었습니다. 만드는 방법은 [아래](#칩-없이-시험하기)에 있습니다.

```text
$ cat /sys/bus/i2c/devices/i2c-0/0-003f/temperature
23.45 C
$ cat /sys/bus/i2c/devices/i2c-0/0-003f/temperature
650.11 C
$ cat /sys/bus/i2c/devices/i2c-0/0-003f/temperature
0.-6 C
```

둘째는 -5.25 °C입니다. 16비트 값의 부호를 `int`로 옮기면서 잃었습니다. 셋째는 온도가 아니라 **오류 번호**입니다. `i2c_smbus_read_byte_data()`는 실패하면 음수를 돌려주는데, `-ENXIO`인 -6을 그대로 계산에 넣었습니다. 세 번 모두 `cat`은 성공으로 끝났습니다. 부호만 고치고 계산해 보면 셋째는 `-0.06`이라 더 그럴듯해집니다.

문제가 하나 더 있습니다. `temperature`라는 파일 이름과 `23.45 C`라는 형식은 이 드라이버만의 약속입니다. 읽는 쪽도 따로 만들어야 합니다.

## 고친 드라이버

레지스터는 regmap으로 읽고, 값은 hwmon으로 내보냅니다. 파일 하나로 끝납니다.

```c title="stts22h.c"
// SPDX-License-Identifier: GPL-2.0
/* stts22h.c - hwmon driver for the ST STTS22H temperature sensor */
#include <linux/bits.h>
#include <linux/hwmon.h>
#include <linux/i2c.h>
#include <linux/mod_devicetable.h>
#include <linux/module.h>
#include <linux/regmap.h>

#define STTS22H_WHOAMI		0x01
#define STTS22H_ID		0xa0
#define STTS22H_CTRL		0x04
#define STTS22H_CTRL_FREERUN	BIT(2)	/* keep converting */
#define STTS22H_CTRL_ADD_INC	BIT(3)	/* next byte = next register */
#define STTS22H_CTRL_BDU	BIT(6)	/* hold both bytes of one sample */
#define STTS22H_TEMP_L		0x06	/* 0x06 low, 0x07 high, signed, 0.01 C */

static int stts22h_read(struct device *dev, enum hwmon_sensor_types type,
			u32 attr, int channel, long *val)
{
	struct regmap *map = dev_get_drvdata(dev);
	__le16 raw;
	int rc;

	if (type != hwmon_temp || attr != hwmon_temp_input)
		return -EOPNOTSUPP;

	rc = regmap_bulk_read(map, STTS22H_TEMP_L, &raw, sizeof(raw));
	if (rc)
		return rc;			/* read() in user space fails too */
	*val = (s16)le16_to_cpu(raw) * 10;	/* hwmon wants millidegrees */
	return 0;
}

static umode_t stts22h_is_visible(const void *data, enum hwmon_sensor_types type,
				  u32 attr, int channel)
{
	return type == hwmon_temp && attr == hwmon_temp_input ? 0444 : 0;
}

static const struct hwmon_channel_info * const stts22h_channels[] = {
	HWMON_CHANNEL_INFO(temp, HWMON_T_INPUT),
	NULL
};

static const struct hwmon_ops stts22h_ops = {
	.is_visible = stts22h_is_visible,
	.read       = stts22h_read,
};

static const struct hwmon_chip_info stts22h_chip = {
	.ops  = &stts22h_ops,
	.info = stts22h_channels,
};

static const struct regmap_config stts22h_regmap = {
	.reg_bits     = 8,
	.val_bits     = 8,
	.max_register = 0x07,
};

static int stts22h_probe(struct i2c_client *client)
{
	struct device *dev = &client->dev;
	struct device *hwmon;
	struct regmap *map;
	unsigned int id;
	int rc;

	map = devm_regmap_init_i2c(client, &stts22h_regmap);
	if (IS_ERR(map))
		return dev_err_probe(dev, PTR_ERR(map), "regmap\n");

	rc = regmap_read(map, STTS22H_WHOAMI, &id);
	if (rc)
		return dev_err_probe(dev, rc, "cannot read the chip id\n");
	if (id != STTS22H_ID)
		return dev_err_probe(dev, -ENODEV, "chip id 0x%02x, expected 0x%02x\n",
				     id, STTS22H_ID);

	rc = regmap_write(map, STTS22H_CTRL, STTS22H_CTRL_FREERUN |
			  STTS22H_CTRL_ADD_INC | STTS22H_CTRL_BDU);
	if (rc)
		return dev_err_probe(dev, rc, "cannot start conversions\n");

	hwmon = devm_hwmon_device_register_with_info(dev, "stts22h", map,
						     &stts22h_chip, NULL);
	return PTR_ERR_OR_ZERO(hwmon);
}

static const struct i2c_device_id stts22h_id[] = {
	{ "stts22h" },
	{ }
};
MODULE_DEVICE_TABLE(i2c, stts22h_id);

static const struct of_device_id stts22h_of_match[] = {
	{ .compatible = "st,stts22h" },
	{ }
};
MODULE_DEVICE_TABLE(of, stts22h_of_match);

static struct i2c_driver stts22h_driver = {
	.driver = {
		.name = "stts22h",
		.of_match_table = stts22h_of_match,
	},
	.probe    = stts22h_probe,
	.id_table = stts22h_id,
};
module_i2c_driver(stts22h_driver);
MODULE_DESCRIPTION("ST STTS22H temperature sensor");
MODULE_LICENSE("GPL");
```

첫 버전과 달라진 곳은 다음과 같습니다.

- **칩을 먼저 확인합니다.** WHOAMI가 `0xa0`이 아니면 `probe()`가 이유를 남기고 실패합니다. 주소를 잘못 적었거나 다른 칩이 실장된 보드를 여기서 거릅니다.
- **두 바이트를 한 번에 읽습니다.** `regmap_bulk_read()`가 `0x06`부터 두 바이트를 채웁니다. 순서는 `__le16`으로 적고, `s16`으로 바꿔 부호를 살립니다.
- **오류를 그대로 돌려줍니다.** `stts22h_read()`가 음수를 돌려주면 hwmon은 사용자의 `read()`를 그 오류로 끝냅니다. 여기서 로그는 찍지 않습니다. 프로그램이 1초마다 읽으면 로그가 그만큼 쌓이기 때문이고, [hwmon의 패치 안내](https://github.com/torvalds/linux/blob/v6.12/Documentation/hwmon/submitting-patches.rst)도 오류 코드로 알리라고 적었습니다.
- **단위는 hwmon이 정한 대로 씁니다.** 온도는 1/1000 °C입니다([`sysfs-class-hwmon`](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-class-hwmon)). 칩의 단위가 0.01 °C이므로 10을 곱합니다.
- **표가 둘입니다.** `of_device_id`는 디바이스 트리의 `compatible`로, `i2c_device_id`는 이름으로 장치를 만났을 때 씁니다. 아래 시험은 뒤쪽 길로 붙습니다.

regmap을 쓰는 이득은 디버깅에서도 나옵니다. debugfs에 레지스터를 모두 보여 주는 파일이 저절로 생깁니다.

```text
# cat /sys/kernel/debug/regmap/0-003f/registers
0: 00
1: a0
2: 00
3: 00
4: 4c
5: 00
6: ff
7: ff
```

`4: 4c`는 `probe()`가 CTRL에 쓴 값입니다. 읽으면 지워지는 레지스터가 있는 칩이라면 이 파일을 읽는 것만으로 상태가 바뀝니다. 그런 레지스터는 `regmap_config`의 `precious_reg`로 표시합니다.

## 칩 없이 시험하기

커널에는 SMBus 칩을 흉내 내는 모듈 `i2c-stub`이 있습니다. 정한 주소에 256칸짜리 레지스터를 만들어 주고, 쓴 값을 그대로 돌려줍니다([문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/i2c/i2c-stub.rst)).

Debian 13의 arm64 커널에는 이 모듈이 빠져 있습니다(`# CONFIG_I2C_STUB is not set`). 파일 하나짜리라서 소스를 받아 함께 빌드하면 됩니다.

```bash
sudo apt install build-essential linux-headers-$(uname -r) i2c-tools lm-sensors
wget https://raw.githubusercontent.com/torvalds/linux/v6.12/drivers/i2c/i2c-stub.c
echo 'obj-m += stts22h.o first.o i2c-stub.o i2c_fail.o' > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
```

`i2c_fail.c`는 [이 절의 끝](#전송-실패를-만드는-모듈)에 있습니다. 버스를 만들고, 칩의 ID와 온도를 채운 뒤, 장치가 있다고 알립니다.

```bash
sudo modprobe i2c-dev
sudo insmod i2c-stub.ko chip_addr=0x3f
sudo insmod stts22h.ko
i2cdetect -l                              # find "SMBus stub driver"
N=0                                       # its bus number
sudo i2cset -y $N 0x3f 0x01 0xa0          # WHOAMI
sudo i2cset -y $N 0x3f 0x06 0xf3          # -525 = 0xfdf3, low byte
sudo i2cset -y $N 0x3f 0x07 0xfd          # high byte
echo stts22h 0x3f | sudo tee /sys/bus/i2c/devices/i2c-$N/new_device
cat /sys/bus/i2c/devices/$N-003f/hwmon/hwmon*/temp1_input
sensors 'stts22h-*'
```

> ⚠️ `N`에는 `i2cdetect -l`에서 `SMBus stub driver`라고 나온 버스만 넣습니다. 다른 번호를 넣으면 실제 칩의 레지스터에 씁니다.

```text
-5250
stts22h-i2c-0-3f
Adapter: SMBus stub driver
temp1:         -5.2°C
```

따로 만든 것이 없는데 `sensors`가 값을 읽습니다. 표준 인터페이스에 올린 결과입니다. 붙은 뒤에 온도를 바꾸려면 `i2cset`에 `-f`를 더합니다. 드라이버가 쓰는 주소는 기본으로 막혀 있습니다.

전송이 실패하게 만들고 다시 읽으면 이번에는 `cat`이 실패로 끝납니다.

```text
$ cat .../hwmon/hwmon0/temp1_input
cat: .../hwmon/hwmon0/temp1_input: No such device or address
$ sensors 'stts22h-*'
temp1:            N/A
```

칩을 채우지 않은 버스에 붙이면 `probe()`가 이렇게 말합니다.

```text
stts22h 0-003f: error -ENODEV: chip id 0x00, expected 0xa0
i2c i2c-0: new_device: Instantiated device stts22h at 0x3f
```

둘째 줄에 속지 않습니다. `Instantiated device`는 장치 이름을 등록했다는 뜻이고, 드라이버가 붙었다는 뜻은 아닙니다. 붙었는지는 `hwmon` 폴더가 생겼는지로 봅니다.

### 전송 실패를 만드는 모듈

`i2c-stub`은 있는 주소에는 늘 성공합니다. 그래서 `i2c_smbus_xfer()`의 입구에 kprobe를 걸어 정한 주소만 실패하게 했습니다. arm64용이고, 시험할 때만 올립니다.

<details>
<summary>i2c_fail.c 전체</summary>

```c title="i2c_fail.c"
// SPDX-License-Identifier: GPL-2.0
/* i2c_fail.c - TEST ONLY: while loaded, every SMBus transfer to one address fails */
#include <linux/i2c.h>
#include <linux/kprobes.h>
#include <linux/module.h>
#include <linux/ptrace.h>

static ushort addr = 0x3f;
module_param(addr, ushort, 0444);
static int err = -ENXIO;
module_param(err, int, 0444);

/* arm64: x0 = adapter, w1 = address. Return to the caller with err. */
static int fail_pre(struct kprobe *p, struct pt_regs *regs)
{
	if ((u16)regs->regs[1] != addr)
		return 0;
	regs->regs[0] = (unsigned long)(long)err;
	instruction_pointer_set(regs, regs->regs[30]);
	return 1;			/* the function body is skipped */
}

static struct kprobe kp = {
	.symbol_name = "i2c_smbus_xfer",
	.pre_handler = fail_pre,
};

static int __init fail_init(void)
{
	return register_kprobe(&kp);
}

static void __exit fail_exit(void)
{
	unregister_kprobe(&kp);
}
module_init(fail_init);
module_exit(fail_exit);
MODULE_DESCRIPTION("Make SMBus transfers fail, for testing error paths");
MODULE_LICENSE("GPL");
```

</details>

```bash
sudo insmod i2c_fail.ko      # every transfer to 0x3f now returns -ENXIO
sudo rmmod i2c_fail          # back to normal
```

첫 버전을 직접 보려면 `echo 0x3f | sudo tee /sys/bus/i2c/devices/i2c-$N/delete_device`로 장치를 지우고, `first.ko`를 올린 뒤 `stts22h-first`라는 이름으로 다시 만듭니다.

### 이 시험이 보여 주지 않는 것

실험은 Debian 13 arm64 VM(커널 `6.12.123+deb13-arm64`)에서 했습니다. **실제 STTS22H에는 붙여 보지 않았습니다.** `i2c-stub`은 레지스터 값만 돌려주므로 다음은 보드에서 따로 확인합니다.

- CTRL에 쓴 값으로 측정이 정말 시작되는지, 첫 값이 나오기까지 얼마나 걸리는지
- BDU와 주소 자동 증가가 데이터시트대로 동작하는지
- pull-up 저항, 버스 속도, 주소 핀의 배선

## 보드에 붙일 때

디바이스 트리에는 센서가 달린 버스 아래에 노드를 씁니다. 주소는 ADDR 핀의 연결에 따라 `0x38`, `0x3c`, `0x3e`, `0x3f` 가운데 하나입니다.

```dts
&i2c1 {
	temperature-sensor@3f {
		compatible = "st,stts22h";
		reg = <0x3f>;
	};
};
```

칩이 없는 GPIO I2C 버스에 같은 노드를 두고 부팅해 보니 드라이버가 `compatible`로 붙어 `probe()`까지 왔고, 답하는 칩이 없어 `error -ENXIO: cannot read the chip id`로 끝났습니다. 보드에서 이 줄을 보면 노드와 드라이버는 맞고, 주소나 배선, 센서의 전원을 볼 차례입니다.

## hwmon과 IIO 가운데 고르기

[IIO의 소개 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/iio/intro.rst)는 hwmon을 "시스템 자신을 감시하고 제어하는, 샘플 속도가 낮은 센서"를 위한 것으로 설명합니다. 두 영역이 겹친다는 것도 인정합니다. 질문은 센서의 종류보다 쓰임입니다.

| 이 값으로 무엇을 하나 | 선택 |
|---|---|
| 보드나 칩의 온도, 전압, 팬을 감시한다 | hwmon |
| 가속도, 조도, 압력처럼 바깥을 측정한다 | IIO |
| 일정한 간격으로 많은 샘플을 모아 읽는다 | IIO의 buffer |

온도 센서는 양쪽에 다 있습니다. STTS22H를 보드 과열 감시에 쓰면 hwmon이고, 실내 온도를 재는 제품이면 IIO가 어울립니다. 메인라인에 보낼 생각이면 코드를 다 쓰기 전에 메일링 리스트에 먼저 묻습니다.

## 정리

- 상온에서 맞는 값은 시험의 시작입니다. 영하의 값과 전송 실패를 꼭 넣어 봅니다.
- 실패는 오류 코드로 돌려줍니다. 0이나 그럴듯한 숫자로 바꾸면 읽는 쪽이 알 방법이 없습니다.
- 파일 이름과 단위를 새로 정하지 않고 hwmon이나 IIO를 따르면 기존 도구가 그대로 읽습니다.
- `i2c-stub`으로 변환과 오류 처리를 확인하고, 시간과 배선은 실제 칩으로 확인합니다.

## 다음 편

8부로 넘어가 [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)에서 메모리 관리를 다룹니다.

## 관련 항목

- [BSP Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 있는 드라이버를 보드에 붙이고, 안 붙는 이유를 찾는 순서
- [7-08: Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver) — I2C가 아니라 SoC 안의 장치일 때
- [7-12: sysfs](/blog/embedded/modern-recipes/part7-12-sysfs) — 표준 인터페이스에 없는 값을 파일로 내보낼 때
