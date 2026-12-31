---
title: "리눅스에서 CAN 프레임이 안 올 때 — SocketCAN으로 보내고 받고 오류 읽기"
slug: "embedded/modern-recipes/part7-19-socketcan"
date: 2026-12-31T11:30:00
description: "SocketCAN으로 프레임을 주고받는 C 프로그램 두 개를 만들고, 아무것도 안 오는 원인을 인터페이스, ID 형식, 필터, bus-off 순서로 가립니다. vcan으로 시험되는 것과 실제 버스에서만 보이는 것도 나눕니다."
series: "Modern Embedded Recipes"
seriesOrder: 158
tags: [recipes, linux, can, socketcan, network]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **CAN 프레임이 안 오면 필터 없는 `candump`부터 띄웁니다.** 거기에 보이면 내 프로그램의 ID나 필터 문제이고, 거기에도 없으면 인터페이스와 버스를 봅니다. 29비트 ID에는 숫자 말고도 `CAN_EFF_FLAG`가 필요합니다.

## 어떤 상황에서 쓰나

리눅스 보드에 CAN 컨트롤러가 있고 드라이버도 올라왔습니다. 모터 제어기가 29비트 ID `18FF1234`로 상태를 보낸다고 해서 받는 프로그램을 짰는데 `read()`가 돌아오지 않습니다. 오류도 없습니다.

리눅스는 CAN 장치를 네트워크 인터페이스로 다룹니다. 이더넷처럼 `ip link`로 켜고 소켓으로 읽고 씁니다. 이것이 SocketCAN입니다. 전압과 종단은 [1-10](/blog/embedded/modern-recipes/part1-10-can-electrical)에서, 응답 비트와 오류 카운터는 [5-10](/blog/embedded/modern-recipes/part5-10-can-communication)에서 다뤘으므로 여기서는 리눅스 쪽만 봅니다.

### 실습 환경

환경은 QEMU 11.2.0의 arm64 VM, Debian 13, 커널 `6.12.123+deb13-arm64`, can-utils 2023.03입니다. 인터페이스는 두 종류를 썼습니다.

- **vcan**: 커널이 만드는 가짜 CAN 인터페이스입니다. 하드웨어가 없어도 됩니다.
- **can0, can1**: QEMU의 `kvaser_pci` 카드 두 장입니다. 실제 컨트롤러 드라이버(SJA1000)가 붙지만, 카드 사이의 버스는 프레임을 전달하기만 하는 모델입니다.

## 보내고 받는 프로그램

