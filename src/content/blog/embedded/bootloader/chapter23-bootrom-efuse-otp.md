---
title: "SoC BootROM·eFuse·OTP — 부팅의 0단계 분석"
slug: "embedded/bootloader/chapter23-bootrom-efuse-otp"
date: 2026-05-19T09:23:00
description: "i.MX8MM 보드에 secure boot용 fuse를 태우기 전에 무엇을 확인할지 정합니다. BootROM이 이미지를 찾고 검증하는 순서, U-Boot fuse 명령의 read·sense·override·prog 차이, 태우지 않고 연습하고 전후를 비교하는 방법을 다룹니다."
series: "Bootloader Internals"
seriesOrder: 23
tags: [embedded, bootloader, bootrom, efuse, otp, secure-boot]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **fuse는 되돌릴 수 없으므로 태우는 명령보다 앞뒤의 확인이 더 중요합니다.** 태우기 전에 fuse를 직접 읽어 저장하고, `fuse override`로 명령을 연습하고, 태운 뒤에 다시 읽어 비교합니다. 서명 검사를 강제하는 마지막 fuse는 서명한 이미지가 문제없이 부팅된 다음에만 태웁니다.

## 어떤 문제를 푸는가

i.MX 8M Mini(이하 i.MX8MM) 보드를 출하하면서 우리 회사가 서명한 부트로더만 실행되게 하려고 합니다. 동료가 i.MX 6 제품에서 쓰던 절차를 가져왔습니다.

> ⚠️ **실행하면 안 되는 예입니다.** 다른 칩의 번호와 문서의 예시 값입니다.

```text
# fuse prog 3 0 0x20593752
# fuse prog 3 1 0x6ACE6962
...
# fuse prog 3 7 0x1190FD4D
# fuse prog 0 6 0x00000002
```

fuse는 칩 안에 있는 한 번만 쓸 수 있는 비트입니다. OTP(One-Time Programmable) 메모리, eFuse도 이 글에서는 같은 뜻입니다. 0을 1로 바꿀 수는 있어도 다시 0으로 돌릴 수 없습니다. **이 명령을 이 보드에서 실행해도 될까요? 확신하려면 무엇을 확인하고, 태우지 않고 어디까지 연습할 수 있을까요?**

답하려면 fuse를 읽는 주인공부터 알아야 합니다. 칩에 새겨진 첫 프로그램, **BootROM**입니다. 이 글의 코드는 U-Boot v2024.04이고, 실제 보드에서 fuse를 읽거나 태우지는 않았습니다.

## BootROM이 하는 일

전원이 들어오면 BootROM은 보드의 스위치나 fuse로 부팅 장치를 고르고, 이미지를 찾아 칩 안의 메모리에 올리고, 검사한 다음 그리로 넘어갑니다. 이 코드는 고칠 수 없으므로 우리가 맞춰야 합니다.

### 정해진 위치에서 헤더를 찾습니다

ROM은 파일 이름을 모릅니다. i.MX8MM은 SD 카드의 33 KB 위치를 읽습니다. [보드 문서](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/nxp/imx8mm_evk.rst)의 쓰기 명령에 이 숫자가 있습니다.

> ⚠️ `dd`는 `of=`에 적은 장치를 덮어씁니다. `lsblk`로 SD 카드의 이름을 먼저 확인합니다.

```bash
sudo dd if=flash.bin of=/dev/sd[x] bs=1024 seek=33 conv=notrunc
```

그 자리에는 IVT(Image Vector Table)라는 헤더가 있어야 합니다. `imx8mm_evk` 설정으로 빌드한 `flash.bin`의 첫 48바이트입니다.

```text
00000000: d100 2041 0010 7e00 0000 0000 0000 0000  .. A..~.........
00000010: e00f 7e00 c00f 7e00 c065 8000 0000 0000  ..~...~..e......
00000020: c00b 7e00 007a 0200 0000 0000 0000 0000  ..~..z..........
```

