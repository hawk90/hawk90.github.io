---
title: "BSP RootFS 통합 — Buildroot·Yocto와 보드별 패키지 묶기"
slug: "embedded/bsp/chapter16-rootfs"
date: 2026-05-18T09:16:00
description: "커널 패치·설정 조각·보드 설정 파일·에이전트를 Buildroot 외부 트리와 Yocto 레이어에 나눠 담고, 빌드 시스템과 커널을 올려도 살아남는지 QEMU 빌드로 확인합니다. 최종 rootfs를 검사하는 스크립트와 둘 중 하나를 고르는 기준도 담았습니다."
series: "BSP Development"
seriesOrder: 16
tags: [embedded, bsp, buildroot, yocto, rootfs]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **보드에 필요한 조각은 빌드 시스템 바깥의 폴더 하나에 모으고, 넣었다고 믿지 말고 최종 이미지를 열어 확인합니다.** 빌드가 성공해도 커널 옵션이나 패치가 조용히 빠질 수 있습니다.

## 어떤 문제를 푸는가

부트로더와 커널이 준비됐으니 이제 rootfs(root filesystem)가 필요합니다. rootfs는 커널이 부팅 끝에 `/`로 붙이는 파일 묶음이고, 셸과 C 라이브러리, 설정 파일, 직접 만든 프로그램이 여기에 들어갑니다. 손으로 모으면 다음 사람이 같은 것을 다시 만들 수 없으므로 Buildroot나 Yocto 같은 빌드 시스템에 맡깁니다.

처음에는 급한 대로 Buildroot 폴더 안을 직접 고치기 쉽습니다. 커널 소스에 드라이버를 끼워 넣고, 설정 파일을 덮어쓰고, 직접 만든 프로그램의 빌드 규칙도 옆에 둡니다. 1년 뒤 보안 수정 때문에 새 Buildroot를 받으면 그때부터 막힙니다. 새 폴더에는 그동안 고친 것이 하나도 없고, 무엇을 고쳤는지 적어 둔 곳도 없습니다.

이사할 때를 떠올리면 쉽습니다. 벽에 붙박아 둔 가구는 가져갈 수 없지만, 상자에 담아 이름표를 붙인 짐은 새집에서도 제자리를 찾습니다. 이 글은 보드의 짐을 상자 하나에 담고, 새집으로 옮긴 다음 빠진 물건이 없는지 세어 봅니다. 예제 보드 MyBoard의 짐은 네 가지입니다.

- **커널 패치**: 부팅할 때 보드 이름을 출력하는 작은 드라이버를 추가합니다.
- **커널 설정 조각**(config fragment): 기본 설정에서 바꿀 옵션만 적은 파일입니다.
- **에이전트**: 보드에서 계속 도는 자체 프로그램 `mybsp-agent`입니다. 기본 설정 파일도 함께 설치합니다.
- **보드 설정 파일**: 에이전트가 접속할 서버 주소를 이 보드에 맞게 바꾼 `/etc/mybsp-agent.conf`입니다. 비밀 값이 들어갈 수 있어서 에이전트만 읽게 합니다.

