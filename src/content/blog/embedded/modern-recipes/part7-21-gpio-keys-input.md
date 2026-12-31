---
title: "보드의 버튼에 드라이버가 필요할까 — gpio-keys와 evdev, 그리고 최소 input 드라이버"
slug: "embedded/modern-recipes/part7-21-gpio-keys-input"
date: 2026-12-31T11:50:00
description: "GPIO에 연결된 버튼은 드라이버를 새로 쓰지 않고 디바이스 트리의 gpio-keys로 입력 장치가 됩니다. 디바운스가 없을 때와 있을 때를 비교하고, 프로그램에서 읽는 법과 직접 써야 하는 경우의 최소 드라이버를 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 160
tags: [recipes, linux, input, gpio-keys, debounce]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **GPIO에 달린 버튼이라면 드라이버를 쓰지 않습니다.** 디바이스 트리에 `gpio-keys` 노드를 적으면 `/dev/input/event*`가 생깁니다. 버튼의 상태가 GPIO가 아닌 다른 곳에 있을 때만 input 드라이버를 쓰고, 그것도 100줄이 안 됩니다.

## 어떤 상황에서 쓰나

보드에 "확인" 버튼이 하나 있습니다. GPIO에 연결되어 있고 누르면 0이 됩니다. 떠오르는 방법은 셋입니다. 앱에서 7-20의 libgpiod로 핀을 읽거나, 인터럽트를 받는 문자 장치 드라이버를 쓰거나, 커널에 이미 있는 것을 씁니다.

버튼은 너무 흔해서 커널에 드라이버가 있습니다. 이름은 `gpio-keys`입니다. 핀을 읽고, 접점이 튀는 것을 거르고, 키보드와 같은 형식으로 알려 줍니다. 그래서 Qt 같은 화면 프로그램이나 `evtest`도 이 버튼을 키로 알아봅니다.

### 실습 환경

QEMU 11.2.0의 arm64 `virt`에 Debian 13, 커널 `6.12.123+deb13-arm64`를 올렸습니다. 버튼은 커널의 시험용 드라이버 [gpio-sim](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/gpio/gpio-sim.rst)이 만든 핀입니다. 스크립트가 핀을 1 ms 남짓 간격으로 올렸다 내려 접점이 튀는 모습을 흉내 냅니다. 실제 버튼이 얼마나 오래 튀는지는 이 실험으로 알 수 없고, 부품의 데이터시트와 오실로스코프로 확인합니다.

## 디바이스 트리에 적기

`&io`는 버튼이 연결된 GPIO 컨트롤러의 라벨입니다. 비교하려고 디바운스를 켠 버튼과 끈 버튼을 하나씩 만들었습니다.

```dts
	buttons {
		compatible = "gpio-keys";

		ok {
			label = "OK";
			gpios = <&io 3 1>;		/* 1: GPIO_ACTIVE_LOW */
			linux,code = <28>;		/* KEY_ENTER */
			debounce-interval = <20>;	/* ms */
		};
		raw {
			label = "RAW";
			gpios = <&io 4 1>;
			linux,code = <1>;		/* KEY_ESC */
			debounce-interval = <0>;
		};
	};
```

