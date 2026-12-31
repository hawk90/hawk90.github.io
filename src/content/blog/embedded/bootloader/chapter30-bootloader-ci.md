---
title: "부트로더 CI 구축 — build matrix와 자동 부팅 테스트"
slug: "embedded/bootloader/chapter30-bootloader-ci"
date: 2026-05-19T09:30:00
description: "U-Boot v2024.04용 CI를 빈 디렉터리부터 만듭니다. savedefconfig 비교로 빠진 설정을 잡고, QEMU에서 서명된 FIT은 부팅하고 서명 없는 FIT은 거부하는지 시험합니다. 기본 설정이 걸리는 verify=n 시험까지 실제로 돌려 고칩니다."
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

이 글에서는 이런 문제를 사람 대신 잡는 CI(Continuous Integration)를 만듭니다. 빌드가 성공했다는 사실이 무엇까지 보장하는지 먼저 보고, 빠진 부분을 검사로 하나씩 채웁니다. 기준은 U-Boot v2024.04이고, 예로 쓰는 보드는 `qemu_arm64`와 i.MX8MM EVK(`imx8mm_evk`)입니다. `qemu_arm64`의 과정은 갓 설치한 Debian 13(arm64)에서 소스를 받는 것부터 파이프라인이 끝날 때까지 모두 실행했습니다.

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
while read -r line || [ -n "$line" ]; do
	grep -qxF -- "$line" "$out/.config" || { echo "$board: missing $line" >&2; exit 1; }
done < "ci/$board.required"

make -s O="$out" u-boot-initial-env
diff -u "ci/$board.env" "$out/u-boot-initial-env"
echo "$board: config OK"
```

처음에는 비교할 두 파일이 없으므로, 고치지 않은 defconfig로 한 번 만들어 커밋합니다. 준비할 패키지는 다음과 같습니다. x86-64 PC라면 `gcc-aarch64-linux-gnu`를 더합니다.

```bash
sudo apt install git gcc make bison flex bc python3 libssl-dev \
    device-tree-compiler openssl qemu-system-arm
git clone --depth 1 -b v2024.04 https://source.denx.de/u-boot/u-boot.git
cd u-boot
git switch -c product      # a tag checkout has no branch
mkdir ci
```

`ci/`에 위의 스크립트를 저장하고 다음을 실행합니다. 이 글의 명령은 모두 U-Boot 소스의 최상위 디렉터리에서 실행합니다.

```bash
chmod +x ci/check_config.sh
export CROSS_COMPILE=aarch64-linux-gnu-
make -s O=out/qemu_arm64 qemu_arm64_defconfig
make -s O=out/qemu_arm64 u-boot-initial-env
cp out/qemu_arm64/u-boot-initial-env ci/qemu_arm64.env
echo CONFIG_FIT_SIGNATURE=y > ci/qemu_arm64.required
ci/check_config.sh qemu_arm64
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

