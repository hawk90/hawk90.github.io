---
title: "모듈이 메모리를 잃거나 망가뜨린다 — KFENCE, KASAN, kmemleak, KCSAN 고르기"
slug: "tools/debugging/kernel/chapter11-kernel-sanitizers"
date: 2026-12-31T14:00:00
description: "가끔만 나타나는 커널 메모리 버그를 어떤 검사기로 잡을지 고릅니다. 버그를 심은 모듈을 Debian 커널에서 돌려 KFENCE와 SLUB 디버그가 잡는 것과 놓치는 것을 비교하고, 커널을 다시 빌드해야 하는 KASAN·kmemleak·KCSAN의 설정과 비용을 정리합니다."
tags: [kernel, kfence, kasan, kmemleak, kcsan]
series: "Kernel Debugging"
seriesOrder: 11
draft: true
topics: ["tools", "tools/debugging"]
---

드라이버를 올린 보드가 며칠에 한 번 이상한 곳에서 죽습니다. oops를 읽어 보면 매번 다른 함수이고, 그 함수에는 잘못이 없습니다. 이런 증상은 다른 코드가 메모리를 먼저 망가뜨렸을 때 흔합니다. 죽은 곳은 피해자이고, 범인은 이미 지나갔습니다.

커널에는 범인을 현장에서 잡는 검사기가 여럿 있습니다. 문제는 어느 것을 켜느냐입니다. 이 글은 같은 모듈에 버그 세 가지를 하나씩 심어 놓고, **배포판 커널에서 바로 켤 수 있는 것**부터 써 봅니다. 그다음 커널을 다시 빌드해야 하는 것을 언제 꺼낼지 정합니다.

실험은 QEMU 11.2.0의 arm64 VM(CPU 2개)에서 Debian 13, 커널 `6.12.123+deb13-arm64`로 했습니다. 소스 링크는 v6.12입니다.

## 버그를 심은 모듈

64바이트 패킷을 1 ms마다 하나씩, 5,000개 처리하는 흉내를 냅니다. `bug` 인자로 실수를 고릅니다.

```c title="packets.c"
// SPDX-License-Identifier: GPL-2.0
/* packets.c - handles 64-byte packets, with one planted bug at a time */
#include <linux/delay.h>
#include <linux/module.h>
#include <linux/slab.h>
#include <linux/string.h>

#define PKT_SIZE 64

static char *bug = "none";		/* none, oob, uaf, leak */
module_param(bug, charp, 0444);
static int count = 5000;		/* packets to handle, 1 ms apart */
module_param(count, int, 0444);

static unsigned long total;

static int handle_packet(int seq)
{
	u8 *pkt = kmalloc(PKT_SIZE, GFP_KERNEL);
	int len = PKT_SIZE;

	if (!pkt)
		return -ENOMEM;
	memset(pkt, seq, PKT_SIZE);

	if (!strcmp(bug, "oob"))
		WRITE_ONCE(pkt[len], 0);	/* terminator lands behind the buffer */
	if (!strcmp(bug, "leak") && seq % 10 == 0)
		return -EINVAL;			/* error path forgets kfree() */

	kfree(pkt);
	if (!strcmp(bug, "uaf"))
		total += READ_ONCE(pkt[0]);	/* statistics after kfree() */
	return 0;
}

static int __init packets_init(void)
{
	int i, failed = 0;

	for (i = 0; i < count; i++) {
		if (handle_packet(i))
			failed++;
		usleep_range(1000, 1100);
	}
	pr_info("packets: bug=%s handled=%d failed=%d\n", bug, count, failed);
	return 0;
}

static void __exit packets_exit(void) { }

module_init(packets_init);
module_exit(packets_exit);
MODULE_DESCRIPTION("Packet handler with planted memory bugs");
MODULE_LICENSE("GPL");
```

- `oob`: 문자열 끝을 표시하는 0을 버퍼 바로 뒤에 씁니다. 1바이트 넘침(out-of-bounds)입니다.
- `uaf`: 해제한 뒤에 통계를 읽습니다(use-after-free).
- `leak`: 열 번에 한 번 오류로 돌아가면서 `kfree()`를 빠뜨립니다.

