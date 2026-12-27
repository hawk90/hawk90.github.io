---
title: "부트로더 CI 구축 — build matrix와 자동 부팅 테스트"
slug: "embedded/bootloader/chapter30-bootloader-ci"
date: 2026-05-19T09:30:00
description: "빌드는 성공했는데 설정이 빠진 부트로더를 CI가 어떻게 잡는지 봅니다. savedefconfig 비교, SPL 크기 제한, QEMU에서 서명된 FIT은 부팅하고 서명 없는 FIT은 거부하는지 보는 시험을 U-Boot v2024.04 기준으로 만듭니다."
series: "Bootloader Internals"
seriesOrder: 30
tags: [embedded, bootloader, ci-cd, qemu, build-matrix]
draft: false
topics: ["embedded"]
---

제품에 부팅 횟수 제한을 넣으려고 defconfig에 한 줄을 더했다고 해 봅시다.

```text
CONFIG_BOOTCOUNT_ENV=y
```

빌드는 오류도 경고도 없이 끝납니다. 그런데 만들어진 이미지에는 이 기능이 없습니다. 이 옵션은 `CONFIG_BOOTCOUNT_LIMIT`이 켜져 있어야 고를 수 있는데 그 줄을 빠뜨렸고, Kconfig는 조건이 맞지 않는 줄을 말없이 버리기 때문입니다. 이런 실수는 업데이트가 실패한 제품이 이전 버전으로 돌아가지 못할 때에야 드러납니다.

이 글에서는 이런 문제를 사람 대신 잡는 CI(Continuous Integration)를 만듭니다. 빌드가 성공했다는 사실이 무엇까지 보장하는지 먼저 보고, 빠진 부분을 검사로 하나씩 채웁니다. 기준은 U-Boot v2024.04이고, 예로 쓰는 보드는 `qemu_arm64`와 i.MX8MM EVK(`imx8mm_evk`)입니다.

## 한 줄 요약

부트로더 CI는 설정, 빌드, 부팅을 따로 판정해야 합니다. 가장 먼저 넣을 것은 몇 초 만에 끝나는 `savedefconfig` 비교이고, 부팅 시험은 정상 이미지가 부팅되는지와 잘못된 이미지가 **올바른 이유로** 거부되는지를 함께 봐야 합니다.

## 단계마다 답하는 질문이 다릅니다

![CI의 네 단계. 설정 비교는 옵션이 켜졌는지, 빌드는 이미지가 만들어지고 크기에 맞는지, QEMU 부팅은 공통 코드와 정책이 동작하는지, 실제 보드는 하드웨어에서 부팅하는지 답한다. 각 단계가 못 잡는 것도 함께 적혀 있다.](/images/blog/bootloader/diagrams/chapter30-ci-gates.svg)

앞의 단계일수록 빠르고, 뒤의 단계일수록 실제 제품에 가깝습니다. 앞 단계가 통과했다고 뒤 단계의 질문에 답한 것은 아닙니다. 방금 본 defconfig는 2단계를 통과하지만 1단계에서 걸려야 합니다.

## 1단계: 적은 설정이 정말 들어갔는지 봅니다

`make <board>_defconfig`는 defconfig에 적힌 줄과 Kconfig 기본값을 합쳐 `.config`를 만듭니다. `make savedefconfig`는 반대로 `.config`에서 기본값과 다른 줄만 뽑아 defconfig를 다시 만듭니다. 버려진 줄은 되돌아오지 않으므로, 두 파일을 비교하면 드러납니다. 이 비교를 `ci/check_config.sh`에 적습니다. 가운데 부분은 제품에 꼭 필요한 옵션을 `.config`에서 찾고, 뒷부분은 기본 환경 변수를 미리 저장해 둔 `ci/<board>.env`와 비교합니다.

```bash title="ci/check_config.sh"
#!/bin/sh
# Fail if the build does not use the committed defconfig and default environment.
set -eu
board=$1
out=out/$board

make -s O="$out" "${board}_defconfig"
make -s O="$out" savedefconfig
diff -u "configs/${board}_defconfig" "$out/defconfig"

# Options this product cannot ship without, one .config line each.
while read -r line; do
	grep -qxF -- "$line" "$out/.config" || { echo "$board: missing $line" >&2; exit 1; }
done < "ci/$board.required"

make -s O="$out" u-boot-initial-env
diff -u "ci/$board.env" "$out/u-boot-initial-env"
echo "$board: config OK"
```

