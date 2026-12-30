---
title: "Ch 11: Linux drivers/cxl/ 분석 — Mainline kernel CXL 구현"
slug: "embedded/hardware/cxl/chapter11-linux-driver"
date: 2026-05-16T09:11:00
description: "CXL 명령이 -ENXIO나 -ENOTTY로 실패하면 장치가 거절했을까요, 커널이 묻지도 않고 거절했을까요? Linux v6.12의 region commit, mailbox, 오류 복구 코드를 따라가며 어디서 멈췄는지 가려냅니다."
series: "CXL 4.0 Internals"
seriesOrder: 11
tags: [cxl, linux, drivers, sysfs, hdm-decoder]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL 명령이 실패했다고 장치가 거절한 것은 아닙니다.** Linux 드라이버는 장치에 묻기 전에 여러 번 검사하고, 거기서 막히면 장치는 요청이 있었는지도 모릅니다. 고칠 곳을 찾으려면 오류 번호보다 **요청이 장치까지 갔는지**부터 확인합니다.

## 어떤 문제를 푸는가

QEMU 게스트에 256 MB짜리 CXL 메모리 장치 두 대를 달고 세 가지를 해 봤습니다. 셋 다 장치가 고장 난 것처럼 보였습니다.

1. 메모리 구간(region)을 켜려고 `commit`에 1을 썼더니 `No such device or address`가 나왔습니다.
2. `cxl list -H`로 장치의 건강 상태를 물었더니 `mem0`은 나오는데 건강 항목이 없습니다. 로그에는 장치의 상태가 `status: 0`, 곧 성공이라고 적혀 있습니다.
3. 장치에 메모리 오류를 일부러 넣었는데 `dmesg`에 한 줄도 나오지 않았습니다.

장치는 셋 모두에서 멀쩡했습니다. 1번과 2번의 요청은 장치에 닿지 못했고, 3번의 오류는 장치에 기록됐지만 커널까지 오지 못했습니다.

![세 요청이 멈춘 곳. commit은 CPU 캐시 검사에서 -ENXIO로, cxl list -H는 명령 목록 검사에서 -ENOTTY로 막혀 장치에 가지 않음. 오류는 장치의 상태 bit만 켜지고 AER mask에 막혀 dmesg에 나오지 않음](/images/blog/cxl/diagrams/ch11-where-it-stopped.svg)

이 글은 그림의 빨간 칸 세 곳을 커널 코드에서 찾습니다. 그다음 오류 번호와 로그만 보고 **누가 거절했는지** 가리는 방법을 정리합니다. 거절한 쪽을 모르면 멀쩡한 장치를 바꾸거나 QEMU 옵션을 다시 뒤지게 됩니다.