- `gpios`의 마지막 숫자는 극성입니다. 누르면 0이 되는 회로이므로 active low입니다. 이것이 틀리면 누를 때 "뗌", 뗄 때 "누름"이 옵니다.
- `linux,code`는 어떤 키로 보일지입니다. 번호는 [`input-event-codes.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/input-event-codes.h)에 있습니다.
- `debounce-interval`은 적지 않으면 [5 ms](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/input/gpio-keys.yaml#L75-L80)입니다.

실제 보드에서는 핀을 GPIO로 돌리는 pinctrl 설정과 풀업도 필요합니다. 부팅하면 장치가 생깁니다.

```text
$ cat /proc/bus/input/devices
N: Name="buttons"
S: Sysfs=/devices/platform/buttons/input/input6
H: Handlers=kbd event1
$ ls -l /dev/input/by-path
platform-buttons-event -> ../event1
```

`event1`의 번호는 부팅마다 달라질 수 있으므로 프로그램에는 `/dev/input/by-path/platform-buttons-event`를 넘깁니다. 아무것도 생기지 않았다면 커널 설정 `CONFIG_KEYBOARD_GPIO`와 `CONFIG_INPUT_EVDEV`, 그리고 `gpioinfo`에서 그 핀의 `consumer`를 봅니다.

`Handlers`의 `kbd`도 눈여겨봅니다. 이 버튼은 가상 콘솔의 키보드 노릇도 합니다. 화면에 로그인 창이 떠 있으면 `KEY_ENTER`가 거기에도 들어갑니다. 앱 혼자 받아야 하면 `EVIOCGRAB` ioctl로 독점합니다.

## 한 번 눌렀는데 여러 번

디바운스가 없는 버튼을 한 번 눌렀다 뗐습니다. 누를 때 세 번, 뗄 때 한 번 튀게 했습니다. 시각의 앞자리는 줄였습니다.

```text
14.905633 key 1 pressed
14.908548 key 1 released
14.911450 key 1 pressed
14.913757 key 1 released
14.915780 key 1 pressed
14.917937 key 1 released
14.920191 key 1 pressed
15.126207 key 1 released
15.129615 key 1 pressed
15.132140 key 1 released
```

누름이 다섯 번입니다. 메뉴라면 다섯 칸을 내려갑니다. 디바운스를 20 ms로 둔 버튼에 같은 일을 하면 이렇습니다.

```text
15.382673 key 28 pressed
15.579846 key 28 released
```

`gpio-keys`는 핀이 바뀔 때마다 타이머를 처음부터 다시 돌리고, 끝까지 조용했을 때 핀을 한 번 읽습니다([`gpio_keys_gpio_isr()`](https://github.com/torvalds/linux/blob/v6.12/drivers/input/keyboard/gpio_keys.c#L409-L444)). GPIO 컨트롤러에 디바운스 기능이 있으면 [그것을 먼저 씁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/input/keyboard/gpio_keys.c#L554-L560). 원리는 [6-08](/blog/embedded/modern-recipes/part6-08-software-timer)의 소프트웨어 타이머와 같습니다.

값은 버튼이 튀는 시간보다 길게 잡습니다. 대신 그만큼 늦게 알려 주고, 그보다 짧게 누른 것은 사라집니다. 4 ms짜리 누름을 열 번 넣었더니 20 ms 버튼은 하나도 알리지 않았습니다.

## 프로그램에서 읽기

`read()` 한 번에 사건 하나가 `struct input_event`로 옵니다. 종류(`type`), 키 번호(`code`), 값(`value`)이 들어 있고 값은 1이 누름, 0이 뗌, 2가 자동 반복입니다. 앞의 출력은 이 프로그램이 찍었습니다.

```c title="keymon.c"
/* keymon.c - print key events.  usage: keymon /dev/input/eventN */
#include <fcntl.h>
#include <linux/input.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	static const char *const what[] = { "released", "pressed", "repeat" };
	struct input_event ev;
	char name[64] = "?";
	int fd;

	if (argc != 2) {
		fprintf(stderr, "usage: %s /dev/input/eventN\n", argv[0]);
		return 2;
	}
	fd = open(argv[1], O_RDONLY);
	if (fd < 0) {
		perror(argv[1]);
		return 1;
	}
	ioctl(fd, EVIOCGNAME(sizeof(name)), name);
	printf("listening to \"%s\"\n", name);
	fflush(stdout);

	while (read(fd, &ev, sizeof(ev)) == sizeof(ev)) {
		if (ev.type != EV_KEY || ev.value < 0 || ev.value > 2)
			continue;		/* EV_SYN ends each report */
		printf("%lld.%06lld key %d %s\n",
		       (long long)ev.input_event_sec,
		       (long long)ev.input_event_usec, ev.code, what[ev.value]);
		fflush(stdout);
	}
	perror("read");
	return 1;
}
```

```bash
gcc -Wall -Wextra -O2 -o keymon keymon.c
sudo ./keymon /dev/input/by-path/platform-buttons-event
```

`evtest`도 같은 것을 보여 주므로 버튼만 확인할 때는 그것으로 충분합니다. 길게 누르기나 두 번 누르기는 커널이 아니라 여기서 시각의 차이로 판단합니다. `read()`가 오래 밀리면 커널이 사건을 버리고 `SYN_DROPPED`를 보냅니다. 누름 상태를 기억하는 프로그램이면 이때 [현재 상태를 다시 물어야](https://github.com/torvalds/linux/blob/v6.12/Documentation/input/event-codes.rst) 합니다. 위 예제에는 이 처리가 없습니다.

## 직접 써야 할 때

버튼이 FPGA의 레지스터 비트이거나 보조 마이크로컨트롤러에 I2C로 물어봐야 한다면 `gpio-keys`로는 안 됩니다. 이때도 문자 장치를 만들지 않고 input 드라이버를 씁니다. 그러면 앱은 버튼이 어디에 달렸는지 몰라도 됩니다.

가장 단순한 것은 20 ms마다 들여다보는 드라이버입니다. 핵심은 두 부분입니다.

```c
static void button_poll(struct input_dev *input)
{
	struct button *b = input_get_drvdata(input);
	int pressed = button_pressed(b);

	if (pressed < 0)
		return;				/* read failed: keep the old state */
	input_report_key(input, b->code, pressed);	/* repeats are ignored */
	input_sync(input);
}
```

```c
	input->name = "Polled button";
	input->id.bustype = BUS_HOST;
	input_set_capability(input, EV_KEY, b->code);	/* what we may report */
	input_set_drvdata(input, b);

	rc = input_setup_polling(input, button_poll);
	if (rc)
		return rc;
	input_set_poll_interval(input, 20);		/* ms */
	return input_register_device(input);		/* last: users may open it */
