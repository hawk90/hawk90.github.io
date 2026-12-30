---
title: "임베디드 A/B 부팅 이중화 — OTA 안전성을 위한 부트 슬롯 설계"
slug: "embedded/bootloader/chapter17-ab-update"
date: 2026-05-09T09:17:00
description: "업데이트한 보드가 옛 버전으로 돌아와 있을 때 새 버전이 실패한 것인지, 멀쩡한데 되돌아온 것인지 U-Boot의 슬롯 횟수로 가려내고, 실패가 반드시 재부팅으로 이어지게 만드는 방법을 봅니다."
series: "Bootloader Internals"
seriesOrder: 17
tags: [embedded, bootloader, u-boot, ab-update, fallback]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **A/B 업데이트가 세는 것은 실패가 아니라 "성공했다는 기록 없이 시작한 횟수"입니다.** 그래서 새 버전이 실패해도 보드가 재부팅하지 않으면 돌아오지 못하고, 새 버전이 멀쩡해도 성공을 기록하지 않으면 옛 버전으로 돌아갑니다.

## 어떤 문제를 푸는가

A 슬롯에서 돌던 보드에 1.5.0을 설치했습니다. 설치는 성공했고 재부팅한 뒤 1.5.0이 떴습니다. 며칠 뒤 확인하니 보드가 다시 1.4.0입니다. 업데이트 서버에는 실패 보고가 없습니다.

새 버전이 죽어서 돌아온 것일 수도 있고, 멀쩡한 새 버전이 버려진 것일 수도 있습니다. 두 경우는 고칠 곳이 다릅니다. 이 글은 부팅할 때마다 슬롯의 횟수가 어떻게 변하는지 따라가며 둘을 가려내는 방법과, 반대로 **실패했는데 돌아오지 않는 보드**를 막는 방법을 봅니다.

예로 드는 도구는 RAUC(Robust Auto-Update Controller)입니다. Linux에서 새 이미지를 슬롯에 설치하고 U-Boot에 다음 부팅 순서를 알려 주는 프로그램입니다. 설치하는 쪽은 [20장](/blog/embedded/bootloader/chapter20-rauc-swupdate)에서, 번들과 `system.conf`를 만드는 쪽은 [Buildroot 16장](/blog/embedded/buildroot/chapter16-ota)에서 다루고, 여기서는 U-Boot 쪽을 봅니다.

U-Boot는 v2024.04입니다. 프롬프트와 부팅 로그는 QEMU 11.1.3 `virt`에서 얻었습니다. `qemu_arm64_defconfig`에 `CONFIG_BOOTCOUNT_LIMIT`, `CONFIG_BOOTCOUNT_ENV`, `CONFIG_CMD_SETEXPR`을 더해 빌드하고, 환경은 [13장](/blog/embedded/bootloader/chapter13-env-bootcmd)처럼 pflash 파일에 저장했습니다. 커널은 [15장](/blog/embedded/bootloader/chapter15-fit-image)의 Debian 13.7 arm64 FIT입니다. 여러 번의 부팅을 이어서 본 횟수 변화는 U-Boot의 명령 해석기(`common/cli_hush.c`)와 `test` 명령만 PC에서 컴파일해 얻었고, 그 자리에서 다시 밝힙니다.

## 왜 슬롯이 둘인가

지금 실행 중인 커널과 rootfs를 그 자리에서 덮어쓰다 전원이 꺼지면, 다음 부팅에 쓸 정상 이미지가 하나도 남지 않습니다. 슬롯을 둘 두면 새 이미지는 쉬고 있는 쪽(예: B)에만 쓰고, 쓰기가 끝난 뒤에야 "다음에는 B로 부팅"이라고 표시합니다. 쓰는 도중에 전원이 꺼져도 A는 그대로입니다.

그런데 B에 다 쓰고도 B가 뜨지 않는 경우가 남습니다. 이미지가 깨졌거나, 커널이 panic을 내거나, 앱이 계속 죽는 경우입니다. U-Boot는 커널로 넘어가면 메모리에서 사라지므로 그 뒤의 일을 지켜볼 수 없습니다. 할 수 있는 일은 **넘기기 전에 횟수를 하나 깎아 저장해 두는 것**뿐입니다. 부팅에 성공한 쪽이 횟수를 다시 채워 주지 않으면 실패로 봅니다.

