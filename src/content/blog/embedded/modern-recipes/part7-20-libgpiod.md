---
title: "셸과 C에서 GPIO 켜고 읽기 — sysfs 대신 libgpiod 2"
slug: "embedded/modern-recipes/part7-20-libgpiod"
date: 2026-12-31T11:40:00
description: "sysfs의 GPIO 번호 대신 문자 장치와 libgpiod 2로 핀을 이름으로 찾아 켜고, 읽고, 변화를 기다립니다. 프로그램이 끝나면 값이 바뀌는 이유와 'Device or resource busy'의 주인을 찾는 방법을 gpio-sim에서 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 159
tags: [recipes, linux, gpio, libgpiod, userspace]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **GPIO는 번호가 아니라 이름으로 찾고, 쓰는 동안 계속 쥐고 있습니다.** `gpioset`이나 내 프로그램이 끝나면 그 핀의 값은 더 이상 보장되지 않습니다. `Device or resource busy`가 나오면 `gpioinfo`로 지금 누가 쥐고 있는지 봅니다.

## 어떤 상황에서 쓰나

새 보드의 릴레이를 켜 보려고 인터넷에서 찾은 명령을 넣었습니다.

```text
$ echo 17 > /sys/class/gpio/export
echo: write error: Invalid argument
```

예전 글에 나오는 `/sys/class/gpio`는 칩마다 붙는 전역 번호를 씁니다. 이 번호는 커널과 드라이버가 올라오는 순서에 따라 달라집니다. 실습 환경에서는 첫 칩이 512번에서 시작했으므로 17번 핀은 없습니다. 이 방식은 [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/userspace-api/gpio/sysfs.rst)에 폐기 예정으로 적혀 있고, 커널 설정에 따라 폴더 자체가 없을 수도 있습니다.

지금은 칩마다 하나씩 있는 `/dev/gpiochipN`을 씁니다. 직접 `ioctl()`을 부르는 대신 libgpiod를 쓰면 셸 명령과 C 함수가 함께 옵니다. 핀의 전기적인 성질은 [1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals)에서 다뤘습니다.

### 실습 환경

QEMU 11.2.0의 arm64 `virt`, Debian 13, 커널 `6.12.123+deb13-arm64`, libgpiod 2.2.1입니다. 이 보드에는 PL061이라는 GPIO 컨트롤러 모델이 있습니다. 여기에 커널의 시험용 드라이버 [gpio-sim](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/gpio/gpio-sim.rst)으로 가상의 칩을 하나 더 만들었습니다. 입력 핀에 걸리는 전압은 `pull` 파일로 정합니다. Debian 커널에는 gpio-sim이 꺼져 있어서 v6.12 소스를 모듈로 빌드했습니다. 함께 쓰이는 `irq_sim.c`에는 모듈이 부를 수 없는 `irq_to_desc()`가 있어, 이 호출을 `generic_handle_irq()`로 바꾸고 `MODULE_LICENSE`를 넣었습니다. 실제 핀은 쓰지 않았고, 뒤에 나오는 `gpioset --daemonize`와 `gpio-hog`는 실행하지 않았습니다.

전압, 전류, 풀업 저항은 여기서 볼 수 없습니다.

> ⚠️ 실제 보드에서 모르는 핀을 출력으로 바꾸지 않습니다. 다른 칩이 구동하는 핀이면 두 출력이 부딪칩니다. 전원이나 리셋에 연결된 핀이면 보드가 꺼집니다. 회로도에서 먼저 확인합니다.

## 셸에서

먼저 칩과 핀을 봅니다. 출력에서 쓰지 않는 핀은 줄였습니다.

```text
$ gpiodetect
gpiochip0 [9030000.pl061] (8 lines)
gpiochip1 [board-io] (8 lines)
$ gpioinfo
gpiochip0 - 8 lines:
	line   3:	unnamed         	input consumer=GPIO Key Poweroff
gpiochip1 - 8 lines:
	line   0:	"LED_STAT"      	input
	line   1:	"RELAY"         	input
	line   2:	"DOOR"          	input
	line   3:	"KEY_OK"        	input active-low consumer="OK"
```

따옴표 안의 이름은 디바이스 트리의 `gpio-line-names`에서 옵니다. 이름이 있으면 어느 칩의 몇 번인지 몰라도 됩니다.

```text
$ gpioget DOOR
"DOOR"=inactive
$ gpioget NOPE
gpioget: cannot find line 'NOPE'
```