`-`로 시작하는 줄이 적었지만 들어가지 않은 설정입니다. 시험 삼아 넣은 줄은 `git checkout configs`로 되돌립니다. `CONFIG_BOOTCOUNT_LIMIT=y`를 함께 적으면 두 줄 모두 살아남습니다. 다만 `savedefconfig`는 줄을 Kconfig 순서로 늘어놓으므로, 파일 끝에 덧붙이기만 하면 순서 때문에 여전히 차이가 납니다. `out/<board>/defconfig`를 확인한 뒤 `configs/`로 복사해 커밋하면 됩니다. U-Boot의 [보드 작성 지침](https://docs.u-boot.org/en/v2024.04/develop/board_best_practices.html)도 defconfig를 `make savedefconfig`로 만들라고 합니다.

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

SPL(Secondary Program Loader)은 SoC 안의 작은 SRAM에서 실행되므로 크기 제한이 빡빡합니다. 그런데 빌드가 기본으로 하는 검사가 최종 파일 전체를 보지는 않습니다. [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)에서 만든 i.MX8MM EVK SPL이 그런 예입니다.

| 재는 것 | 크기 | `0x27000`(159,744바이트)까지 남은 여유 |
|---------|-----:|-----:|
| 링커가 검사하는 코드와 데이터 | 144,400바이트 | 15,344바이트 |
| DTB까지 붙은 `spl/u-boot-spl.bin` | 152,599바이트 | 7,145바이트 |

링커는 `CONFIG_SPL_MAX_SIZE`로 첫 줄만 검사합니다. 드라이버를 추가해 DTB가 커져도 링크는 성공합니다. 최종 파일의 크기는 [`CONFIG_SPL_SIZE_LIMIT`](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/Kconfig#L39-L47)이 검사하는데, 이 보드에서는 `0x0`이라 꺼져 있습니다. 제품 defconfig에 한도를 적으면 파일이 그보다 클 때 `make`가 `exceeds file size limit`을 찍고 실패합니다.

```text
CONFIG_SPL_SIZE_LIMIT=0x27000
```

이 값은 `CONFIG_SPL_MAX_SIZE`와 맞춘 예입니다. 실제 한도는 SRAM 배치에서 정합니다. i.MX8MM은 SPL 뒤에 DDR training 펌웨어도 붙으므로 그 크기까지 더해 계산해야 합니다.

> ⚠️ `BINMAN_ALLOW_MISSING=1`을 제품 빌드에 넣지 않습니다. 이 변수를 주면 DDR training 펌웨어가 없어도 경고만 남기고 빌드가 성공합니다. 그렇게 만든 SPL은 펌웨어 길이를 0으로 알고 있어 DDR을 초기화하지 못합니다([Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)).

이때 `flash.bin`이 있는지만 보는 검사도 소용이 없습니다. 펌웨어 없이 `imx8mm_evk`를 빌드해 보니, 변수를 주지 않은 `make`는 `Some images are invalid`를 찍고 실패했습니다. 그런데 `flash.bin`은 1,089,728바이트로 만들어져 있었고, 변수를 주어 성공한 빌드의 파일과 크기가 같았습니다. 배포 스크립트는 파일이 있는지가 아니라 `make`의 종료 코드를 보고 다음 단계로 넘어가야 합니다.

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
    start = con.pos
    con.send("bootm 0x50000000; echo rc=$?\n")
    end = con.wait(r"rc=(\d+)|Starting kernel")
    if end[1] is None:
        result = "boot"
    elif end[1] != "0" and "Failed to verify required signature" in con.log[start:]:
        result = "refuse"
    else:
        result = f"another failure, rc={end[1]}"
    need = os.environ.get("NEED", "")          # text that proves the test ran as meant
    if need not in con.log:
        return f"FAIL: never saw {need!r}"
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
        with open(os.environ.get("LOG", "console.log"), "w") as log:
            log.write(con.log)
print(verdict)
sys.exit(verdict != "PASS")
```

`echo rc=$?`는 `bootm`이 끝났다는 표시입니다. 콘솔에는 입력한 명령도 그대로 되돌아오지만, 거기에는 `rc=` 뒤에 숫자가 없으므로 정규식에 걸리지 않습니다. 커널이 시작되면 `rc=`가 나오지 않으므로 `Starting kernel`도 함께 기다립니다. `NEED`에 문자열을 주면 그 문자열이 로그에 있어야 통과합니다. 쓰는 곳은 네 번째 시험에서 봅니다.

`boot`의 통과 기준은 U-Boot가 커널로 넘어간 시점입니다. 커널이 그 뒤에 멈추는지는 보지 않습니다. 커널과 루트 파일시스템까지 확인하려면 `Starting kernel` 대신 로그인 프롬프트나 init이 출력하는 문자열을 기다립니다.

### 시험용 이미지는 job 안에서 만듭니다

job은 CI가 저장소를 새로 받은 디렉터리에서 실행하는 작업 하나입니다. 시험에는 서명한 FIT, 서명 없는 FIT, 다른 키로 서명한 FIT이 필요합니다. 셋 다 같은 커널과 DTB를 담습니다. FIT의 내용은 `ci/test.its`에 적습니다.

```dts title="ci/test.its"
/dts-v1/;
/ {
	description = "boot test";
	#address-cells = <1>;
	images {
		kernel-1 {
			data = /incbin/("./Image");
			type = "kernel";
			arch = "arm64";
			os = "linux";
			compression = "none";
			load = <0x40400000>;
			entry = <0x40400000>;
			hash-1 { algo = "sha256"; };
		};
		fdt-1 {
			data = /incbin/("./qemu.dtb");
			type = "flat_dt";
			arch = "arm64";
			compression = "none";
			load = <0x43000000>;
			hash-1 { algo = "sha256"; };
		};
	};
	configurations {
		default = "conf-1";
		conf-1 {
			kernel = "kernel-1";
			fdt = "fdt-1";
			signature-1 {
				algo = "sha256,rsa2048";
				key-name-hint = "dev";
				sign-images = "kernel", "fdt";
			};
		};
	};
};
```

다음 스크립트가 일회용 키 두 개를 만들고 이 파일로 세 FIT을 만듭니다. 키를 넣은 DTB(`qemu-key.dtb`)도 함께 나옵니다. `qemu_arm64`는 QEMU가 넘겨주는 DTB에서 공개키를 읽으므로, QEMU에서 뽑은 DTB에 키를 넣어야 합니다. 이유와 명령의 뜻은 [Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)에 있습니다. 마지막 세 줄은 네 번째 시험의 준비물입니다.

```sh title="ci/make_fits.sh"
#!/bin/sh
# Make three test FITs, the DTB with the test key, and a flash image with verify=n.
set -eu
uboot=out/qemu_arm64
fit=out/fit
rm -rf $fit
mkdir -p $fit/good $fit/other

# Two throw-away keys with the same name. Never use the product key here.
for d in good other; do
	openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out $fit/$d/dev.key
	openssl req -batch -new -x509 -key $fit/$d/dev.key -subj /CN=dev -out $fit/$d/dev.crt
done

$QEMU -machine dumpdtb=$fit/qemu.dtb          # the DTB that U-Boot will read
cp $fit/qemu.dtb $fit/qemu-key.dtb
cp "$KERNEL" $fit/Image
cp ci/test.its $fit/signed.its
sed '/signature-1/,/};/d' ci/test.its > $fit/unsigned.its

$uboot/tools/mkimage -f $fit/signed.its -k $fit/good -K $fit/qemu-key.dtb -r $fit/signed.itb > /dev/null
$uboot/tools/mkimage -f $fit/signed.its -k $fit/other $fit/wrongkey.itb > /dev/null
$uboot/tools/mkimage -f $fit/unsigned.its $fit/unsigned.itb > /dev/null
test "$(fdtget -t s $fit/qemu-key.dtb /signature/key-dev required)" = conf

# A stored environment: the default one plus the line an attacker would add.
{ cat $uboot/u-boot-initial-env; echo verify=n; } > $fit/env.txt
$uboot/tools/mkenvimage -s 0x40000 -o $fit/flash1.img $fit/env.txt
truncate -s 64M $fit/flash1.img
```

이 파일들을 미리 만들어 커밋하지 않은 데는 이유가 있습니다. U-Boot의 `.gitignore`에는 `*.dtb`가 있습니다. `git add ci`는 `ci/` 아래의 `qemu-key.dtb`를 아무 말 없이 빼놓고, 내 PC에서 되던 시험이 CI에서만 실패합니다. 반대로 키 파일은 걸러 주지 않으므로 그대로 저장소에 들어갑니다. job에서 만들면 두 문제가 모두 없어지고, 30 MB쯤 되는 FIT을 저장소에 넣지 않아도 됩니다.

### 네 가지 시험을 돌립니다

`ci/boot_tests.sh`가 시험을 차례로 돌립니다. 하나가 실패해도 나머지를 계속하고, 콘솔 로그를 시험마다 따로 남깁니다.

```sh title="ci/boot_tests.sh"
#!/bin/sh
# Run all boot tests, keep one console log per test, fail if any of them failed.
set -u
failed=0

run() {  # NAME EXPECTED FIT [more QEMU options]
	name=$1 expected=$2 itb=$3
	shift 3
	printf '%-11s' "$name"
	LOG=out/console-$name.log ci/boot_test.py "$expected" $QEMU \
		-bios out/qemu_arm64/u-boot.bin -dtb out/fit/qemu-key.dtb \
		-device "loader,file=out/fit/$itb,addr=0x50000000,force-raw=on" "$@" || failed=1
}

run signed     boot   signed.itb
run unsigned   refuse unsigned.itb
run wrongkey   refuse wrongkey.itb
NEED='Loading Environment from Flash... OK' \
run stored-env refuse unsigned.itb \
	-drive if=pflash,unit=1,format=raw,snapshot=on,file=out/fit/flash1.img
exit $failed
```

`-device loader`는 부팅 전에 파일을 메모리의 `addr`에 그대로 올려 주는 QEMU의 [generic loader](https://www.qemu.org/docs/master/system/generic-loader.html)입니다. U-Boot에서 디스크나 네트워크로 파일을 읽지 않고 바로 `bootm 0x50000000`을 실행할 수 있습니다.

앞의 세 시험은 정상 이미지와 거부할 이미지 두 종류입니다. 네 번째 `stored-env`는 서명 없는 FIT을 주면서, 저장된 환경 변수에 `verify=n`이 들어 있는 플래시를 함께 연결합니다. v2024.04의 `bootm`은 `verify=n`이면 필수 키가 있어도 서명 검사를 건너뜁니다([Ch 29](/blog/embedded/bootloader/chapter29-distro-boot)). 환경은 서명되지 않으므로, 저장 장치에 쓸 수 있는 공격자는 이 한 줄로 검사를 끌 수 있습니다.

이제 빌드하고 시험합니다. `KERNEL`에는 압축하지 않은 arm64 `Image`를 줍니다. 여기서는 Debian 13 arm64의 커널 6.12.122를 썼습니다. x86-64 PC의 `/boot`에 있는 커널은 쓸 수 없으므로, arm64용으로 빌드한 커널의 `arch/arm64/boot/Image`를 지정합니다([커널 빌드](/blog/embedded/modern-recipes/part7-05-kernel-build)). `ci/test.its`에서 커널과 DTB의 로드 주소는 44 MB 떨어져 있습니다. 커널이 메모리에서 이보다 크면 `fdt-1`의 `load`를 더 뒤로 옮깁니다.

```bash
chmod +x ci/*.sh ci/*.py
make -s O=out/qemu_arm64 -j4 all u-boot-initial-env
export QEMU="qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G -nic none -nographic -no-reboot"
export KERNEL=/boot/vmlinuz-6.12.122+deb13-cloud-arm64   # your arm64 Image
ci/make_fits.sh
ci/boot_tests.sh
```

```text
signed     PASS
unsigned   PASS
wrongkey   PASS
stored-env FAIL: expected refuse, got boot
```

앞의 세 줄은 서명 검사가 제대로 동작한다는 뜻입니다. `out/console-unsigned.log`에는 거부한 이유가 남아 있습니다.

```text
=> bootm 0x50000000; echo rc=$?
## Loading kernel from FIT Image at 50000000 ...
   Using 'conf-1' configuration
   Verifying Hash Integrity ...  error!
No 'signature' subnode found for '<NULL>' hash node in 'conf-1' config node
Failed to verify required signature 'key-dev'
Bad Data Hash
ERROR -2: can't get kernel image!
rc=1
```

`wrongkey`의 로그에서는 `Verifying Hash Integrity` 뒤가 `sha256,rsa2048:dev-  error!`로 바뀝니다. 서명은 있지만 키가 맞지 않는다는 뜻입니다.

QEMU 명령의 두 옵션은 시험이 엉뚱한 이유로 끝나는 것을 막습니다. `-no-reboot`는 U-Boot가 리셋을 요청하면 QEMU를 끝냅니다. 이 옵션이 없으면 `bootm`이 실패해 리셋된 뒤, 두 번째 부팅이 다른 이미지로 `Starting kernel`을 출력할 수 있습니다. `-nic none`은 네트워크 카드를 뺍니다. Debian에서 `--no-install-recommends`로 QEMU를 설치하면 기본 네트워크 카드의 ROM 파일이 없어서, 이 옵션 없이는 `failed to find romfile "efi-virtio.rom"`만 남기고 바로 끝납니다.

### 네 번째 시험이 찾은 구멍을 막습니다

`stored-env`의 실패는 시험의 오류가 아니라 `qemu_arm64` 기본 설정의 문제입니다. [Ch 13](/blog/embedded/bootloader/chapter13-env-bootcmd)에서 본 `CONFIG_ENV_WRITEABLE_LIST`를 켜면, 저장된 환경에서는 허용한 변수만 읽습니다. `verify`는 허용한 적이 없으므로 들어오지 못합니다. 1단계에서 정한 순서대로 넣습니다.

```bash
echo CONFIG_ENV_WRITEABLE_LIST=y >> configs/qemu_arm64_defconfig
ci/check_config.sh qemu_arm64      # fails: the new line is not in Kconfig order
cp out/qemu_arm64/defconfig configs/qemu_arm64_defconfig
echo CONFIG_ENV_WRITEABLE_LIST=y >> ci/qemu_arm64.required
ci/check_config.sh qemu_arm64      # qemu_arm64: config OK
make -s O=out/qemu_arm64 -j4 all u-boot-initial-env
ci/make_fits.sh && ci/boot_tests.sh
```

```text
signed     PASS
unsigned   PASS
wrongkey   PASS
stored-env PASS
```

이제 defconfig에서 이 설정이 빠지면 1단계의 `.required` 검사가 잡습니다. 그 목록에서까지 함께 지워도 3단계의 `stored-env`가 잡습니다. 제품에 넣을 때는 부팅 횟수나 A/B 슬롯처럼 저장해야 하는 변수를 먼저 허용 목록에 적습니다. 목록에 없는 변수는 재부팅할 때 읽히지 않습니다. 적는 방법은 Ch 13에 있습니다.

이 설정은 프롬프트까지 막아 주지는 않습니다. 같은 빌드의 프롬프트에서 `setenv verify n`을 직접 치면 서명 없는 FIT이 부팅됐습니다. 콘솔에 들어오는 길은 따로 막아야 합니다.

다만 `boot_test.py`는 자동 부팅을 멈추고 프롬프트에 `bootm`을 입력하므로, 콘솔을 막은 빌드는 이 스크립트로 시험할 수 없습니다. 그런 제품은 `bootcmd`가 스스로 FIT을 읽어 부팅하게 하고, 콘솔 출력만 보고 판정하도록 스크립트를 바꿔야 합니다.

### 시험이 정말 실패하는지 확인합니다

처음부터 초록인 시험은 고장 나 있어도 알 수 없습니다. 시험을 넣을 때 재료를 일부러 망가뜨려 봅니다. `CONFIG_ENV_WRITEABLE_LIST`를 넣은 빌드에서 얻은 결과입니다. 따로 적지 않은 시험은 결과가 그대로였습니다.

| 일부러 바꾼 것 | 결과 |
|---|---|
| `make_fits.sh`의 `-r`을 뺌(키를 필수로 표시하지 않음) | `fdtget` 줄에서 멈춤. 이 줄까지 지우면 `signed`만 통과하고 나머지 셋은 `got boot` |
| DTB에 다른 공개키를 넣음 | `signed`는 `expected boot, got refuse`, `wrongkey`는 `got boot`, **`unsigned`와 `stored-env`는 PASS** |
| 압축한 커널을 줌 | `signed`만 `console closed`. 로그 끝에 `Bad Linux ARM64 Image magic!` |
| 서명한 FIT과 서명 없는 FIT을 앞부분 1 MB만 남김 | 그 FIT을 쓰는 세 시험이 `got another failure, rc=1` |
| FIT을 `0x60000000`에 올림(`bootm`은 그대로 `0x50000000`) | 네 시험 모두 `got another failure, rc=1` |
| 서명한 FIT과 서명 없는 FIT 파일을 지움 | 그 FIT을 쓰는 세 시험이 `console closed` |
| `stored-env`에서 플래시 연결을 뺌 | `stored-env`가 `never saw 'Loading Environment from Flash... OK'` |

둘째 줄에서는 `unsigned`만 돌리면 알아채지 못합니다. 키를 잘못 넣은 U-Boot는 정상 이미지까지 거부하므로 거부 시험만으로는 멀쩡해 보입니다. 그래서 `signed`를 반드시 함께 돌립니다.

마지막 줄은 `NEED`가 필요한 이유입니다. 플래시가 연결되지 않거나 환경의 CRC가 틀리면 U-Boot는 기본 환경으로 부팅합니다. 거기에는 `verify=n`이 없으니 서명 없는 FIT은 당연히 거부되고, `NEED`가 없던 스크립트는 이 상태를 `PASS`로 판정했습니다.

## CI 파일로 묶기

GitLab CI를 쓴다면 세 단계를 다음처럼 묶습니다. U-Boot 소스의 최상위에는 U-Boot 프로젝트가 쓰는 `.gitlab-ci.yml`이 이미 있습니다. 덮어쓰면 U-Boot를 올릴 때마다 충돌하므로 `ci/gitlab-ci.yml`에 따로 두고, GitLab 프로젝트의 Settings > CI/CD > General pipelines에서 [CI/CD configuration file](https://docs.gitlab.com/ci/pipelines/settings/#specify-a-custom-cicd-configuration-file)을 이 경로로 바꿉니다.

```yaml title="ci/gitlab-ci.yml"
stages: [config, build, boot]

default:
  image: registry.example.com/uboot-build:2024.04   # pinned compiler, dtc and QEMU

variables:
  CROSS_COMPILE: aarch64-linux-gnu-
  KERNEL: /boot/vmlinuz-6.12.122+deb13-cloud-arm64  # any uncompressed arm64 Image
  QEMU: >-
    qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G
    -nic none -nographic -no-reboot

.each-board:
  parallel:
    matrix:
      - BOARD: [qemu_arm64]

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
    - make O=out/$BOARD -j$(nproc) all u-boot-initial-env
  artifacts:
    paths:
      - out/$BOARD/u-boot.bin
      - out/$BOARD/u-boot-initial-env
      - out/$BOARD/tools/mkimage
      - out/$BOARD/tools/mkenvimage

boot:
  stage: boot
  script:
    - ci/make_fits.sh
    - ci/boot_tests.sh
  artifacts:
    when: always
    paths: ["out/console-*.log"]
```

이미지 주소와 `KERNEL`은 제품에 맞게 바꿉니다. 이미지에는 앞에서 설치한 패키지와 `KERNEL`이 가리키는 커널 파일이 들어 있어야 합니다. `artifacts`의 `when: always`는 시험이 실패해도 콘솔 로그를 남깁니다. 부팅 시험은 `FAIL` 한 줄만으로 원인을 알 수 없으므로 로그가 꼭 있어야 합니다.

커밋하기 전에 실행 권한을 확인합니다. CI는 `ci/check_config.sh`를 직접 실행하므로, 권한 없이 커밋하면 첫 job이 `Permission denied`와 종료 코드 126으로 끝납니다.

```bash
git add ci configs
git ls-files -s ci      # the .sh and .py files must start with 100755
git commit -m "ci: check config, build and boot"
```

서버에 올리기 전에는 `git fetch --unshallow`로 나머지 이력을 받습니다. 앞에서 `--depth 1`로 받은 저장소를 빈 저장소에 push하면 `shallow update not allowed`로 거절될 수 있습니다. 로컬에 만든 빈 저장소에서는 거절됐고, 이력을 받은 뒤에는 올라갔습니다.

이 커밋을 새로 clone한 디렉터리에서 파이프라인 전체를 돌렸습니다. GitLab 서버 대신, 이 파일을 읽어 PC에서 job을 실행하는 [gitlab-ci-local](https://github.com/firecow/gitlab-ci-local) 4.79.1을 썼습니다. 이 도구에는 `rsync`와 Node.js가 더 필요합니다. 4.79.1이 요구하는 Node.js는 24.14 이상인데 Debian 13의 패키지는 20이므로, Node.js는 따로 설치합니다. 컨테이너를 띄우지 않고 Debian 가상 머신의 셸에서 job마다 디렉터리를 나눠 실행했으므로, `image`로 적은 이미지를 받는 부분은 확인하지 않았습니다.

```bash
gitlab-ci-local --file ci/gitlab-ci.yml --force-shell-executor --shell-isolation
```

```text
 PASS  config: [qemu_arm64]
 PASS  build: [qemu_arm64]
 PASS  boot
pipeline finished in 19 s
```

CPU 4개를 준 가상 머신에서 잰 시간이고, 그 가운데 부팅 시험은 3초쯤입니다. `CONFIG_ENV_WRITEABLE_LIST`를 넣기 전의 커밋에서는 `boot`만 실패했습니다.

### 두 번째 보드를 더할 때

`BOARD: [qemu_arm64, imx8mm_evk]`로 바꾸기 전에 그 보드의 기준 파일부터 만듭니다. 파일이 없으면 `config` job이 `cannot open ci/imx8mm_evk.required`로 끝납니다.

```bash
b=imx8mm_evk
make -s O=out/$b ${b}_defconfig
make -s O=out/$b u-boot-initial-env
cp out/$b/u-boot-initial-env ci/$b.env
echo CONFIG_SPL_LOAD_FIT=y > ci/$b.required      # your own list
ci/check_config.sh $b
```

`build` job에는 BL31과 DDR training 펌웨어를 가져오는 단계를 `make` 앞에 넣습니다. DDR 펌웨어로 준비할 파일은 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init)에 있습니다. 이 보드는 `flash.bin`으로 부팅하므로 `artifacts`의 `paths`에 `out/$BOARD/flash.bin`도 더해야 4단계에서 보드에 쓸 파일이 남습니다. 위의 `19 s` 결과는 `qemu_arm64`만 넣은 파이프라인의 것이고, 이 보드까지 넣은 결과는 아닙니다. 빌드 이미지에 필요한 도구도 늘어납니다. 이 보드의 빌드는 `python3-dev`, `python3-setuptools`, `python3-pyelftools`, `swig`를 더 쓰는데, Debian 13의 SWIG 4.3.0으로는 v2024.04의 `pylibfdt`가 컴파일되지 않았습니다. SWIG 4.2.1로 바꾸자 이 단계는 통과했습니다. 도구 버전을 고정한 이미지가 필요한 이유가 여기에도 있습니다.

### 서명 키와 CI

제품 서명 키는 이 job에 두지 않습니다. 부팅 시험에는 앞에서처럼 job이 그때 만든 키로 충분합니다. 검사 job은 변경을 올린 사람이 고친 스크립트를 그대로 실행하므로, 제품 키를 읽을 수 있으면 누구나 그 키로 임의의 이미지에 서명할 수 있습니다. 출시용 서명은 접근을 제한한 별도 단계에서 합니다. 대신 이 시험은 제품 키가 제품 이미지에 제대로 들어갔는지 보지 못하므로, 서명한 출시 이미지는 4단계의 보드에서 따로 부팅합니다.

## U-Boot의 CI가 이미 해 주는 것

U-Boot 프로젝트도 `.gitlab-ci.yml`로 CI를 돌립니다. 같은 일을 다시 하지 않으려면 무엇을 보는지 알아 둘 필요가 있습니다.

첫째는 전체 빌드입니다. `buildman`이 아키텍처별로 모든 보드를 빌드합니다.

```bash
./tools/buildman/buildman -o /tmp -PEWM aarch64
```

[각 옵션](https://github.com/u-boot/u-boot/blob/v2024.04/tools/buildman/cmdline.py)의 뜻은 이렇습니다. `-P`는 보드마다 출력 폴더를 따로 쓰고, `-E`는 컴파일러 경고를 오류로 다룹니다. `-W`는 경고가 남아 있어도 성공으로 끝내고, `-M`은 펌웨어가 빠져도 빌드를 계속합니다. `-M`이 하는 일은 앞에서 본 `BINMAN_ALLOW_MISSING=1`을 넘기는 것입니다. 따라서 통과했다는 것은 코드가 컴파일된다는 뜻이지, 그 이미지가 부팅된다는 뜻이 아닙니다.

둘째는 `test/py`입니다. 38개 job이 각각 보드 하나를 빌드하고, U-Boot 프롬프트에서 명령을 실행하는 시험을 돌립니다. `qemu_arm64`도 들어 있습니다. QEMU를 띄우는 방법은 별도 저장소인 [u-boot-test-hooks](https://source.denx.de/u-boot/u-boot-test-hooks)에 있습니다. 여기서는 네트워크 시험용 TFTP 폴더와, TPM(Trusted Platform Module, 보안 칩)을 소프트웨어로 흉내 내는 swtpm까지 연결합니다. 시험할 명령이 많아지면 앞의 스크립트를 키우기보다 [`test/py`](https://docs.u-boot.org/en/v2024.04/develop/py_testing.html)를 쓰는 편이 낫습니다. U-Boot의 CI가 `qemu_arm64`에서 실행하는 명령은 다음과 같습니다. hook 저장소의 `bin`이 `PATH`에 있어야 합니다.

```bash
./test/py/test.py -ra --bd qemu_arm64 -k "not sleep" --build-dir "$UBOOT_TRAVIS_BUILD_DIR"
```

반면 다음은 제품마다 다르므로 직접 검사해야 합니다.

| 문제 | U-Boot CI에서는 | 제품 CI에 넣을 검사 |
|------|----------------|---------------------|
| 내 defconfig의 줄이 버려짐([Ch 3](/blog/embedded/bootloader/chapter03-build-system)) | 내 defconfig를 모름 | 1단계 비교 |
| DDR 펌웨어 없이 이미지가 만들어짐([Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)) | `-M`으로 허용 | `BINMAN_ALLOW_MISSING` 없이 빌드 |
| `mtdparts`가 플래시보다 커서 잘림([Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)) | 제품의 배치를 모름 | 배치 합계와 플래시 크기 비교 |
| `verify=n`으로 서명 검사가 꺼짐([Ch 29](/blog/embedded/bootloader/chapter29-distro-boot)) | 제품의 정책을 모름 | 3단계의 `stored-env` 시험 |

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
| 부팅 시험의 `console closed` | 로그에 QEMU의 오류 한 줄뿐이면 명령과 파일 경로. U-Boot 로그가 있으면 끝의 몇 줄. 리셋한 이유는 `Resetting the board...` 바로 위에 있음 |
| 부팅 시험의 `timeout` | `out/console-*.log`의 마지막 줄. 거기서 멈춤 |
| `never saw 'Loading Environment...` | 플래시 이미지의 연결과 크기. `mkenvimage -s`는 `CONFIG_ENV_SIZE`와 같아야 함 |
| `got another failure` | FIT을 올린 주소와 파일. 서명 검사까지 가지 못함 |
| `expected boot, got refuse` | DTB에 넣은 공개키와 FIT을 서명한 키의 짝 |
| `expected refuse, got boot` | 가장 위험한 실패. DTB의 키에 `required = "conf"`가 있는지([Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)), 환경에 `verify=n`이 있는지 |
| `missing CONFIG_...` | 필요한 옵션이 defconfig나 기본값에서 빠짐. `git log`로 바뀐 때를 찾음 |
| `ci/<board>.env`나 `.required`가 없다는 오류 | 1단계의 첫 실행 명령으로 두 파일을 만들었는지 |
| `Permission denied`, 종료 코드 126 | `git ls-files -s ci`의 앞자리가 `100755`인지 |

## 정리

- 빌드 성공은 적은 옵션이 켜졌다는 뜻도, 이미지가 부팅된다는 뜻도 아닙니다.
- `savedefconfig` 비교부터 넣습니다. 몇 초면 끝나고 하드웨어도 필요 없습니다. 꼭 필요한 옵션은 목록으로 따로 확인합니다.
- SPL은 DTB가 붙은 최종 파일의 크기를 `CONFIG_SPL_SIZE_LIMIT`으로 검사합니다.
- 거부 시험은 끝까지 실행됐는지와 거부한 이유를 확인하고, 정상 이미지의 부팅 시험과 짝을 짓습니다. 재료를 망가뜨려 시험이 실패하는 것도 한 번 봅니다.
- v2024.04의 `qemu_arm64` 기본 설정은 저장된 `verify=n` 하나로 서명 검사가 꺼졌고, `CONFIG_ENV_WRITEABLE_LIST=y`로 막았습니다.
- QEMU에 없는 BootROM, fuse, DDR, 저장 장치는 실제 보드에서 시험합니다.

## 다음 장

[Ch 31: TF-A BL31 EL3 Runtime](/blog/embedded/bootloader/chapter31-tfa-bl31-runtime)에서는 부팅이 끝난 뒤에도 메모리에 남는 BL31을 봅니다. U-Boot나 커널이 보낸 요청이 그 안에서 어느 서비스로 전달되는지 따라갑니다.

## 관련 항목

- [Ch 17: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — `BOOTCOUNT_LIMIT`으로 이전 버전으로 돌아가기
- [Ch 21: 새 보드 포팅](/blog/embedded/bootloader/chapter21-board-porting) — 새 보드의 defconfig 만들기
- [Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — 서명 키가 이어지는 순서
- [Buildroot Ch 19: CI/CD](/blog/embedded/buildroot/chapter19-cicd) — rootfs 빌드에서 버려진 설정을 `check-dotconfig.py`로 잡는 방법
- [U-Boot v2024.04의 `.gitlab-ci.yml`](https://github.com/u-boot/u-boot/blob/v2024.04/.gitlab-ci.yml)