## 슬롯마다 남은 횟수를 셉니다

RAUC와 U-Boot는 환경 변수 두 종류로 이야기합니다. RAUC 문서(v1.14 `docs/integration.rst`)가 정한 이름입니다.

| 변수 | 의미 |
| --- | --- |
| `BOOT_ORDER` | 시도할 슬롯 이름을 공백으로 구분한 순서. B에 설치한 직후에는 `B A` |
| `BOOT_<이름>_LEFT` | 그 슬롯의 남은 시도 횟수 |

RAUC 저장소의 예제 `contrib/uboot.sh`가 이 변수로 슬롯을 고릅니다. 아래는 그 스크립트를 QEMU 디스크에 맞게 고친 것입니다. 바꾼 곳은 커널을 읽는 줄(원본은 NAND의 `nand read`), `bootargs`, 부팅 주소, 그리고 마지막의 `reset`입니다. B 갈래는 A와 모양이 같고 파티션 번호만 2입니다.

**이 스크립트에는 `root=`가 없습니다.** 원본의 `bootargs`에는 A에 `root=/dev/mmcblk0p1`, B에 `root=/dev/mmcblk0p2`가 들어 있습니다. 이 시험은 커널이 시작하는 것까지만 보므로 뺐습니다. 제품에서는 두 갈래에 각 슬롯의 `root=`를 반드시 넣습니다. 빠뜨리면 어느 슬롯을 골라도 커널은 그 슬롯의 rootfs를 알지 못합니다.

```text
test -n "${BOOT_ORDER}" || setenv BOOT_ORDER "A B"
test -n "${BOOT_A_LEFT}" || setenv BOOT_A_LEFT 3
test -n "${BOOT_B_LEFT}" || setenv BOOT_B_LEFT 3

setenv bootargs
for BOOT_SLOT in "${BOOT_ORDER}"; do
  if test "x${bootargs}" != "x"; then
    # skip remaining slots
  elif test "x${BOOT_SLOT}" = "xA"; then
    if test 0x${BOOT_A_LEFT} -gt 0; then
      echo "Found valid slot A, ${BOOT_A_LEFT} attempts remaining"
      setexpr BOOT_A_LEFT ${BOOT_A_LEFT} - 1
      setenv load_kernel "load virtio 0:1 ${fit_addr} /boot/fit.itb"
      setenv bootargs "console=ttyAMA0 earlycon rauc.slot=A"
    fi
  elif test "x${BOOT_SLOT}" = "xB"; then
    if test 0x${BOOT_B_LEFT} -gt 0; then
      echo "Found valid slot B, ${BOOT_B_LEFT} attempts remaining"
      setexpr BOOT_B_LEFT ${BOOT_B_LEFT} - 1
      setenv load_kernel "load virtio 0:2 ${fit_addr} /boot/fit.itb"
      setenv bootargs "console=ttyAMA0 earlycon rauc.slot=B"
    fi
  fi
done

if test -n "${bootargs}"; then
  saveenv
else
  echo "No valid slot found, resetting tries to 3"
  setenv BOOT_A_LEFT 3
  setenv BOOT_B_LEFT 3
  saveenv
  reset
fi

echo "Loading kernel"
run load_kernel
echo " Starting kernel"
bootm ${fit_addr}
reset
```

네 군데를 눈여겨봅니다.

- **`saveenv`가 `bootm`보다 앞에 있습니다.** 횟수를 깎아 저장한 다음에 커널로 넘어가므로, 그 뒤에 무슨 일이 생겨도 이 시도는 이미 센 것입니다.
- **`bootargs`가 "슬롯을 골랐다"는 표시를 겸합니다.** 이미 값이 있으면 나머지 슬롯을 건너뜁니다. 그래서 반복문 앞에서 `setenv bootargs`로 이전 값을 지웁니다. 이 줄을 빼면 지난번에 저장된 `bootargs`가 남아 있어, 횟수를 깎지도 않고 지난번 슬롯을 다시 부팅합니다. B가 깨졌다면 끝없이 B만 시도합니다.
- **횟수는 16진수입니다.** `setexpr`은 16진수로 계산하고 RAUC도 `"%x"`로 씁니다. `test`에서 `0x`를 앞에 붙이는 까닭입니다. 횟수를 10번으로 두고 싶다면 환경에는 `a`라고 적습니다.
- **`"${BOOT_ORDER}"`는 따옴표 안에 있어도 단어별로 나뉩니다.** 이 빌드가 쓰는 기존 hush 해석기가 그렇게 동작합니다. 일반 셸이라면 `B A`가 한 단어로 남습니다. U-Boot를 올리면서 해석기가 바뀌면 이 반복문부터 다시 시험합니다.