이름이 없는 핀은 `gpioget -c gpiochip0 0`처럼 칩과 번호로 부릅니다. 다만 `gpiochip0`의 `0`도 부팅마다 같다는 보장이 없습니다. 제품이라면 디바이스 트리에 이름을 붙입니다.

libgpiod 1.x를 쓰던 스크립트는 고쳐야 합니다. `gpioset gpiochip1 1=1`이라고 쓰던 것이 2.x에서는 `gpioset -c gpiochip1 1=1` 또는 `gpioset RELAY=1`입니다.

## 켰는데 꺼진다

릴레이를 켭니다. `gpioset`은 끝나지 않고 멈춰 있습니다. 고장이 아니라 핀을 쥐고 있는 것입니다. 다른 터미널에서 본 모습입니다.

```text
$ gpioinfo RELAY
gpiochip1 1	"RELAY"         	output consumer="gpioset"
$ cat /sys/devices/platform/board-io/gpiochip1/sim_gpio1/value
1
```

`Ctrl-C`로 끝내고 다시 보면 0입니다. 값을 쓰고 바로 끝내는 `gpioset -t0 RELAY=1`도 오류 없이 끝나지만 결과는 0입니다. 그런데 같은 일을 PL061의 0번 핀에 하면 1이 남습니다.

```text
$ gpioset -t0 -c gpiochip0 0=1
$ gpioget -a -c gpiochip0 0
"0"=active
```

`-a`는 방향을 바꾸지 않고 읽으라는 뜻입니다. 둘 다 맞는 동작입니다. 커널이 약속하는 것은 핀을 쥐고 있는 동안뿐이고, 놓은 뒤에는 "기본 상태로 돌아갈 수도 있다"고 [문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/userspace-api/gpio/gpio-v2-get-line-ioctl.rst)에 적혀 있습니다. 어떻게 되는지는 칩의 드라이버에 달렸습니다. **내 보드에서 남는다고 거기에 기대면 커널이나 칩이 바뀔 때 깨집니다.**

값이 계속 유지되어야 하면 이렇게 고릅니다.