파일과 행 번호는 [Linux v6.12](https://github.com/torvalds/linux/tree/v6.12/drivers/cxl)의 것입니다. 게스트는 [Ch 12의 스크립트](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#이-시리즈의-구성-switch-아래-type-3-두-대)로 띄운 Debian 13 arm64이고, 커널은 6.12 안정판입니다. 배포판의 커널에서는 행 번호가 조금 다르므로 함수 이름으로 찾습니다.

## 장치 발견부터 메모리까지

CXL 카드가 메모리가 되기까지는 네 단계를 지납니다. 단계마다 커널이 만드는 것이 다르므로, 무엇까지 생겼는지 보면 어디까지 왔는지 알 수 있습니다.

| 단계 | 생기는 것 | 맡은 코드 | 이 게스트 |
|---|---|---|---|
| 1. PCI 장치 발견 | `mem0`, `mem1` | `pci.c`의 `cxl_pci_probe()` | 됨 |
| 2. 경로 연결 | `root0`, `port1`, `endpoint3` | `acpi.c`, `port.c`, `mem.c` | 됨 |
| 3. region commit | `region0`의 `commit`이 1 | `core/region.c`, `core/hdm.c` | **여기서 멈춤** |
| 4. 메모리로 등록 | `dax0.0`, 용량이 있는 NUMA 노드 | `drivers/dax/cxl.c`, `kmem.c` | 가지 못함 |

1단계의 `cxl_pci_probe()`(`pci.c:810`)는 장치의 레지스터를 찾고, 드라이버가 장치에 명령을 보내는 창구인 mailbox를 준비하고, 장치에 용량을 물은 뒤 `mem0`을 등록합니다. 끝나면 `dmesg`에 이런 줄이 남습니다.

```text
[   24.355091]  pci0000:0c: host supports CXL
[   25.056769] cxl_pci 0000:0f:00.0: enabling device (0000 -> 0002)
[   25.070060] cxl_pci 0000:10:00.0: enabling device (0000 -> 0002)
```

이때 `cxl list -M`에는 `mem0`(휘발성 256 MB)과 `mem1`(영속 256 MB)이 보입니다. 하지만 장치의 decoder(주소를 장치에 나누어 주는 레지스터) 여덟 개는 모두 `"state":"disabled"`였고, `numactl -H`에서 CXL 쪽 노드는 `size: 0 MB`였습니다. **장치를 찾은 것이지 메모리가 생긴 것은 아닙니다.**

probe가 중간에 끝나 `mem0`조차 없다면 이 글보다 [Kernel Debugging Ch 9](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#probe-흐름-추적)가 맞습니다. probe의 단계마다 실패하면 멈추는지 계속하는지를 표로 정리했습니다.

## Region commit: 장치에 가기 전의 검사

region은 CPU 주소의 한 구간을 어느 장치로 채울지 정한 묶음입니다. 만드는 순서는 [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem#linux에서-decoder가-채워지는-순서)에서 따라갔습니다. 값을 모두 채운 뒤 마지막에 `commit`에 1을 쓰면 `commit_store()`(`core/region.c:353`)가 실행됩니다. 이 함수가 하는 일은 순서가 중요합니다.

| 순서 | 하는 일 | 막히면 | 로그 |
|---|---|---|---|
| 1 | target을 모두 연결했는지 확인(376행) | `-ENXIO` | 없음 |
| 2 | CPU 캐시를 비움(385행) | `-ENXIO` | `Failed to synchronize CPU cache state` |
| 3 | 경로의 decoder를 장치 쪽부터 켬(390행) | 장치의 답에 따라 다름 | 디버그 메시지만 |

장치의 레지스터를 쓰는 것은 3번뿐입니다. 1번과 2번은 커널 혼자 판단하고, 둘 다 같은 `-ENXIO`를 돌려줍니다. 셸은 이 번호를 `No such device or address`로 옮기므로 장치가 없다는 말처럼 들립니다.

### 실제로 막힌 지점 — cache 무효화

게스트의 커널 로그에는 2번의 메시지가 있었습니다(타임스탬프와 레지스터 값은 줄였습니다).

```text
cxl region0: Failed to synchronize CPU cache state
WARNING: CPU: 0 PID: 879 at drivers/cxl/core/region.c:235 cxl_region_invalidate_memregion.isra.0+0x3c/0x58
Call trace:
 cxl_region_invalidate_memregion.isra.0+0x3c/0x58
 commit_store+0xc8/0x100
```

왜 캐시부터 비울까요? 이 주소는 방금까지 다른 뜻이었거나 아무 뜻도 없었습니다. CPU가 그 주소의 옛 내용을 캐시에 들고 있으면, region을 켠 뒤에 새 메모리 대신 옛 값을 읽습니다. 그래서 커널은 비울 방법이 없으면 켜지 않습니다.

비울 방법이 있는지는 `cpu_cache_has_invalidate_memregion()`이 답합니다. v6.12에서 이 함수를 구현한 아키텍처는 x86 하나이고(`arch/x86/Kconfig:76`), 나머지에서는 언제나 거짓입니다. arm64 게스트는 그래서 막혔습니다. x86이라고 늘 되는 것도 아닙니다. x86의 구현은 CPU가 가상 머신 안이라고 알리면(`X86_FEATURE_HYPERVISOR`) 거짓을 돌려줍니다([`set_memory.c` 353~356행](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/pat/set_memory.c#L353-L356)).

| 커널이 도는 곳(v6.12) | 이 검사 |
|---|---|
| x86 서버에 바로 설치 | 통과 |
| x86 가상 머신 | 막힘. hypervisor 표시를 숨기면 통과 |
| arm64 서버와 가상 머신 | 막힘 |

검사를 건너뛰는 `CONFIG_CXL_REGION_INVALIDATION_TEST`도 있지만, 캐시를 비우지 않고 켜는 시험용 옵션입니다. 옛 값을 읽어도 되는 버릴 게스트에서만 씁니다. 게스트에서 다음 단계로 넘어가는 두 가지 방법은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#5단계-region-commit에서-멈춥니다)에 있습니다.

펌웨어가 부팅할 때 이미 켜 둔 decoder는 `commit_store()`를 거치지 않으므로 이 검사와 상관이 없습니다. 그래서 arm64 게스트에서도 [region이 만들어집니다](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#region이-생기는-두-번째-길--펌웨어가-채운-decoder).

### 캐시 검사를 지나면 장치가 답합니다

3번까지 가면 `cxl_decoder_commit()`(`core/hdm.c:627`)이 decoder마다 주소와 크기를 쓰고 Commit bit를 켭니다. 그다음 `cxld_await_commit()`(607행)이 장치의 답을 기다립니다. 오류 번호가 비로소 장치의 사정을 말해 주는 곳입니다.

| 장치의 답 | 반환값 |
|---|---|
| Committed bit를 켬 | 성공 |
| Commit Error bit를 켬 | `-EIO` |
| 20번을 봐도 둘 다 꺼져 있음 | `-ETIMEDOUT` |

두 bit가 함께 켜져 있으면 오류로 봅니다. 한 번 볼 때마다 적어도 1 ms를 쉬므로 20번은 20 ms보다 길 수 있습니다.

레지스터를 쓰기 전에 `-EBUSY`로 돌아오는 경우도 둘 있습니다. 앞 번호의 decoder가 아직 꺼져 있거나, 장치가 내용을 지우는 중(sanitize)일 때입니다. 한 번 `-EIO`나 `-ETIMEDOUT`으로 실패한 decoder를 다시 켤 때도 [이 값이 나올 수 있습니다](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#commit이-하는-일). `-EBUSY`는 순서나 때를 고치라는 뜻이고, `-EIO`는 장치가 설정을 보고 거절했다는 뜻입니다. 이 게스트는 2번에서 멈췄으므로 이 표의 답은 받아 보지 못했습니다.

## Mailbox: transport 성공과 명령 성공

두 번째 증상으로 갑니다. 용량이나 건강 상태를 물을 때 드라이버는 mailbox에 명령 번호를 쓰고 답을 기다립니다. 결과를 알리는 자리가 둘이라 헷갈리기 쉽습니다.

| 자리 | 누가 채우나 | 뜻 |
|---|---|---|
| `ioctl()`의 반환값 | 커널 | 명령을 장치와 주고받는 일이 끝났는가 |
| 구조체의 `retval` | 장치의 답을 커널이 옮김 | 장치가 그 명령을 해냈는가 |

우편에 비유하면 앞의 것은 배달이 됐는지, 뒤의 것은 편지의 답입니다. 배달이 안 됐으면 답은 없습니다. 실제로 `cxl_send_cmd()`(`core/mbox.c:636`)는 앞에서 실패하면 바로 돌아가고 **`retval`을 고치지 않습니다.** 프로그램이 처음에 0을 넣어 두었다면 0이 그대로 남습니다.

`cxl list -m mem0 -H`를 `CXL_LOG=debug`로 다시 실행하니 바로 이 모양이었습니다.

```text
libcxl: cxl_cmd_do_query: mem0: supports 25 commands
libcxl: cxl_cmd_validate: mem0: Get Health Info: in: 0, out 18, flags: 00000000
libcxl: cxl_cmd_submit: mem0: submitting SEND cmd: in: 0, out: 18
libcxl: cxl_cmd_submit: mem0: got SEND cmd: in: 0, out: 18, retval: -25, status: 0
```

이름이 엇갈리니 주의합니다. libcxl이 `retval`이라고 찍은 -25가 `ioctl()`의 결과이고, `status`가 구조체의 `retval`입니다. -25는 `-ENOTTY`입니다. 커널은 probe 때 장치에서 지원하는 명령의 목록을 받아 두고(CEL, Command Effects Log), 목록에 없는 명령은 보내지 않고 이 값을 돌려줍니다(`core/mbox.c:449-450`). QEMU 11.1.3의 명령 표에는 [Get Health Info가 없습니다](https://github.com/qemu/qemu/blob/v11.1.3/hw/cxl/cxl-mailbox-utils.c#L4491-L4496). 그러므로 `status: 0`은 "건강함"도 "성공"도 아니고, **아무도 답하지 않은 칸**입니다.

커널이 스스로 보내는 명령은 다른 함수를 지납니다. `cxl_internal_send_cmd()`(`core/mbox.c:244`)이고, 두 자리의 결과를 오류 번호 하나로 합칩니다. 다음은 주석과 빈 줄을 줄인 발췌입니다.

```c title="drivers/cxl/core/mbox.c (v6.12)"
	if (mbox_cmd->size_in > cxl_mbox->payload_size ||
	    mbox_cmd->size_out > cxl_mbox->payload_size)
		return -E2BIG;
	/* ... */
	rc = cxl_mbox->mbox_send(cxl_mbox, mbox_cmd);
	if (WARN_ONCE(rc == -EIO, "Bad return code: -EIO"))
		return -ENXIO;
	if (rc)
		return rc;
	if (mbox_cmd->return_code != CXL_MBOX_CMD_RC_SUCCESS &&
	    mbox_cmd->return_code != CXL_MBOX_CMD_RC_BACKGROUND)
		return cxl_mbox_cmd_rc2errno(mbox_cmd);
	/* ... */
	if (mbox_cmd->size_out < min_out)
		return -EIO;
```

`cxl_mbox_cmd_rc2errno()`가 쓰는 표(`cxlmem.h:148-179`)를 보면 장치의 오류 코드가 거의 다 `-ENXIO`로 바뀝니다. "내부 오류", "암호가 틀림", "펌웨어 인증 실패"가 모두 같은 번호입니다. 장치가 무엇이라고 답했는지는 번호에서 사라지고, `cxl_pci`의 디버그 메시지 `Mailbox operation had an error:` 뒤에만 남습니다. 평소에 꺼져 있으므로 root로 `echo 'module cxl_pci +p' > /proc/dynamic_debug/control`로 켠 뒤 같은 명령을 다시 보냅니다([Kernel Debugging Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)).

`CXL_MBOX_CMD_RC_BACKGROUND`는 "받았고 뒤에서 하는 중"이라는 답입니다. v6.12의 드라이버는 대부분의 명령에서 끝날 때까지 기다렸다가 최종 결과로 바꿔 줍니다. 내용을 지우는 sanitize만 기다리지 않습니다(`pci.c:302-314`). sanitize가 성공으로 돌아왔다면 다 지웠다는 말이 아니라 시작했다는 말입니다.

## 같은 번호, 다른 자리: PC에서 돌려 봅니다

`-ENXIO`가 몇 군데에서 나오는지, `retval`이 정말 그대로 남는지는 장치 없이도 확인할 수 있습니다. v6.12 소스에서 앞에 나온 함수를 **고치지 않고** 잘라 내어 PC에서 컴파일하고, 가짜 장치에 요청이 몇 번 닿았는지 셌습니다. `retval`에는 미리 99를 넣었습니다.

```text
ioctl                             returns     retval  device asked
identify, all well                0           0       1
health, not in device's list      -ENOTTY     99      0
identify, device says internal    0           4       1
identify, device never answers    -ETIMEDOUT  99      1

kernel's own command              returns     device asked
wants more than the mailbox holds -E2BIG      0
device says internal              -ENXIO      1
device says security state        -ENXIO      1
answer is 4 bytes short           -EIO        1

echo 1 > region0/commit           returns     decoder written  kernel log
no target yet                     -ENXIO      0                -
CPU cannot flush                  -ENXIO      0                Failed to synchronize CPU cache state
device sets Commit Error          -EIO        1                -
device sets neither bit           -ETIMEDOUT  1                -
device sets Committed             ok          1                -
```

`device asked`와 `decoder written`이 0인 네 줄은 커널이 혼자 거절한 것입니다. 여기서 세 가지를 읽을 수 있습니다.

- **`-ENXIO`가 네 번 나왔습니다.** 둘은 장치에 가지 않았고 둘은 장치가 거절한 것입니다. 번호만으로는 가를 수 없습니다.
- **`retval`의 99는 두 줄에서 그대로입니다.** 장치가 답하지 않았기 때문입니다. `ioctl()`이 실패했으면 `retval`은 읽지 않습니다.
- **셋째 줄은 `ioctl()`이 0인데 실패입니다.** 장치가 내부 오류(4)를 답했습니다. `ioctl()`만 확인하는 프로그램은 이 실패를 놓칩니다.

이 실행이 보여 주는 것은 커널이 답을 어떻게 옮기는가까지입니다. 장치의 답은 지어낸 것이고, 켜는 decoder도 경로 전체가 아니라 하나뿐입니다. 전체 코드는 [아래](#전체-코드)에 있습니다.

## RAS와 재시도: AER에서 CXL.mem 재시작까지

세 번째 증상은 방향이 반대입니다. 요청이 장치로 가는 길이 아니라, 장치의 오류가 커널로 오는 길이 막혔습니다. RAS(Reliability, Availability, Serviceability)는 오류를 기록하고 견디는 기능을 묶어 부르는 말입니다.

QEMU를 밖에서 조종하는 QMP(QEMU Machine Protocol)의 `cxl-inject-correctable-error`와 `cxl-inject-uncorrectable-errors`로 `mem1`(`10:00.0`)에 오류를 넣었습니다. CXL.mem의 전송 오류는 PCIe의 오류 보고 기능인 AER(Advanced Error Reporting)를 타고 root port로 갑니다. `lspci -vvv -s 10:00.0`에서 AER 레지스터를 보니 이랬습니다.

```text
UESta:	... UncorrIntErr+ ...
UEMsk:	... UncorrIntErr+ ...
CEMsk:	... AdvNonFatalErr+ CorrIntErr+ HeaderOF+
```

`UESta`는 상태, `UEMsk`와 `CEMsk`는 mask이고 `+`는 1입니다. 오류는 **기록됐고, 동시에 가려져** 있습니다. mask가 1이면 장치는 root port에 알리지 않습니다. root port의 인터럽트 수도 0이었습니다.

CXL 장치는 자기 오류를 AER의 internal error로 알리는데, PCIe에서 이 종류는 처음부터 가려져 있습니다. v6.12의 드라이버는 이것을 풀어 주지 않습니다. `cxl_pci_ras_unmask()`(`pci.c:525`)는 이름과 달리 CXL 쪽 mask만 풀고 AER의 mask는 그대로 둡니다. AER 쪽을 푸는 `pci_aer_unmask_internal_errors()`는 CXL 1.1 방식으로 연결된 장치를 위해서만 불립니다(`drivers/pci/pcie/aer.c:1066-1073`).

원인이 맞는지는 mask를 풀고 같은 오류를 다시 넣어 보면 압니다. AER의 시작에서 `0x08`이 정정하지 못한 오류의 mask, `0x14`가 정정한 오류의 mask이고, internal error는 각각 bit 22와 bit 14입니다.

> ⚠️ 버려도 되는 게스트에서만 합니다. 풀고 나면 정정하지 못한 오류가 링크 reset과 드라이버 분리로 이어집니다. 그 장치의 메모리를 쓰고 있는 서버라면 시스템이 멈출 수 있습니다. 다시 가릴 때는 같은 레지스터에 `400000:400000`과 `4000:4000`을 씁니다. 형식은 `값:바꿀 bit`입니다.

```bash
setpci -s 10:00.0 ECAP_AER+8.L=0:400000
setpci -s 10:00.0 ECAP_AER+14.L=0:4000
```

이번에는 로그가 나왔습니다. 먼저 정정한 오류입니다. 두 로그 모두 타임스탬프와 일부 줄을 줄였습니다.

```text
pcieport 0000:0c:00.0: AER: Correctable error message received from 0000:10:00.0
cxl_pci 0000:10:00.0: PCIe Bus Error: severity=Correctable, type=General, (Component ID)
cxl_pci 0000:10:00.0:    [14] CorrIntErr
```

정정하지 못한 오류는 복구까지 이어졌습니다.

```text
pcieport 0000:0c:00.0: AER: Uncorrectable (Fatal) error message received from 0000:10:00.0
cxl_pci 0000:10:00.0: mem1: frozen state error detected, disable CXL.mem
pcieport 0000:0e:01.0: AER: Downstream Port link has been reset (0)
cxl_pci 0000:10:00.0: mem1: restart CXL.mem after slot reset
cxl_pci 0000:10:00.0: mem1: error resume successful
pcieport 0000:0e:01.0: AER: device recovery successful
```

둘째 줄을 찍는 `cxl_error_detected()`(`core/pci.c:921`)는 오류의 심각도에 따라 다르게 답합니다.

| PCI 채널의 상태 | 드라이버가 하는 일 | PCI 쪽에 하는 답 |
|---|---|---|
| normal, CXL 상태 bit가 꺼져 있음 | 없음 | 계속 써도 됨(`CAN_RECOVER`) |
| normal, CXL 상태 bit가 켜져 있음 | memdev의 드라이버를 뗌 | reset 필요(`NEED_RESET`) |
| frozen. 치명적인 오류 | memdev의 드라이버를 뗌 | reset 필요(`NEED_RESET`) |
| permanent failure | 없음 | 포기(`DISCONNECT`) |
| 어느 상태든 드라이버가 이미 떨어져 있음 | 없음 | 포기(`DISCONNECT`) |

링크를 reset한 뒤에는 `cxl_slot_reset()`(`pci.c:961`)이 드라이버를 다시 붙입니다. 게스트에서도 복구 뒤에 `mem1`이 그대로 보였습니다.

**`recovery successful`은 장치를 다시 붙였다는 말이지 데이터가 남았다는 말이 아닙니다.** 이 장치에는 region이 없어 쓰던 메모리도 없었습니다. region이 있었다면 드라이버를 떼는 순간 그 메모리를 쓰던 프로그램이 문제가 됩니다. 커널의 주석도 이 상황을 두고 시스템이 죽을 가능성이 크다고 적습니다(`core/pci.c:940-943`). 쓰던 장치가 빠진 뒤의 모습은 [Postmortem Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)에 있습니다.

어떤 오류였는지는 trace event에 남습니다. `cxl monitor`가 받은 `cxl_aer_uncorrectable_error`에는 `"status":128`이 있었습니다. 128은 bit 7이고, [`core/trace.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/trace.h)에서 `CXL_RAS_UC_MEM_DATA_ECC`, 곧 넣은 오류와 같은 메모리 데이터의 ECC(Error-Correcting Code) 오류입니다.

## 관측 명령 모음

이 글에서 상태를 읽을 때 쓴 명령입니다. 모두 읽기만 합니다.

```bash
ls /sys/bus/cxl/devices/
cxl list -vvv
cxl list -R -i -u
CXL_LOG=debug cxl list -m mem0 -H
lspci -vvv -s 10:00.0 | grep -E 'UESta|UEMsk|CESta|CEMsk'
dmesg | grep -iE 'cxl|aer'
journalctl -u cxl-monitor -o cat
```

마지막 명령에 기록이 없다고 오류가 없었던 것은 아닙니다. 게스트의 `cxl-monitor.service`는 켜져 있었지만 오류를 넣은 직후 journal에는 시작 메시지만 있었습니다. trace 버퍼는 일정 비율(`buffer_percent`, 기본 50)이 차야 읽는 쪽을 깨우기 때문에 한두 건은 버퍼에서 기다릴 수 있습니다. 이벤트가 안 보이면 서비스를 멈추고 `cxl monitor --log=<파일>`로 직접 받으면서 이 값을 0으로 낮춥니다. 게스트에서는 둘을 함께 바꾸자 바로 보였고, 하나만 바꿔도 되는지는 확인하지 않았습니다. 이벤트가 어디서 끊겼는지 차례로 찾는 방법은 [Embedded Debugging Ch 9](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot)에 있습니다.

## 누가 거절했는지 가리기

지금까지의 자리를 증상에서 거꾸로 찾을 수 있게 모았습니다. 셋째 칸이 "아니요"이면 장치가 거절한 것이 아닙니다. 고칠 곳은 커널과 CPU 쪽 설정이거나 빠뜨린 값이고, `ENOTTY`라면 그 장치에 없는 기능입니다.

| 보이는 것 | 함께 볼 것 | 장치까지 갔나 | 다음에 할 일 |
|---|---|---|---|
| commit이 `ENXIO`, 로그에 `Failed to synchronize CPU cache state` | `uname -m`, 가상 머신인지 | 아니요 | 커널과 CPU 쪽 문제. 위의 표 |
| commit이 `ENXIO`, 로그 없음 | region의 `size`, `target0` | 아니요 | 빠진 값을 채움 |
| commit이 `EBUSY` | 앞 번호의 decoder, 진행 중인 sanitize | 이번 설정은 아니요 | 순서를 맞추거나 기다림. 앞서 `EIO`로 실패한 decoder라면 그 원인부터 봄 |
| commit이 `EIO`나 `ETIMEDOUT` | decoder에 쓰려던 주소와 크기 | 예 | 장치의 문서와 펌웨어 |
| `ioctl()`이 `ENOTTY` | 장치가 알린 명령 목록 | 아니요 | 장치가 없는 기능. `retval`은 무시 |
| `ioctl()`이 `ETIMEDOUT` | `dmesg`의 `mailbox timeout` | 예, 답이 없음 | 장치의 펌웨어 |
| `ioctl()`은 0, `retval`은 0이 아님 | `retval`의 값 | 예 | 장치의 거절. 값의 뜻은 `cxlmem.h:148` |
| 오류를 넣었거나 의심되는데 로그 없음 | `lspci -vvv`의 상태 bit와 mask | 장치에는 기록됨 | 상태가 `+`, mask도 `+`이면 보고가 가려진 것 |

`ENXIO`에 로그가 없을 때 원인이 target만은 아닙니다. 값을 하나씩 쓰다가 만나는 다른 `ENXIO`들은 [Kernel Debugging Ch 9의 표](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#region이-생기는-첫-번째-길--sysfs-쓰기)에 있습니다. 마지막 줄에서 상태 bit까지 꺼져 있다면 장치가 오류를 기록하지 않았거나 이미 지워진 것이므로 mask를 풀어도 나오지 않습니다.

## 정리

- 처음의 세 증상 가운데 장치가 거절한 것은 없습니다. commit은 CPU 캐시 검사에서, 건강 상태는 명령 목록에서, 오류 보고는 AER mask에서 막혔습니다.
- `-ENXIO`는 커널이 혼자 거절할 때도, 장치가 거절할 때도 나옵니다. 번호가 아니라 로그와 장치까지 갔는지로 가릅니다.
- `ioctl()`의 결과를 먼저 보고, 0일 때만 `retval`을 읽습니다. 실패한 `ioctl()` 옆의 0은 성공이 아닙니다.
- 복구에 성공했다는 로그는 장치가 돌아왔다는 뜻입니다. 데이터가 남았는지는 따로 확인합니다.

다음 [Ch 12: QEMU CXL 에뮬레이션](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에서는 이 게스트를 직접 띄우고, QEMU에서 통과한 결과 가운데 실제 장치에서 다시 확인할 것을 가려냅니다.

## 전체 코드

새 폴더에 `cut.py`와 `who.c`를 두고 실행합니다. `cut.py`는 받아 온 커널 소스에서 함수를 그대로 잘라 `kernel.inc`를 만들고, `who.c`는 그 함수가 부르는 커널 기능을 PC용으로 흉내 냅니다.

```bash
mkdir k
for f in cxlmem.h core/mbox.c core/region.c core/hdm.c; do
  curl -fsSL "https://raw.githubusercontent.com/torvalds/linux/v6.12/drivers/cxl/$f" -o "k/${f#core/}"
done
python3 cut.py
cc -std=gnu11 -Wno-pointer-sign who.c -o who && ./who
```

<details>
<summary>cut.py와 who.c</summary>

```python title="cut.py"
# cut.py - copy whole functions out of the v6.12 kernel sources, unchanged
import re

def function(path, name):
    text = open(path, encoding="utf-8").read()
    m = re.search(r"^(?:static )?\w[\w ]*[ *]" + name + r"\([^;{]*\)\n\{.*?^\}\n", text, re.M | re.S)
    if not m:
        raise SystemExit(f"{name} not found in {path}")
    return m.group(0)

table = open("k/cxlmem.h", encoding="utf-8").read()
start = table.index("#define CMD_CMD_RC_TABLE")
out = [table[start:table.index("/*", start)]]            # return codes and rc2errno
for path, names in {
    "k/mbox.c": ["cxl_internal_send_cmd", "cxl_to_mem_cmd", "cxl_validate_cmd_from_user",
                 "handle_mailbox_cmd_from_user", "cxl_send_cmd"],
    "k/hdm.c": ["cxld_await_commit"],
    "k/region.c": ["cxl_region_invalidate_memregion", "commit_store"],
}.items():
    out += [function(path, n) for n in names]
open("kernel.inc", "w").write("\n".join(out))
```

```c title="who.c"
/* who.c - run the v6.12 checks on a PC and count what reaches a fake device */
#include <errno.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>

typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
typedef int32_t s32;
#define __user
#define __iomem
#define BIT(n) (1u << (n))
#define FIELD_GET(mask, reg) (((reg) & (mask)) / ((mask) & -(mask)))
#define WARN_ONCE(cond, ...) (cond)
#define dev_WARN_ONCE(dev, cond, ...) (void)(cond)
#define dev_dbg(...) (void)0
#define dev_info_once(...) (void)0
#define dev_WARN(dev, msg) (klog = msg)
#define IS_ENABLED(option) 0                /* the test bypass is off, as in Debian */
#define u64_to_user_ptr(x) ((void *)(uintptr_t)(x))
#define copy_from_user(to, from, n) (memcpy(to, from, n), 0)
#define copy_to_user(to, from, n) (memcpy(to, from, n), 0)
#define test_bit(nr, map) ((*(map) >> (nr)) & 1)
#define container_of(p, type, field) ((type *)((char *)(p) - offsetof(type, field)))
#define CXL_VARIABLE_PAYLOAD (~0u)
#define CXL_MEM_COMMAND_FLAG_MASK 1u
#define CXL_HDM_DECODER0_CTRL_OFFSET(i) (0x20 * (i) + 0x20)
#define CXL_HDM_DECODER0_CTRL_COMMIT BIT(9)
#define CXL_HDM_DECODER0_CTRL_COMMITTED BIT(10)
#define CXL_HDM_DECODER0_CTRL_COMMIT_ERROR BIT(11)
#define COMMIT_TIMEOUT_MS 20
#define IORES_DESC_CXL 0

static const char *klog;                    /* the last kernel warning */
static int touched;                         /* commands or commits the device saw */

/* mailbox side */
enum { CXL_MEM_COMMAND_ID_IDENTIFY = 1, CXL_MEM_COMMAND_ID_RAW, HEALTH, CXL_MEM_COMMAND_ID_MAX };
struct device { int unused; };
struct device_attribute;
struct cxl_command_info { u32 id, flags, size_in, size_out; };
struct cxl_mem_command { struct cxl_command_info info; u16 opcode; };
struct cxl_send_command {
    u32 id, flags;
    union { struct { u16 opcode, rsvd; } raw; u32 rsvd; };
    u32 retval;
    struct { u32 size, rsvd; u64 payload; } in, out;
};
struct cxl_mbox_cmd {
    u16 opcode; void *payload_in, *payload_out;
    size_t size_in, size_out, min_out; u16 return_code;
};
struct cxl_mailbox {
    size_t payload_size;
    int (*mbox_send)(struct cxl_mailbox *, struct cxl_mbox_cmd *);
};
struct cxl_dev_state { struct device *dev; struct cxl_mailbox cxl_mbox; };
struct cxl_memdev_state { struct cxl_dev_state cxlds; unsigned long enabled_cmds[1], exclusive_cmds[1]; };
struct cxl_memdev { struct device dev; struct cxl_dev_state *cxlds; };
#define to_cxl_memdev_state(s) container_of(s, struct cxl_memdev_state, cxlds)

static struct cxl_mem_command cxl_mem_commands[] = {
    [CXL_MEM_COMMAND_ID_IDENTIFY] = { { CXL_MEM_COMMAND_ID_IDENTIFY, 0, 0, 0x43 }, 0x4000 },
    [HEALTH] = { { HEALTH, 0, 0, 0x12 }, 0x4200 },
};
static int cxl_to_mem_cmd_raw(struct cxl_mem_command *m, const struct cxl_send_command *s,
                              struct cxl_memdev_state *mds) { return -EPERM; }
static int cxl_mbox_cmd_ctor(struct cxl_mbox_cmd *m, struct cxl_memdev_state *mds, u16 op,
                             size_t in, size_t out, u64 payload)
{
    *m = (struct cxl_mbox_cmd){ .opcode = op, .size_in = in, .size_out = out,
                                .payload_out = calloc(1, out) };
    return m->payload_out ? 0 : -ENOMEM;
}
static void cxl_mbox_cmd_dtor(struct cxl_mbox_cmd *m) { free(m->payload_out); }

/* region side */
enum { CXL_CONFIG_IDLE, CXL_CONFIG_INTERLEAVE_ACTIVE, CXL_CONFIG_ACTIVE,
       CXL_CONFIG_RESET_PENDING, CXL_CONFIG_COMMIT };
struct cxl_region_params { int state, interleave_ways; };
struct cxl_region { struct device dev; struct cxl_region_params params; };
#define to_cxl_region(d) container_of(d, struct cxl_region, dev)
#define down_write_killable(sem) 0
#define down_write(sem) (void)0
#define up_write(sem) (void)0
#define device_release_driver(dev) (void)0
#define cxl_region_decode_reset(region, n) (void)0
static int kstrtobool(const char *s, bool *v) { *v = *s == '1'; return 0; }
static bool cpu_can_flush;
static bool cpu_cache_has_invalidate_memregion(void) { return cpu_can_flush; }
static void cpu_cache_invalidate_memregion(int desc) { }
static u32 ctrl_reg, answer;                /* decoder control, and how the device reacts */
static u32 readl(void *addr) { return ctrl_reg; }
static void writel(u32 v, void *addr) { ctrl_reg = v; }
static char regs[64];
static void fsleep(unsigned long us) { }
static int cxl_region_decode_commit(struct cxl_region *cxlr);

#include "kernel.inc"

/* stand-in: one decoder instead of the walk from the device up to the root */
static int cxl_region_decode_commit(struct cxl_region *cxlr)
{
    touched++;
    writel(CXL_HDM_DECODER0_CTRL_COMMIT | answer, NULL);
    return cxld_await_commit(regs, 0);
}

static int transport, device_code, short_by;
static int fake_send(struct cxl_mailbox *m, struct cxl_mbox_cmd *c)
{
    touched++;
    if (transport)
        return transport;
    c->return_code = device_code;
    c->size_out = device_code ? 0 : c->size_out - short_by;
    return 0;
}

static const char *name(long rc)
{
    switch (rc) {
    case -ENXIO: return "-ENXIO";         case -ENOTTY: return "-ENOTTY";
    case -EIO: return "-EIO";             case -E2BIG: return "-E2BIG";
    case -ETIMEDOUT: return "-ETIMEDOUT"; case 0: return "0";
    }
    return rc > 0 ? "ok" : "?";
}

int main(void)
{
    static struct cxl_memdev_state mds;
    struct cxl_memdev md = { .cxlds = &mds.cxlds };
    struct { const char *what; u32 id; int transport, code; } user[] = {
        { "identify, all well", CXL_MEM_COMMAND_ID_IDENTIFY, 0, 0 },
        { "health, not in device's list", HEALTH, 0, 0 },
        { "identify, device says internal", CXL_MEM_COMMAND_ID_IDENTIFY, 0, CXL_MBOX_CMD_RC_INTERNAL },
        { "identify, device never answers", CXL_MEM_COMMAND_ID_IDENTIFY, -ETIMEDOUT, 0 },
    };
    mds.cxlds.cxl_mbox = (struct cxl_mailbox){ 512, fake_send };
    mds.enabled_cmds[0] = BIT(CXL_MEM_COMMAND_ID_IDENTIFY);

    puts("ioctl                             returns     retval  device asked");
    for (int i = 0; i < 4; i++) {
        char buf[0x43];
        struct cxl_send_command s = { .id = user[i].id, .retval = 99,
            .out = { .size = sizeof(buf), .payload = (uintptr_t)buf } };
        touched = 0; transport = user[i].transport; device_code = user[i].code;
        int rc = cxl_send_cmd(&md, &s);
        printf("%-33s %-11s %-7u %d\n", user[i].what, name(rc), s.retval, touched);
    }

    struct { const char *what; size_t want; int code, short_by; } inside[] = {
        { "wants more than the mailbox holds", 4096, 0, 0 },
        { "device says internal", 64, CXL_MBOX_CMD_RC_INTERNAL, 0 },
        { "device says security state", 64, CXL_MBOX_CMD_RC_SECURITY, 0 },
        { "answer is 4 bytes short", 64, 0, 4 },
    };
    puts("\nkernel's own command              returns     device asked");
    transport = 0;
    for (int i = 0; i < 4; i++) {
        struct cxl_mbox_cmd c = { .size_out = inside[i].want };
        touched = 0; device_code = inside[i].code; short_by = inside[i].short_by;
        int rc = cxl_internal_send_cmd(&mds.cxlds.cxl_mbox, &c);
        printf("%-33s %-11s %d\n", inside[i].what, name(rc), touched);
    }

    struct { const char *what; int state; bool flush; u32 answer; } region[] = {
        { "no target yet", CXL_CONFIG_INTERLEAVE_ACTIVE, true, 0 },
        { "CPU cannot flush", CXL_CONFIG_ACTIVE, false, 0 },
        { "device sets Commit Error", CXL_CONFIG_ACTIVE, true, CXL_HDM_DECODER0_CTRL_COMMIT_ERROR },
        { "device sets neither bit", CXL_CONFIG_ACTIVE, true, 0 },
        { "device sets Committed", CXL_CONFIG_ACTIVE, true, CXL_HDM_DECODER0_CTRL_COMMITTED },
    };
    puts("\necho 1 > region0/commit           returns     decoder written  kernel log");
    for (int i = 0; i < 5; i++) {
        struct cxl_region r = { .params = { region[i].state, 1 } };
        touched = 0; klog = "-\n"; cpu_can_flush = region[i].flush; answer = region[i].answer;
        long rc = commit_store(&r.dev, NULL, "1\n", 2);
        printf("%-33s %-11s %-16d %s", region[i].what, name(rc), touched, klog);
    }
    return 0;
}
```

</details>

macOS 27.2.1의 Apple clang 21.0.0에서 돌렸습니다.

## 관련 항목

- [Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — region을 sysfs로 한 단계씩 만드는 순서
- [Kernel Debugging Ch 9: drivers/cxl 코드 분석](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough) — 모듈이 맞물리는 순서와 증상별 함수
- [Modern Embedded Recipes 11-17: Linux CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) — 실제 서버에서 끊긴 층을 찾는 스크립트
- [Linux v6.12 CXL sysfs ABI](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl) — region과 decoder 파일의 정의

## 시리즈 자료 출처 안내

이 글은 Linux v6.12의 `drivers/cxl/`과 `drivers/pci/pcie/aer.c`, `arch/x86/mm/pat/set_memory.c`, ndctl v81, QEMU v11.1.3 소스와 Debian 13 arm64 게스트에서 얻은 dmesg·sysfs·`cxl` 출력을 근거로 합니다. 게스트의 커널은 6.12.116과 6.12.118입니다. 실제 CXL 하드웨어는 쓰지 않았습니다. 전체 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