```

- 상태가 그대로면 `input_report_key()`가 알아서 무시하므로 이전 값을 기억하지 않아도 됩니다.
- `input_set_capability()`로 등록하지 않은 키는 알려도 버려집니다. "드라이버는 도는데 아무것도 안 온다"면 여기를 봅니다.
- 폴링은 누가 장치를 열었을 때만 돕니다. 다만 가상 콘솔이 있는 커널에서는 앞에서 본 `kbd`가 [장치를 열어 두므로](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/vt/keyboard.c#L1573-L1591) 앱이 없어도 계속 돕니다.
- 함수는 스레드에서 불리므로 I2C 읽기처럼 잠드는 일을 해도 됩니다.

같은 방법으로 튀는 버튼을 눌렀을 때 누름과 뗌이 한 번씩 나왔습니다. 20 ms마다 한 번만 보니 그 사이에 튄 것은 대부분 보이지 않습니다. 다만 읽는 순간이 튀는 중간에 걸리고 튀는 시간이 20 ms보다 길면 두 번으로 보일 수 있습니다. 짧은 누름도 놓칩니다. 앞의 4 ms짜리 열 번 가운데 하나만 잡았습니다.

예제는 시험하기 쉽게 GPIO를 읽습니다. `button_pressed()`를 `readl()`이나 regmap 읽기로 바꾸면 다른 하드웨어에 쓸 수 있습니다. 바꾼 버전은 돌려 보지 않았습니다. 장치가 인터럽트를 준다면 폴링 대신 threaded IRQ에서 같은 두 함수를 부릅니다.

## 무엇을 고를까

| 버튼의 상태가 있는 곳 | 쓸 것 |
|---|---|
| 인터럽트가 되는 GPIO | `gpio-keys` |
| 인터럽트가 안 되는 GPIO | `gpio-keys-polled`. `poll-interval`을 적습니다 |
| 행과 열로 엮은 키패드 | `gpio-matrix-keypad` |
| 저항으로 나눠 ADC 하나에 연결한 버튼들 | `adc-keys` |
| 레지스터, FPGA, 보조 MCU | 직접 쓰는 input 드라이버 |
| 누르는 것이 아니라 문 접점이나 센서 신호 | 앱에서 libgpiod로 읽습니다 |

2~4행의 드라이버는 v6.12의 [바인딩 문서](https://github.com/torvalds/linux/tree/v6.12/Documentation/devicetree/bindings/input)에서 확인했고 돌려 보지는 않았습니다. 버튼으로 잠든 보드를 깨우려면 `gpio-keys`의 노드에 `wakeup-source`를 적습니다. 그 핀이 절전 중에도 인터럽트를 낼 수 있는지는 SoC에 달렸습니다.

## 전체 드라이버

`obj-m += polled_button.o` 한 줄짜리 `Makefile`과 함께 빌드합니다. 디바이스 트리 노드는 다음과 같습니다. `compatible`의 `example`은 회사 이름이 들어갈 자리입니다.

```dts
	own-button {
		compatible = "example,polled-button";
		button-gpios = <&io 5 1>;
		linux,code = <57>;		/* KEY_SPACE */
	};