받는 쪽 `canmon`의 핵심은 소켓을 열고 인터페이스 하나에 묶는 부분입니다. 전체는 [글 끝](#전체-코드)에 있습니다.

```c
	s = socket(PF_CAN, SOCK_RAW, CAN_RAW);
	/* ... filter ... */

	/* Error frames have their own filter, which is empty by default. */
	if (setsockopt(s, SOL_CAN_RAW, CAN_RAW_ERR_FILTER, &errors, sizeof(errors)))
		die("CAN_RAW_ERR_FILTER");

	addr.can_ifindex = if_nametoindex(argv[1]);
	if (!addr.can_ifindex)		/* 0 would mean: every CAN interface */
		die(argv[1]);
	if (bind(s, (struct sockaddr *)&addr, sizeof(addr)))
		die("bind");
```

그다음은 `read()` 한 번에 `struct can_frame` 하나가 나옵니다. 보내는 쪽 `cantx`는 같은 구조체를 `write()`로 넘깁니다. 두 터미널에서 이렇게 씁니다.

```bash
sudo modprobe vcan
sudo ip link add vcan0 type vcan
sudo ip link set vcan0 up
./canmon vcan0            # terminal 1
./cantx vcan0 123 11 22   # terminal 2
```

`canmon`에 `     123  [2] 11 22`가 찍히면 프로그램은 맞습니다.

## 1. 인터페이스가 꺼져 있다

`up`을 하기 전에는 보내기와 받기가 모두 바로 실패합니다.

```text
$ ./cantx vcan0 123 11 22
write: Network is down
$ ./canmon vcan0
read: Network is down
```

실제 컨트롤러는 켜기 전에 비트레이트를 먼저 정해야 합니다. 정하지 않으면 이유 없는 오류처럼 보입니다.

```text
$ sudo ip link set can0 up
RTNETLINK answers: Invalid argument
$ sudo ip link set can0 type can bitrate 500000
$ sudo ip link set can0 up
```

이 `Invalid argument`의 이유는 `dmesg`에 `bit-timing not yet defined`로 남습니다([`open_candev()`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/can/dev/dev.c#L398-L406)). `bitrate`는 버스의 다른 노드와 같아야 하고, 켜진 상태에서는 바꿀 수 없으므로 `down`부터 합니다.

## 2. ID에 형식이 빠졌다

같은 숫자 `18FF1234`를 두 번 보냈습니다. 한 번은 `can_id`에 숫자만 넣었고, 한 번은 `CAN_EFF_FLAG`를 함께 넣었습니다. `candump`에는 이렇게 보입니다.

```text
  vcan0       234   [1]  BB
  vcan0  18FF1234   [1]  AA
```

플래그가 없으면 11비트 ID로 취급되어 아래 11비트인 `234`만 남습니다. `write()`는 성공합니다. 29비트 ID를 보낼 때는 숫자의 크기와 상관없이 플래그를 붙입니다. `00000123`과 `123`은 버스에서 서로 다른 프레임입니다.

```c
	f.can_id = 0x18FF1234 | CAN_EFF_FLAG;
```

## 3. 필터가 막는다

필터는 `받은 ID & mask == 필터 ID & mask`일 때 통과시킵니다. 여기서도 플래그가 ID의 일부입니다. `CAN_EFF_FLAG`는 비트 31이고, 16진수로 쓰면 맨 앞에 `8`이 더해집니다. 네 가지 필터로 앞의 두 프레임과 11비트 `123`, 29비트 `1FF00123`을 받았습니다.

| 필터 (ID/mask) | 받은 것 | 판정 |
|---|---|---|
| `18FF1234/9FFFFFFF` | `234`(플래그를 잊고 보낸 것)만 | 틀림. 원하던 프레임이 안 옴 |
| `98FF1234/9FFFFFFF` | `18FF1234` | 맞음 |
| `123/7FF` | `123`, `1FF00123`, 원격 요청 `123` | 넓음. 아래 11비트만 비교함 |
| `123/C00007FF` | `123` | 맞음. 형식과 원격 요청까지 구분 |

첫 줄이 이 글의 처음 증상입니다. mask에는 플래그 비트를 넣었는데 ID에는 넣지 않아서, "11비트 프레임이면서 ID가 `18FF1234`인 것"을 기다렸습니다. 그런 정상 프레임은 없습니다. 플래그를 잊고 보낸 프레임이 여기 걸린 것은 vcan이 `can_id`를 손대지 않고 넘겼기 때문입니다. 실제 버스를 거치면 11비트 `234`가 되어 이것마저 오지 않습니다. C에서는 이렇게 씁니다.

```c
	filter.can_id   = 0x18FF1234 | CAN_EFF_FLAG;
	filter.can_mask = CAN_EFF_MASK | CAN_EFF_FLAG | CAN_RTR_FLAG;
```

## 4. 컨트롤러가 버스에서 빠졌다

앞의 셋이 아니면 버스 문제입니다. 오류가 쌓이면 컨트롤러는 스스로 버스에서 빠지고(bus-off), 그 뒤로는 보내지도 받지도 않습니다. 상태는 `ip`로 봅니다.

```text
$ ip -details -statistics link show can0
    can state ERROR-ACTIVE (berr-counter tx 0 rx 0) restart-ms 100
	  bitrate 500000 sample-point 0.875
	  ...
	  re-started bus-errors arbit-lost error-warn error-pass bus-off
	  0          0          0          0          0          0
```

`ERROR-ACTIVE`가 정상입니다. `ERROR-PASSIVE`면 오류가 많이 쌓인 것이고, `BUS-OFF`면 빠진 것입니다. **기본값에서는 bus-off에서 저절로 돌아오지 않습니다.** 자동으로 돌아오게 하려면 켜기 전에 시간을 정합니다.

```bash
sudo ip link set can0 down
sudo ip link set can0 type can bitrate 500000 restart-ms 100
sudo ip link set can0 up
```

`restart-ms`가 0일 때는 `sudo ip link set can0 type can restart`로 한 번씩 되살립니다. 자동 재시작을 켜 뒀거나 bus-off가 아니면 이 명령은 실패합니다([`can_restart_now()`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/can/dev/dev.c#L193-L209)).

`restart-ms`를 켰다고 고친 것은 아닙니다. 배선이 끊겼거나 비트레이트가 다르면 100 ms마다 다시 들어갔다가 빠지기를 되풀이하며 다른 노드까지 방해합니다. `re-started` 횟수가 늘고 있으면 원인을 찾아야 합니다.

프로그램도 이 사실을 알 수 있습니다. 드라이버는 오류를 **오류 프레임**이라는 특별한 프레임으로 알리는데, 기본값에서는 소켓에 오지 않습니다. `canmon`처럼 `CAN_RAW_ERR_FILTER`를 켜야 합니다. 이 코드가 맞는지는 vcan에 가짜 오류 프레임을 넣어 시험할 수 있습니다.

```text
$ cansend vcan0 20000040#0000000000000000
$ cansend vcan0 20000004#0020000000000000
$ cansend vcan0 20000100#0000000000000000
```

```text
ERROR  BUS-OFF  (class 040)
ERROR  error-passive  (class 004)
ERROR  restarted  (class 100)
```

앞의 `2`가 오류 프레임 표시(`CAN_ERR_FLAG`)이고, 뒤의 숫자가 [`linux/can/error.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can/error.h)의 종류입니다. 필터를 걸어 둔 소켓에도 오류 프레임은 다 왔습니다. 두 필터는 따로 움직입니다.

## vcan과 모델이 보여 주지 않는 것

vcan에는 비트레이트가 없고, 받는 쪽이 없어도 전송이 성공합니다. `restart-ms`를 주면 `Operation not supported`로 거절합니다. 응답, 중재, bus-off가 모두 없기 때문입니다.

QEMU의 카드도 마찬가지입니다. can0을 500 kbit/s, can1을 250 kbit/s로 두었는데 프레임이 멀쩡히 오갔고, can1을 끈 뒤에 보내도 오류 카운터는 0이었습니다. 실제 버스라면 둘 다 통신이 되지 않습니다. 그래서 이 글에서는 진짜 bus-off를 만들지 못했습니다.

여기서 확인한 것은 프로그램의 ID, 필터, 오류 처리와 `ip` 명령의 순서입니다. **`write()`의 성공은 줄에 넣었다는 뜻이지 상대가 받았다는 뜻이 아닙니다.** 실제 보드에서는 상대를 하나 붙이고 `ip`의 오류 카운터가 오르지 않는지까지 봅니다.

## 어디부터 볼까

| 보이는 것 | 다음에 할 일 |
|---|---|
| `Network is down` | 비트레이트를 정하고 `up` |
| 필터 없는 `candump can0`에는 보인다 | 내 프로그램의 필터와 `CAN_EFF_FLAG`(2, 3번) |
| `candump`에도 없고 상태는 `ERROR-ACTIVE`, 카운터 0 | 상대가 보내고 있는지, 다른 인터페이스에 물리지 않았는지 |
| 카운터가 오른다, `ERROR-PASSIVE` | 비트레이트, 종단, 배선. [5-10의 표](/blog/embedded/modern-recipes/part5-10-can-communication#보드에서-원인을-좁히는-순서) |
| `BUS-OFF` | 원인을 고친 뒤 재시작. `restart-ms`는 그다음 |
| `write()`가 `No buffer space available` | 보낼 프레임이 빠져나가지 못하고 쌓임. 버스 상태를 먼저 봄 |

마지막 네 줄은 커널 문서와 소스를 따른 것이고, 이 글의 환경에서는 재현되지 않습니다.

## 전체 코드

```bash
gcc -Wall -Wextra -O2 -o canmon canmon.c
gcc -Wall -Wextra -O2 -o cantx cantx.c
gcc -Wall -Wextra -O2 -DNO_EFF_FLAG -o cantx_bad cantx.c   # section 2
./canmon vcan0 98FF1234/9FFFFFFF
```

<details>
<summary>canmon.c</summary>

```c title="canmon.c"
/* canmon.c - print CAN frames and controller errors
 * usage: canmon IFACE [ID/MASK]   the numbers are hexadecimal
 */
#include <errno.h>
#include <linux/can.h>
#include <linux/can/error.h>
#include <linux/can/raw.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static void die(const char *what)
{
	perror(what);
	exit(1);
}

static void print_error(const struct can_frame *f)
{
	canid_t e = f->can_id & CAN_ERR_MASK;

	printf("ERROR ");
	if (e & CAN_ERR_ACK)
		printf(" no-ack");
	if (e & CAN_ERR_CRTL) {
		if (f->data[1] & (CAN_ERR_CRTL_TX_WARNING | CAN_ERR_CRTL_RX_WARNING))
			printf(" warning");
		if (f->data[1] & (CAN_ERR_CRTL_TX_PASSIVE | CAN_ERR_CRTL_RX_PASSIVE))
			printf(" error-passive");
		if (f->data[1] & CAN_ERR_CRTL_RX_OVERFLOW)
			printf(" rx-overflow");
	}
	if (e & CAN_ERR_BUSERROR)
		printf(" bus-error");
	if (e & CAN_ERR_BUSOFF)
		printf(" BUS-OFF");
	if (e & CAN_ERR_RESTARTED)
		printf(" restarted");
	printf("  (class %03x)\n", e);
}

int main(int argc, char **argv)
{
	can_err_mask_t errors = CAN_ERR_ACK | CAN_ERR_CRTL | CAN_ERR_BUSOFF |
				CAN_ERR_BUSERROR | CAN_ERR_RESTARTED;
	struct sockaddr_can addr = { .can_family = AF_CAN };
	struct can_filter filter;
	struct can_frame f;
	int s;

	if (argc < 2) {
		fprintf(stderr, "usage: %s IFACE [ID/MASK]\n", argv[0]);
		return 2;
	}
	s = socket(PF_CAN, SOCK_RAW, CAN_RAW);
	if (s < 0)
		die("socket");

	if (argc > 2) {
		if (sscanf(argv[2], "%x/%x", &filter.can_id, &filter.can_mask) != 2) {
			fprintf(stderr, "filter must look like 123/7ff\n");
			return 2;
		}
		if (setsockopt(s, SOL_CAN_RAW, CAN_RAW_FILTER, &filter, sizeof(filter)))
			die("CAN_RAW_FILTER");
	}
	/* Error frames have their own filter, which is empty by default. */
	if (setsockopt(s, SOL_CAN_RAW, CAN_RAW_ERR_FILTER, &errors, sizeof(errors)))
		die("CAN_RAW_ERR_FILTER");

	addr.can_ifindex = if_nametoindex(argv[1]);
	if (!addr.can_ifindex)		/* 0 would mean: every CAN interface */
		die(argv[1]);
	if (bind(s, (struct sockaddr *)&addr, sizeof(addr)))
		die("bind");

	setvbuf(stdout, NULL, _IOLBF, 0);
	for (;;) {
		if (read(s, &f, sizeof(f)) < 0)
			die("read");
		if (f.can_id & CAN_ERR_FLAG) {
			print_error(&f);
			continue;
		}
		if (f.can_id & CAN_EFF_FLAG)
			printf("%08X  [%d]", f.can_id & CAN_EFF_MASK, f.len);
		else
			printf("     %03X  [%d]", f.can_id & CAN_SFF_MASK, f.len);
		if (f.can_id & CAN_RTR_FLAG)
			printf("  remote request");
		else
			for (int i = 0; i < f.len; i++)
				printf(" %02X", f.data[i]);
		putchar('\n');
	}
}
```

</details>

<details>
<summary>cantx.c</summary>

```c title="cantx.c"
/* cantx.c - send one CAN frame.  usage: cantx IFACE ID [BYTE...]   all hexadecimal */
#include <linux/can.h>
#include <linux/can/raw.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	struct sockaddr_can addr = { .can_family = AF_CAN };
	struct can_frame f = { 0 };
	int s;

	if (argc < 3 || argc > 3 + CAN_MAX_DLEN) {
		fprintf(stderr, "usage: %s IFACE ID [up to 8 BYTEs]\n", argv[0]);
		return 2;
	}
	f.can_id = strtoul(argv[2], NULL, 16);
#ifndef NO_EFF_FLAG
	if (f.can_id > CAN_SFF_MASK)
		f.can_id |= CAN_EFF_FLAG;	/* 29-bit id: say so */
#endif
	f.len = argc - 3;
	for (int i = 0; i < f.len; i++)
		f.data[i] = strtoul(argv[3 + i], NULL, 16);

	s = socket(PF_CAN, SOCK_RAW, CAN_RAW);
	addr.can_ifindex = if_nametoindex(argv[1]);
	if (s < 0 || !addr.can_ifindex ||
	    bind(s, (struct sockaddr *)&addr, sizeof(addr))) {
		perror(argv[1]);
		return 1;
	}
	if (write(s, &f, sizeof(f)) != sizeof(f)) {
		perror("write");
		return 1;
	}
	return 0;
}
```

</details>

## 정리

- 켜기 전에 비트레이트를 정하고, 필터 없는 `candump`로 프레임이 오는지부터 봅니다.
- 29비트 ID는 보낼 때도 필터에서도 `CAN_EFF_FLAG`와 함께 씁니다.
- 오류 프레임은 따로 켜야 옵니다. bus-off도 켜지 않으면 저절로 풀리지 않습니다.
- vcan으로는 프로그램을, 실제 버스로는 비트레이트와 배선과 bus-off를 시험합니다.

## 다음 편

7-20에서는 셸과 C에서 GPIO를 다룹니다.

## 관련 항목

- [5-10: CAN 통신](/blog/embedded/modern-recipes/part5-10-can-communication) — 오류 카운터가 오르는 규칙과 보드에서 원인 좁히기
- [1-10: CAN 전기 신호](/blog/embedded/modern-recipes/part1-10-can-electrical) — 종단과 비트레이트별 버스 길이
- [7-10: epoll](/blog/embedded/modern-recipes/part7-10-epoll) — CAN 소켓을 다른 입력과 함께 기다리기