원본을 그대로 쓰면 걸리는 곳도 하나 있습니다. 원본은 `${kernel_loadaddr}`에 읽고 `bootm ${loadaddr_kernel}`로 부팅합니다. 이름이 서로 다르므로 둘 다 정의하지 않으면 읽은 곳과 다른 주소를 부팅합니다. 위에서는 `${fit_addr}` 하나로 맞췄습니다. 이것도 직접 정하는 이름입니다. 이 시험에서는 `0x50000000`이고, 보드에서는 비어 있는 DRAM 주소를 `setenv fit_addr`로 저장해 둡니다.

### B가 깨진 보드를 켜 보면

GPT 디스크에 `rootfs_A`, `rootfs_B`, `bootscr` 세 파티션을 만들었습니다. A에는 정상 FIT을, B에는 커널 데이터 1 byte를 바꾼 FIT을 넣었습니다. B에 막 설치한 상황이 되도록 `BOOT_ORDER="B A"`, 횟수는 둘 다 3으로 저장하고 리셋했습니다. 되풀이되는 줄은 `...`로 줄였습니다. 시험한 스크립트에는 `reset` 앞에 안내 문구를 찍는 `echo`가 한 줄 더 있었고, 그 출력도 뺐습니다.

```text
Found valid slot B, 3 attempts remaining
Loading kernel
 Starting kernel
## Loading kernel from FIT Image at 50000000 ...
   Using 'conf-1' configuration
   Verifying Hash Integrity ... OK
   Trying 'kernel-1' kernel subimage
   ...
   Verifying Hash Integrity ... sha256 error!
Bad hash value for 'hash-1' hash node in 'kernel-1' image node
Bad Data Hash
ERROR -2: can't get kernel image!
...
resetting ...
Found valid slot B, 2 attempts remaining
...
Found valid slot B, 1 attempts remaining
...
resetting ...
Found valid slot A, 3 attempts remaining
Loading kernel
 Starting kernel
...
[    0.000000] Linux version 6.12.107+deb13-arm64 ...
[    0.000000] Kernel command line: console=ttyAMA0 earlycon rauc.slot=A
```

B를 세 번 시도해 횟수를 다 쓰고, 네 번째 부팅에서 A가 떴습니다. 스크립트가 환경에 넣은 `bootargs`가 FIT 안 DTB의 값 대신 커널에 전달됐고, Linux의 RAUC는 이 `rauc.slot=A`를 보고 지금 어느 슬롯에서 돌고 있는지 압니다.

## 성공을 기록하지 않으면 멀쩡한 B도 버려집니다

로그의 A도 횟수가 3에서 2로 줄었습니다. 스크립트는 정상 부팅인지 아닌지 모르고, 고를 때마다 깎습니다. 정상 부팅한 슬롯의 횟수를 다시 채우는 일은 Linux 쪽에서 `rauc status mark-good`이 합니다. 지금 부팅한 슬롯의 `BOOT_<이름>_LEFT`를 `system.conf`의 `boot-attempts` 값으로 되돌리는 명령이고, 적지 않으면 3입니다.

이 명령이 있고 없고에 따라 횟수가 어떻게 흘러가는지, 위 스크립트를 이어서 일곱 번 돌려 봤습니다. U-Boot v2024.04의 명령 해석기와 `test` 명령을 PC에서 컴파일하고, `load`와 `bootm`은 결과만 정하는 가짜 명령으로 바꾼 시험입니다. 숫자는 각 부팅이 끝났을 때의 값입니다.

![B 설치 뒤 일곱 번의 부팅과 남은 횟수. B가 깨졌으면 세 번 실패하고 네 번째부터 A에 머문다. B가 정상인데 성공 기록이 없으면 B 세 번, A 세 번 뒤 횟수를 되돌린다. B가 성공을 기록하면 계속 B로 부팅한다](/images/blog/bootloader/diagrams/chapter17-slot-counts.svg)