실제 보드 대신 QEMU의 64비트 Arm 가상 보드 `virt`를 씁니다. [Ch 15](/blog/embedded/bsp/chapter15-boot-time-optimization)에서 부팅했던 것과 같은 종류입니다. Ch 1의 BeagleBone(32비트 Arm)과 CPU는 달라도 파일을 두는 자리와 확인하는 방법은 같습니다. 부트로더와 디스크 파티션은 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging)에서 다룹니다. Buildroot만 쓴다면 Yocto 절은 건너뛰고 [어느 쪽을 고를까](#어느-쪽을-고를까)로 가도 됩니다. 파일 전체와 준비 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

제품을 Buildroot 2025.02.21로 시작해 2026.11로 올리고, 커널은 6.12.119에서 6.18.66으로 올립니다. Yocto는 6.0.5(Wrynose)를 씁니다. 모두 2026년 12월에 지원 중인 버전입니다. [Ch 1](/blog/embedded/bsp/chapter01-what-is-bsp)은 Buildroot 2024.02, [Buildroot 시리즈](/blog/embedded/buildroot/chapter01-problem)는 2026.02.3으로 실행했으므로 출력이 조금 다를 수 있습니다.

## 조각은 언제 들어가고, 무엇이 무엇을 덮는가

![커널 패치, 설정 조각, 에이전트 패키지, 보드 설정 파일, 사용자와 권한이 Buildroot의 linux-patch, linux-configure, 패키지 설치, target-finalize, 파일 시스템 생성 단계에 차례로 들어가 rootfs.ext4가 되는 흐름과, 같은 조각을 처리하는 Yocto 작업](/images/blog/bsp/diagrams/ch16-bsp-pieces-pipeline.svg)

왼쪽 조각이 가운데의 Buildroot 단계로 들어가고, 오른쪽은 같은 일을 하는 Yocto 작업입니다. 왼쪽 맨 아래의 사용자와 권한은 다섯째 짐이 아닙니다. 에이전트 패키지에 함께 적는 내용인데 적용되는 때가 달라 따로 그렸습니다. 눈여겨볼 곳은 붉은 글씨 두 군데입니다. Buildroot는 패키지를 모두 설치한 **뒤에** overlay를 복사하므로, 같은 경로의 파일이 둘이면 overlay가 이깁니다. overlay는 rootfs와 같은 폴더 구조로 파일을 넣어 두면 그대로 복사해 주는 폴더입니다. 소유자와 권한은 그보다 더 늦은 파일 시스템 생성 단계에서 정해집니다.

Yocto에는 "나중에 덮는" 단계가 따로 없습니다. 에이전트 패키지를 만들 때 보드에 맞는 파일을 골라 넣고, 권한까지 패키지에 기록합니다.

## Buildroot — BSP를 본체 밖에 둡니다

Buildroot는 `BR2_EXTERNAL`로 지정한 바깥 폴더를 자기 일부처럼 읽습니다. 이 폴더를 외부 트리(external tree)라고 합니다. Buildroot 본체는 받은 그대로 두고 외부 트리만 회사 저장소에서 관리합니다.

```text
bsp-mybsp/
├── external.desc                    # name of this tree
├── external.mk                      # loads package/*/*.mk
├── Config.in                        # adds our packages to the menu
├── configs/mybsp_defconfig          # board definition
├── board/mybsp/
│   ├── linux.config                 # base kernel config
│   ├── linux.fragment               # options changed for this board
│   ├── overlay/etc/mybsp-agent.conf # board settings
│   └── image-files.txt              # files expected in the image
├── package/mybsp-agent/             # our daemon
│   ├── Config.in
│   ├── mybsp-agent.mk
│   └── src/
├── patches/linux/                   # kernel patches and hashes
└── bsp-check.py                     # checks the build output
```

처음 세 파일은 트리를 등록합니다. `name: MYBSP`를 적으면 Buildroot가 트리의 절대 경로를 `BR2_EXTERNAL_MYBSP_PATH`에 넣어 줍니다. 다른 파일은 이 변수로 경로를 적으므로 폴더를 어디에 두어도 됩니다. 문법은 [Buildroot Ch 6](/blog/embedded/buildroot/chapter06-br2-external)에 자세히 있습니다.

```text title="bsp-mybsp/external.desc"
name: MYBSP
desc: BSP for MyBoard
```

`external.mk`는 모든 패키지의 빌드 규칙을 읽고, `Config.in`은 패키지를 설정 메뉴에 올립니다.

```makefile title="bsp-mybsp/external.mk"
include $(sort $(wildcard $(BR2_EXTERNAL_MYBSP_PATH)/package/*/*.mk))
```

```text title="bsp-mybsp/Config.in"
source "$BR2_EXTERNAL_MYBSP_PATH/package/mybsp-agent/Config.in"
```

### 보드 정의

defconfig는 기본값과 다른 선택만 적은 파일입니다. MyBoard의 정의는 이 파일 하나입니다.

```text title="bsp-mybsp/configs/mybsp_defconfig"
BR2_aarch64=y
BR2_TOOLCHAIN_EXTERNAL=y
BR2_TOOLCHAIN_EXTERNAL_ARM_AARCH64=y
BR2_DOWNLOAD_FORCE_CHECK_HASHES=y
BR2_GLOBAL_PATCH_DIR="$(BR2_EXTERNAL_MYBSP_PATH)/patches"
BR2_LINUX_KERNEL=y
BR2_LINUX_KERNEL_CUSTOM_VERSION=y
BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE="6.12.119"
BR2_LINUX_KERNEL_USE_CUSTOM_CONFIG=y
BR2_LINUX_KERNEL_CUSTOM_CONFIG_FILE="$(BR2_EXTERNAL_MYBSP_PATH)/board/mybsp/linux.config"
BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES="$(BR2_EXTERNAL_MYBSP_PATH)/board/mybsp/linux.fragment"
BR2_LINUX_KERNEL_NEEDS_HOST_OPENSSL=y
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_MYBSP_PATH)/board/mybsp/overlay"
BR2_PACKAGE_MYBSP_AGENT=y
BR2_TARGET_ROOTFS_EXT2=y
BR2_TARGET_ROOTFS_EXT2_4=y
# BR2_TARGET_ROOTFS_TAR is not set
```

툴체인은 직접 만들지 않고 Arm이 배포하는 것을 받아 빌드 시간을 줄입니다. 커널 버전은 `6.12.119`로 고정했습니다. 버전을 적지 않으면 Buildroot를 올릴 때 커널까지 따라 올라가서, 문제가 생겨도 어느 쪽 때문인지 가리기 어렵습니다.

### 커널 패치와 설정 조각

패치는 `BR2_GLOBAL_PATCH_DIR/<패키지 이름>/`에 둡니다. 커널이면 `patches/linux/`이고, `*.patch` 파일을 이름 순서로 적용합니다. 이 글의 패치는 `drivers/misc`에 `CONFIG_MYBSP_ID` 옵션과 드라이버 파일 하나를 더합니다. 전문은 [글 끝](#전체-코드로-재현하기)에 있습니다.

커널 설정은 두 파일로 나눕니다. `linux.config`는 Buildroot가 QEMU `virt` 보드용으로 가진 76줄을 복사한 기본 설정이고, 보드 때문에 바꾸는 옵션은 `linux.fragment`에만 적습니다. 기본 설정과 섞지 않아야 무엇을 일부러 바꿨는지 나중에도 보입니다. 수천 줄의 `.config`를 통째로 넣으면 새 커널의 기본값까지 옛 값으로 덮습니다. 보드의 상태 LED를 깜박이게 하려고 heartbeat 옵션을 넣고, SHA-256을 빠르게 계산하는 Arm 명령도 켭니다.

```text title="bsp-mybsp/board/mybsp/linux.fragment"
CONFIG_LOCALVERSION="-mybsp"
CONFIG_MYBSP_ID=y
CONFIG_LEDS_TRIGGER_HEARTBEAT=y
CONFIG_CRYPTO_SHA2_ARM64_CE=y
```

커널 옵션과 의존성은 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에서 설명했습니다.

### 에이전트 패키지

패키지 하나는 메뉴에 나올 `Config.in`과 빌드 규칙인 `.mk`로 이루어집니다.

```text title="bsp-mybsp/package/mybsp-agent/Config.in"
config BR2_PACKAGE_MYBSP_AGENT
	bool "mybsp-agent"
	help
	  Board agent for MyBoard.
```

```makefile title="bsp-mybsp/package/mybsp-agent/mybsp-agent.mk"
MYBSP_AGENT_VERSION = 1.0.0
MYBSP_AGENT_SITE = $(BR2_EXTERNAL_MYBSP_PATH)/package/mybsp-agent/src
MYBSP_AGENT_SITE_METHOD = local
MYBSP_AGENT_LICENSE = Proprietary

define MYBSP_AGENT_BUILD_CMDS
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		$(@D)/mybsp-agent.c -o $(@D)/mybsp-agent
endef

define MYBSP_AGENT_INSTALL_TARGET_CMDS
	$(INSTALL) -D -m 0755 $(@D)/mybsp-agent $(TARGET_DIR)/usr/sbin/mybsp-agent
	$(INSTALL) -D -m 0644 $(@D)/mybsp-agent.conf $(TARGET_DIR)/etc/mybsp-agent.conf
endef

define MYBSP_AGENT_INSTALL_INIT_SYSV
	$(INSTALL) -D -m 0755 $(@D)/S80mybsp-agent $(TARGET_DIR)/etc/init.d/S80mybsp-agent
endef

define MYBSP_AGENT_USERS
	mybsp -1 mybsp -1 * - - - MyBoard agent
endef

define MYBSP_AGENT_PERMISSIONS
	/etc/mybsp-agent.conf f 0640 root mybsp - - - - -
endef

$(eval $(generic-package))
```

`$(@D)`는 이 패키지를 빌드하는 폴더, `$(TARGET_DIR)`은 rootfs를 모으는 `output/target`입니다. `INSTALL_INIT_SYSV`는 부팅할 때 에이전트를 켜는 스크립트를 설치합니다. Buildroot의 기본 init인 BusyBox는 `/etc/init.d/`에서 이름이 `S`로 시작하는 파일을 번호 순서로 실행합니다. 제품이 Ch 15처럼 systemd를 쓴다면 `MYBSP_AGENT_INSTALL_INIT_SYSTEMD`에 `.service` 파일을 `/usr/lib/systemd/system/`에 설치하는 줄을 적습니다. Buildroot는 고른 init에 맞는 쪽만 실행합니다.

`SITE_METHOD = local`은 소스를 내려받지 않고 트리 안의 `src/`에서 가져오라는 뜻입니다. 빌드는 보통 사용자 권한으로 돌아서 `install`로는 파일을 root 소유로 만들 수 없습니다. 그래서 `MYBSP_AGENT_USERS`에 만들 계정을, `MYBSP_AGENT_PERMISSIONS`에 소유자와 권한을 적어 두면 Buildroot가 파일 시스템을 만들 때 적용합니다. 계정의 `-1`은 번호를 알아서 정하라는 뜻이고, `*`는 비밀번호 로그인을 막습니다.

### 보드 설정 파일

에이전트 패키지의 기본 설정은 `server=127.0.0.1`입니다. MyBoard에서는 다른 주소를 써야 하므로 overlay에 같은 경로로 파일을 둡니다.

```text title="bsp-mybsp/board/mybsp/overlay/etc/mybsp-agent.conf"
server=10.0.2.2
```

두 방법의 역할은 이렇게 나눕니다. **직접 만든 프로그램은 패키지로, 보드마다 값만 다른 파일은 overlay로** 둡니다. 실행 파일을 overlay에 넣으면 소스와 버전 기록이 남지 않고, 툴체인을 바꿔도 다시 컴파일되지 않습니다. overlay로 복사할 때 권한이 어떻게 바뀌는지는 [Buildroot Ch 7](/blog/embedded/buildroot/chapter07-board-customize)에 있습니다.

## 빌드가 성공해도 조각은 빠질 수 있습니다

외부 트리를 지정해 빌드합니다. 경로는 처음 한 번만 주면 Buildroot가 기억합니다.

```text
$ cd buildroot-2025.02.21
$ make BR2_EXTERNAL=../bsp-mybsp mybsp_defconfig
$ make > build.log 2>&1; echo $?
0
```

오류도 경고도 없습니다. 하지만 최종 커널 설정을 열어 보면 설정 조각에 적은 옵션 하나가 없습니다.

```text
$ grep -n "LEDS\|MYBSP\|LOCALVERSION=" output/build/linux-6.12.119/.config
36:CONFIG_LOCALVERSION="-mybsp"
1448:CONFIG_MYBSP_ID=y
2968:# CONFIG_NEW_LEDS is not set
```

`CONFIG_LEDS_TRIGGER_HEARTBEAT`는 LED 기능의 하위 옵션입니다. 상위 옵션 `CONFIG_NEW_LEDS`가 꺼져 있으면 메뉴에 존재하지도 않습니다. 그래서 커널은 이 줄을 버리고 `.config`를 완성합니다. Buildroot는 버린 줄을 알려 주지 않습니다. 보드를 받은 사람이 "LED가 안 깜박인다"고 말할 때까지 모를 수 있습니다.

### 확인 스크립트

사람이 매번 `grep`하지 않도록 두 가지를 검사하는 `bsp-check.py`를 외부 트리에 넣었습니다.

1. 설정 조각의 모든 줄이 최종 `.config`에 같은 값으로 있는가
2. 목록에 적은 파일이 최종 ext4 이미지에 맞는 권한과 소유자, 내용으로 있는가

두 번째 검사는 `output/target` 폴더가 아니라 **이미지 파일**을 엽니다. 폴더는 권한을 적용하기 전 상태이기 때문입니다. 같은 파일을 두 곳에서 보면 다릅니다.

```text
$ ls -l output/target/etc/mybsp-agent.conf
-rw-r--r-- 1 dev dev 16 Dec 22 16:47 output/target/etc/mybsp-agent.conf
$ /usr/sbin/debugfs -R "ls -l /etc" output/images/rootfs.ext4 | grep mybsp-agent.conf
    118  100640 (1)      0    101      16 22-Dec-2026 16:47 mybsp-agent.conf
```

확인할 파일은 경로, 권한, 소유자, 그룹, 비교할 원본 순서로 적습니다. `-`는 내용을 비교하지 않는다는 뜻입니다.

```text title="bsp-mybsp/board/mybsp/image-files.txt"
/usr/sbin/mybsp-agent 0755 root root -
/etc/mybsp-agent.conf 0640 root mybsp overlay/etc/mybsp-agent.conf
```

실행하는 명령이 길어서 `check.sh`로 감쌌습니다. 두 스크립트의 전문은 [글 끝](#전체-코드로-재현하기)에 있습니다. 읽을 수 없는 줄이나 빈 목록을 만나면 통과시키지 않고 멈춥니다.

```text
$ bash ../bsp-mybsp/check.sh 6.12.119; echo "exit=$?"
ok    CONFIG_LOCALVERSION="-mybsp"
ok    CONFIG_MYBSP_ID=y
FAIL  CONFIG_LEDS_TRIGGER_HEARTBEAT: want y, got n (dependency not met)
ok    CONFIG_CRYPTO_SHA2_ARM64_CE=y
ok    /usr/sbin/mybsp-agent 0755 root:root
ok    /etc/mybsp-agent.conf 0640 root:mybsp
exit=1
```

실패하면 종료 코드가 1이므로 CI(Continuous Integration)에서 빌드 다음 단계로 넣으면 배포 전에 멈춥니다. 빠진 상위 옵션 세 개를 설정 조각에 더하고 다시 빌드합니다. 커널의 설정 조각은 Buildroot가 변경 시각을 보므로 `make`만 다시 하면 됩니다.

```text
CONFIG_NEW_LEDS=y
CONFIG_LEDS_CLASS=y
CONFIG_LEDS_TRIGGERS=y
```

```text
$ make > build.log 2>&1
$ bash ../bsp-mybsp/check.sh 6.12.119; echo "exit=$?"
...
ok    CONFIG_LEDS_TRIGGER_HEARTBEAT=y
...
exit=0
```

바뀐 줄만 남겼습니다. 이 글의 QEMU 보드에는 LED가 없어 옵션까지만 확인합니다. 실제 보드에서는 `CONFIG_LEDS_GPIO` 같은 LED 드라이버도 켜고, 디바이스 트리의 LED 노드에 `linux,default-trigger = "heartbeat"`를 적어야 깜박입니다.

### 부팅해서 확인하기

이제 이미지를 QEMU에서 켭니다.

```bash
qemu-system-aarch64 -M virt -cpu cortex-a57 -m 512 -nographic -snapshot \
  -kernel output/images/Image -append "root=/dev/vda console=ttyAMA0" \
  -drive if=virtio,format=raw,file=output/images/rootfs.ext4
```

비밀번호 없이 `root`로 로그인해 네 조각을 하나씩 봅니다.

> ⚠️ 비밀번호 없는 `root`는 실험용입니다. 제품에 넣기 전에 Buildroot는 `BR2_TARGET_GENERIC_ROOT_PASSWD`로 비밀번호를 정하거나 `root` 로그인을 끄고, Yocto는 `root-login-with-empty-password` 설정을 뺍니다.

```text
# uname -r
6.12.119-mybsp
# dmesg | grep mybsp-id
mybsp-id: linux,dummy-virt
# grep mybsp-agent /var/log/messages
Dec 22 17:02:35 buildroot daemon.notice mybsp-agent: started, uid=100, server=10.0.2.2
# ls -l /etc/mybsp-agent.conf
-rw-r-----    1 root     mybsp           16 Dec 22 16:47 /etc/mybsp-agent.conf
```

커널 이름의 `-mybsp`는 설정 조각에서, `mybsp-id` 줄은 패치에서 왔습니다. 에이전트는 root가 아닌 계정으로 돌면서 overlay의 주소 `10.0.2.2`를 읽었습니다. 패키지 기본값 `127.0.0.1`은 덮였고, 권한은 패키지가 정한 `0640`이 남았습니다.

## 버전을 올리면 무엇이 깨지는가

외부 트리는 그대로 두고 새 Buildroot에 연결합니다. 한 번에 다 바꾸지 않고 Buildroot를 먼저, 커널을 나중에 올립니다. 그 전에 지금 상태를 남겨 둡니다. 뒤의 Yocto 부분도 이 상태에서 시작합니다.

```bash
cp -r ../bsp-mybsp ../bsp-mybsp-6.12
```

### Buildroot만 올리기

커널은 6.12.119에 고정한 채 새 Buildroot에서 커널 소스를 받아 봅니다.

```text
$ cd ../buildroot-2026.11
$ make BR2_EXTERNAL=../bsp-mybsp mybsp_defconfig
$ make linux-source
ERROR: No hash found for linux-6.12.119.tar.xz
```

defconfig는 그대로 읽혔지만 커널을 받다가 멈춥니다. Buildroot는 내려받은 파일의 해시(hash)를 자기 목록과 비교하는데, 2026.11의 목록에는 6.12.119가 없습니다. 멈춘 이유는 `BR2_DOWNLOAD_FORCE_CHECK_HASHES`로 목록에 없는 파일을 거부하게 했기 때문입니다. 고정한 버전의 해시도 외부 트리에 함께 둡니다. 값은 kernel.org가 공개한 [`sha256sums.asc`](https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc)에서 가져옵니다. 곧 쓸 6.18.66도 적었습니다.

```text title="bsp-mybsp/patches/linux/linux.hash"
# From https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc
sha256  143b287965acb9e270095b95894e59e2eba306d7e1f6b260d4ba74fca70c0333  linux-6.12.119.tar.xz
sha256  ec20b4abccab56c0656ae93aa869d650b3436edb6a88cf557b66fb44911811a9  linux-6.18.66.tar.xz
```

```text
$ make linux-patch
Applying 0001-misc-add-MyBoard-identification-driver.patch using patch:
patching file drivers/misc/Kconfig
patching file drivers/misc/Makefile
patching file drivers/misc/mybsp-id.c
```

본체를 고치지 않았으므로 외부 트리의 파일 하나로 Buildroot 쪽 문제가 끝났습니다. 다만 고정하지 않은 것은 조용히 새 버전이 됩니다. 이번에도 Arm 툴체인이 14.2에서 15.2로, 기본 명령을 담은 BusyBox가 1.37.0에서 1.38.0으로 올라갔습니다. 새 버전으로 만든 이미지는 다시 시험해야 합니다.

### 커널 올리기 — 시끄러운 실패

defconfig의 커널 버전을 `6.18.66`으로 바꿉니다.

```text
$ sed -i 's/6\.12\.119/6.18.66/' ../bsp-mybsp/configs/mybsp_defconfig
$ make mybsp_defconfig
$ make linux-patch
Applying 0001-misc-add-MyBoard-identification-driver.patch using patch:
patching file drivers/misc/Kconfig
Hunk #1 FAILED at 628.
1 out of 1 hunk FAILED -- saving rejects to file drivers/misc/Kconfig.rej
patching file drivers/misc/Makefile
Hunk #1 FAILED at 72.
1 out of 1 hunk FAILED -- saving rejects to file drivers/misc/Makefile.rej
patching file drivers/misc/mybsp-id.c
```

패치가 붙을 자리의 앞뒤 줄이 달라져 빌드가 멈췄습니다. 귀찮지만 좋은 실패입니다. 무엇을 고쳐야 하는지 바로 알려 주기 때문입니다.

### 커널 올리기 — 조용한 실패

Buildroot는 `patches/linux/6.12.119/`처럼 버전 이름이 붙은 폴더가 있으면 그 폴더만 씁니다. 버전별로 패치를 정리하기에 좋아 보입니다. 패치를 그 폴더로 옮기고 똑같이 커널을 올려 봅니다.

```text
$ P=../bsp-mybsp/patches/linux
$ mkdir $P/6.12.119
$ mv $P/0001*.patch $P/6.12.119/
$ make linux-dirclean
$ make linux-configure > configure.log 2>&1; echo $?
0
```

이번에는 성공합니다. 6.18.66에 맞는 폴더가 없으니 적용할 패치가 없다고 보고 지나간 것입니다. 해시 파일은 `patches/linux/`에서 찾았으므로 그 검사도 통과합니다. 드라이버가 빠진 커널이 경고 없이 만들어졌고, 확인 스크립트만 두 가지를 잡아냅니다. 아직 이미지를 만들지 않아 파일 검사는 건너뜁니다.

```text
$ bash ../bsp-mybsp/check.sh 6.18.66; echo "exit=$?"
skip  output/images/rootfs.ext4: not built, only the kernel options are checked
ok    CONFIG_LOCALVERSION="-mybsp"
FAIL  CONFIG_MYBSP_ID: want y, got n (no such option in this kernel)
ok    CONFIG_NEW_LEDS=y
ok    CONFIG_LEDS_CLASS=y
ok    CONFIG_LEDS_TRIGGERS=y
ok    CONFIG_LEDS_TRIGGER_HEARTBEAT=y
FAIL  CONFIG_CRYPTO_SHA2_ARM64_CE: want y, got n (no such option in this kernel)
exit=1
```

`MYBSP_ID`는 패치가 빠져서 옵션 자체가 없습니다. `CRYPTO_SHA2_ARM64_CE`는 이유가 다릅니다. 6.18에서는 SHA-256의 Arm 가속 코드가 커널의 `lib/crypto`로 옮겨 갔습니다. 커널이 SHA-256 라이브러리를 쓰면 arm64에서는 가속도 함께 켜지고, 이 옵션은 사라졌습니다. 처음에 맞게 적은 줄도 커널이 바뀌면 의미를 잃습니다. 그래서 버전을 올릴 때마다 설정 조각 전체를 다시 검사합니다.

이 스크립트가 빠진 패치를 잡은 데에는 운이 있습니다. 이 패치가 새 옵션을 만들고, 그 옵션을 설정 조각에도 적었기 때문입니다. 기존 코드만 고치는 패치는 `.config`에 흔적을 남기지 않으므로 이 방법으로 잡을 수 없습니다. 그런 패치는 Buildroot가 적용할 때마다 적어 두는 `output/build/linux-6.18.66/.applied_patches_list`에 이름이 있는지 봅니다.

### 고친 결과

패치를 6.18.66에 맞게 다시 만들어 `patches/linux/`에 두고, 사라진 옵션은 설정 조각에서 지웁니다. 글 끝의 `rebase-patch.sh`는 이 패치에만 맞춘 것입니다. 다른 패치라면 `.rej` 파일에 남은 줄을 새 커널 소스에 직접 옮기고, 그 소스에서 `git diff`로 패치를 다시 뽑습니다.

```text
$ bash ../bsp-mybsp/rebase-patch.sh $P/6.12.119/0001*.patch \
    dl/linux/linux-6.18.66.tar.xz > $P/0001-misc-add-MyBoard-identification-driver.patch
$ rm -r $P/6.12.119
$ sed -i '/SHA2_ARM64_CE/d' ../bsp-mybsp/board/mybsp/linux.fragment
$ make linux-dirclean
$ make > build.log 2>&1
$ bash ../bsp-mybsp/check.sh 6.18.66; echo "exit=$?"
ok    CONFIG_LOCALVERSION="-mybsp"
ok    CONFIG_MYBSP_ID=y
...
ok    /usr/sbin/mybsp-agent 0755 root:root
ok    /etc/mybsp-agent.conf 0640 root:mybsp
exit=0
```

업그레이드에서 만난 네 가지를 정리하면 이렇습니다.

| 바뀐 것 | 증상 | 빌드가 알려 주는가 | 대책 |
| --- | --- | --- | --- |
| 해시 목록 | 커널을 받지 않음 | 예, 멈춤 | `patches/linux/linux.hash`를 외부 트리에 둠 |
| 패치 주변 코드 | 패치 적용 실패 | 예, 멈춤 | 패치를 새 커널에 맞게 다시 만듦 |
| 버전 이름이 붙은 패치 폴더 | 패치가 통째로 빠짐 | **아니오** | 버전 없는 폴더에 두고 `.applied_patches_list`를 확인 |
| 커널 옵션의 이름과 의존성 | 설정 조각의 줄이 버려짐 | **아니오** | 설정 조각과 `.config`를 비교 |

Buildroot 자체의 변경은 매뉴얼의 "Migrating from older Buildroot versions" 장에 버전별로 있습니다. 예를 들어 2025.05부터 `/etc/resolv.conf`가 가리키는 곳이 `/run/resolv.conf`로 바뀌었습니다. overlay에 옛 링크를 넣어 두었다면 새 파일까지 덮어쓰므로, overlay 파일이 Buildroot가 만든 파일을 덮는지 함께 봅니다.

## Yocto — 같은 조각을 레이어에 담습니다

Yocto에서 외부 트리에 해당하는 것은 레이어(layer)입니다. 레이어는 레시피(recipe)와 설정을 모은 폴더이고, 레시피는 소스를 받아 컴파일하고 패키지로 만드는 방법을 적은 `.bb` 파일입니다. BitBake라는 실행기가 모든 레이어를 읽어 할 일의 순서를 정합니다. 관례에 따라 이름을 `meta-`로 시작합니다.

```text
meta-mybsp/
├── conf/
│   ├── layer.conf                    # registers this layer
│   └── machine/mybsp.conf            # board definition
├── recipes-kernel/linux/
│   ├── linux-mybsp_6.12.119.bb       # kernel recipe
│   └── linux-mybsp/                  # defconfig, mybsp.cfg, mybsp.scc, patch
├── recipes-bsp/mybsp-agent/
│   ├── mybsp-agent_1.0.0.bb          # our daemon
│   └── mybsp-agent/                  # sources, default settings
│       └── mybsp/mybsp-agent.conf    # settings used only for MyBoard
└── recipes-core/images/
    └── mybsp-image.bb                # what goes into the image
```

`defconfig`는 앞의 `linux.config`, `mybsp.cfg`는 `linux.fragment`와 같은 내용이고, 패치와 에이전트 소스도 그대로 씁니다. 달라지는 것은 그 파일을 부르는 방법입니다.

### 레이어와 보드

`layer.conf`는 BitBake에 이 레이어를 알리는 파일입니다. 변수가 많지만 거의 모든 레이어가 같은 모양입니다.

```text title="meta-mybsp/conf/layer.conf"
BBPATH .= ":${LAYERDIR}"
BBFILES += "${LAYERDIR}/recipes-*/*/*.bb \
            ${LAYERDIR}/recipes-*/*/*.bbappend"

BBFILE_COLLECTIONS += "mybsp"
BBFILE_PATTERN_mybsp = "^${LAYERDIR}/"
BBFILE_PRIORITY_mybsp = "6"

LAYERDEPENDS_mybsp = "core"
LAYERSERIES_COMPAT_mybsp = "wrynose"
```

- `BBPATH`는 설정 파일을, `BBFILES`는 레시피를 찾을 경로입니다. `LAYERDIR`는 이 레이어의 위치입니다.
- `BBFILE_COLLECTIONS`는 레이어에 `mybsp`라는 이름을 붙이고, `BBFILE_PATTERN`은 어떤 파일이 이 레이어의 것인지 알려 줍니다.
- `BBFILE_PRIORITY`는 같은 레시피가 여러 레이어에 있을 때의 우선순위입니다. 숫자가 큰 쪽을 씁니다.
- `LAYERDEPENDS`는 먼저 있어야 하는 레이어, `LAYERSERIES_COMPAT`은 시험해 본 Yocto 버전의 이름입니다.

보드 정의는 `conf/machine/` 아래의 파일입니다. Buildroot의 defconfig에서 CPU와 커널, 콘솔을 고르던 부분만 따로 떼어 낸 셈입니다.

```text title="meta-mybsp/conf/machine/mybsp.conf"
#@TYPE: Machine
#@NAME: MyBoard
#@DESCRIPTION: MyBoard BSP, runs on the QEMU arm64 virt machine

require conf/machine/include/arm/armv8a/tune-cortexa57.inc

PREFERRED_PROVIDER_virtual/kernel = "linux-mybsp"
KERNEL_IMAGETYPE = "Image"

SERIAL_CONSOLES = "115200;ttyAMA0"
IMAGE_FSTYPES = "ext4"
```

실제 보드라면 여기에 디바이스 트리 `KERNEL_DEVICETREE`, U-Boot 설정 이름 `UBOOT_MACHINE`, 디스크 배치 파일 `WKS_FILE`을 더합니다. `WKS_FILE`은 Yocto의 디스크 이미지 도구 `wic`이 읽습니다. 커널을 U-Boot용 `uImage`나 FIT 이미지로 묶는 보드라면 커널을 올릴 주소 `UBOOT_LOADADDRESS`와 시작할 주소 `UBOOT_ENTRYPOINT`도 정합니다. 이 글은 `Image`를 그대로 쓰므로 필요 없습니다.

### 커널, 에이전트, 이미지 레시피

커널 레시피부터 봅니다. Buildroot에서 여러 줄로 나눠 적던 버전, 패치, 설정 조각이 한 파일에 모입니다.

```text title="meta-mybsp/recipes-kernel/linux/linux-mybsp_6.12.119.bb"
require recipes-kernel/linux/linux-yocto.inc

SRC_URI = "${KERNELORG_MIRROR}/linux/kernel/v6.x/linux-${PV}.tar.xz \
           file://defconfig \
           file://mybsp.cfg \
           file://mybsp.scc \
           file://0001-misc-add-MyBoard-identification-driver.patch \
          "
SRC_URI[sha256sum] = "143b287965acb9e270095b95894e59e2eba306d7e1f6b260d4ba74fca70c0333"
LIC_FILES_CHKSUM = "file://COPYING;md5=6bc538ed5bd9a7fc9398086aedcd7e46"

S = "${UNPACKDIR}/linux-${PV}"

LINUX_VERSION_EXTENSION = "-mybsp"
KCONFIG_MODE = "alldefconfig"
KMETA_AUDIT_WERROR = "1"

COMPATIBLE_MACHINE = "^mybsp$"
```

패치와 설정 조각은 모두 `SRC_URI`에 적습니다. 확장자가 `.patch`이면 패치로, `.cfg`이면 설정 조각으로 처리합니다. `mybsp.scc`는 설정 조각의 성격을 알려 주는 한 줄짜리 파일인데, 왜 필요한지는 아래 실행 결과에서 봅니다. 파일 이름의 `6.12.119`가 `PV`(package version)가 되고, 해시도 레시피 안에 있습니다.

나머지 줄은 이렇게 읽습니다. `LIC_FILES_CHKSUM`은 라이선스 파일이 바뀌었는지 확인하는 값이고, `S`는 압축을 푼 소스 폴더입니다. `LINUX_VERSION_EXTENSION`은 커널 이름 뒤에 붙는 글자로, 설정 조각의 `CONFIG_LOCALVERSION`과 같게 둡니다. `COMPATIBLE_MACHINE`은 다른 보드에서 이 커널을 쓰지 못하게 막습니다. 자기 보드로 바꿀 때는 버전과 해시, 패치 이름, `COMPATIBLE_MACHINE`을 고칩니다.

`KCONFIG_MODE`를 빠뜨리면 결과가 달라집니다. 이 글의 `defconfig`는 기본값과 다른 76줄만 적은 짧은 파일입니다. 그런데 Yocto는 레시피가 준 `defconfig`에 없는 옵션을 **끈** 것으로 봅니다(`allnoconfig`). `alldefconfig`로 지정해야 Buildroot처럼 나머지를 기본값으로 채웁니다. 같은 파일로 만든 `.config`에서 `=y`인 줄이 지정했을 때 1,110개, 빼면 662개였습니다.

에이전트 레시피는 Buildroot의 `.mk`와 같은 일을 합니다.

```text title="meta-mybsp/recipes-bsp/mybsp-agent/mybsp-agent_1.0.0.bb"
SUMMARY = "Board agent for MyBoard"
LICENSE = "CLOSED"

SRC_URI = "file://mybsp-agent.c \
           file://mybsp-agent.conf \
           file://mybsp-agent.init \
          "
S = "${UNPACKDIR}"
PACKAGE_ARCH = "${MACHINE_ARCH}"

inherit useradd update-rc.d
USERADD_PACKAGES = "${PN}"
USERADD_PARAM:${PN} = "--system --no-create-home --shell /bin/false --user-group mybsp"
INITSCRIPT_NAME = "mybsp-agent"
INITSCRIPT_PARAMS = "defaults 80"

do_compile() {
	${CC} ${CFLAGS} ${LDFLAGS} mybsp-agent.c -o mybsp-agent
}

do_install() {
	install -D -m 0755 mybsp-agent ${D}${sbindir}/mybsp-agent
	install -D -m 0640 -g mybsp mybsp-agent.conf ${D}${sysconfdir}/mybsp-agent.conf
	install -D -m 0755 mybsp-agent.init ${D}${sysconfdir}/init.d/mybsp-agent
}
```

`inherit`는 Yocto가 미리 만들어 둔 기능을 가져옵니다. `useradd`는 `USERADD_PARAM`에 적은 계정을 만들고, `update-rc.d`는 `INITSCRIPT_NAME`의 스크립트를 부팅할 때 실행하게 합니다. `${PN}`은 레시피 이름, 여기서는 `mybsp-agent`입니다.

Buildroot의 권한 표에 적던 `0640`과 그룹 `mybsp`를 `do_install`에서 바로 정합니다. Yocto는 설치 작업을 root처럼 보이는 환경에서 돌려 소유자를 패키지에 기록하기 때문입니다. `${D}`는 패키지로 묶을 파일을 모으는 임시 폴더입니다. 그 아래에 놓은 파일이 패키지에 들어갑니다.

overlay에 해당하는 폴더는 없습니다. 대신 레시피의 파일을 찾을 때 공통 폴더 `mybsp-agent/`보다 보드 이름이 붙은 `mybsp-agent/mybsp/`를 먼저 봅니다. 그래서 `file://mybsp-agent.conf` 한 줄로도 MyBoard에서는 `10.0.2.2`가 든 파일이 선택됩니다. 보드마다 결과가 다르므로 `PACKAGE_ARCH`를 보드 전용으로 표시했습니다.

이미지 레시피는 Yocto의 가장 작은 예제 이미지에 패키지 두 묶음을 더합니다.

```text title="meta-mybsp/recipes-core/images/mybsp-image.bb"
require recipes-core/images/core-image-minimal.bb

SUMMARY = "MyBoard image"
IMAGE_INSTALL:append = " mybsp-agent kernel-modules"
```

패키지 목록에 더할 때는 `+=` 대신 `:append`를 씁니다. `core-image` 클래스는 `IMAGE_INSTALL`이 아직 정해지지 않았을 때만 기본 목록을 넣습니다. 그 전에 `+=`로 적으면 이미 정해진 것으로 보고 기본 목록을 넣지 않습니다. `=`로 쓰면 `core-image-minimal`이 넣은 부팅용 패키지까지 사라집니다. `:append`는 앞에 빈칸을 자동으로 넣지 않으므로 따옴표 안의 첫 빈칸도 필요합니다. 이미지에 여유 공간이 필요하면 `IMAGE_ROOTFS_EXTRA_SPACE`를 KB 단위로 적습니다.

### 빌드 시스템이 먼저 멈춰 주는 것

Yocto는 잘못을 빌드 초반에 알려 주는 경우가 많습니다. 같은 실수를 일부러 넣어 본 결과입니다.

버전이 맞지 않는 `.bbappend`부터 봅니다. `.bbappend`는 다른 레이어의 레시피에 내용을 덧붙이는 파일입니다. 공급자의 커널 레시피에 보드 패치를 더할 때 자주 쓰고, 파일 이름이 원래 레시피와 맞아야 합니다. 레시피가 6.12.119인데 `linux-mybsp_6.12.100.bbappend`만 남아 있으면 BitBake가 시작하자마자 멈춥니다. Buildroot의 버전 폴더가 조용히 건너뛴 것과 반대입니다.

```text
$ bitbake -p
ERROR: No recipes in default available for:
  /yo/t/meta-mybsp/recipes-kernel/linux/linux-mybsp_6.12.100.bbappend
```

이름을 `linux-mybsp_%.bbappend`로 적으면 모든 버전에 붙으므로 이 보호가 사라집니다. 레이어가 지원하는 Yocto 버전을 `scarthgap`으로 적어 두어도 멈춥니다.

```text
$ bitbake -p
ERROR: Layer mybsp is not compatible with the core layer which only supports these series: wrynose (layer is compatible with scarthgap)
```

패치 머리말도 검사합니다. `Upstream-Status`가 없으면 `do_patch`가 `Missing Upstream-Status in patch`로 실패합니다. 패치를 커널 본류에 보냈는지, 보낼 수 없는 이유가 무엇인지 적는 칸입니다. 이 글의 패치에는 `Inappropriate [board specific]`이라고 적었습니다.

### Yocto도 조용히 넘어가는 것

이번에는 LED 상위 옵션이 빠진 처음 설정 조각을 그대로 넣습니다. Yocto에는 설정 조각과 최종 설정을 비교하는 `do_kernel_configcheck` 작업이 있습니다. 그런데 `SRC_URI`에 `mybsp.cfg`만 적었을 때는 이 작업이 **경고 없이 성공**했습니다. Yocto는 설정 조각을 hardware와 non-hardware로 나누는데, `.cfg`만 적으면 non-hardware로 보고 빠진 옵션을 보고하지 않기 때문입니다.

보드에 꼭 필요한 설정 조각이라고 알리는 파일이 `mybsp.scc`입니다. `mybsp.cfg` 뒤에 적어야 이 분류가 남습니다.

```text title="meta-mybsp/recipes-kernel/linux/linux-mybsp/mybsp.scc"
kconf hardware mybsp.cfg
```

레시피의 `KMETA_AUDIT_WERROR = "1"`은 경고를 오류로 바꿉니다. 이제 같은 설정 조각이 빌드를 멈춥니다. 출력은 핵심만 남겼습니다.

```text
$ bitbake -c kernel_configcheck linux-mybsp
WARNING: ... specified values did not make it into the kernel's final configuration:
    [NOTE]: 'CONFIG_LEDS_TRIGGER_HEARTBEAT' last val (y) and .config val (n) do not match
        Config 'LEDS_TRIGGER_HEARTBEAT' has the following Direct dependencies (LEDS_TRIGGER_HEARTBEAT=n):
                LEDS_TRIGGERS(=n) && NEW_LEDS(=n)
ERROR: ... configuration warnings detected, werror is set, promoting to fatal
```

어느 상위 옵션이 꺼져 있는지까지 나옵니다. Buildroot에서처럼 세 줄을 더하면 통과합니다.

이 검사도 커널에 아예 없는 옵션은 알려 주지 않습니다. 이런 줄은 따로 분류해 기록만 하고, 기본값인 `KCONF_BSP_AUDIT_LEVEL = "0"`에서는 화면에 내지 않습니다([`kernel-yocto.bbclass`](https://git.openembedded.org/openembedded-core/tree/meta/classes-recipe/kernel-yocto.bbclass?h=yocto-6.0.5#n645)). 앞의 `CRYPTO_SHA2_ARM64_CE`처럼 새 커널에서 사라진 줄까지 보려면 레시피에서 이 값을 `"1"`로 올리거나, `bsp-check.py`를 함께 씁니다.

### 같은 스크립트로 이미지 확인하기

이미지까지 만들고 Buildroot에서 쓴 `bsp-check.py`를 그대로 돌립니다. 최종 설정과 이미지의 위치만 다릅니다. `WORK`는 커널 작업물, `DEPLOY`는 완성된 이미지가 모이는 폴더입니다. 결과는 앞과 같아 끝만 남겼습니다.

```text
$ bitbake mybsp-image
$ WORK=tmp/work-shared/mybsp DEPLOY=tmp/deploy/images/mybsp
$ python3 ../bsp-mybsp/bsp-check.py --config $WORK/kernel-build-artifacts/.config \
    --fragment ../meta-mybsp/recipes-kernel/linux/linux-mybsp/mybsp.cfg \
    --source $WORK/kernel-source \
    --image $DEPLOY/mybsp-image-mybsp.rootfs.ext4 \
    --files ../bsp-mybsp/board/mybsp/image-files.txt; echo "exit=$?"
...
ok    /usr/sbin/mybsp-agent 0755 root:root
ok    /etc/mybsp-agent.conf 0640 root:mybsp
exit=0
```

QEMU에서 켜면 Buildroot 때와 같은 네 조각이 보입니다. 사용자 번호는 Yocto가 정한 값이라 다릅니다. 커널 이름 뒤의 `-g…`는 Yocto가 커널 소스를 git 저장소로 만들어 빌드하면서 붙은 커밋 번호입니다.

```text
# uname -r
6.12.119-mybsp-gdb511ed7004c
# dmesg | grep mybsp-id
mybsp-id: linux,dummy-virt
# grep mybsp-agent /var/log/messages
Dec 22 18:26:02 mybsp daemon.notice mybsp-agent: started, uid=999, server=10.0.2.2
```

### 두 시스템의 짝 맞추기

| 하려는 일 | Buildroot | Yocto |
| --- | --- | --- |
| BSP를 담는 곳 | `BR2_EXTERNAL` 외부 트리 | `meta-<이름>` 레이어 |
| 보드 정의 | `configs/*_defconfig` | `conf/machine/*.conf` |
| 커널 버전 | `BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE` | 레시피 이름의 버전과 `SRC_URI` |
| 커널 패치 | `BR2_GLOBAL_PATCH_DIR`의 `linux/` | `SRC_URI`의 `file://*.patch` |
| 커널 설정 조각 | `BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES` | `SRC_URI`의 `file://*.cfg` |
| 디바이스 트리 | `BR2_LINUX_KERNEL_INTREE_DTS_NAME` | `KERNEL_DEVICETREE` |
| 직접 만든 프로그램 | `package/<이름>/<이름>.mk` | `<이름>_<버전>.bb` |
| 보드 설정 파일 | `BR2_ROOTFS_OVERLAY` | 보드 이름 폴더의 파일을 레시피가 설치 |
| 소유자와 권한 | `<PKG>_PERMISSIONS`, `<PKG>_USERS` | `do_install`, `useradd` 클래스 |
| 파일을 다 모은 뒤, 이미지를 만들기 전의 처리 | `BR2_ROOTFS_POST_BUILD_SCRIPT` | `ROOTFS_POSTPROCESS_COMMAND` |
| 디스크 이미지 | post-image 스크립트와 `genimage` | `wic`과 `.wks` 파일 |

마지막 두 줄은 [Buildroot Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep)와 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging)에서 이어집니다.

## 어느 쪽을 고를까

새 제품을 시작할 때의 순서입니다. 위에서부터 차례로 답하고, 답이 나오면 멈춥니다. 이 글의 실험이 보여 준 것은 보드 하나에 이미지 하나라면 두 시스템 모두 같은 결과를 만든다는 것까지입니다. 1~3번은 각 문서에 적힌 구조의 차이로 고른 기준입니다. 이미 Buildroot로 만든 제품을 옮길지는 드는 비용이 달라서 [Buildroot Ch 20](/blog/embedded/buildroot/chapter20-yocto-migration)의 릴리스 기록 점검표를 함께 봅니다.

1. **칩 공급자가 BSP를 어떤 형태로 주는가.** 공급자의 커널과 펌웨어가 Yocto 레이어로만 나온다면 Yocto에서 시작합니다. NXP의 `meta-imx`, TI의 `meta-ti`가 그런 레이어입니다. Buildroot로 하려면 그 레이어의 커널 주소와 패치, 펌웨어를 직접 옮기고 새 버전마다 다시 따라가야 합니다. 반대로 Buildroot에 보드 defconfig가 이미 있거나, ST의 STM32MP처럼 외부 트리를 구할 수 있으면 이 질문은 어느 쪽도 막지 않습니다. `make list-defconfigs`로 확인합니다.
2. **제품을 일부만 갱신해야 하는가.** 현장의 제품에 패키지 하나씩 보내려면 Yocto입니다. 이미지 레시피에 `IMAGE_FEATURES += "package-management"`를 더하면 패키지 관리 도구와 설치 기록이 이미지에 남습니다. 이 글의 이미지에는 넣지 않았고, 새 패키지를 나눠 줄 서버도 따로 준비해야 합니다. Buildroot 매뉴얼은 바이너리 패키지를 만들지 않는 것이 의도된 선택이고, 갱신은 이미지 전체로 하라고 설명합니다. [A/B 파티션](/blog/embedded/bsp/chapter18-ota-recovery)으로 이미지를 통째로 바꾸는 제품이라면 이 차이는 없습니다.
3. **제품 여러 개가 같은 기반을 나눠 쓰는가.** 보드는 다르고 소프트웨어는 같거나 그 반대라면 Yocto가 맞습니다. 보드(machine), 배포판 정책(distro), 이미지가 서로 다른 파일이라 조합할 수 있습니다. Buildroot의 defconfig는 셋을 한 파일에 담으므로 보드와 제품이 늘면 겹치는 줄이 많아집니다.
4. **셋 다 아니면 Buildroot**로 시작합니다. 이 글의 BSP는 검사와 패치 재작성에 쓰는 파일을 빼면 파일 열네 개입니다.

Yocto를 고르면 치르는 값도 있습니다. Yocto 문서도 배우기 어렵고 첫 빌드가 오래 걸린다는 점을 단점으로 꼽습니다. 6.0.5 문서는 데스크톱 예제 이미지 `core-image-sato`를 기준으로 여유 디스크 140 GB를, 빌드가 끝난 작업 폴더를 지우는 `rm_work`를 켜면 40 GB를 요구합니다. 이 글의 스크립트는 `rm_work`를 켭니다. 대신 한 번 만든 결과를 sstate(shared state)라는 캐시에 두고 다음 빌드에서 다시 씁니다. 한편 Buildroot는 앞에서처럼 커널의 설정 조각을 고치면 커널을 다시 빌드하지만, 툴체인을 바꾸거나 패키지를 뺐을 때 무엇을 다시 빌드할지는 판단하지 않습니다. 그럴 때 `make clean`부터 다시 하는 것은 사용자의 몫입니다.

LTS(Long Term Support)는 오래 수정을 받는 버전입니다. Buildroot는 2025.02부터 홀수 해의 `.02`만 LTS로 정해 3년, Yocto는 2년마다 나오는 LTS를 4년 지원합니다.

MyBoard는 보드 하나에 이미지 하나이고, 이미지를 통째로 갱신하며, 공급자 레이어가 필요 없습니다. **그래서 Buildroot 2025.02 LTS로 시작합니다.** 이 글에서 올려 본 2026.11은 다음 릴리스가 나오면 지원이 끝나므로, 제품은 LTS에 두고 다음 LTS로 옮길 때 같은 순서로 확인합니다. 나중에 보드가 셋으로 늘고 공통 소프트웨어를 나눠 써야 하면 Yocto를 다시 봅니다. 패치와 설정 조각, 에이전트 소스는 그대로 가져갈 수 있습니다. 옮기는 순서는 [Buildroot Ch 20](/blog/embedded/buildroot/chapter20-yocto-migration)에 있습니다.

## 자주 하는 실수

**공급자의 소스를 레이어나 외부 트리에 복사합니다.** 원본과 직접 고친 것이 섞여 다음 버전으로 옮길 때 구분할 수 없습니다. 소스는 주소와 해시로 받고 고친 것은 패치로 둡니다. `mybsp-agent`처럼 처음부터 직접 쓴 작은 소스는 넣어도 됩니다.

**파일을 `output/target`에서 직접 고칩니다.** Buildroot의 `output/`은 언제든 지우고 다시 만드는 폴더입니다. 시험 삼아 고칠 수는 있어도 남기려면 외부 트리로 옮겨야 합니다.

## 전체 코드로 재현하기

Debian 13(arm64)에서 실행했습니다. 외부 툴체인은 x86_64와 arm64 컴퓨터를 모두 지원하므로 x86_64 Linux에서도 같은 순서로 할 수 있습니다. macOS라면 QEMU 같은 도구로 Linux 가상 머신을 먼저 만듭니다. 디스크는 Buildroot 두 버전의 `output/`이 합쳐서 10 GB쯤 씁니다.

```bash title="setup.sh"
#!/bin/bash
# usage: bash setup.sh   (in the folder that contains bsp-mybsp)
set -e
sudo apt-get install -y build-essential bc cmake cpio curl e2fsprogs file \
  git libncurses-dev python3 qemu-system-arm rsync unzip wget
for v in 2025.02.21 2026.11; do
  curl -fLO https://buildroot.org/downloads/buildroot-$v.tar.xz
  tar xf buildroot-$v.tar.xz
done
cp buildroot-2025.02.21/board/qemu/aarch64-virt/linux.config bsp-mybsp/board/mybsp/
```

<details>
<summary>에이전트, 커널 패치, 확인 스크립트 전문</summary>

제목에 경로가 붙은 본문의 파일과 아래 파일을 그 경로에 저장하면 외부 트리가 완성됩니다. 단, `linux.hash`는 Buildroot를 올리는 단계에서 만듭니다. 처음부터 넣으면 해시 오류를 볼 수 없습니다. `linux.config`는 `setup.sh`가 복사합니다. `.mk` 파일과 커널 패치의 탭이 빈칸으로 바뀌면 안 됩니다.

```c title="bsp-mybsp/package/mybsp-agent/src/mybsp-agent.c"
#include <stdio.h>
#include <string.h>
#include <syslog.h>
#include <unistd.h>

int main(void)
{
	char line[128] = "";
	FILE *f = fopen("/etc/mybsp-agent.conf", "r");

	openlog("mybsp-agent", 0, LOG_DAEMON);
	if (!f || !fgets(line, sizeof(line), f)) {
		syslog(LOG_ERR, "cannot read /etc/mybsp-agent.conf: %m");
		return 1;
	}
	fclose(f);
	line[strcspn(line, "\n")] = '\0';
	syslog(LOG_NOTICE, "started, uid=%d, %s", (int)getuid(), line);
	for (;;)
		pause();
}
```

```text title="bsp-mybsp/package/mybsp-agent/src/mybsp-agent.conf"
server=127.0.0.1
```

```bash title="bsp-mybsp/package/mybsp-agent/src/S80mybsp-agent"
#!/bin/sh
PIDFILE=/var/run/mybsp-agent.pid
case "$1" in
start)
	start-stop-daemon -S -b -m -p $PIDFILE -c mybsp:mybsp -x /usr/sbin/mybsp-agent
	;;
stop)
	start-stop-daemon -K -p $PIDFILE
	;;
esac
```

```diff title="bsp-mybsp/patches/linux/0001-misc-add-MyBoard-identification-driver.patch"
From: BSP Developer <bsp@example.com>
Subject: [PATCH] misc: add MyBoard identification driver

Upstream-Status: Inappropriate [board specific]
Signed-off-by: BSP Developer <bsp@example.com>
---
diff --git a/drivers/misc/Kconfig b/drivers/misc/Kconfig
--- a/drivers/misc/Kconfig
+++ b/drivers/misc/Kconfig
@@ -628,4 +628,11 @@ source "drivers/misc/uacce/Kconfig"
 source "drivers/misc/pvpanic/Kconfig"
 source "drivers/misc/mchp_pci1xxxx/Kconfig"
 source "drivers/misc/keba/Kconfig"
+
+config MYBSP_ID
+	bool "MyBoard identification"
+	depends on OF
+	help
+	  Print the device tree model name at boot.
+
 endmenu
diff --git a/drivers/misc/Makefile b/drivers/misc/Makefile
--- a/drivers/misc/Makefile
+++ b/drivers/misc/Makefile
@@ -72,3 +72,4 @@ obj-$(CONFIG_TPS6594_PFSM)	+= tps6594-pfsm.o
 obj-$(CONFIG_NSM)		+= nsm.o
 obj-$(CONFIG_MARVELL_CN10K_DPI)	+= mrvl_cn10k_dpi.o
 obj-y				+= keba/
+obj-$(CONFIG_MYBSP_ID)		+= mybsp-id.o
diff --git a/drivers/misc/mybsp-id.c b/drivers/misc/mybsp-id.c
new file mode 100644
--- /dev/null
+++ b/drivers/misc/mybsp-id.c
@@ -0,0 +1,14 @@
+// SPDX-License-Identifier: GPL-2.0
+#include <linux/init.h>
+#include <linux/of.h>
+#include <linux/printk.h>
+
+static int __init mybsp_id_init(void)
+{
+	const char *model = "unknown";
+
+	of_property_read_string(of_root, "model", &model);
+	pr_info("mybsp-id: %s\n", model);
+	return 0;
+}
+device_initcall(mybsp_id_init);
```

```bash title="bsp-mybsp/check.sh"
#!/bin/bash
# usage: bash ../bsp-mybsp/check.sh 6.12.119   (run in the Buildroot folder)
T=$(dirname "$0")
K=output/build/linux-$1
IMAGE=output/images/rootfs.ext4
ARGS=(--config $K/.config --fragment $T/board/mybsp/linux.fragment --source $K)
if [ -e $IMAGE ]; then
  ARGS+=(--image $IMAGE --files $T/board/mybsp/image-files.txt)
else
  echo "skip  $IMAGE: not built, only the kernel options are checked"
fi
python3 $T/bsp-check.py "${ARGS[@]}"
```

```python title="bsp-mybsp/bsp-check.py"
#!/usr/bin/env python3
"""Check that BSP pieces reached the kernel .config and the root filesystem."""
import argparse, os, re, subprocess, sys

def read_config(path):
    values = {}
    for number, line in enumerate(open(path), 1):
        line = line.strip()
        m = re.fullmatch(r"(CONFIG_\w+)=(.*)|# (CONFIG_\w+) is not set", line)
        if m:
            values[m[1] or m[3]] = m[2] if m[1] else "n"
        elif line and (line[0] != "#" or line.endswith("is not set")):
            sys.exit(f"FAIL  {path}:{number}: cannot read: {line}")
    if not values:
        sys.exit(f"FAIL  {path}: no options in this file")
    return values

def kconfig_symbols(tree):
    symbols = set()
    for top, _, names in os.walk(tree):
        for name in names:
            if name.startswith("Kconfig"):
                text = open(os.path.join(top, name), errors="replace").read()
                symbols |= set(re.findall(r"^\s*(?:menu)?config\s+(\w+)", text, re.M))
    return symbols

def debugfs(image, request):
    path = os.environ["PATH"] + ":/usr/sbin:/sbin"
    return subprocess.run(["debugfs", "-R", request, image], capture_output=True,
                          env={**os.environ, "PATH": path}).stdout

def ids(image, path):
    rows = [r.split(":") for r in debugfs(image, "cat " + path).decode().splitlines()]
    return {r[2]: r[0] for r in rows if len(r) > 2}

p = argparse.ArgumentParser()
p.add_argument("--config", required=True, help="final kernel .config")
p.add_argument("--fragment", required=True, help="kernel config fragment")
p.add_argument("--source", required=True, help="patched kernel source tree")
p.add_argument("--image", help="ext4 root filesystem image")
p.add_argument("--files", help="list of files expected in the image")
a = p.parse_args()
if bool(a.image) != bool(a.files):
    p.error("--image and --files must be used together")
bad = 0

final, known = read_config(a.config), kconfig_symbols(a.source)
for name, want in read_config(a.fragment).items():
    got = final.get(name, "n")
    if got == want and name[7:] in known:
        print(f"ok    {name}={want}")
        continue
    bad += 1
    if name[7:] not in known:
        why = "no such option in this kernel"
    else:
        why = "dependency not met" if got == "n" else "changed by another option or a default"
    print(f"FAIL  {name}: want {want}, got {got} ({why})")

if a.image and a.files:
    checked = 0
    users, groups = ids(a.image, "/etc/passwd"), ids(a.image, "/etc/group")
    for line in open(a.files):
        if not line.strip() or line.startswith("#"):
            continue
        checked += 1
        path, mode, owner, group, source = line.split()
        stat = debugfs(a.image, "stat " + path).decode()
        m = re.search(r"Type: regular\s+Mode:\s+(\d+).*?User:\s+(\d+)\s+Group:\s+(\d+)", stat, re.S)
        if not m:
            bad += 1
            print(f"FAIL  {path}: no regular file in the image")
            continue
        got = (m[1], users.get(m[2], m[2]), groups.get(m[3], m[3]))
        same = True
        if source != "-":
            local = os.path.join(os.path.dirname(a.files), source)
            same = debugfs(a.image, "cat " + path) == open(local, "rb").read()
        if got == (mode, owner, group) and same:
            print(f"ok    {path} {mode} {owner}:{group}")
        else:
            bad += 1
            text = "same" if same else "different"
            print(f"FAIL  {path}: got {got[0]} {got[1]}:{got[2]}, content {text}")

    if not checked:
        sys.exit(f"FAIL  {a.files}: no files in this list")

sys.exit(1 if bad else 0)
```

```bash title="bsp-mybsp/rebase-patch.sh"
#!/bin/bash
# usage: bash rebase-patch.sh old.patch linux-X.Y.Z.tar.xz > new.patch
set -e
PATCH=$(realpath "$1"); TARBALL=$(realpath "$2")
cd "$(mktemp -d)"
tar xf "$TARBALL" --strip-components=1 --wildcards '*/drivers/misc/Kconfig' '*/drivers/misc/Makefile'
git init -q . && git add . && git -c user.name=x -c user.email=x@example.com commit -qm base
git apply --reject "$PATCH" 2>/dev/null || true
# put the rejected lines back by hand: Kconfig before endmenu, Makefile at the end
added() { sed -n -e 's/^+$//p' -e 's/^+\([^+].*\)/\1/p' "$1"; }
added drivers/misc/Kconfig.rej > kconfig.add
sed -i '/^endmenu$/e cat kconfig.add' drivers/misc/Kconfig
added drivers/misc/Makefile.rej >> drivers/misc/Makefile
sed '/^---$/q' "$PATCH"
git add drivers/misc/Kconfig drivers/misc/Makefile drivers/misc/mybsp-id.c
git diff --cached
```

</details>

Yocto 부분은 제목에 `meta-mybsp/`가 붙은 파일을 저장한 뒤, 커널을 올리기 **전**에 복사해 둔 `bsp-mybsp-6.12`로 실행합니다. 새 폴더에 이 복사본을 `bsp-mybsp`라는 이름으로 두고 `meta-mybsp`를 나란히 놓습니다. 나머지 파일은 스크립트가 `bsp-mybsp`에서 복사합니다. LED 상위 옵션 세 줄을 더한 설정 조각이어야 이미지까지 만들어집니다. 일반 사용자 계정으로 실행해야 합니다. 디스크는 40 GB 이상 비워 두고, 빌드에는 몇 시간이 걸릴 수 있습니다.

```bash title="yocto-setup.sh"
#!/bin/bash
# usage: bash yocto-setup.sh   (in the folder that contains bsp-mybsp and meta-mybsp)
set -e
sudo apt-get install -y build-essential chrpath cpio debianutils diffstat file \
  gawk gcc git iputils-ping libacl1 libcrypt-dev locales python3 python3-git python3-jinja2 \
  python3-pexpect python3-pip python3-subunit python3-websockets socat \
  texinfo unzip wget xz-utils zstd
TAG=yocto-6.0.5
git clone -q --depth 1 -b $TAG https://git.openembedded.org/bitbake layers/bitbake
git clone -q --depth 1 -b $TAG https://git.openembedded.org/openembedded-core layers/openembedded-core
git clone -q --depth 1 -b $TAG https://git.yoctoproject.org/meta-yocto layers/meta-yocto

# reuse the files of the Buildroot tree
B=bsp-mybsp; K=meta-mybsp/recipes-kernel/linux/linux-mybsp
A=meta-mybsp/recipes-bsp/mybsp-agent/mybsp-agent
mkdir -p $K $A/mybsp
cp $B/board/mybsp/linux.config $K/defconfig
cp $B/board/mybsp/linux.fragment $K/mybsp.cfg
cp $B/patches/linux/0001-*.patch $K/
cp $B/package/mybsp-agent/src/mybsp-agent.{c,conf} $A/
cp $B/package/mybsp-agent/src/S80mybsp-agent $A/mybsp-agent.init
cp $B/board/mybsp/overlay/etc/mybsp-agent.conf $A/mybsp/

source layers/openembedded-core/oe-init-build-env build
bitbake-layers add-layer ../layers/meta-yocto/meta-poky ../meta-mybsp
bitbake-config-build enable-fragment machine/mybsp
bitbake-config-build enable-fragment distro/poky
bitbake-config-build enable-fragment core/yocto/root-login-with-empty-password
cat >> conf/local.conf << 'CONF'
# delete work folders after each recipe, skip the software bill of materials
INHERIT += "rm_work"
INHERIT:remove = "create-spdx"
CONF
```

끝나면 새 터미널마다 환경을 불러온 뒤 빌드합니다.

```bash
source layers/openembedded-core/oe-init-build-env build
bitbake mybsp-image
```

## 정리

- BSP의 원본은 외부 트리나 레이어 하나에 있어야 합니다. 빌드 시스템의 폴더와 `output/`은 언제든 지울 수 있어야 정상입니다.
- 같은 파일이 둘이면 Buildroot는 overlay가 이기고, 권한은 마지막에 권한 표가 정합니다. 그래서 확인은 중간 폴더가 아니라 최종 이미지에서 합니다.
- 버전을 올릴 때 무서운 것은 멈추는 빌드가 아니라 성공하는 빌드입니다. 설정 조각이 빠졌는지는 스크립트로, 패치가 빠졌는지는 적용 목록으로 확인합니다.
- 선택은 공급자 BSP의 형태, 부분 갱신, 제품 수 순서로 봅니다. 셋 다 해당하지 않으면 Buildroot로 시작합니다.

지금 만든 것은 커널 `Image`와 rootfs 파일 두 개입니다. 보드의 저장 장치에 쓰려면 부트로더까지 파티션에 나눠 담은 이미지 하나가 필요합니다. [Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging)에서 이 배치를 정합니다.

## 근거 자료

지원 버전과 기간은 2026년 12월에 확인했습니다.

- Buildroot: [지원 버전과 LTS 기간](https://buildroot.org/lts.html). 2025.02.21 매뉴얼의 [외부 트리](https://gitlab.com/buildroot.org/buildroot/-/blob/2025.02.21/docs/manual/customize-outside-br.adoc), [패치 폴더를 고르는 규칙과 추가 해시](https://gitlab.com/buildroot.org/buildroot/-/blob/2025.02.21/docs/manual/customize-patches.adoc)(20~47, 64~83행), [다시 빌드해야 하는 경우](https://gitlab.com/buildroot.org/buildroot/-/blob/2025.02.21/docs/manual/rebuilding-packages.adoc), [바이너리 패키지를 만들지 않는 이유](https://gitlab.com/buildroot.org/buildroot/-/blob/2025.02.21/docs/manual/faq-troubleshooting.adoc)(114~207행)
- Buildroot 2026.11: [이전 버전에서 옮기기](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.11/docs/manual/migrating.adoc)(2025.05의 `resolv.conf`), 적용한 패치를 기록하는 [`apply-patches.sh`](https://gitlab.com/buildroot.org/buildroot/-/blob/2025.02.21/support/scripts/apply-patches.sh#L118)
- Linux: [6.12.119의 `CRYPTO_SHA2_ARM64_CE`](https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/arch/arm64/crypto/Kconfig?h=v6.12.119#n59), [6.18.66의 `CRYPTO_LIB_SHA256_ARCH`](https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/lib/crypto/Kconfig?h=v6.18.66#n158), [LED의 `linux,default-trigger`](https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/Documentation/devicetree/bindings/leds/common.yaml?h=v6.18.66#n76)
- Yocto Project 6.0.5: [릴리스와 LTS 기간](https://docs.yoctoproject.org/6.0.5/ref-manual/release-process.html), [변수 목록](https://docs.yoctoproject.org/6.0.5/ref-manual/variables.html)(`IMAGE_INSTALL`, `KCONFIG_MODE`, `BBFILE_PRIORITY`), [레이어와 `.bbappend`](https://docs.yoctoproject.org/6.0.5/dev-manual/layers.html), [장점과 어려운 점](https://docs.yoctoproject.org/6.0.5/overview-manual/yp-intro.html), [시스템 요구 사항](https://docs.yoctoproject.org/6.0.5/ref-manual/system-requirements.html)
- Yocto의 커널 설정 검사: [`kernel-yocto.bbclass`](https://git.openembedded.org/openembedded-core/tree/meta/classes-recipe/kernel-yocto.bbclass?h=yocto-6.0.5)(22~30, 442~448, 484~488, 621~692행), [hardware와 non-hardware의 구분](https://docs.yoctoproject.org/6.0.5/kernel-dev/advanced.html), [`symbol_why.py`](https://git.yoctoproject.org/yocto-kernel-tools/tree/tools/symbol_why.py), [`IMAGE_INSTALL`의 기본값](https://git.openembedded.org/openembedded-core/tree/meta/classes-recipe/core-image.bbclass?h=yocto-6.0.5#n93), [`rm_work`와 디스크](https://docs.yoctoproject.org/6.0.5/dev-manual/disk-space.html)
- 공급자 BSP: [`meta-imx`](https://github.com/nxp-imx/meta-imx), [`meta-ti`](https://git.yoctoproject.org/meta-ti/), [`buildroot-external-st`](https://github.com/bootlin/buildroot-external-st)

## 관련 항목

- [Ch 15: 부트 시간 최적화](/blog/embedded/bsp/chapter15-boot-time-optimization) — rootfs에 넣은 서비스가 부팅 시간에 주는 영향
- [Ch 21: 유지보수](/blog/embedded/bsp/chapter21-maintenance) — 커널 버전을 올리는 시점과 LTS 전략
- [Buildroot Ch 12: 커널 Customize](/blog/embedded/buildroot/chapter12-kernel-customize) — 설정 조각과 디바이스 트리를 Buildroot에 넣는 자세한 방법
- [Recipe 7-14: 루트 파일시스템 구축](/blog/embedded/modern-recipes/part7-14-rootfs-buildroot) — 외부 트리 없이 작은 rootfs부터 만들어 볼 때