처음에는 비교할 두 파일이 없으므로, 고치지 않은 defconfig로 한 번 만들어 커밋합니다. 명령은 모두 U-Boot 소스의 최상위 디렉터리에서 실행하고, 컴파일러를 먼저 지정합니다.

```bash
export CROSS_COMPILE=aarch64-linux-gnu-
make -s O=out/qemu_arm64 qemu_arm64_defconfig
make -s O=out/qemu_arm64 u-boot-initial-env
cp out/qemu_arm64/u-boot-initial-env ci/qemu_arm64.env
echo CONFIG_FIT_SIGNATURE=y > ci/qemu_arm64.required
sh ci/check_config.sh qemu_arm64
```

이때는 `qemu_arm64: config OK`가 나옵니다. 앞의 한 줄을 더한 defconfig로 다시 실행하면 이렇게 실패합니다.

```diff
--- configs/qemu_arm64_defconfig
+++ out/qemu_arm64/defconfig
@@ -68,4 +68,3 @@
 CONFIG_USB_EHCI_PCI=y
 CONFIG_SEMIHOSTING=y
 CONFIG_TPM=y
-CONFIG_BOOTCOUNT_ENV=y
```

`-`로 시작하는 줄이 적었지만 들어가지 않은 설정입니다. `CONFIG_BOOTCOUNT_LIMIT=y`를 함께 적으면 두 줄 모두 살아남습니다. 다만 `savedefconfig`는 줄을 Kconfig 순서로 늘어놓으므로, 파일 끝에 덧붙이기만 하면 순서 때문에 여전히 차이가 납니다. `out/<board>/defconfig`를 확인한 뒤 `configs/`로 복사해 커밋하면 됩니다. U-Boot의 [보드 작성 지침](https://docs.u-boot.org/en/v2024.04/develop/board_best_practices.html)도 defconfig를 `make savedefconfig`로 만들라고 합니다.

### 꼭 필요한 옵션은 따로 적습니다

이 비교에는 못 보는 곳이 두 군데 있습니다. 첫째, `savedefconfig`는 기본값과 같은 옵션을 적지 않습니다. 기본값 덕분에 켜져 있던 옵션이 U-Boot를 올리면서 꺼져도 차이가 나지 않습니다. 둘째, 줄이 버려진 defconfig를 `configs/`로 복사해 커밋하면, 두 파일이 같아져서 다음부터는 통과합니다.

그래서 이 옵션이 없으면 출하할 수 없다고 정한 것은 `ci/<board>.required`에 한 줄씩 적습니다. 부팅 횟수 제한이라면 다음 두 줄입니다.

```text
CONFIG_BOOTCOUNT_LIMIT=y
CONFIG_BOOTCOUNT_ENV=y
```

이 두 줄을 더하고 원래 defconfig로 검사하면, 비교는 통과하지만 스크립트가 `missing CONFIG_BOOTCOUNT_LIMIT=y`를 찍고 실패합니다. 커밋된 defconfig에 옵션이 없다는 사실을 이 목록이 잡은 것입니다.

### 같은 defconfig라도 컴파일러에 따라 달라집니다

이 비교는 빌드 환경의 문제도 잡습니다. U-Boot는 defconfig를 C 전처리기에 먼저 통과시키므로, macOS에서 `CROSS_COMPILE`을 빠뜨리면 Apple clang이 이 일을 맡습니다. 그 상태로 `imx8mm_evk`를 검사하면 다섯 줄에 경고가 나고 비교가 실패합니다. 아래는 차이가 난 줄만 모은 것입니다.

```diff
-CONFIG_SPL_STACK=0x920000
-# CONFIG_SPL_SHARES_INIT_SP_ADDR is not set
-# CONFIG_CMD_EXPORTENV is not set
-# CONFIG_CMD_IMPORTENV is not set
-# CONFIG_CMD_CRC32 is not set
-# CONFIG_USB_STORAGE is not set
```

첫 줄은 SPL 스택 주소입니다. 경고에는 없던 줄인데, 두 번째 줄이 무시되면서 함께 사라졌습니다. 경고를 `grep`하는 것보다 결과를 비교하는 편이 나은 이유입니다. 원인은 [Ch 3](/blog/embedded/bootloader/chapter03-build-system)에서 설명했습니다. CI에서는 컴파일러 버전을 고정한 이미지로 막습니다.

### 기본 환경도 비교합니다

스크립트의 뒷부분이 기본 환경 변수를 비교하는 이유는 값의 출처가 흩어져 있기 때문입니다. `bootcmd`나 로드 주소는 Kconfig, `.env` 파일, 보드 헤더에 나뉘어 있어서, 어느 하나를 고쳤을 때 최종 값이 어떻게 바뀌는지 코드 리뷰만으로는 알기 어렵습니다. 예를 들어 `qemu-arm.env`의 `boot_targets`를 바꾸면 다음 차이가 나옵니다.

```diff
-boot_targets=qfw usb scsi virtio nvme dhcp
+boot_targets=virtio
```

의도한 변경이면 `ci/<board>.env`도 같은 커밋에서 고칩니다. 그러면 리뷰하는 사람이 부팅 순서가 바뀐다는 것을 바로 봅니다. 이미 환경을 저장한 보드에는 새 기본값이 적용되지 않는다는 점도 이때 확인합니다([Ch 13](/blog/embedded/bootloader/chapter13-env-bootcmd)).

## 2단계: 이미지가 자리에 들어가는지 봅니다

SPL은 SoC 안의 작은 SRAM에서 실행되므로 크기 제한이 빡빡합니다. 그런데 빌드가 기본으로 하는 검사가 최종 파일 전체를 보지는 않습니다. [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)에서 만든 i.MX8MM EVK SPL이 그런 예입니다.

| 재는 것 | 크기 | `0x27000`(159,744바이트)까지 남은 여유 |
|---------|-----:|-----:|
| 링커가 검사하는 코드와 데이터 | 144,400바이트 | 15,344바이트 |
| DTB까지 붙은 `spl/u-boot-spl.bin` | 152,599바이트 | 7,145바이트 |

링커는 `CONFIG_SPL_MAX_SIZE`로 첫 줄만 검사합니다. 드라이버를 추가해 DTB가 커져도 링크는 성공합니다. 최종 파일의 크기는 `CONFIG_SPL_SIZE_LIMIT`이 검사하는데, 이 보드에서는 `0x0`이라 꺼져 있습니다. 제품 defconfig에 한도를 적으면 파일이 그보다 클 때 `make`가 `exceeds file size limit`을 찍고 실패합니다.

```text
CONFIG_SPL_SIZE_LIMIT=0x27000
```

이 값은 `CONFIG_SPL_MAX_SIZE`와 맞춘 예입니다. 실제 한도는 SRAM 배치에서 정합니다. i.MX8MM은 SPL 뒤에 DDR training firmware도 붙으므로 그 크기까지 더해 계산해야 합니다.

> ⚠️ `BINMAN_ALLOW_MISSING=1`을 제품 빌드에 넣지 않습니다. 이 변수를 주면 DDR training firmware가 없어도 경고만 남기고 빌드가 성공합니다. 그렇게 만든 SPL은 firmware 길이를 0으로 알고 있어 DDR을 초기화하지 못합니다([Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)).

## 3단계: QEMU에서 부팅과 거부를 시험합니다

이제 이미지를 실행합니다. [Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)처럼 서명된 FIT만 부팅하도록 만든 `qemu_arm64`가 대상입니다. 서명 없는 FIT을 주고, 부팅되지 않으면 통과시키는 시험을 가장 짧게 쓰면 이렇습니다.

```bash
qemu-system-aarch64 -M virt -nographic -bios missing.bin \
    | grep -q 'Starting kernel' && echo FAIL || echo PASS
```

`missing.bin`은 없는 파일입니다. QEMU는 시작도 못 했는데 출력은 `PASS`입니다.

```text
qemu-system-aarch64: Could not find ROM image 'missing.bin'
PASS
```

나쁜 문자열이 없다는 것만 보면 QEMU가 뜨지 않은 경우, U-Boot가 중간에 멈춘 경우, 이미지를 메모리에 올리지 못한 경우가 모두 통과합니다. 거부를 시험할 때는 세 가지를 확인해야 합니다.

- U-Boot 프롬프트까지 도달했다.
- `bootm`이 끝나고 실패를 돌려줬다.
- 실패한 이유가 서명 검사다.

다음 `ci/boot_test.py`는 콘솔을 읽으며 이 순서를 따라갑니다. 첫 인자는 기대하는 결과(`boot` 또는 `refuse`)이고, 나머지는 실행할 QEMU 명령입니다.

```python title="ci/boot_test.py"
#!/usr/bin/env python3
"""Boot U-Boot and check whether it boots or refuses the FIT image in RAM."""
import os
import re
import select
import subprocess
import sys
import time

class Console:
    def __init__(self, argv, seconds):
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.deadline = time.monotonic() + seconds
        self.log, self.pos = "", 0

    def wait(self, pattern):
        """Return the next match, or raise when the console ends or stalls."""
        fd = self.proc.stdout.fileno()
        while not (match := re.compile(pattern).search(self.log, self.pos)):
            left = self.deadline - time.monotonic()
            if left <= 0 or not select.select([fd], [], [], left)[0]:
                raise RuntimeError(f"timeout, never saw {pattern!r}")
            if not (chunk := os.read(fd, 4096)):
                raise RuntimeError(f"console closed, never saw {pattern!r}")
            self.log += chunk.decode(errors="replace")
        self.pos = match.end()
        return match

    def send(self, text):
        self.proc.stdin.write(text.encode())
        self.proc.stdin.flush()

def check(con, expected):
    con.wait("Hit any key to stop autoboot")
    con.send("\n")
    con.wait("=> ")
    if setup := os.environ.get("SETUP"):       # e.g. "setenv verify n"
        start = con.pos
        con.send(setup + "\n")
        con.wait("=> ")
        if "Unknown command" in con.log[start:]:
            raise RuntimeError(f"SETUP did not run: {setup!r}")
    start = con.pos
    con.send("bootm 0x50000000; echo rc=$?\n")
    end = con.wait(r"rc=(\d+)|Starting kernel")
    if end[1] is None:
        result = "boot"
    elif end[1] != "0" and "Failed to verify required signature" in con.log[start:]:
        result = "refuse"
    else:
        result = f"another failure, rc={end[1]}"
    return "PASS" if result == expected else f"FAIL: expected {expected}, got {result}"

con = None
try:
    con = Console(sys.argv[2:], seconds=60)
    verdict = check(con, sys.argv[1])
except (OSError, RuntimeError) as err:
    verdict = f"FAIL: {err}"
finally:
    if con:
        con.proc.kill()
        open(f"console-{sys.argv[1]}.log", "w").write(con.log)
print(verdict)
sys.exit(verdict != "PASS")
```

`echo rc=$?`는 `bootm`이 끝났다는 표시입니다. 콘솔에는 입력한 명령도 그대로 되돌아오지만, 거기에는 `rc=` 뒤에 숫자가 없으므로 정규식에 걸리지 않습니다. 커널이 시작되면 `rc=`가 나오지 않으므로 `Starting kernel`도 함께 기다립니다.

환경 변수 `SETUP`에 U-Boot 명령을 넣으면 `bootm`보다 먼저 실행합니다. 뒤에서 `verify=n` 시험에 씁니다. 이 명령에 오타가 있으면 아무것도 바뀌지 않은 채 `refuse`가 통과할 수 있으므로, `Unknown command`가 보이면 실패로 처리합니다.

판정이 맞는지는 QEMU 대신 정해진 문자열을 출력하는 가짜 콘솔로 확인했습니다. 시간 제한은 3초로 줄였습니다. 실제 QEMU로는 돌리지 않았으므로, 이 표는 스크립트의 판정만 확인한 것이고 U-Boot의 서명 검사를 시험한 결과는 아닙니다.

| 가짜 콘솔의 동작 | `refuse`를 기대할 때 | `boot`를 기대할 때 |
|---|---|---|
| 서명 오류를 내고 프롬프트로 돌아옴 | PASS | FAIL |
| `Starting kernel` 출력 | FAIL | PASS |
| 이미지 형식 오류로 실패 | FAIL | FAIL |
| 프롬프트 전에 멈춤 | FAIL(시간 초과) | FAIL(시간 초과) |
| 같은 줄을 끝없이 출력 | FAIL(시간 초과) | FAIL(시간 초과) |
| `bootm` 도중 종료 | FAIL(콘솔 끊김) | FAIL(콘솔 끊김) |

`refuse`만 시험하면 안 됩니다. 공개키를 잘못 넣은 U-Boot는 올바르게 서명한 이미지까지 거부하므로 `refuse`를 통과합니다. 서명된 이미지로 `boot`를 함께 시험해야 이 경우를 잡습니다.

`boot`의 통과 기준은 U-Boot가 커널로 넘어간 시점입니다. 커널이 그 뒤에 멈추는지는 보지 않습니다. 커널과 루트 파일시스템까지 확인하려면 `Starting kernel` 대신 로그인 프롬프트나 init이 출력하는 문자열을 기다립니다.

## CI 파일로 묶기

GitLab CI를 쓴다면 세 단계를 다음처럼 묶습니다. `ci/` 아래의 `check_config.sh`와 `boot_test.py`는 앞에서 만든 두 스크립트이고, `fetch_firmware.sh`와 이미지 주소는 제품에 맞게 준비할 부분입니다.

```yaml
stages: [config, build, boot]

default:
  image: registry.example.com/uboot-build:2024.04   # pinned compiler, dtc and QEMU

variables:
  CROSS_COMPILE: aarch64-linux-gnu-

.each-board:
  parallel:
    matrix:
      - BOARD: [qemu_arm64, imx8mm_evk]

config:
  extends: .each-board
  stage: config
  script:
    - ci/check_config.sh $BOARD

build:
  extends: .each-board
  stage: build
  script:
    - make O=out/$BOARD ${BOARD}_defconfig
    - ci/fetch_firmware.sh $BOARD out/$BOARD        # yours: BL31, DDR firmware
    - make O=out/$BOARD -j$(nproc)
  artifacts:
    paths: [out/$BOARD/u-boot.bin]

boot:
  stage: boot
  script:
    - QEMU="qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G -nographic -no-reboot
        -bios out/qemu_arm64/u-boot.bin -dtb ci/qemu-key.dtb"
    - ci/boot_test.py boot   $QEMU -device loader,file=ci/signed.itb,addr=0x50000000,force-raw=on
    - ci/boot_test.py refuse $QEMU -device loader,file=ci/unsigned.itb,addr=0x50000000,force-raw=on
  artifacts:
    when: always
    paths: [console-boot.log, console-refuse.log]
```

`qemu-key.dtb`는 공개키를 넣은 QEMU의 DTB입니다. 이 보드는 QEMU가 넘겨주는 DTB에서 키를 읽기 때문에 따로 줍니다. 만드는 방법과 두 FIT은 [Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)에 있습니다.

`-no-reboot`는 U-Boot가 리셋을 요청하면 QEMU를 끝냅니다. 이 옵션이 없으면 `bootm`이 실패해 리셋된 뒤, 두 번째 부팅이 다른 이미지로 `Starting kernel`을 출력할 수 있습니다. 시험은 그것을 첫 이미지의 결과로 잘못 셉니다.

`artifacts`의 `when: always`는 시험이 실패해도 콘솔 로그를 남깁니다. 부팅 시험은 `FAIL` 한 줄만으로 원인을 알 수 없으므로 로그가 꼭 있어야 합니다.

이 파일은 YAML 문법만 확인했습니다. 여기 적은 QEMU 명령과 GitLab runner의 전체 실행은 돌려 보지 않았습니다.

### 서명 키와 CI

제품 서명 키는 이 job에 두지 않습니다. 부팅 시험에는 시험용 키로 서명한 이미지를 씁니다. 검사 job은 변경을 올린 사람이 고친 스크립트를 그대로 실행하므로, 제품 키를 읽을 수 있으면 누구나 그 키로 임의의 이미지에 서명할 수 있습니다. 출시용 서명은 접근을 제한한 별도 단계에서 합니다.

## U-Boot의 CI가 이미 해 주는 것

U-Boot 프로젝트도 `.gitlab-ci.yml`로 CI를 돌립니다. 같은 일을 다시 하지 않으려면 무엇을 보는지 알아 둘 필요가 있습니다.

첫째는 전체 빌드입니다. `buildman`이 아키텍처별로 모든 보드를 빌드합니다.

```bash
./tools/buildman/buildman -o /tmp -PEWM aarch64
```

`-P`는 보드마다 출력 폴더를 따로 쓰고, `-E`는 컴파일러 경고를 오류로 다룹니다. `-W`는 경고가 남아 있어도 성공으로 끝내고, `-M`은 firmware가 빠져도 빌드를 계속합니다. `-M`이 하는 일은 앞에서 본 `BINMAN_ALLOW_MISSING=1`을 넘기는 것입니다. 따라서 통과했다는 것은 코드가 컴파일된다는 뜻이지, 그 이미지가 부팅된다는 뜻이 아닙니다.

둘째는 `test/py`입니다. 38개 job이 각각 보드 하나를 빌드하고, U-Boot 프롬프트에서 명령을 실행하는 시험을 돌립니다. `qemu_arm64`도 들어 있습니다. QEMU를 띄우는 방법은 별도 저장소인 [u-boot-test-hooks](https://source.denx.de/u-boot/u-boot-test-hooks)에 있습니다. 여기서는 네트워크 시험용 TFTP 폴더와, TPM(Trusted Platform Module, 보안 칩)을 소프트웨어로 흉내 내는 swtpm까지 연결합니다. 시험할 명령이 많아지면 앞의 스크립트를 키우기보다 [`test/py`](https://docs.u-boot.org/en/v2024.04/develop/py_testing.html)를 쓰는 편이 낫습니다. U-Boot의 CI가 `qemu_arm64`에서 실행하는 명령은 다음과 같습니다. hook 저장소의 `bin`이 `PATH`에 있어야 합니다.

```bash
./test/py/test.py -ra --bd qemu_arm64 -k "not sleep" --build-dir "$UBOOT_TRAVIS_BUILD_DIR"
```

반면 다음은 제품마다 다르므로 직접 검사해야 합니다.

| 문제 | U-Boot CI에서는 | 제품 CI에 넣을 검사 |
|------|----------------|---------------------|
| 내 defconfig의 줄이 버려짐([Ch 3](/blog/embedded/bootloader/chapter03-build-system)) | 내 defconfig를 모름 | 1단계 비교 |
| DDR firmware 없이 이미지가 만들어짐([Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)) | `-M`으로 허용 | `BINMAN_ALLOW_MISSING` 없이 빌드 |
| `mtdparts`가 flash보다 커서 잘림([Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)) | 제품의 배치를 모름 | 배치 합계와 flash 크기 비교 |
| `verify=n`으로 서명 검사가 꺼짐([Ch 29](/blog/embedded/bootloader/chapter29-distro-boot)) | 제품의 정책을 모름 | `SETUP`에 `setenv verify n`을 넣은 `refuse` 시험 |

마지막 줄의 시험은 이렇게 실행합니다. `$QEMU`는 앞의 CI 파일에 적은 명령입니다.

```bash
SETUP='setenv verify n' ci/boot_test.py refuse $QEMU \
    -device loader,file=ci/unsigned.itb,addr=0x50000000,force-raw=on
```

기본 `qemu_arm64` 설정이라면 `FAIL: expected refuse, got boot`가 나와야 맞습니다. v2024.04는 `verify=n`이면 필수 키가 있어도 configuration 서명 검사를 건너뛰기 때문입니다([Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)). 제품이 이 경로를 막기로 했다면, 막은 뒤에 이 시험을 넣어 다시 열리지 않는지 지켜봅니다.

## 4단계: 실제 보드에서만 알 수 있는 것

QEMU `virt`에는 BootROM과 fuse([Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)), DDR training, 제품의 SD 카드나 eMMC가 없습니다. 이 부분은 보드에 전원 제어기와 시리얼 콘솔을 연결해 시험합니다. 이런 장비를 여러 보드로 묶은 것을 board farm이라고 합니다. `u-boot-test-hooks`에도 USB 릴레이로 보드를 리셋하거나 부트 매체에 이미지를 쓰는 스크립트가 있어 출발점으로 삼을 수 있습니다.

보드가 몇 대 없다면 모든 변경에 돌리기보다 병합 전이나 매일 밤에 돌립니다. 결과에는 보드 revision과 부트 매체를 함께 적습니다. 같은 이미지라도 DRAM 부품이 바뀐 보드에서는 결과가 다를 수 있습니다.

## 실패했을 때 보는 곳

어느 단계에서 어떤 문구로 멈췄는지에 따라 먼저 볼 곳이 다릅니다.

| 실패한 단계 | 먼저 볼 것 |
|---|---|
| `savedefconfig` 비교에서 줄이 사라짐 | `menuconfig`에서 `/`로 옵션을 찾아 `Depends on` 확인 |
| 여러 보드에서 같은 줄이 사라짐 | `CROSS_COMPILE`과 CI 이미지의 컴파일러 |
| 줄의 위치만 다름 | `out/<board>/defconfig`를 `configs/`로 복사 |
| `exceeds file size limit` | 최근에 추가한 드라이버와 DTB 크기 |
| 부팅 시험의 `console closed` | 로그가 비었으면 QEMU 명령과 파일 경로. 로그가 있으면 U-Boot가 리셋을 요청한 이유 |
| 부팅 시험의 `timeout` | `console-*.log`의 마지막 줄. 거기서 멈춤 |
| `got another failure` | FIT을 올린 주소와 파일. 서명 검사까지 가지 못함 |
| `expected boot, got refuse` | DTB에 넣은 공개키와 FIT을 서명한 키의 짝 |
| `expected refuse, got boot` | 가장 위험한 실패. DTB의 키에 `required = "conf"`가 있는지([Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)), 환경에 `verify=n`이 있는지 |
| `missing CONFIG_...` | 필요한 옵션이 defconfig나 기본값에서 빠짐. `git log`로 바뀐 때를 찾음 |
| `ci/<board>.env`나 `.required`가 없다는 오류 | 1단계의 첫 실행 명령으로 두 파일을 만들었는지 |

## 정리

- 빌드 성공은 적은 옵션이 켜졌다는 뜻도, 이미지가 부팅된다는 뜻도 아닙니다.
- `savedefconfig` 비교부터 넣습니다. 몇 초면 끝나고 하드웨어도 필요 없습니다. 꼭 필요한 옵션은 목록으로 따로 확인합니다.
- SPL은 DTB가 붙은 최종 파일의 크기를 `CONFIG_SPL_SIZE_LIMIT`으로 검사합니다.
- 거부 시험은 끝까지 실행됐는지와 거부한 이유를 확인하고, 정상 이미지의 부팅 시험과 짝을 지웁니다.
- QEMU에 없는 BootROM, fuse, DDR, 저장 장치는 실제 보드에서 시험합니다.

## 다음 장

[Ch 31: TF-A BL31 EL3 Runtime](/blog/embedded/bootloader/chapter31-tfa-bl31-runtime)에서는 부팅이 끝난 뒤에도 메모리에 남는 BL31을 봅니다. U-Boot나 커널이 보낸 요청이 그 안에서 어느 서비스로 전달되는지 따라갑니다.

## 관련 항목

- [Ch 17: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — `BOOTCOUNT_LIMIT`으로 이전 버전으로 돌아가기
- [Ch 21: 새 보드 포팅](/blog/embedded/bootloader/chapter21-board-porting) — 새 보드의 defconfig 만들기
- [Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — 서명 키가 이어지는 순서
- [Buildroot Ch 19: CI/CD](/blog/embedded/buildroot/chapter19-cicd) — rootfs 빌드에서 버려진 설정을 `check-dotconfig.py`로 잡는 방법
- [U-Boot v2024.04의 `.gitlab-ci.yml`](https://github.com/u-boot/u-boot/blob/v2024.04/.gitlab-ci.yml)