가운데 줄이 도입의 보드입니다. B는 한 번도 실패하지 않았는데 네 번째 부팅에서 A로 돌아갑니다. 횟수는 업데이트 때문에 한 재부팅만이 아니라 **모든 부팅**에서 줄어듭니다. 사용자가 전원을 세 번 껐다 켠 것으로도 충분합니다. 오류 메시지는 어디에도 남지 않습니다.

더 두면 A의 횟수도 바닥나고, 스크립트가 둘 다 3으로 되돌린 뒤 다시 B로 갑니다. 1.4.0과 1.5.0이 번갈아 뜨는 보드가 됩니다. 첫 줄처럼 B가 정말 깨졌을 때도 A가 성공을 기록하지 않으면 마찬가지로 깨진 B를 다시 시도합니다. 그래서 성공 기록은 새 버전만이 아니라 **두 슬롯의 이미지에 모두** 들어 있어야 합니다.

### 언제 기록할지는 제품이 정합니다

너무 일찍 기록하면 롤백이 사라집니다. 커널이 떴다는 것만으로 기록하면, 앱이 계속 죽는 이미지도 "성공"이 되어 횟수가 매번 다시 찹니다. RAUC 문서가 보여 주는 systemd 서비스 예는 `multi-user.target`에 묶여 있을 뿐 앱의 상태를 보지 않습니다. 제품에서는 핵심 서비스가 준비된 뒤에 실행되도록 순서와 조건을 더합니다. 앱이 뜨고 60초 뒤에도 살아 있을 때만 기록하는 서비스는 [BSP 18장](/blog/embedded/bsp/chapter18-ota-recovery)의 "성공했다고 기록하는 때"에 있습니다.

반대로 기록하지 않는 것만으로는 되돌아가지 않습니다. 앱이 죽어도 보드가 켜져 있으면 횟수는 그대로입니다. 되돌아가려면 재부팅이 필요합니다.

## 실패는 재부팅으로 이어져야 합니다

이번에는 반대쪽, 실패했는데 돌아오지 않는 보드입니다. 스크립트는 부팅할 때만 횟수를 셉니다. 어디서 실패하든 결국 리셋이 일어나야 다음 시도로 갑니다. 아무것도 설정하지 않았을 때 저절로 리셋되는지 단계별로 봅니다.

| 실패한 곳 | 저절로 리셋되나 | 넣어 둘 것 |
| --- | --- | --- |
| `load`나 `bootm`이 실패하고 돌아옴 | 아니요. U-Boot 프롬프트에 머묾 | 스크립트 끝의 `reset` |
| 커널 panic | 아니요. v6.12의 `CONFIG_PANIC_TIMEOUT` 기본값은 0이고, 끝없이 기다림 | 커널 명령줄의 `panic=5`, watchdog |
| 커널이 멈춤 | watchdog이 켜져 있을 때만 | U-Boot에서 켠 watchdog을 커널이 넘겨받게 함 |
| 커널은 살아 있고 앱이 죽거나 멈춤 | 아니요. watchdog이 있어도 커널이나 systemd가 신호를 계속 보냄 | 앱을 감시하다 재부팅하는 설정 |

첫 줄이 특히 놓치기 쉽습니다. RAUC의 원본 예제는 `bootm`에서 끝나고 `reset`이 없습니다. 앞의 로그에서 B가 세 번 실패하고 A로 넘어간 것은 마지막에 `reset`을 붙였기 때문입니다. 이 줄을 빼고 PC에서 하는 시험을 되풀이하면 첫 실패에서 B의 횟수가 2로 줄어든 채 프롬프트에 멈춥니다.

**이 경우를 watchdog에 맡기면 안 됩니다.** watchdog은 정해진 시간 동안 신호가 없으면 보드를 리셋하는 타이머입니다. `CONFIG_WATCHDOG`를 켠 U-Boot는 프롬프트에서 키를 기다리는 동안에도 신호를 보내므로(`common/cli_readline.c`의 `schedule()`) 리셋되지 않습니다. 이 설정 없이 타이머만 시작한 보드는 프롬프트에서도 리셋되지만, 정상 부팅이 오래 걸릴 때도 리셋됩니다. `reset`을 적어 두면 어느 쪽이든 바로 다음 시도로 갑니다.