```

```bash
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo insmod polled_button.ko
sudo ./keymon /dev/input/by-path/platform-own-button-event
```

<details>
<summary>polled_button.c</summary>

```c title="polled_button.c"
// SPDX-License-Identifier: GPL-2.0
/* polled_button.c - the smallest input driver: look at a button every 20 ms */
#include <linux/gpio/consumer.h>
#include <linux/input.h>
#include <linux/mod_devicetable.h>
#include <linux/module.h>
#include <linux/platform_device.h>
#include <linux/property.h>

struct button {
	struct gpio_desc *gpio;
	u32 code;
};

/* Replace this function when the button is a bit in an FPGA register. */
static int button_pressed(struct button *b)
{
	return gpiod_get_value_cansleep(b->gpio);
}

static void button_poll(struct input_dev *input)
{
	struct button *b = input_get_drvdata(input);
	int pressed = button_pressed(b);

	if (pressed < 0)
		return;				/* read failed: keep the old state */
	input_report_key(input, b->code, pressed);	/* repeats are ignored */
	input_sync(input);
}

static int button_probe(struct platform_device *pdev)
{
	struct device *dev = &pdev->dev;
	struct input_dev *input;
	struct button *b;
	int rc;

	b = devm_kzalloc(dev, sizeof(*b), GFP_KERNEL);
	if (!b)
		return -ENOMEM;
	b->gpio = devm_gpiod_get(dev, "button", GPIOD_IN);
	if (IS_ERR(b->gpio))
		return dev_err_probe(dev, PTR_ERR(b->gpio), "no button gpio\n");
	rc = device_property_read_u32(dev, "linux,code", &b->code);
	if (rc)
		return dev_err_probe(dev, rc, "linux,code is missing\n");

	input = devm_input_allocate_device(dev);
	if (!input)
		return -ENOMEM;
	input->name = "Polled button";
	input->id.bustype = BUS_HOST;
	input_set_capability(input, EV_KEY, b->code);	/* what we may report */
	input_set_drvdata(input, b);

	rc = input_setup_polling(input, button_poll);
	if (rc)
		return rc;
	input_set_poll_interval(input, 20);		/* ms */
	return input_register_device(input);		/* last: users may open it */
}

static const struct of_device_id button_of_match[] = {
	{ .compatible = "example,polled-button" },
	{ }
};
MODULE_DEVICE_TABLE(of, button_of_match);

static struct platform_driver button_driver = {
	.probe  = button_probe,
	.driver = {
		.name           = "polled-button",
		.of_match_table = button_of_match,
	},
};
module_platform_driver(button_driver);
MODULE_DESCRIPTION("Minimal polled button");
MODULE_LICENSE("GPL");
```

</details>

## 정리

- GPIO 버튼은 디바이스 트리의 `gpio-keys` 노드로 끝냅니다. 극성과 `debounce-interval`을 맞춥니다.
- 앱은 `/dev/input/by-path/`로 장치를 찾아 `struct input_event`를 읽습니다.
- 디바운스 시간은 튀는 시간보다 길고, 놓치면 안 되는 짧은 누름보다 짧아야 합니다.
- 상태가 GPIO에 없을 때만 직접 쓰고, 그때도 문자 장치가 아니라 input 장치로 내보냅니다.

## 다음 편

8부의 [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)로 넘어갑니다.

## 관련 항목

- [6-08: 소프트웨어 타이머](/blog/embedded/modern-recipes/part6-08-software-timer) — 운영체제가 작은 보드에서 버튼 디바운스하기
- [7-08: Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver) — `probe()`와 디바이스 트리 매칭
- [7-03: 디바이스 트리 기초](/blog/embedded/modern-recipes/part7-03-device-tree-basics) — 노드를 추가하고 확인하기