> ⚠️ `oob`는 커널 메모리를 실제로 망가뜨립니다. 버려도 되는 VM에서만 돌리고, 끝나면 다시 부팅합니다.

```bash
echo "obj-m += packets.o" > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo insmod packets.ko bug=oob; sudo dmesg | tail -1; sudo rmmod packets
```

세 가지를 차례로 돌린 결과입니다.

```text
packets: bug=oob handled=5000 failed=0
packets: bug=uaf handled=5000 failed=0
packets: bug=leak handled=5000 failed=500
```

경고가 하나도 없습니다. 시험은 통과했고, 메모리는 망가졌습니다. 며칠 뒤의 이상한 oops는 이렇게 시작합니다.

## KFENCE: 들어 있지만 꺼져 있습니다

KFENCE는 메모리 할당을 가끔 하나씩 골라 특별한 자리에 놓습니다. 그 자리의 양옆 페이지는 접근이 금지되어 있고, 해제하면 그 페이지도 금지됩니다. 잘못 건드리면 그 순간 예외가 납니다. 나머지 할당은 평소처럼 지나가므로 부담이 작고, [Kconfig](https://github.com/torvalds/linux/blob/v6.12/lib/Kconfig.kfence#L6-L15)는 제품에서도 켤 수 있게 만들었다고 설명합니다.

먼저 내 커널의 상태를 봅니다.

```text
# grep KFENCE_SAMPLE /boot/config-$(uname -r)
CONFIG_KFENCE_SAMPLE_INTERVAL=0
# cat /sys/module/kfence/parameters/sample_interval
0
```

**0이면 꺼진 것입니다.** `CONFIG_KFENCE=y`만 보고 켜져 있다고 생각하면 안 됩니다. 앞의 세 번이 조용했던 이유이기도 합니다. 값은 할당을 고르는 간격(ms)이고, 부팅한 뒤에도 켤 수 있습니다([`param_set_sample_interval()`](https://github.com/torvalds/linux/blob/v6.12/mm/kfence/core.c#L63-L82)).

```text
# echo 100 > /sys/module/kfence/parameters/sample_interval
# dmesg | tail -1
kfence: initialized - using 2097152 bytes for 255 objects at 0x000000009c0100c7-0x000000007370010d
```

2 MB를 쓰는 대가입니다. 같은 모듈을 다시 올립니다. `uaf`의 첫 보고서에서 시스템 콜 쪽 호출은 줄였습니다.

```text
BUG: KFENCE: use-after-free read in packets_init+0xdc/0xff8 [packets]

Use-after-free read at 0x000000006f325bd4 (in kfence-#230):
 packets_init+0xdc/0xff8 [packets]
 ...
kfence-#230: 0x000000006f325bd4-0x00000000a52f3ac9, size=64, cache=kmalloc-64

allocated by task 546 on cpu 0 at 82.287344s (0.000186s ago):
 packets_init+0x60/0xff8 [packets]
 ...
freed by task 546 on cpu 0 at 82.287485s (0.000070s ago):
 packets_init+0xc0/0xff8 [packets]
```

읽은 곳, 할당한 곳, 해제한 곳이 모두 나옵니다. 컴파일러가 `handle_packet()`을 `packets_init()` 안에 합쳤기 때문에 이름은 하나로 보입니다. 오프셋을 소스 줄로 바꾸는 방법은 [Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops)에 있습니다.

`oob`에서는 두 가지 제목이 섞여 나왔습니다.

```text
BUG: KFENCE: out-of-bounds write in packets_init+0x98/0xff8 [packets]
BUG: KFENCE: memory corruption in packets_init+0xc0/0xff8 [packets]
```

버퍼가 페이지의 오른쪽 끝에 놓이면 1바이트만 넘어도 금지된 페이지에 닿아 **쓰는 순간**(`+0x98`) 잡힙니다. 왼쪽 끝에 놓이면 뒤쪽 빈 곳에 채워 둔 무늬가 깨진 것을 **해제할 때**(`+0xc0`) 알아챕니다. 둘째 제목이라면 표시된 줄은 `kfree()`이고, 범인은 그 앞 어딘가에 있습니다.

### KFENCE가 조용하다고 안심할 수는 없습니다

`uaf`는 5,000번 모두 틀렸는데 보고서는 54개였습니다. 100 ms에 할당 하나만 보기 때문입니다. 수십 번에 한 번 틀리는 코드라면 그 순간에 뽑힐 확률은 훨씬 낮습니다. KFENCE는 여러 대를 오래 켜 두는 방법이지, 한 번 돌려 결백을 증명하는 방법이 아닙니다. 1페이지보다 큰 할당은 [아예 고르지 않습니다](https://github.com/torvalds/linux/blob/v6.12/mm/kfence/core.c#L1076).

`leak`에서는 아무것도 나오지 않았습니다. 해제하지 않은 것은 KFENCE가 찾는 잘못이 아닙니다.

## 재빌드 없이 하나 더: SLUB 디버그

`kmalloc()`의 메모리를 나눠 주는 SLUB에도 검사 기능이 있습니다. Debian 커널에 들어 있고(`CONFIG_SLUB_DEBUG=y`), 부팅할 때 커널 명령줄로 켭니다.

```text
slab_debug=FZPU,kmalloc-64
```

`Z`는 버퍼 둘레에 무늬를 두르고, `P`는 해제한 메모리를 채우고, `U`는 누가 할당했는지 적습니다. `F`는 자료구조를 점검합니다([문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/mm/slub.rst)). 캐시 이름을 붙여 `kmalloc-64`만 검사했습니다. 이름은 버퍼 크기와 KFENCE 보고서의 `cache=`에서 압니다.

20번 돌린 `oob`는 20번 모두 걸렸습니다.

```text
[Right Redzone overwritten] 0xffff000002ec3f80-0xffff000002ec3f80 @offset=3968. First byte 0x0 instead of 0xcc
BUG kmalloc-64 (Tainted: G           OE     ): Object corrupt
Allocated in packets_init+0x60/0xff8 [packets] age=0 cpu=0 pid=513
```

0xcc여야 할 자리에 0이 있습니다. 넘쳐 쓴 값이 보이므로 무엇을 쓰다 넘쳤는지 짐작할 수 있습니다. 표본을 뽑지 않는 대신, 캐시 하나의 모든 할당이 느려지고 커집니다.

`uaf`는 하나도 잡지 못했습니다. SLUB은 무늬가 바뀌었는지를 보므로 해제한 뒤에 **쓴** 것만 알고, 읽기만 한 것은 모릅니다.

### 새는 곳 찾기

`U`를 켜면 누수도 찾을 수 있습니다. 할당한 곳마다 아직 살아 있는 개수를 세어 줍니다.

```text
# sort -rn /sys/kernel/debug/slab/kmalloc-64/alloc_traces | head -2
    520 packets_init+0x60/0xff8 [packets] age=11/878/1716 pid=513-526 cpus=0-1
    416 ddebug_add_module+0x78/0x2b0 waste=3328/8 age=2659/2659/2660 pid=1 cpus=0
```

500개는 `leak`이 흘린 것이고, 20개는 앞서 `oob`로 망가져 SLUB이 돌려받지 않은 것입니다. 숫자가 크다고 모두 누수는 아닙니다. **일을 시키기 전과 뒤에 한 번씩 떠서, 끝났는데도 늘어난 줄**을 찾습니다.

어느 캐시가 새는지 모르면 `/proc/slabinfo`를 먼저 비교합니다. 디버그 없이 `leak`을 한 번 돌리자 `kmalloc-64`의 사용 중인 개수가 4,736에서 5,248로 늘었습니다.

## 커널을 다시 빌드해야 하는 것

Debian 커널에는 아래 셋이 꺼져 있습니다. 이 글에서는 커널을 빌드하지 않았으므로 **실행한 결과가 아니라** v6.12의 문서와 Kconfig를 정리한 것입니다. KASAN 보고서의 실제 예는 [Ch 7](/blog/tools/debugging/kernel/chapter07-panic-oops#kasan-report)에 있습니다.

| 검사기 | 켜는 설정 | 찾는 것 | 비용(문서의 값) |
|---|---|---|---|
| [KASAN](https://github.com/torvalds/linux/blob/v6.12/Documentation/dev-tools/kasan.rst) Generic | `CONFIG_KASAN`, `CONFIG_KASAN_GENERIC` | 넘침과 해제 후 사용. 힙, 스택, 전역 변수 | 메모리의 1/8, [약 3배 느려짐](https://github.com/torvalds/linux/blob/v6.12/lib/Kconfig.kasan#L86-L90) |
| [kmemleak](https://github.com/torvalds/linux/blob/v6.12/Documentation/dev-tools/kmemleak.rst) | `CONFIG_DEBUG_KMEMLEAK` | 아무도 가리키지 않는 할당 | 할당과 해제가 느려짐 |
| [KCSAN](https://github.com/torvalds/linux/blob/v6.12/Documentation/dev-tools/kcsan.rst) | `CONFIG_KCSAN` | 잠금 없이 같은 변수를 동시에 건드리는 경쟁 | 기본 설정에서 5배 느려짐 |

- **KASAN**은 표본을 뽑지 않습니다. 틀린 줄이 실행되기만 하면 잡으므로, 재현할 방법이 있다면 가장 빠른 길입니다. 모듈도 그 커널로 다시 빌드해야 검사 코드가 들어갑니다. 기본값은 첫 번째 잘못만 알리는 것이라, 계속 보려면 `kasan_multi_shot`을 명령줄에 넣습니다. arm64에는 메모리를 덜 쓰는 `CONFIG_KASAN_SW_TAGS`와, MTE가 있는 CPU에서 제품에도 쓸 수 있는 `CONFIG_KASAN_HW_TAGS`도 있습니다.
- **kmemleak**은 메모리를 훑어 아무 포인터도 가리키지 않는 할당을 보고합니다. `echo scan > /sys/kernel/debug/kmemleak` 뒤에 같은 파일을 읽습니다. 목록이나 배열에 계속 쌓이기만 하는 메모리는 가리키는 포인터가 있어 나오지 않습니다. 그쪽은 앞의 `alloc_traces`로 봅니다.
- **KCSAN**은 메모리가 아니라 값의 경쟁을 봅니다. "카운터가 가끔 모자란다"처럼 할당과 관계없이 값이 틀릴 때 씁니다.

KASAN과 KCSAN은 함께 켤 수 없으므로([`Kconfig.kcsan`](https://github.com/torvalds/linux/blob/v6.12/lib/Kconfig.kcsan)) 시험용 커널을 따로 만듭니다.

## 어느 것부터 켤까

| 상황 | 먼저 켤 것 |
|---|---|
| 재현할 수 있고 커널을 바꿀 수 있다 | KASAN |
| 현장에서만 나고 커널을 바꿀 수 없다 | KFENCE를 여러 대에 오래 |
| 망가지는 캐시를 안다. 덮어쓰기가 의심된다 | `slab_debug=FZPU,<캐시>` |
| 가동할수록 빈 메모리가 준다 | `slabinfo`로 캐시를 찾고 `alloc_traces`, 또는 kmemleak |
| 메모리는 멀쩡한데 값이 가끔 틀린다 | KCSAN |

검사기가 처음 알린 것부터 고칩니다. 한 번 망가진 뒤의 보고서와 oops는 앞의 결과일 수 있습니다.

## 정리

- 틀린 모듈도 검사기가 없으면 조용히 통과합니다. 시험이 끝났다는 말은 메모리가 멀쩡하다는 뜻이 아닙니다.
- KFENCE는 들어 있어도 `sample_interval`이 0이면 꺼진 것입니다. 켜도 표본만 보므로 조용한 것이 결백은 아닙니다.
- SLUB 디버그는 재부팅만으로 켤 수 있고 덮어쓰기와 누수에 강하지만, 해제한 뒤의 읽기는 놓칩니다.
- 재현할 수 있다면 KASAN 커널을 만드는 편이 결국 빠릅니다.

## 관련 항목

- [Ch 1: User/Kernel 경계와 도구 선택](/blog/tools/debugging/kernel/chapter01-user-kernel-boundary) — 내 커널에 무엇이 켜져 있는지 확인하는 방법
- [Ch 6: crash와 drgn](/blog/tools/debugging/kernel/chapter06-crash-drgn) — 검사기 없이 이미 죽은 커널을 조사할 때
- [Ch 7: Kernel Panic·Oops 메시지 해석](/blog/tools/debugging/kernel/chapter07-panic-oops) — 보고서의 오프셋을 소스 줄로 바꾸는 방법