- 시험할 때는 `gpioset`을 켜 두거나 `gpioset --daemonize RELAY=1`로 뒤에 남겨 둡니다.
- 프로그램이 제어하는 핀이면 그 프로그램이 살아 있는 동안 쥐고 있습니다.
- 부팅부터 늘 같은 값이어야 하는 핀이면 디바이스 트리의 [`gpio-hog`](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/gpio/gpio.txt#L198-L239)로 커널이 쥐게 합니다.

## Device or resource busy

핀은 한 번에 하나만 쥘 수 있습니다. 버튼 핀을 읽으려 했더니 거절당했습니다.

```text
$ gpioget KEY_OK
gpioget: unable to request lines: Device or resource busy
```

앞의 `gpioinfo`에 답이 있습니다. `consumer="OK"`입니다. 커널의 버튼 드라이버 `gpio-keys`가 이 핀을 쥐고 있고, 그 이름은 디바이스 트리의 `label`입니다. 이 핀을 강제로 빼앗을 방법을 찾지 말고 그 드라이버가 주는 인터페이스를 씁니다. 버튼이면 `/dev/input/event*`, LED면 `/sys/class/leds`입니다. 정말 직접 써야 하면 디바이스 트리에서 그 노드를 뺍니다.

`consumer`가 `gpioset`이나 내 프로그램 이름이면 앞에 띄운 것이 아직 살아 있는 것입니다.

## C에서: 문이 열리면 LED 켜기

문 접점 `DOOR`의 변화를 기다렸다가 `LED_STAT`를 맞추는 프로그램입니다. libgpiod 2에서는 설정을 만들고, 그 설정으로 핀을 **요청**하고, 돌려받은 요청 객체로 읽고 씁니다.

```c
	gpiod_line_settings_set_direction(in, GPIOD_LINE_DIRECTION_INPUT);
	gpiod_line_settings_set_edge_detection(in, GPIOD_LINE_EDGE_BOTH);
	gpiod_line_settings_set_debounce_period_us(in, 10000);
	door = request("DOOR", &door_off, in);
```

`request()`는 이름으로 칩을 찾아 `gpiod_chip_request_lines()`를 부르는 함수로, [글 끝](#전체-코드)에 있습니다. 그다음은 변화를 기다리는 반복문입니다. CPU를 쓰지 않고 잠들어 있다가 핀이 바뀔 때 깨어납니다.

```c
		int n = gpiod_line_request_read_edge_events(door, buf, 16);
```

돌려 놓고 `pull` 파일로 문을 열고, 닫고, 다시 열었습니다. LED의 값도 1, 0, 1로 따라왔습니다.

```text
door open, event 1
door closed, event 2
door open, event 3
released
```

끝낼 때는 핀을 쥔 채로 원하는 값을 쓰고 놓습니다. 그러지 않으면 마지막 값이 남을지 말지를 칩에 맡기게 됩니다. 놓은 뒤의 값은 여전히 보장되지 않으므로, 프로그램이 죽어도 안전해야 하는 출력은 회로의 풀다운 저항으로 정합니다.

### 접점이 튈 때

기계식 접점은 한 번 눌러도 여러 번 붙었다 떨어집니다. `DOOR`를 빠르게 다섯 번 올리고 그 사이에 네 번 내렸습니다.

```text
$ gpiomon DOOR
6.550799211	rising	"DOOR"
6.550824169	falling	"DOOR"
6.550840419	rising	"DOOR"
...
6.550912044	rising	"DOOR"
```

사건이 아홉 개 나왔습니다. 같은 일을 `gpiomon -p 10ms DOOR`로 받으면 마지막 상태인 `rising` 하나만 나옵니다. 10 ms 동안 조용해진 뒤에야 알려 주기 때문에 그만큼 늦습니다. 프로그램의 `gpiod_line_settings_set_debounce_period_us()`가 같은 기능입니다.

## 언제 이 방법을 쓸까

| 하려는 일 | 쓸 것 |
|---|---|
| 새 보드에서 핀이 맞는지 확인 | `gpioset`, `gpioget`, `gpiomon` |
| 릴레이나 접점 몇 개를 앱 하나가 다룬다 | libgpiod로 만든 프로그램 |
| 버튼, LED, 전원, 리셋 | 커널에 있는 드라이버. [목록](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/gpio/drivers-on-gpio.rst)에서 먼저 찾습니다 |
| 정해진 시간 안에 반응하거나 파형을 만든다 | 타이머나 PWM 같은 하드웨어, 커널 드라이버 |

## 전체 코드

```bash
sudo apt install gpiod libgpiod-dev      # needs libgpiod 2.x: gpiodetect --version
gcc -Wall -Wextra -O2 doorled.c -lgpiod -o doorled
sudo ./doorled
```

<details>
<summary>doorled.c</summary>

```c title="doorled.c"
/* doorled.c - the LED follows the door contact (libgpiod 2.x) */
#include <errno.h>
#include <gpiod.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static volatile sig_atomic_t stop;

static void on_signal(int sig)
{
	(void)sig;
	stop = 1;
}

static void die(const char *what)
{
	fprintf(stderr, "%s: %s\n", what, strerror(errno));
	exit(1);
}

/* Find a line by its name. Returns the open chip and fills in the offset. */
static struct gpiod_chip *find_line(const char *name, unsigned int *offset)
{
	char path[32];

	for (int i = 0; i < 32; i++) {
		struct gpiod_chip *chip;
		int off;

		snprintf(path, sizeof(path), "/dev/gpiochip%d", i);
		chip = gpiod_chip_open(path);
		if (!chip)
			continue;
		off = gpiod_chip_get_line_offset_from_name(chip, name);
		if (off >= 0) {
			*offset = off;
			return chip;
		}
		gpiod_chip_close(chip);
	}
	errno = ENOENT;
	return NULL;
}

/* Ask for one line. The kernel refuses if somebody else has it. */
static struct gpiod_line_request *request(const char *name, unsigned int *offset,
					  struct gpiod_line_settings *settings)
{
	struct gpiod_chip *chip = find_line(name, offset);
	struct gpiod_line_config *lines = gpiod_line_config_new();
	struct gpiod_request_config *who = gpiod_request_config_new();
	struct gpiod_line_request *req;

	if (!chip || !lines || !who)
		die(name);
	gpiod_request_config_set_consumer(who, "doorled");
	if (gpiod_line_config_add_line_settings(lines, offset, 1, settings))
		die(name);
	req = gpiod_chip_request_lines(chip, who, lines);
	if (!req)
		die(name);
	gpiod_request_config_free(who);
	gpiod_line_config_free(lines);
	gpiod_chip_close(chip);		/* the request stays valid */
	return req;
}

int main(int argc, char **argv)
{
	const char *led_name = argc > 1 ? argv[1] : "LED_STAT";
	struct gpiod_line_settings *in = gpiod_line_settings_new();
	struct gpiod_line_settings *out = gpiod_line_settings_new();
	struct gpiod_edge_event_buffer *buf = gpiod_edge_event_buffer_new(16);
	struct sigaction sa = { .sa_handler = on_signal };
	struct gpiod_line_request *led, *door;
	unsigned int led_off, door_off;

	if (!in || !out || !buf)
		die("libgpiod");
	sigaction(SIGINT, &sa, NULL);	/* no SA_RESTART: the wait below ends */
	sigaction(SIGTERM, &sa, NULL);

	gpiod_line_settings_set_direction(in, GPIOD_LINE_DIRECTION_INPUT);
	gpiod_line_settings_set_edge_detection(in, GPIOD_LINE_EDGE_BOTH);
	gpiod_line_settings_set_debounce_period_us(in, 10000);
	door = request("DOOR", &door_off, in);

	gpiod_line_settings_set_direction(out, GPIOD_LINE_DIRECTION_OUTPUT);
	gpiod_line_settings_set_output_value(out,
			gpiod_line_request_get_value(door, door_off));
	led = request(led_name, &led_off, out);

	while (!stop) {
		int n = gpiod_line_request_read_edge_events(door, buf, 16);

		if (n < 0) {
			if (errno == EINTR)
				continue;
			die("read events");
		}
		for (int i = 0; i < n; i++) {
			struct gpiod_edge_event *ev =
				gpiod_edge_event_buffer_get_event(buf, i);
			int open = gpiod_edge_event_get_event_type(ev) ==
				   GPIOD_EDGE_EVENT_RISING_EDGE;

			printf("door %s, event %lu\n", open ? "open" : "closed",
			       gpiod_edge_event_get_line_seqno(ev));
			gpiod_line_request_set_value(led, led_off, open ?
				GPIOD_LINE_VALUE_ACTIVE : GPIOD_LINE_VALUE_INACTIVE);
		}
		fflush(stdout);
	}

	/* Our choice of the last state: do it while we still own the line. */
	gpiod_line_request_set_value(led, led_off, GPIOD_LINE_VALUE_INACTIVE);
	gpiod_line_request_release(led);
	gpiod_line_request_release(door);
	puts("released");
	return 0;
}
```

</details>

<details>
<summary>가상 칩의 디바이스 트리</summary>

gpio-sim이 켜진 커널이면 이 노드로 같은 칩이 생깁니다. 디바이스 트리를 못 바꾸면 configfs로도 만들 수 있습니다.

```dts title="board-io.dtsi"
	board-io {
		compatible = "gpio-simulator";

		io: bank0 {
			gpio-controller;
			#gpio-cells = <2>;
			ngpios = <8>;
			gpio-sim,label = "board-io";
			gpio-line-names = "LED_STAT", "RELAY", "DOOR", "KEY_OK";
		};
	};
```

입력은 `echo pull-up | sudo tee /sys/devices/platform/board-io/gpiochip1/sim_gpio2/pull`로 올리고 `pull-down`으로 내립니다.

</details>

## 정리

- `/sys/class/gpio`의 번호 대신 `gpioinfo`로 이름을 찾아 씁니다.
- 값은 쥐고 있는 동안만 보장됩니다. 늘 필요한 값이면 프로그램이나 `gpio-hog`가 쥐고 있게 합니다.
- `busy`면 `consumer`를 보고, 커널 드라이버라면 그 드라이버의 인터페이스를 씁니다.
- 변화는 반복해서 읽지 말고 사건으로 기다립니다. 접점이면 디바운스를 켭니다.

## 다음 편

7-21에서는 `KEY_OK`를 쥐고 있던 `gpio-keys`로 버튼을 입력 장치로 만듭니다.

## 관련 항목

- [1-03: GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) — push-pull, open-drain과 풀업
- [7-12: sysfs](/blog/embedded/modern-recipes/part7-12-sysfs) — 내 드라이버의 값을 파일로 내보내기
- [7-10: epoll](/blog/embedded/modern-recipes/part7-10-epoll) — GPIO 사건을 소켓이나 타이머와 함께 기다리기