[`flash_header_v2_t`와 `boot_data_t`](https://github.com/u-boot/u-boot/blob/v2024.04/include/imximage.h)의 순서로 읽으면 다음과 같습니다.

| 오프셋 | 필드 | 값 | 뜻 |
|---|---|---|---|
| `0x00` | header | `D1 00 20 41` | IVT의 표시, 길이 32바이트, 버전 |
| `0x04` | entry | `0x007E1000` | SPL의 시작 주소 |
| `0x14` | self | `0x007E0FC0` | IVT 자신이 놓일 주소 |
| `0x18` | csf | `0x008065C0` | 서명 블록의 자리 |
| `0x20` | start | `0x007E0BC0` | 이미지를 올릴 시작 주소 |
| `0x24` | size | `0x00027A00` | ROM이 읽을 크기 |

`entry`는 SPL을 빌드한 주소 `CONFIG_SPL_TEXT_BASE=0x7E1000`과 같습니다. DRAM이 아직 꺼져 있으므로 칩 안의 메모리입니다. `csf`는 서명하지 않은 이미지에도 0이 아닙니다. `mkimage`가 [서명 블록이 들어갈 8 KB를 항상 비워 두기](https://github.com/u-boot/u-boot/blob/v2024.04/tools/imx8mimage.c#L570-L582) 때문입니다. 나중에 서명해도 뒤쪽 배치가 밀리지 않습니다.

### SPL도 정해진 위치에서 다음을 찾습니다

ROM의 일은 SPL까지입니다. U-Boot 본체는 SPL이 `CONFIG_SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR=0x300`, 즉 768번째 섹터에서 읽습니다. `flash.bin` 안의 위치 `0x57C00`에 33 KB(`0x8400`)를 더하면 `0x60000`이고, 512로 나누면 `0x300`입니다.

![SD 카드의 배치. 33 KB 위치 0x8400에 IVT와 SPL이 있어 BootROM이 찾고, 0x60000에 BL31과 U-Boot가 든 FIT이 있어 SPL이 찾는다. dd의 seek 값을 바꾸면 두 위치가 함께 움직인다](/images/blog/bootloader/diagrams/ch23-card-layout.svg)

`dd`의 위치를 틀리면 둘 다 어긋나 ROM부터 이미지를 찾지 못합니다. SPL의 섹터 번호만 다르면 SPL 배너는 나오고 그다음에서 멈춥니다. fuse를 의심하기 전에 이 두 숫자부터 봅니다. i.MX8MN과 8MP의 SPL은 자기 MMC 드라이버 대신 [ROM의 읽기 함수](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/Kconfig#L179-L181)를 빌려 쓰므로, 이 섹터 번호를 그대로 옮기지 않습니다.


### ROM은 기록을 남깁니다

ROM은 한 일을 메모리에 적어 둡니다. U-Boot의 [`imx8m_detect_secondary_image_boot()`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L653-L698)가 읽는 방법을 보여 줍니다. 주소 `0x9E0`에 기록의 위치가 있고, 32비트 값의 위쪽 8비트가 종류입니다.

| 종류 | 뜻 |
|---|---|
| `0x80`~`0x82` | 부팅 장치 초기화 |
| `0x90`, `0x91`, `0x9F` | 읽기 시작, 완료, 실패 |
| `0xA0` | 이미지 인증 결과 |
| `0xC0` | 곧 이미지로 넘어감 |
| `0x51` | 예비 이미지로 부팅함 |

예비 이미지로 부팅했다는 것은 알 수 있지만, 왜 그랬는지는 이 값 하나로 정할 수 없습니다.

## HAB secure boot — SRK 해시를 fuse에 굽는다

이제 검사입니다. i.MX8MM의 ROM에는 HAB(High Assurance Boot)라는 서명 검사 기능이 있습니다. 이미지와 함께 공개키 묶음인 SRK(Super Root Key) 표를 싣고, 그 표의 **해시만** fuse에 넣습니다. ROM은 표의 해시가 fuse와 같은지 본 다음, 표에 든 키로 서명을 확인합니다. 서명과 표를 담은 블록이 앞에서 본 CSF(Command Sequence File)입니다. 이 구조가 막는 공격과 서명 도구는 [Embedded Security Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot#nxp-habv4--imx의-부트-rom이-하는-검증)에 있습니다.

fuse를 태우는 일은 두 번입니다.

| 순서 | fuse | 틀리면 |
|---|---|---|
| 1 | `SRK_HASH`, 32비트 여덟 개 | 아직 부팅됨. 다만 고칠 수 없고, 2번을 태우면 부팅하지 않음 |
| 2 | `SEC_CONFIG[1]`, 비트 하나 | 이때부터 검사에 실패한 이미지를 실행하지 않음 |

2번을 태우는 것을 "장치를 닫는다"고 합니다. 닫기 전에는 검사에 실패해도 부팅이 계속되고 기록만 남습니다. **1번과 2번 사이가 문제를 찾을 수 있는 마지막 기회**입니다.

### bank와 word는 칩마다 다릅니다

U-Boot는 fuse의 자리를 bank와 word 번호로 부릅니다. U-Boot v2024.04에 든 [안내](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx6_mx7_secure_boot.txt#L136-L266)에는 i.MX 6과 7의 번호만 있습니다. 그런데 [i.MX8M 안내](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx8m_spl_secure_boot.txt#L222-L228)는 fuse를 태우는 절차를 이 문서로 넘깁니다. 따라가서 예시를 그대로 옮기면 처음의 명령이 됩니다. i.MX8M의 번호는 NXP가 공개한 U-Boot의 [`mx8m_secure_boot.txt`](https://github.com/nxp-imx/uboot-imx/blob/lf-6.6.52-2.2.0/doc/imx/habv4/guides/mx8m_secure_boot.txt#L451-L497)에 있습니다.

| fuse | i.MX 6 | i.MX 7D/S | i.MX8M |
|---|---|---|---|
| `SRK_HASH` 앞쪽 네 word | bank 3 word 0~3 | bank 6 word 0~3 | bank 6 word 0~3 |
| `SRK_HASH` 뒤쪽 네 word | bank 3 word 4~7 | bank 7 word 0~3 | bank 7 word 0~3 |
| `SEC_CONFIG[1]` | bank 0 word 6, `0x2` | bank 1 word 3, `0x02000000` | bank 1 word 3, `0x02000000` |

U-Boot와 관계없는 부트로더인 barebox도 [같은 자리](https://github.com/barebox/barebox/blob/v2024.10.0/include/mach/imx/ocotp-fusemap.h#L48-L58)를 씁니다. barebox는 레지스터 오프셋으로 적는데, `0x580`은 24번째, `0x470`은 7번째 word입니다. i.MX8M은 bank 하나가 네 word이므로 24는 bank 6 word 0, 7은 bank 1 word 3입니다.

처음의 명령이 왜 위험한지 여기서 드러납니다. i.MX 6은 bank 하나가 여덟 word라 24번째가 bank 3 word 0입니다. 이것을 i.MX8MM에서 실행하면 `fuse prog 3 0`부터 `3 3`까지는 **12~15번째 word를 태웁니다.** 이 가운데 15번째는 Linux가 [온도 센서의 보정값](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mm.dtsi#L590)을 읽는 자리입니다. 그 word가 잠겨 있지 않으면 오류도 나지 않습니다. `3 4`에서야 [word 번호가 네 개를 넘는다](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/misc/mxc_ocotp.c#L182-L192)며 `Invalid argument`가 나옵니다. 오류가 보였을 때는 이미 엉뚱한 fuse 네 개를 태운 뒤입니다.

## fuse 명령 네 가지

i.MX의 OCOTP(On-Chip OTP) 컨트롤러는 reset 때 fuse를 레지스터에 복사해 둡니다. 이 복사본을 shadow 레지스터라고 합니다. U-Boot의 `fuse` 명령은 둘 중 무엇을 건드리는지가 서로 다릅니다.

| 명령 | [드라이버](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/misc/mxc_ocotp.c#L235-L474)가 하는 일 | 되돌릴 수 있나 |
|---|---|---|
| `fuse read` | 복사본을 읽음 | 읽기만 함 |
| `fuse cmp` | 복사본을 읽어 준 값과 비교 | 읽기만 함 |
| `fuse sense` | fuse를 직접 읽음 | 읽기만 함 |
| `fuse override` | 복사본에 씀 | reset하면 사라짐 |
| `fuse prog` | **fuse를 태움** | **불가** |

- **태운 직후의 `read`는 옛 값입니다.** 이 드라이버는 태운 뒤 복사본을 다시 채우지 않습니다. `sense`로 읽거나 reset한 다음 `read`합니다.
- **값에는 `0x`를 붙입니다.** `prog`의 값은 `0x`가 없어도 [16진수로 읽지만](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/fuse.c#L137-L152) bank와 word는 10진수로 읽습니다. 섞어 쓰면 눈으로 검토하기 어렵습니다.
- **`-y`를 쓰지 않습니다.** `prog`는 word마다 `Really perform this fuse programming?`을 묻고, `-y`는 이 질문을 없앱니다. 생산 스크립트에 `-y`가 있다면 앞뒤 비교까지 스크립트가 해야 합니다.
- `sense`를 쓸 수 없는 칩도 있습니다. i.MX8MQ rev 2.1부터는 `fuse sense is disabled`가 나옵니다. 이때는 reset한 뒤의 `read`로 대신합니다.

## 태우지 않고 연습하기

확인할 것을 사람이 눈으로 맞추면 여덟 자리 16진수 여덟 개에서 실수가 납니다. 다음 스크립트는 PC에서만 돌고 보드에는 접속하지 않습니다. 서명 도구가 만든 `SRK_1_2_3_4_fuse.bin`에서 명령을 만들고, 터미널에 저장한 `fuse sense`의 출력을 읽어 비교합니다.

```python title="fuseplan.py"
#!/usr/bin/env python3
"""Plan and check the SRK_HASH fuses of an i.MX8MM. It never talks to a board.
usage: fuseplan.py plan SRK_1_2_3_4_fuse.bin
       fuseplan.py before|after SRK_1_2_3_4_fuse.bin CONSOLE_LOG"""
import re
import struct
import sys

# i.MX8M family only: NXP mx8m_secure_boot.txt 1.7; other SoCs differ
SRK = [(6, 0), (6, 1), (6, 2), (6, 3), (7, 0), (7, 1), (7, 2), (7, 3)]


def wanted(path):
    data = open(path, "rb").read()
    if len(data) != 32 or data in (bytes(32), b"\xff" * 32):
        sys.exit(f"{path}: not a 32-byte SRK hash")
    return dict(zip(SRK, struct.unpack("<8I", data)))


def sensed(path):
    """last value of every word that 'fuse sense' printed"""
    values, bank = {}, None
    for line in open(path, errors="replace"):
        if m := re.search(r"Sensing bank (\d+):", line):
            bank = int(m[1])
        elif "=>" in line or "ERROR" in line:
            bank = None
        elif bank is not None and (m := re.match(r"\s*Word 0x([0-9a-f]{8}):(.*)", line)):
            for i, word in enumerate(m[2].split()):
                if not re.fullmatch(r"[0-9a-f]{8}", word):
                    break                       # cut line: report MISSING, not blank
                values[bank, int(m[1], 16) + i] = int(word, 16)
    return values


def plan(want):
    print("# 1. before: save this output\nfuse sense 6 0 4\nfuse sense 7 0 4")
    print("# 2. rehearse: shadow registers only, gone after reset")
    for (b, w), v in want.items():
        print(f"fuse override {b} {w} {v:#010x}\nfuse cmp {b} {w} {v:#010x}")
    print("fuse read 6 0 4\nfuse read 7 0 4\nreset")
    print("# 3. BURN: cannot be undone. Remove the # and type one line at a time")
    for (b, w), v in want.items():
        print(f"# fuse prog {b} {w} {v:#010x}")
    print("# 4. after: save this output\nfuse sense 6 0 4\nfuse sense 7 0 4")


def check(when, want, now):
    bad = 0
    for key, v in want.items():
        old = now.get(key)
        if old is None:
            state = "MISSING from the log"
        elif old == v:
            state = "ok, already the wanted value"
        elif when == "before" and old == 0:
            state = "ok, blank"
        elif old & ~v:
            state = "STOP: has bits that must stay 0"
        else:
            state = "STOP: some wanted bits are still 0"
        bad += not state.startswith("ok")
        shown = "-" * 8 if old is None else f"{old:08x}"
        print(f"bank {key[0]} word {key[1]}: {shown} -> {v:08x}  {state}")
    return bad


if len(sys.argv) == 3 and sys.argv[1] == "plan":
    plan(wanted(sys.argv[2]))
elif len(sys.argv) == 4 and sys.argv[1] in ("before", "after"):
    sys.exit(1 if check(sys.argv[1], wanted(sys.argv[2]), sensed(sys.argv[3])) else 0)
else:
    sys.exit(__doc__)
```

```bash
python3 fuseplan.py plan SRK_1_2_3_4_fuse.bin > plan.txt
```

NXP 안내의 예시 값으로 만든 결과의 일부입니다. 태우는 줄은 통째로 붙여 넣어도 실행되지 않도록 `#`을 붙여 두었습니다.

```text
# 1. before: save this output
fuse sense 6 0 4
fuse sense 7 0 4
# 2. rehearse: shadow registers only, gone after reset
fuse override 6 0 0x20593752
fuse cmp 6 0 0x20593752
...
fuse read 6 0 4
fuse read 7 0 4
reset
# 3. BURN: cannot be undone. Remove the # and type one line at a time
# fuse prog 6 0 0x20593752
...
# 4. after: save this output
fuse sense 6 0 4
fuse sense 7 0 4
```

### 연습하고 태우기 — 3번부터 되돌릴 수 없습니다

> ⚠️ 1번과 2번은 fuse를 바꾸지 않습니다. **3번은 fuse를 실제로 태웁니다.** 연습만 하려면 2번에서 멈춥니다.

순서대로 합니다.

1. **지금 값을 저장하고 비교합니다.** 새 칩이면 모두 0이어야 합니다. `python3 fuseplan.py before SRK_1_2_3_4_fuse.bin before.log`를 실행해 여덟 줄이 모두 `ok`로 나와야 다음으로 갑니다. `STOP`이나 `MISSING`이 한 줄이라도 있으면 태우지 않습니다.
2. **`override`로 연습합니다.** 같은 bank, word, 값을 복사본에 쓰고 `cmp`가 `passed`를 내는지 봅니다. 없는 word를 적으면 `Invalid argument`가 나옵니다. 하지만 **번호가 틀려도 있는 word이면 `cmp`는 통과합니다.** 틀린 자리에 쓰고 같은 자리를 읽기 때문입니다. i.MX 6의 `3 0`~`3 3`도 여기서는 `passed`입니다. 그래서 reset하기 전에 `fuse read 6 0 4`와 `fuse read 7 0 4`로 여덟 값이 이 두 bank에 순서대로 들어갔는지 봅니다. 끝나면 반드시 reset합니다.
3. **⚠️ 태웁니다.** 여기부터 되돌릴 수 없습니다. 먼저 세 가지를 확인합니다. 양산용 공개키에서 `SRK_1_2_3_4_fuse.bin`을 다시 만들어 지금 쓰는 파일과 같은지, 칩의 고유 번호인 `fuse sense 0 1 2`의 출력을 1번의 로그와 함께 저장했는지, 그 키의 개인키를 안전하게 보관했는지입니다. 하나라도 아니면 태우지 않습니다. 버려도 되는 보드 한 대로 먼저 끝까지 해 봅니다. 전원이 안정적인지 확인하고 한 줄씩 입력합니다.
4. **다시 저장하고 비교합니다.** `after`의 여덟 줄이 모두 `ok`여야 합니다. 한 줄이라도 `STOP`이면 **더 태우지 않고, 닫는 fuse도 태우지 않습니다.** 아직 닫지 않은 보드이므로 부팅은 되고, 로그를 보며 원인을 찾을 수 있습니다. 이어서 reset하고 `fuse read 6 0 4`, `fuse read 7 0 4`도 같은지 봅니다.

fuse 하나에 이미 1인 비트가 있는데 그 자리가 0이어야 한다면 그 칩은 이 키로 닫을 수 없습니다. U-Boot의 출력 형식을 흉내 낸 로그로 이 경우를 만들어 보면 다음과 같이 멈춥니다.

```text
$ python3 fuseplan.py before SRK_1_2_3_4_fuse.bin before.log
bank 6 word 0: 00000000 -> 20593752  ok, blank
bank 6 word 1: 00000001 -> 6ace6962  STOP: has bits that must stay 0
...
```

반만 태워진 로그, 바이트 순서가 뒤집힌 값, bank 7을 읽지 않은 로그도 같은 방법으로 넣어 모두 걸러지는지 확인했습니다. 중간에 끊긴 줄은 값으로 읽지 않습니다. 실제 보드의 로그로는 시험하지 않았습니다. 스크립트는 로그가 어느 보드의 것인지도 모릅니다. 보드마다 파일을 따로 만들고, 태우기 전후의 고유 번호가 같은지 봅니다.

**이 연습이 증명하지 못하는 것**도 있습니다. `override`한 값은 reset 때 사라지므로 BootROM이 다음 부팅에서 그 값을 어떻게 볼지는 시험하지 못합니다. 그리고 `SRK_1_2_3_4_fuse.bin` 자체가 틀렸다면 모든 비교가 통과합니다. 3번에서 이 파일을 다시 만들어 보는 이유입니다.

## 닫기 전에 hab_status

`SRK_HASH`까지 태웠다면 서명한 이미지로 부팅해 `hab_status`를 실행합니다. 이 명령은 `CONFIG_IMX_HAB=y`로 빌드해야 있습니다. U-Boot v2024.04의 i.MX 6·7 안내 1.6절에 실린 정상 출력입니다. i.MX8M도 같은 코드로 출력합니다.

```text
=> hab_status

Secure boot disabled

HAB Configuration: 0xf0, HAB State: 0x66
No HAB Events Found!
```

닫기 전이므로 `Secure boot disabled`가 맞습니다. 볼 것은 마지막 줄입니다. 검사에 실패했다면 그 자리에 `HAB Event 1`과 데이터가 나옵니다. 스크립트로 확인할 때는 종료 코드를 믿지 않습니다. [`get_hab_status()`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/hab.c#L450-L488)는 이벤트가 있어도 0을 돌려줍니다.

이벤트가 없다는 것만으로는 검사가 정말 실행됐는지 알 수 없습니다. 게다가 서명은 두 개입니다. ROM은 SPL을 검사하고, SPL은 BL31과 U-Boot가 든 FIT을 검사합니다.

⚠️ **FIT에 서명을 빠뜨려도 `hab_status`에는 `No HAB Events Found!`가 나옵니다.** U-Boot의 코드는 FIT에 서명 블록이 없으면 HAB를 [부르기 전에 돌아갑니다](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/hab.c#L911-L920). 그래서 기록이 남지 않습니다. 열린 칩의 SPL은 `Error: Invalid IVT structure`나 `Error: CSF header command not found`를 찍고 그대로 부팅합니다. 이 상태로 닫으면 [SPL이 FIT을 거절하고 멈춥니다](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/spl.c#L356-L357).

그래서 SPL의 시리얼 출력까지 저장하면서 세 번 부팅합니다. 바꾼 사본은 서명한 이미지를 복사해 글자 하나만 다른 글자로 바꿉니다. 글자를 더하거나 빼면 뒤의 위치가 밀려 다른 이유로 실패합니다.

| 넣은 이미지 | 기대하는 결과 | 다르면 |
|---|---|---|
| 출하할 서명 이미지 | 이벤트 없음. SPL 로그에 `Error:`로 시작하는 줄도 없음 | 닫지 않음. 이벤트의 데이터나 그 줄로 원인을 찾음 |
| SPL 배너 문자열의 한 글자를 바꾼 사본 | 부팅되더라도 이벤트가 나옴 | 닫지 않음. ROM의 검사가 그 부분을 덮지 않음 |
| FIT 안 U-Boot 배너의 한 글자를 바꾼 사본 | 부팅되더라도 이벤트가 나옴 | 닫지 않음. SPL의 검사가 그 부분을 덮지 않음 |

이 절차는 소스를 읽어 정한 것이고 보드에서 실행하지는 않았습니다. 셋 다 기대대로이면 닫습니다. 이것도 한 번뿐이고, **닫은 뒤에는 서명 키를 잃어버리면 그 보드의 부트로더를 다시 바꿀 수 없습니다.**

1. `fuse sense 1 3`의 출력을 저장합니다. 이 word에는 다른 설정도 들어 있어 0이 아닐 수 있습니다. 비트 `0x02000000`이 0인지만 봅니다.
2. ⚠️ `fuse prog 1 3 0x02000000`을 실행합니다. 되돌릴 수 없습니다. 이미 1인 다른 비트는 그대로 남습니다.
3. `fuse sense 1 3`이 `1번의 값 | 0x02000000`인지 봅니다.
4. 전원을 껐다 켭니다. `hab_status`가 `Secure boot enabled`와 `No HAB Events Found!`를 함께 내야 합니다.
5. 버려도 되는 보드에서는 위 표의 둘째와 셋째 이미지도 다시 넣어 봅니다. 이번에는 U-Boot까지 가지 못해야 합니다. 둘 다 거절되고 서명한 이미지는 켜지는 것을 본 다음에 출하할 보드로 넘어갑니다.

`Secure boot enabled`는 U-Boot가 [같은 bank 1 word 3](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L39-L42)의 [같은 비트](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/hab.c#L27-L29)를 `fuse_read()`로 읽어 정합니다. 그래서 reset 전에는 아직 `disabled`로 보입니다.

닫는 fuse(bank 1 word 3)는 `override`로 연습하지 않습니다. 닫힌 것처럼 보이게 된 U-Boot가 reset 전까지 서명 없는 이미지를 거절할 수 있어 결과가 헷갈립니다. 연습은 버릴 보드로 합니다.

SRK를 더 못 쓰게 잠그는 fuse, 디버그 포트를 막는 fuse도 있습니다. i.MX 6의 `SRK_LOCK`은 bank 0 word 0의 `0x4000`이지만, i.MX8M은 [barebox](https://github.com/barebox/barebox/blob/v2024.10.0/include/mach/imx/ocotp-fusemap.h#L57)에 따르면 같은 word의 비트 9(`0x200`)입니다. i.MX 6의 명령을 옮겨 쓰면 오류 없이 다른 비트를 태웁니다. 디버그 포트를 막는 fuse의 i.MX8MM 값은 이 글이 쓴 공개 자료에 없습니다. 둘 다 NXP의 Security Reference Manual에서 확인하기 전에는 태우지 않습니다. JTAG을 막으면 [Ch 22](/blog/embedded/bootloader/chapter22-debugging)의 디버거도 그 칩에서는 다시 쓸 수 없습니다.

## 처음의 명령에 대한 답

실행하면 안 됩니다. `SRK_HASH`의 자리가 i.MX8MM의 것이 아니고, 값은 문서의 예시이며, 앞뒤로 읽어 비교하는 단계가 없습니다. 다른 칩에서도 물어볼 것은 같습니다.

| 질문 | i.MX8MM에서 답을 찾은 곳 |
|---|---|
| ROM은 이미지를 어디서 찾나 | 보드 문서의 `dd` 명령 |
| 다음 단계는 어디서 찾나 | `CONFIG_SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR` |
| 키의 해시는 어느 fuse인가 | 그 칩의 HAB 안내와 다른 구현 하나를 대조 |
| 검사를 강제하는 fuse는 어느 것인가 | 위와 같음. U-Boot의 `imx_sec_config_fuse` |
| 지금 읽은 값은 fuse인가 복사본인가 | `mxc_ocotp.c`의 `fuse_sense()`, `fuse_read()` |
| 닫기 전에 실패를 볼 방법이 있나 | `hab_status`의 이벤트와 SPL의 시리얼 출력 |

## 정리

- ROM은 SD 카드 33 KB에서 IVT를, SPL은 섹터 `0x300`에서 다음 이미지를 찾습니다. 부팅이 안 되면 fuse보다 이 위치를 먼저 봅니다.
- fuse의 bank와 word는 칩마다 다릅니다. i.MX 6의 명령을 i.MX8MM에서 실행하면 다른 fuse 네 개를 태운 뒤에야 오류가 납니다.
- `read`와 `cmp`는 복사본을, `sense`는 fuse를 읽습니다. 태우기 전후에는 `sense`를 저장해 비교합니다.
- `override`는 없는 word와 명령의 오타를 찾아 줍니다. 번호가 이 칩의 것인지는 문서로 확인해야 하고, BootROM의 다음 부팅도 연습해 주지 않습니다.
- 서명 이미지에는 이벤트도 SPL의 `Error:` 줄도 없고, SPL과 FIT을 각각 바꾼 이미지에는 이벤트가 있는 것을 확인한 뒤에만 닫습니다.

## 다음 장 예고

[Ch 24: SPL·TPL 내부 해부](/blog/embedded/bootloader/chapter24-spl-deep)에서는 ROM이 `0x7E1000`에 올린 SPL이 DRAM을 켜고 섹터 `0x300`의 이미지를 읽어 BL31로 넘기는 과정을 따라갑니다.

## 근거 자료

- U-Boot v2024.04: [`cmd/fuse.c`](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/fuse.c), [`drivers/misc/mxc_ocotp.c`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/misc/mxc_ocotp.c), [`arch/arm/mach-imx/hab.c`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/hab.c), [`doc/imx/habv4/`](https://github.com/u-boot/u-boot/tree/v2024.04/doc/imx/habv4)
- NXP U-Boot `lf-6.6.52-2.2.0`: [`mx8m_secure_boot.txt`](https://github.com/nxp-imx/uboot-imx/blob/lf-6.6.52-2.2.0/doc/imx/habv4/guides/mx8m_secure_boot.txt) 1.7~1.9절
- barebox v2024.10.0: [`ocotp-fusemap.h`](https://github.com/barebox/barebox/blob/v2024.10.0/include/mach/imx/ocotp-fusemap.h), [`drivers/hab/hab.c`](https://github.com/barebox/barebox/blob/v2024.10.0/drivers/hab/hab.c)
- IVT의 값은 DDR 펌웨어와 BL31 없이 빌드해 부팅되지 않는 `flash.bin`에서 읽었습니다. 헤더의 형식과 위치는 같습니다.

## 관련 항목

- [Embedded Security Ch 2: Secure Boot 체인](/blog/embedded/embedded-security/chapter02-secure-boot) — 어떤 검사가 어떤 공격을 막는지, 서명 이미지를 만드는 순서
- [Ch 16: Verified Boot](/blog/embedded/bootloader/chapter16-verified-boot) — SPL 다음부터 U-Boot가 하는 서명 검사
- [Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — 중간 단계 하나가 빠졌을 때 생기는 구멍
- [Ch 4: 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — 조용히 멈춘 보드가 ROM에 있는지 SPL에 있는지 구분하기
