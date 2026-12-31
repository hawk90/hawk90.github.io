---
title: "화면이 검거나 스피커가 조용합니다 — 어느 층에서 끊겼는지 찾기"
slug: "embedded/modern-recipes/part7-27-display-sound-layers"
date: 2026-12-31T19:20:00
description: "프로그램은 성공했다는데 화면이 검을 때, DRM의 connector, CRTC, plane, framebuffer를 순서대로 읽어 끊긴 곳을 찾습니다. vkms와 작은 dumb buffer 프로그램으로 네 가지 검은 화면을 만들어 구별하고, 같은 순서를 ALSA 소리에도 적용합니다."
series: "Modern Embedded Recipes"
seriesOrder: 176
tags: [recipes, linux, drm, kms, alsa]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **검은 화면에서는 커널의 `state` 파일부터 읽습니다.** connector가 연결됐는지, CRTC가 켜졌는지, plane에 framebuffer가 붙었는지, 그 안의 내용이 검은색인지 차례로 봅니다. 넷 다 맞는데 검으면 그때 패널과 백라이트를 봅니다.

## 어떤 상황에서 쓰나

새 보드에 LCD를 붙였습니다. 빨간 화면을 띄우는 작은 프로그램을 돌렸더니 `done`이 찍히고 종료 코드도 0입니다. 그런데 화면은 검습니다. 백라이트는 켜져 있습니다.

패널이 문제일까요, 드라이버일까요, 프로그램일까요? 이 글은 화면까지 가는 길을 층으로 나누고 한 층씩 확인합니다. 뒤에서는 같은 순서를 소리에도 씁니다.

MCU에서 LTDC나 SPI로 직접 그리는 방법은 [5-07: TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display)에 있습니다. 여기서는 Linux의 DRM(Direct Rendering Manager) 드라이버를 거치는 경우만 다룹니다.

### 실습 환경과 한계

Debian 13 VM, 커널 `6.12.123+deb13-arm64`에서 돌렸습니다. **진짜 패널과 코덱은 없었습니다.** 화면은 `vkms`, 소리는 `snd-aloop`라는 가상 장치입니다. 커널의 앞쪽 층은 실제와 같은 코드로 지나가지만, 케이블과 패널 초기화, 백라이트, 앰프는 이 실험에 없습니다. 그쪽은 확인할 곳만 적습니다.

## 화면까지 가는 네 층

| 층 | 하는 일 | 틀리면 |
|---|---|---|
| connector | 패널이 꽂히는 자리. 연결 여부와 가능한 해상도를 앎 | 고를 해상도가 없음 |
| CRTC | 정해진 주기로 픽셀을 내보냄 | 신호가 나가지 않음 |
| plane | CRTC에 보여 줄 그림을 끼우는 자리 | CRTC는 도는데 그림이 없음 |
| framebuffer | 픽셀이 들어 있는 메모리 | 내용 그대로 보임. 0이면 검은색 |

프로그램은 아래에서 위로 준비합니다. connector와 해상도를 고르고, 쓸 수 있는 CRTC를 찾고, 메모리를 만들어 칠한 뒤, 마지막에 셋을 한 번에 묶습니다.

```c
/* 3. framebuffer: plain memory that the display can read */
drmModeCreateDumbBuffer(fd, mode.hdisplay, mode.vdisplay, 32, 0, &handle, &pitch, &size);
drmModeAddFB(fd, mode.hdisplay, mode.vdisplay, 24, 32, pitch, handle, &fb);
drmModeMapDumbBuffer(fd, handle, &offset);
/* mmap(), then write every pixel */

/* 4. connect all of them */
drmModeSetCrtc(fd, crtc, fb, 0, 0, &conn->connector_id, 1, &mode);
```