`load`가 실패했을 때 `bootm`을 실행하는 것도 막는 편이 낫습니다. 메모리에 다른 FIT이 남아 있으면 그것을 부팅하면서 `rauc.slot=`은 고른 슬롯의 이름을 넘기기 때문입니다. 제품의 마지막 세 줄은 이렇게 씁니다.

```text
echo "Loading kernel"
run load_kernel && bootm ${fit_addr}
reset
```

앞의 시험에 이 모양을 넣어도 횟수의 흐름은 그림과 같습니다. 정상 부팅에서는 `bootm`이 돌아오지 않으므로 `reset`은 실행되지 않습니다.

나머지 세 줄은 Linux 쪽 설정입니다. 부팅 단계마다 watchdog에 누가 신호를 보내는지, 앱이 멈춘 것을 재부팅으로 잇는 방법은 [BSP 14장](/blog/embedded/bsp/chapter14-thermal-watchdog)에서 따라갑니다. 되돌아가는 데 걸리는 시간도 여기서 나옵니다. watchdog이 60초이고 커널이 매번 멈춘다면, 한 번의 시도에 멈출 때까지의 시간과 60초가 걸리고, 이것을 세 번 거쳐야 A가 뜹니다.

## 돌아온 보드에서 무엇을 볼까

이제 도입의 보드를 진단합니다. A로 떠 있는 보드에서 변수를 읽습니다. 다시 부팅하면 값이 바뀌므로 가장 먼저 읽어 남겨 둡니다.

```bash
grep -o 'rauc.slot=[^ ]*' /proc/cmdline
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT
```

B에 설치했는데 지금 A가 떠 있을 때의 해석입니다. 스크립트와 RAUC v1.14 소스(`src/install.c`, `src/bootloaders/uboot.c`)에서 끌어낸 것입니다.

| `BOOT_ORDER` | B의 횟수 | 뜻 | 다음에 볼 것 |
| --- | --- | --- | --- |
| `B A` | 0 | 횟수를 마지막으로 채운 뒤 B를 그만큼 시작했지만 성공 기록이 없음 | B의 로그 |
| `B A` | 1 이상 | 아직 재부팅하지 않았거나, U-Boot가 이 변수를 읽지 않음 | 부팅 로그에 `Found valid slot`이 있는지, `fw_env.config`의 위치가 맞는지 |
| `A` | 상관없음 | RAUC가 B를 부팅 대상에서 뺌. 설치가 중간에 끊겼거나, `mark-bad`를 불렀거나, 설치만 하고 켜지 않는 설정(`activate-installed=false`) | RAUC의 설치 로그 |
| `A B` | 상관없음 | 환경을 잃고 스크립트의 기본값을 씀. 또는 B 뒤에 A를 다시 설치하거나 활성화함 | 표 아래의 환경 확인 |

마지막 줄에서 환경을 잃는 길은 둘입니다. 저장된 환경이 깨졌다면 `bad CRC`가 **그 부팅에만** 나옵니다. 스크립트가 곧바로 새 환경을 저장하므로 지금 다시 켜서는 보이지 않습니다. 재부팅할 때마다 기본값으로 돌아간다면 `CONFIG_ENV_WRITEABLE_LIST`를 켜고 목록에 슬롯 변수를 넣지 않은 것인지 봅니다([13장](/blog/embedded/bootloader/chapter13-env-bootcmd)).

첫 줄에서 갈림길이 하나 더 있습니다. **B가 실패한 보드와 B가 성공을 기록하지 않은 보드는 변수만으로 구별되지 않습니다.** 앞 그림의 첫 줄과 가운데 줄은 네 번째 부팅에서 모두 B가 0입니다. 답은 B에 남은 로그에 있습니다. B의 rootfs를 읽기 전용으로 붙여 마지막 부팅이 어디까지 갔는지 봅니다. ext4일 때의 명령이고, 장치 이름은 보드에 맞게 바꿉니다.

```bash
mount -o ro,noload /dev/mmcblk0p3 /mnt
journalctl -D /mnt/var/log/journal --list-boots
journalctl -D /mnt/var/log/journal -b -0 -n 50 --no-pager
```

오류가 있었는지만이 아니라 **로그가 어떻게 끝났는지**를 봅니다. `-b -0`은 마지막 부팅이므로 `-b -1`, `-b -2`로 앞의 두 번도 확인합니다.