오류 검사까지 있는 `kmsfill.c`는 [끝](#전체-코드)에 있습니다. dumb buffer는 GPU 없이 CPU가 직접 칠하는 단순한 화면 메모리입니다. 한 줄의 길이는 너비가 아니라 드라이버가 돌려준 `pitch`로 계산합니다. 둘이 다른 칩에서 너비로 계산하면 그림이 비스듬히 밀립니다.

## `done`인데 검은 화면

문제의 프로그램은 다 그린 뒤 바로 끝납니다. `exit`가 그 동작입니다. 끝난 뒤의 상태를 읽습니다.

```text
# ./kmsfill /dev/dri/card0 ff0000 exit
connector 39, CRTC 38, framebuffer 47, 1024x768, pitch 4096: done
# grep -E '^(plane|crtc|connector)|crtc=|fb=|active=|mode:|allocated' /sys/kernel/debug/dri/0/state
plane[32]: plane-0
	crtc=(null)
	fb=0
crtc[38]: crtc-0
	active=1
	mode: "1024x768": 60 65000 1024 1048 1184 1344 768 771 777 806 0x48 0xa
connector[39]: Virtual-1
	crtc=crtc-0
```

`self_refresh_active`와 쓰지 않는 plane, connector는 뺐습니다. **CRTC는 켜져 있는데(`active=1`) plane에 framebuffer가 없습니다(`fb=0`).** 신호는 나가지만 보여 줄 그림이 없는 상태입니다.

프로그램이 만든 framebuffer는 `/dev/dri/card0`을 닫을 때 [함께 지워집니다](https://github.com/torvalds/linux/blob/v6.12/drivers/gpu/drm/drm_framebuffer.c#L788). 커널은 그것을 쓰던 plane도 [끕니다](https://github.com/torvalds/linux/blob/v6.12/drivers/gpu/drm/drm_framebuffer.c#L969). 드라이버가 그림 없는 CRTC를 받아들이지 않으면 CRTC까지 끄므로, 칩에 따라 `active=0`일 수도 있습니다. 프로그램은 거짓말하지 않았습니다. 잠깐 빨간색이었다가 사라졌을 뿐입니다.

고치는 방법은 화면을 보여 줄 동안 파일을 열어 두는 것입니다. `hold`는 `pause()`로 기다립니다.

```text
# ./kmsfill /dev/dri/card0 ff0000 hold &
plane[32]: plane-0
	crtc=crtc-0
	fb=47
		allocated by = kmsfill
crtc[38]: crtc-0
	active=1
```

이제 누가 만든 그림인지까지 나옵니다.

책상 위의 배포판에서는 이 버그가 안 보일 수 있습니다. 커널 콘솔(fbcon)이 켜져 있으면 프로그램이 끝날 때 콘솔이 화면을 돌려받아 `allocated by = [fbcon]`이 됩니다. 검은 화면 대신 글자가 나옵니다. 위 결과는 제품처럼 `drm_kms_helper`의 `fbdev_emulation=0`으로 콘솔을 끈 것입니다.

## 다른 검은 화면과 구별하기

같은 프로그램으로 세 가지를 더 만들었습니다.

| 만든 상황 | 프로그램 | `active` | `fb` |
|---|---|---:|---:|
| 마지막에 묶는 호출을 빠뜨림 (`noset`) | `done` | 0 | 0 |
| 다 그리고 바로 끝남 (`exit`) | `done` | 1 | 0 |
| 검은색을 칠함 (`000000`) | `done` | 1 | 47 |
| connector를 끊음 | `no connected display with a mode` | – | – |

앞의 셋은 프로그램 출력이 모두 같습니다. `state`만이 셋을 나눕니다.

### 내용이 검은 것과 패널이 검은 것

`active=1`이고 `fb`도 있는데 검다면 남은 의심은 둘입니다. 메모리 내용이 검거나, 그 뒤가 문제입니다. 드라이버가 지원하면 CRTC가 내보낸 화면의 CRC를 읽어 나눌 수 있습니다.

```text
# echo auto > /sys/kernel/debug/dri/0/crtc-0/crc/control
# timeout 1 cat /sys/kernel/debug/dri/0/crtc-0/crc/data | head -n 2
0x0000003f 0x78189987
0x00000040 0x78189987
```

왼쪽은 프레임 번호, 오른쪽이 CRC입니다. 빨간색은 `0x78189987`, 검은색은 `0x4c4126bf`였고, 다시 빨간색을 칠하니 처음 값으로 돌아왔습니다. 값 자체는 칩마다 다르니 뜻을 찾지 않습니다. **색을 바꿨는데 CRC가 그대로면 내용이 CRTC까지 오지 않은 것이고, CRC는 바뀌는데 화면이 검으면 CRTC 뒤쪽입니다.** 이 파일이 없는 드라이버도 있습니다.

### 연결 상태가 `unknown`일 때

```text
# cat /sys/class/drm/card0-Virtual-1/status
unknown
# modetest -M vkms -c > /dev/null
# cat /sys/class/drm/card0-Virtual-1/status
connected
```

부팅하고 아무도 화면을 묻지 않았으면 `unknown`입니다. 고장이 아닙니다. 이 파일은 [마지막으로 알아낸 값을 보여 줄 뿐](https://github.com/torvalds/linux/blob/v6.12/drivers/gpu/drm/drm_sysfs.c#L226-L237)입니다. `modetest -c`처럼 연결을 물어보는 프로그램을 한 번 돌린 뒤 읽습니다.

### `Permission denied`

```text
# ./kmsfill /dev/dri/card0 00ff00 exit
set CRTC: Permission denied
# cat /sys/kernel/debug/dri/0/clients
             command  tgid dev master a   uid      magic
             kmsfill  1086   0   y    y     0          0
```

root인데도 거절됐습니다. 화면을 바꿀 수 있는 프로그램은 한 번에 하나이고, 이것을 master라고 합니다. `master`가 `y`인 줄이 지금 화면을 쥔 프로그램입니다. 제품이라면 Weston 같은 화면 관리 프로그램일 수 있습니다. 그것을 멈춘 뒤 시험합니다.

## 내 프로그램을 빼고 확인하기

`modetest`는 libdrm에 딸린 시험 도구입니다. 색 막대를 띄웁니다.

```bash
modetest -M vkms -c                  # connectors and modes; -M takes the driver name
modetest -M vkms -s 39:1024x768      # connector id : mode, until Enter
```

`-M` 뒤에는 보드의 DRM 드라이버 이름을 넣습니다. 색 막대가 나오면 커널과 패널은 정상이고 내 프로그램을 보면 됩니다. 색 막대도 안 나오면 `state`를 읽습니다.

## 네 층이 모두 맞는데 검을 때

여기부터는 돌려 보지 못했습니다. 문서와 소스로 확인할 곳만 적습니다.

- **백라이트** — `/sys/class/backlight/*/`의 `brightness`, `actual_brightness`, `bl_power`를 읽습니다. `bl_power`는 0이 켜짐입니다([ABI 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/stable/sysfs-class-backlight)).
- **패널 드라이버** — connector가 아예 없거나 카드가 없으면 드라이버가 아직 붙지 않은 것입니다. `/sys/kernel/debug/devices_deferred`부터 봅니다. 순서는 [BSP Ch 12](/blog/embedded/bsp/chapter12-driver-add)와 같습니다.
- **타이밍** — `state`의 `mode:` 줄을 패널 데이터시트와 비교합니다. 순서는 이름, 주사율, 픽셀 클록(kHz), 가로 네 값, 세로 네 값입니다. 위의 `65000`은 65 MHz입니다.
- **신호** — 여기까지 맞으면 전원 순서, 리셋 핀, 데이터 선을 측정합니다.

## 소리도 같은 순서로 봅니다

소리의 층은 카드, PCM 장치, 버퍼, 그 뒤의 코덱과 앰프입니다. PCM은 소리 데이터가 오가는 통로 하나를 말합니다.

**1. 카드가 있나.** `aplay -l`이 `no soundcards found...`를 내면 드라이버가 붙지 않은 것입니다. 화면의 "카드 없음"과 같습니다.

**2. 데이터가 흐르나.** 재생하는 동안 읽습니다. `card0/pcm0p/sub0`은 카드 0, 장치 0의 재생(p) 쪽입니다.

```text
# cat /proc/asound/card0/pcm0p/sub0/hw_params
format: S16_LE
channels: 2
rate: 48000 (48000/1)
period_size: 6000
buffer_size: 24000
# grep -E 'state|hw_ptr' /proc/asound/card0/pcm0p/sub0/status
state: RUNNING
hw_ptr      : 45120
```

`closed`면 아무도 이 장치를 열지 않았습니다. 다른 카드로 소리를 보내고 있을 수 있습니다. `RUNNING`이고 `hw_ptr`이 계속 늘면 장치가 데이터를 가져가고 있습니다. 0.3초쯤 뒤에 다시 읽으니 60096이었습니다.

**3. 내용이 0인가.** `/dev/zero`를 재생해도 `state: RUNNING`입니다. 화면에 검은색을 칠한 것과 같습니다. `snd-aloop`는 재생한 것을 반대쪽에서 녹음할 수 있어 가장 큰 값을 재 봤습니다. 440 Hz 음은 8000, `/dev/zero`는 0이었습니다. 실제 보드에서는 `speaker-test`로 확실히 소리가 나는 데이터를 넣어 앱을 뺍니다.

**4. 코덱과 앰프.** 앞이 모두 맞으면 `amixer`로 음소거와 음량을 보고, 앰프의 전원과 켜기 핀, I2S 선을 측정합니다. 이 단계는 돌려 보지 못했습니다. I2S 신호와 버퍼 이야기는 [ESP32-C3의 I2S 절](/blog/embedded/riscv/esp32-c3-mastering/chapter05-uart-spi-i2c-i2s)에 있습니다.

### 뚝뚝 끊길 때

아예 조용한 것이 아니라 끊긴다면 대개 underrun입니다. 장치가 가져갈 데이터를 프로그램이 제때 채우지 못한 것입니다. 2초마다 300 ms씩 멈추는 `feed.py`로 만들었습니다.

```text
# python3 feed.py | aplay -D hw:0,0,0 -t raw -f S16_LE -r 48000 -c 2 --buffer-time=100000 --period-time=25000
underrun!!! (at least 187.166 ms long)
underrun!!! (at least 182.700 ms long)
underrun!!! (at least 188.972 ms long)

# python3 feed.py | aplay -D hw:0,0,0 -t raw -f S16_LE -r 48000 -c 2 --buffer-time=500000 --period-time=125000
```

버퍼가 100 ms면 300 ms 멈춤을 못 견디고, 500 ms면 견딥니다. 두 번째에는 경고가 없었습니다(두 실행 모두 첫 줄의 `Playing raw data …`는 뺐습니다). **버퍼는 프로그램이 멈추는 가장 긴 시간보다 길어야 합니다.** 대신 버퍼가 길수록 소리가 늦게 나옵니다. 버튼 소리나 통화라면 버퍼를 늘리기 전에 왜 300 ms나 멈추는지부터 찾습니다. period는 장치가 "이만큼 썼다"고 알리는 단위입니다.

## 순서 요약

| 보이는 것 | 다음에 볼 곳 |
|---|---|
| 카드가 없음 | `dmesg`, `devices_deferred` |
| connector가 `disconnected` | 케이블, 연결 감지 핀, 패널 드라이버 |
| `active=0` | 프로그램이 CRTC를 켰는지, `Permission denied`가 났는지 |
| `active=1`, `fb=0` | 프로그램이 끝났거나 파일을 닫았는지 |
| `fb`가 있고 CRC가 색에 따라 바뀜 | 백라이트, 패널 타이밍, 신호 |
| `fb`가 있고 CRC가 그대로 | 다른 버퍼에 그리고 있는지 |
| 소리: `closed` | 앱이 고른 카드와 장치 번호 |
| 소리: `RUNNING`인데 조용함 | 데이터가 0인지, 그다음 음소거와 앰프 |

## 전체 코드

<details>
<summary><code>kmsfill.c</code>와 빌드</summary>

```c title="kmsfill.c"
/* kmsfill: fill the first connected display with one colour
 * usage: kmsfill CARD COLOUR [MODE]    kmsfill /dev/dri/card0 ff0000 hold
 * MODE  hold: keep it on until Ctrl+C   exit: end at once   noset: never call SETCRTC */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <xf86drm.h>
#include <xf86drmMode.h>

static void die(const char *what)
{
	fprintf(stderr, "%s: %s\n", what, strerror(errno));
	exit(1);
}

int main(int argc, char **argv)
{
	if (argc < 3)
		return fprintf(stderr, "usage: kmsfill CARD COLOUR [hold|exit|noset]\n"), 2;
	uint32_t colour = strtoul(argv[2], NULL, 16);
	const char *how = argc > 3 ? argv[3] : "hold";
	int fd = open(argv[1], O_RDWR | O_CLOEXEC);

	if (fd < 0)
		die(argv[1]);

	/* 1. connector: is a panel there, and does it have a mode? */
	drmModeRes *res = drmModeGetResources(fd);
	drmModeConnector *conn = NULL;

	if (!res)
		die("not a display device");
	for (int i = 0; i < res->count_connectors; i++) {
		conn = drmModeGetConnector(fd, res->connectors[i]);
		if (conn && conn->connection == DRM_MODE_CONNECTED && conn->count_modes)
			break;
		drmModeFreeConnector(conn);
		conn = NULL;
	}
	if (!conn)
		return fprintf(stderr, "no connected display with a mode\n"), 1;
	drmModeModeInfo mode = conn->modes[0];

	/* 2. CRTC: one that this connector can use */
	uint32_t crtc = 0;

	for (int i = 0; i < conn->count_encoders && !crtc; i++) {
		drmModeEncoder *enc = drmModeGetEncoder(fd, conn->encoders[i]);

		for (int j = 0; enc && j < res->count_crtcs && !crtc; j++)
			if (enc->possible_crtcs & (1u << j))
				crtc = res->crtcs[j];
		drmModeFreeEncoder(enc);
	}
	if (!crtc)
		return fprintf(stderr, "no CRTC for this connector\n"), 1;

	/* 3. framebuffer: plain memory that the display can read */
	uint32_t handle, pitch, fb;
	uint64_t size, offset;

	if (drmModeCreateDumbBuffer(fd, mode.hdisplay, mode.vdisplay, 32, 0, &handle, &pitch, &size))
		die("create buffer");
	if (drmModeAddFB(fd, mode.hdisplay, mode.vdisplay, 24, 32, pitch, handle, &fb))
		die("add framebuffer");
	if (drmModeMapDumbBuffer(fd, handle, &offset))
		die("map buffer");
	uint8_t *px = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, offset);

	if (px == MAP_FAILED)
		die("mmap");
	for (int y = 0; y < mode.vdisplay; y++)
		for (int x = 0; x < mode.hdisplay; x++)
			((uint32_t *)(px + (size_t)y * pitch))[x] = colour;	/* pitch, not width */

	/* 4. connect all of them */
	if (strcmp(how, "noset") && drmModeSetCrtc(fd, crtc, fb, 0, 0, &conn->connector_id, 1, &mode))
		die("set CRTC");
	printf("connector %u, CRTC %u, framebuffer %u, %s, pitch %u: done\n",
	       conn->connector_id, crtc, fb, mode.name, pitch);
	fflush(stdout);
	if (strcmp(how, "exit"))
		pause();
	return 0;
}
```

```bash
sudo apt install libdrm-dev libdrm-tests alsa-utils
gcc -O2 -Wall -o kmsfill kmsfill.c -I/usr/include/libdrm -ldrm
```

</details>

<details>
<summary><code>feed.py</code></summary>

```python title="feed.py"
# feed.py - send a 440 Hz tone, but stop for 300 ms after every 2 s of sound
import fcntl, math, struct, sys, time
RATE = 48000
fcntl.fcntl(sys.stdout, fcntl.F_SETPIPE_SZ, 4096)      # the pipe must not hide the stop
tone = b"".join(struct.pack("<hh", v, v) for v in
                (int(8000 * math.sin(2 * math.pi * 440 * i / RATE)) for i in range(RATE)))
for second in range(1, 7):
    sys.stdout.buffer.write(tone)
    sys.stdout.buffer.flush()
    if second % 2 == 0:
        time.sleep(0.3)
```

</details>

<details>
<summary>가상 장치 준비</summary>

Debian 13의 커널에는 `vkms`가 빠져 있어 v6.12 소스의 `drivers/gpu/drm/vkms`만 따로 빌드했습니다. 고친 것은 Makefile의 `obj-$(CONFIG_DRM_VKMS)`를 `obj-m`으로 바꾼 한 곳입니다. `snd-aloop`는 배포판에 들어 있습니다.

```bash
# as root, in a copy of drivers/gpu/drm/vkms from v6.12
sed -i 's/obj-$(CONFIG_DRM_VKMS)/obj-m/' Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
modprobe drm_kms_helper fbdev_emulation=0     # no kernel console on the display
modprobe drm_shmem_helper
insmod vkms.ko
modprobe snd-aloop
# disconnect the display by hand, and undo it
echo off > /sys/class/drm/card0-Virtual-1/status
echo detect > /sys/class/drm/card0-Virtual-1/status
```

`fbdev_emulation=0`은 `drm_kms_helper`를 처음 올릴 때만 먹습니다. 이미 올라와 있으면 `/sys/module/drm_kms_helper/parameters/fbdev_emulation`에 `N`을 쓰고 `vkms`를 다시 올립니다. debugfs는 `/sys/kernel/debug`에 마운트돼 있어야 합니다.

</details>

## 정리

- 프로그램의 `done`은 화면에 나왔다는 뜻이 아닙니다. `dri/0/state`의 `active`와 `fb`를 봅니다.
- `active=1`에 `fb=0`이면 프로그램이 끝나면서 그림도 사라진 것입니다.
- 색을 바꿔 CRC가 따라 바뀌면 커널 쪽은 맞습니다. 백라이트와 패널로 넘어갑니다.
- 소리도 카드, 흐름, 내용, 앰프 순서입니다. 끊기는 소리는 버퍼 길이와 프로그램이 멈추는 시간을 비교합니다.

## 다음 편

8부의 [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)로 넘어갑니다.

## 관련 항목

- [5-07: TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display) — RGB565, 이중 버퍼, 패널 타이밍을 MCU에서 다루기
- [7-06: 커널 모듈](/blog/embedded/modern-recipes/part7-06-kernel-module) — 모듈을 따로 빌드하고 올리는 방법
- [BSP Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 패널이나 코덱 드라이버가 붙지 않을 때