| B의 로그 | 뜻 | 다음에 볼 것 |
| --- | --- | --- |
| 앱이 뜬 뒤 서비스를 차례로 멈추며 끝남 | 정상 재부팅 | `mark-good`을 부르는 서비스가 있는지, 실행됐는지 |
| 앱이 죽은 기록이 있음 | 새 버전의 문제 | 그 앱의 로그 |
| 오류 없이 갑자기 끊김 | 알 수 없음. 전원을 끈 것과 멈춰서 watchdog이 리셋한 것이 똑같이 보임 | [리셋 원인 기록](/blog/embedded/bsp/chapter14-thermal-watchdog#흔적으로-원인-가리기), 시리얼 콘솔 |
| 없음 | rootfs를 붙이기 전에 실패했거나 디스크에 저장하지 않음 | `/etc/systemd/journald.conf`의 `Storage=`, `/var/log/journal` 디렉터리 |

끊긴 로그에는 마지막 몇 분이 빠져 있을 수 있습니다. journald는 `CRIT` 이상의 메시지만 바로 디스크에 쓰고, `ERR` 이하는 기본 5분 간격으로 씁니다(`SyncIntervalSec=`). `noload`로 붙이면 ext4 저널에만 있고 아직 반영되지 않은 내용도 보이지 않습니다.

`/var/log`를 두 슬롯이 함께 쓰는 파티션에 둔 제품이라면 B의 rootfs에는 원래 로그가 없습니다. 그 파티션의 journal 디렉터리를 `-D`로 지정합니다. 저장하도록 되어 있는데 어디에도 없다면 시리얼 콘솔을 연결하고 B를 다시 부팅해 봅니다.

B를 다시 시도하려면 변수를 직접 되돌리지 말고 `rauc status mark-active other`를 씁니다. 다른 쪽 슬롯을 순서의 맨 앞에 두고 횟수를 채우는 명령입니다. 채우는 값은 `system.conf`의 `boot-attempts-primary`이고, `mark-good`이 쓰는 `boot-attempts`와는 따로 정합니다. 적지 않으면 둘 다 3입니다. 반대로 `rauc status mark-bad`는 그 슬롯을 `BOOT_ORDER`에서 빼고 횟수를 0으로 씁니다(`src/bootloaders/uboot.c`의 `r_uboot_set_state()`).

## U-Boot의 `bootcount`만으로 세는 방법

RAUC 같은 도구 없이 U-Boot 기능만으로도 셀 수 있습니다. 방향은 반대입니다. 슬롯마다 남은 횟수를 깎는 대신, 부팅할 때마다 `bootcount` 하나를 올리다가 `bootlimit`을 넘으면 `bootcmd` 대신 `altbootcmd`를 실행합니다. `CONFIG_BOOTCOUNT_LIMIT`을 켜면 `common/autoboot.c`의 `bootdelay_process()`가 이 일을 합니다.

```c
/* include/bootcount.h (v2024.04), excerpt of bootcount_error() */
if (bootlimit && bootcount > bootlimit) {
	printf("Warning: Bootlimit (%lu) exceeded.", bootlimit);
	...
	return 1;
}
```

비교가 `>`이므로 `bootlimit=3`이면 **네 번째** 부팅에서 넘어갑니다. 새 이미지가 매번 실패하는 상황을 `bootcmd`를 `reset`으로 두어 흉내 냈습니다.

> ⚠️ 아래 명령은 재부팅을 되풀이하는 `bootcmd`를 저장합니다. 보드에서 해 본다면 먼저 `printenv bootcmd altbootcmd bootdelay`로 원래 값을 적어 두고, `bootdelay`가 1 이상인지 확인합니다. 끝나면 `Hit any key`가 나올 때 키를 눌러 멈춘 뒤 두 명령을 되돌리고 `saveenv`를 실행합니다.

```text
=> setenv bootlimit 3
=> setenv upgrade_available 1
=> setenv bootcount 0
=> setenv bootcmd 'echo BOOTCMD: new image fails, count=${bootcount}; reset'
=> setenv altbootcmd 'echo ALTBOOTCMD: rollback, count=${bootcount}; setenv upgrade_available 0; setenv bootcount 0; saveenv'
=> saveenv
=> reset
```

```text
Saving Environment to Flash... Un-Protected 2 sectors
Hit any key to stop autoboot:  1  0
BOOTCMD: new image fails, count=1
resetting ...
Saving Environment to Flash... Un-Protected 2 sectors
Hit any key to stop autoboot:  1  0
BOOTCMD: new image fails, count=2
resetting ...
Saving Environment to Flash... Un-Protected 2 sectors
Hit any key to stop autoboot:  1  0
BOOTCMD: new image fails, count=3
resetting ...
Saving Environment to Flash... Un-Protected 2 sectors
Warning: Bootlimit (3) exceeded. Using altbootcmd.
Hit any key to stop autoboot:  1  0
ALTBOOTCMD: rollback, count=4
```

부팅마다 찍힌 `Saving Environment to Flash`가 횟수를 저장하는 줄입니다. `CONFIG_BOOTCOUNT_ENV`는 횟수를 환경에 두므로 이 QEMU에서는 매번 256 KB를 지우고 다시 씁니다. 그래서 업데이트 직후에만 세도록 스위치를 하나 둡니다. `drivers/bootcount/bootcount_env.c`입니다.

```c
void bootcount_store(ulong a)
{
	int upgrade_available = env_get_ulong("upgrade_available", 10, 0);

	if (upgrade_available) {
		env_set_ulong("bootcount", a);
		env_save();
	}
}
```

`upgrade_available`이 0이면 저장하지 않고, 읽을 때도 0을 돌려줍니다. 위의 `altbootcmd`는 이 값을 0으로 내렸을 뿐 `bootcmd`를 바꾸지는 않았습니다. 그 상태로 다시 켜면 이렇게 됩니다.

```text
Loading Environment from Flash... OK
Hit any key to stop autoboot:  1  0
BOOTCMD: new image fails, count=1
resetting ...
Loading Environment from Flash... OK
Hit any key to stop autoboot:  1  0
BOOTCMD: new image fails, count=1
resetting ...
```

**실패하는 `bootcmd`로 끝없이 재부팅합니다.** 횟수가 매번 1에서 시작하므로 다시는 `altbootcmd`로 가지 않습니다. 이 방식에서는 `altbootcmd`가 슬롯을 실제로 바꾸고, 바꾼 결과를 저장하는 데까지 해야 합니다. 새 버전을 설치하는 쪽은 `bootcount=0`과 `upgrade_available=1`을 함께 저장하고, 정상을 확인한 쪽은 `upgrade_available`을 0으로 내립니다. 설정할 때 빠뜨리기 쉬운 순서는 [Modern Embedded Recipes 7-02](/blog/embedded/modern-recipes/part7-02-uboot-usage#제품에서는-실패-횟수를-셉니다)에, 슬롯을 바꾸는 `altbootcmd`의 예는 [3-12](/blog/embedded/modern-recipes/part3-12-bootloader-chain#ab-boot--안전-업데이트)에 있습니다.

| 기준 | 슬롯마다 횟수(RAUC 스크립트) | `bootcount` 하나 |
| --- | --- | --- |
| 새로 만들 것 | 부트 스크립트. 예제가 있음 | `altbootcmd`와 Linux 쪽 기록 프로그램 |
| 돌아온 슬롯도 실패하면 | 그 슬롯의 횟수를 따로 셈 | `altbootcmd`가 다시 세게 만들지 않으면 세지 않음 |
| flash에 쓰는 때 | 부팅할 때마다 | 업데이트를 확인하는 동안만 |

RAUC를 쓴다면 앞의 스크립트를 씁니다. RAUC가 읽고 쓰는 것은 슬롯별 변수이지 `bootcount`가 아니기 때문입니다. 업데이트 프로그램을 직접 만들고, 부팅이 잦아 매번 환경을 쓰는 것이 부담이라면 `bootcount`가 맞습니다. RTC나 전원이 유지되는 레지스터에 횟수를 두는 backend를 고르면 횟수를 세느라 flash를 쓰지는 않습니다(`drivers/bootcount/`).

## 횟수가 사는 환경을 지킵니다

슬롯 상태는 모두 U-Boot 환경에 있습니다. 환경이 깨지면 순서와 횟수를 잃고, 앞 스크립트는 기본값인 `A B`, 3, 3에서 다시 시작합니다. B에서 잘 돌던 보드가 옛 A로 떨어지는 또 하나의 길입니다. RAUC 문서는 두 가지를 요구합니다.

- 환경을 부트로더와 다른 곳에 둡니다. 부트로더를 업데이트할 때 함께 지워지지 않게 하려는 것입니다.
- `CONFIG_SYS_REDUNDAND_ENVIRONMENT`로 사본을 두 개 둡니다. `saveenv` 도중 전원이 꺼져도 하나는 남습니다. 이 스크립트는 부팅마다 `saveenv`를 하므로 그런 순간이 자주 옵니다.

위 실험은 사본이 하나뿐인 환경이었으므로 제품에 그대로 쓰면 둘째 요구를 채우지 못합니다. 사본의 형식과 출하 뒤에 켤 때의 주의점, `CONFIG_ENV_WRITEABLE_LIST`를 켠 보드에서 슬롯 변수를 목록에 넣는 방법은 [13장](/blog/embedded/bootloader/chapter13-env-bootcmd)에 있습니다.

## 슬롯이 함께 쓰는 데이터

장치 고유 정보와 사용자 데이터는 두 슬롯이 함께 쓰는 별도 파티션에 둡니다. 여기에는 롤백이 듣지 않습니다. B의 새 버전이 설정 파일을 새 형식으로 바꾼 뒤 A로 돌아가면, 옛 버전이 읽지 못하는 파일을 만납니다. 저장하는 파일에 형식 번호를 넣고, 모르는 번호를 만나면 기본값으로 시작하는 코드를 **옛 버전에 미리** 넣어 두어야 합니다. 두 슬롯이 이렇게 함께 실패했을 때 보드를 되살리는 길은 [BSP 18장](/blog/embedded/bsp/chapter18-ota-recovery)에서 다룹니다.

## 정리

출하하기 전에 시험할 것은 "B가 실패하면 A로 돌아오는가" 하나가 아닙니다. 다음 네 가지를 보드에서 직접 해 봅니다.

- 정상 B를 설치하고 네 번 넘게 재부팅해도 B에 머무는가. 성공 기록이 도는지 봅니다.
- B의 FIT을 망가뜨리면 사람 손 없이 A로 돌아오는가. 스크립트 끝의 `reset`을 봅니다.
- B에서 커널 panic을 내고, 앱을 멈춰도 A로 돌아오는가. panic 설정과 watchdog을 봅니다.
- 돌아온 A에서 다시 네 번 넘게 재부팅해도 A에 머무는가. 옛 이미지에도 성공 기록이 있는지 봅니다.

## 다음 장 예고

여기서는 U-Boot 환경 변수로 부팅할 것을 골랐습니다. [18장](/blog/embedded/bootloader/chapter18-efi-in-uboot)에서는 U-Boot가 UEFI 펌웨어 역할을 할 때 같은 일을 EFI 변수로 어떻게 하는지 봅니다.

## 관련 항목

- [13장: U-Boot 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd) — `BOOT_ORDER`와 `bootcount`가 저장되는 곳
- [20장: RAUC와 SWUpdate](/blog/embedded/bootloader/chapter20-rauc-swupdate) — Linux에서 설치하고 슬롯 변수를 쓰는 쪽
- [27장: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust) — 부팅 단계마다 서명을 확인하고, 옛 버전으로 되돌리는 공격을 막는 방법
- [28장: Flash layout과 파티션 크기](/blog/embedded/bootloader/chapter28-flash-layout) — 슬롯을 놓기 전에 부트로더와 환경 변수가 쓰는 자리를 찾아 겹치지 않게 정하는 방법
- [Buildroot 16장: OTA 업데이트](/blog/embedded/buildroot/chapter16-ota) — 이 글의 변수를 쓰는 RAUC 번들과 `system.conf` 만들기
- [U-Boot v2024.04 `doc/README.bootcount`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/README.bootcount) — `bootcount`, `bootlimit`, `altbootcmd`의 정의
- [RAUC v1.14 `contrib/uboot.sh`](https://github.com/rauc/rauc/blob/v1.14/contrib/uboot.sh), [`docs/integration.rst`](https://github.com/rauc/rauc/blob/v1.14/docs/integration.rst) — 원본 스크립트와 U-Boot 쪽 요구 사항
- [systemd v257 `journald.conf`](https://github.com/systemd/systemd/blob/v257/man/journald.conf.xml) — `Storage=`와 `SyncIntervalSec=`의 뜻과 기본값
