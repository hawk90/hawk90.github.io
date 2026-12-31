---
title: "BSP OTA와 Field Recovery — A/B 슬롯·롤백·BootCount"
slug: "embedded/bsp/chapter18-ota-recovery"
date: 2026-05-18T09:18:00
description: "업데이트 뒤 A 슬롯도 B 슬롯도 뜨지 않으면 보드는 어떻게 될까요. 두 슬롯이 함께 실패하는 까닭을 가르고, recovery 시스템과 SoC ROM의 USB 모드로 되살리는 길을 미리 만들어 시험합니다."
series: "BSP Development"
seriesOrder: 18
tags: [embedded, bsp, ota, recovery, rauc, swupdate]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **A/B 슬롯은 한쪽만 망가졌을 때의 대책입니다.** 둘 다 실패하면 U-Boot가 무엇을 할지, 부트로더까지 깨지면 누가 무엇을 들고 갈지는 따로 정하고 출하 전에 한 번 해 봅니다.

## 어떤 문제를 푸는가

현장의 카메라 보드에 1.5.0을 보냈습니다. 새 버전은 B 슬롯에 설치됐고, 앱이 뜨지 않아 세 번 만에 A의 1.4.0으로 돌아왔습니다. 여기까지는 설계대로입니다. 그런데 A의 앱도 뜨지 않습니다. 1.5.0이 첫 부팅에서 설정 파일을 새 형식으로 바꿔 놓았고, 1.4.0은 그 파일을 읽지 못합니다. 이제 두 슬롯 모두 남은 횟수가 0입니다.

이 글은 그다음을 다룹니다. **이때 보드는 무엇을 하고, 사람이 가지 않고 되살리려면 무엇을 미리 넣어 두어야 하는가**입니다. A에서 B로 넘어가고 돌아오는 과정은 이미 다른 글에 있습니다. 부팅 횟수를 QEMU로 확인한 기록은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update), 번들을 만들어 설치하고, 세 번 실패한 뒤 돌아오는 실행 기록은 [Buildroot Ch 16](/blog/embedded/buildroot/chapter16-ota), RAUC와 SWUpdate를 설치까지 돌린 비교는 [Bootloader Ch 20](/blog/embedded/bootloader/chapter20-rauc-swupdate)입니다.

여기서는 업데이트 도구로 RAUC(Robust Auto-Update Controller) 1.13, 부트로더로 U-Boot v2024.04를 씁니다. 파티션은 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging)의 배치에 `recovery` 하나를 더합니다. Ch 17의 카드는 Orange Pi PC용이지만, 이 글의 장치 번호와 콘솔 이름은 i.MX 8M Plus EVK의 값입니다. 복구 절차는 소스와 문서를 따라 만든 것이고 보드에서 실행하지는 않았습니다. 그래서 끝에 직접 해 볼 시험을 둡니다.

## 두 슬롯이 함께 실패하는 까닭

A와 B는 따로 있는 것처럼 보이지만 함께 쓰는 것이 있습니다. 함께 쓰는 것이 망가지면 슬롯을 바꿔도 소용이 없습니다.

| 망가진 것 | 돌아온 슬롯에서도 실패하는 까닭 | 되살리는 곳 |
|---|---|---|
| 공유 데이터 | 두 버전이 같은 파일을 읽음 | recovery에서 데이터를 치움 |
| 두 슬롯의 이미지 | 같은 결함이 몇 버전 전부터 들어 있거나, 쓰기 가능한 rootfs가 정전으로 깨짐 | recovery에서 다시 설치 |
| U-Boot 환경 | 슬롯 순서와 횟수를 잃음 | 부트 스크립트의 기본값 |
| 부트로더 | 슬롯을 고르기 전에 멈춤 | SoC ROM의 USB 모드 |

도입의 보드는 첫 줄입니다. 이미지를 아무리 다시 설치해도 낫지 않으므로, 복구 도구가 설치만 할 줄 알면 이 보드는 못 살립니다. [RAUC 문서](https://github.com/rauc/rauc/blob/v1.13/docs/scenarios.rst)도 A/B에 rescue 슬롯을 더하는 이유로 오래 숨어 있던 결함, 정전으로 깨진 슬롯, 두 슬롯에 같이 들어간 설정 오류를 듭니다.

되살리는 길은 그림처럼 겹칩니다. 앞의 것이 살아 있어야 다음 것을 쓸 수 있습니다.

![SoC ROM이 U-Boot를, U-Boot가 슬롯을 띄운다. 두 슬롯의 횟수가 모두 0이면 U-Boot가 recovery를 띄우고, recovery가 슬롯을 다시 쓴 뒤 재부팅한다. U-Boot가 깨지면 ROM의 USB 다운로드로 가며 사람이 케이블을 꽂아야 한다](/images/blog/bsp/diagrams/ch18-recovery-layers.svg)

## 횟수가 모두 0이면 무엇이 실행되나

아무것도 정하지 않았을 때의 동작부터 봅니다. 두 방식 모두 보드를 살리지 못합니다.

**U-Boot의 `bootcount`만 쓰는 경우.** `bootlimit`을 넘으면 `altbootcmd`를 실행하는데, 이 변수가 없으면 U-Boot는 [프롬프트로 들어가 그대로 머뭅니다](https://github.com/u-boot/u-boot/blob/v2024.04/doc/README.bootcount). `altbootcmd`를 적었어도 그 안의 명령이 실패하면 결국 프롬프트입니다. 이때 watchdog은 도와주지 않습니다. 키 입력을 기다리는 [반복문이 watchdog에 신호를 계속 보내기](https://github.com/u-boot/u-boot/blob/v2024.04/common/cli_readline.c#L552-L557) 때문입니다. 시리얼을 꽂을 사람이 없으면 이 보드는 전원이 켜진 채 끝까지 조용합니다.

**RAUC의 예제 스크립트를 쓰는 경우.** [`contrib/uboot.sh`](https://github.com/rauc/rauc/blob/v1.13/contrib/uboot.sh)는 남은 슬롯이 없으면 횟수를 둘 다 3으로 되돌리고 reset합니다. 잠깐의 전원 문제였다면 이것으로 낫습니다. 도입의 보드라면 B 세 번, A 세 번을 되풀이하며 끝없이 재부팅합니다.

그래서 마지막 갈래를 recovery로 바꿉니다. 슬롯을 고르는 반복문은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update)에서 본 그대로 두고, 그 뒤를 이렇게 고칩니다. `fit.itb`는 커널, DT, initramfs를 한 파일로 묶은 이미지입니다.

```text
if test -n "${bootargs}"; then
  saveenv
else
  echo "No slot left, starting recovery"
  setenv load_kernel 'part number mmc 1 recovery rp; load mmc 1:${rp} ${fit_addr} /fit.itb'
  setenv bootargs "console=ttymxc1,115200 rauc.external"
fi

run load_kernel && bootm ${fit_addr}
echo "Boot failed, resetting"
reset
```

`mmc 1`은 EVK의 SD 카드이고 eMMC라면 `mmc 2`입니다. `fit_addr`는 EVK의 환경에 없는 변수라 직접 정합니다. FIT을 읽어 둔 곳과 커널이 풀리는 곳이 겹치지 않아야 합니다.

커널의 크기 제한도 봅니다. `imx8mp_evk_defconfig`의 `CONFIG_SYS_BOOTM_LEN`은 32 MB인데 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)의 `Image`는 38,246,912바이트입니다. 그대로 두면 `bootm`이 [커널을 옮기거나 풀다가 실패합니다](https://github.com/u-boot/u-boot/blob/v2024.04/boot/bootm.c#L653-L663). 이 커널을 쓰려면 64 MB(`0x4000000`)로 늘립니다.

스크립트에서 바뀐 점은 셋입니다.

- **횟수를 되돌리지 않습니다.** recovery가 설치에 성공해야 횟수가 다시 찹니다. 설치 도중 전원이 끊겨도 다음 부팅은 다시 recovery입니다.
- **`rauc.external`을 넘깁니다.** RAUC는 커널 명령줄의 `rauc.slot=`으로 지금 쓰는 슬롯을 알아내고 그 반대편에 씁니다. recovery는 A도 B도 아니므로, [두 슬롯 모두 비어 있으니 써도 된다](https://github.com/rauc/rauc/blob/v1.13/docs/integration.rst)고 알려 주는 표시가 필요합니다. 없으면 RAUC는 지금 슬롯을 찾지 못해 설치를 거부합니다.
- **마지막 줄은 언제나 `reset`입니다.** 읽기나 부팅이 실패해도 프롬프트에 머물지 않습니다.

반복문의 논리를 셸 함수로 흉내 내 돌려 보면 B 세 번, A 세 번 뒤 일곱 번째 부팅에서 recovery를 고릅니다. 실제 U-Boot에서 돌린 결과는 아닙니다.

### 버튼으로도 들어가게 합니다

횟수가 남았는데 사람이 recovery를 원할 때가 있습니다. 순서의 기본값을 채우는 줄보다 **뒤**, 반복문보다 **앞**에 한 줄을 넣습니다. 기본값보다 앞에 두면 비운 순서가 곧바로 다시 채워집니다.

```text
test -n "${BOOT_ORDER}" || setenv BOOT_ORDER "A B"
if gpio input ${recovery_gpio}; then setenv BOOT_ORDER; fi
```

`gpio input`은 핀의 값을 [그대로 명령의 결과로 돌려줍니다](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/gpio.c#L297-L302). 셸에서 0은 참이므로 누르면 0이 되는(active-low) 버튼에서만 맞습니다. 핀을 읽지 못하면 1이라 보통 부팅으로 갑니다. `BOOT_ORDER`는 메모리에서만 비우고 recovery 갈래는 `saveenv`를 하지 않으므로, 다음 부팅의 순서는 그대로입니다.

### 이 스크립트가 환경과 함께 사라지지 않게 합니다

U-Boot 환경의 CRC가 맞지 않으면 U-Boot는 [컴파일할 때 넣은 기본 환경](https://github.com/u-boot/u-boot/blob/v2024.04/env/common.c#L372-L382)을 씁니다. 보드에서 `setenv bootcmd`와 `saveenv`로만 넣은 스크립트는 이때 없어집니다. 복구 스크립트는 `CONFIG_BOOTCOMMAND`나 별도 파일로 이미지에 넣습니다. 앞부분의 `test -n "${BOOT_ORDER}" || setenv BOOT_ORDER "A B"`가 있으면 순서를 잃어도 A부터 다시 시작합니다.

환경을 쓰는 도중의 정전은 사본 두 개로 막습니다(`CONFIG_SYS_REDUNDAND_ENVIRONMENT`, [Bootloader Ch 13](/blog/embedded/bootloader/chapter13-env-bootcmd)). `imx8mp_evk_defconfig`에는 꺼져 있습니다. Linux에서 같은 환경을 읽는 `/etc/fw_env.config`의 위치와 크기는 U-Boot와 같아야 하고, 이 파일은 recovery에도 들어가야 합니다. SD 카드로 부팅한 EVK라면 이렇습니다.

```text
/dev/mmcblk1   0x400000   0x1000
```

## recovery에 무엇을 넣나

recovery는 작은 Linux입니다. 슬롯과 데이터 파티션이 모두 깨져도 떠야 하므로 그것들을 마운트하지 않고, initramfs만으로 RAM에서 돕니다. 넣을 것은 네 가지입니다.

- 저장 장치, 네트워크, watchdog 드라이버를 모듈이 아니라 커널에 넣은(`=y`) 커널
- `rauc`와 `system.conf`, 믿을 인증서, `fw_env.config`
- 저장해 둔 공장 버전의 번들. 네트워크가 안 되는 곳에서도 살아나려면 필요합니다. `recovery` 파티션에 두고, 뜬 뒤에 이 파티션만 `/recovery`에 마운트합니다
- 상태를 알리는 수단. LED 하나라도 있으면 전화로 "빨간불이 깜빡이나요?"라고 물을 수 있습니다

뜬 뒤에 할 일은 순서가 중요합니다. **지우기 전에 흔적을 남기고, 설치하기 전에 데이터부터 봅니다.**

1. **흔적을 옮깁니다.** 데이터 파티션을 읽기 전용으로 마운트하고 직전 로그를 복사합니다. 다시 설치하면 원인이 함께 사라집니다.
2. **데이터를 검사합니다.** `fsck`를 돌리고, 설정 파일의 형식 번호가 설치할 버전이 읽을 수 있는 것인지 봅니다. 읽을 수 없으면 지우지 말고 이름을 바꿔 옆으로 치웁니다. 업데이트 전의 사본이 있으면 되돌립니다.
3. **번들을 설치합니다.** 네트워크로 받은 새 버전이 먼저이고, 안 되면 저장해 둔 공장 버전입니다.
4. **어디에 썼는지 확인하고 재부팅합니다.** 두 슬롯이 모두 후보이므로 어느 쪽이 골라질지 미리 정해져 있지 않습니다.

```bash
grep -o rauc.external /proc/cmdline
rauc install /recovery/factory.raucb && \
    fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT   # one slot must have tries again
```

설치가 끝났고 한 슬롯의 횟수가 0보다 클 때만 `reboot`를 실행합니다. 횟수가 모두 0이어서 들어온 경우, 설치가 실패했는데 재부팅하면 부팅할 슬롯이 없어 다시 recovery로 돌아옵니다.

RAUC는 쓰기 전에 대상 슬롯을 부팅할 수 없음으로 표시하고, [다 쓴 뒤에 횟수를 채웁니다](https://github.com/rauc/rauc/blob/v1.13/src/install.c#L1440-L1496). 되살아난 슬롯에서 앱이 정상이면 남은 슬롯에도 설치해 두 벌로 돌려놓습니다.

같은 일을 되풀이하지 않게도 합니다. recovery가 설치한 버전까지 다시 실패하면 또 recovery로 옵니다. 횟수를 recovery 파티션에 적어 두고, 두 번째부터는 설치하지 말고 네트워크를 열어 둔 채 도움을 요청하는 편이 낫습니다. 플래시를 닳게 하며 도는 것보다 멈춰서 알리는 쪽이 원인을 찾기 쉽습니다.

> ⚠️ recovery는 평소의 업데이트로 바꾸지 않습니다. 함께 바꾸면 같은 결함으로 셋 다 잃습니다. 대신 오래되어 못 쓰게 되는 것이 있는데, 다음 절의 인증서가 그것입니다.

## 서명과 보안

recovery도 서명을 확인해야 합니다. 확인하지 않으면 버튼을 누를 수 있는 사람은 누구나 자기 이미지를 넣습니다. 그런데 서명 확인은 복구를 막는 원인이 되기도 합니다. 인증서의 유효 기간 때문입니다.

보통 세 단계의 인증서를 씁니다. CA(Certificate Authority)는 다른 인증서에 서명해 주는 인증서입니다. 보드는 맨 위의 root CA만 믿고, root가 중간 CA를, 중간 CA가 번들 서명용 인증서를 보증합니다. 서명 키가 새어 나가도 root와 보드는 그대로 두고 아래만 바꿀 수 있습니다. 시험용 체인은 이렇게 만듭니다.

```bash
# Root CA (20 years)
openssl req -x509 -newkey rsa:4096 -nodes -keyout root.key -out root.crt -days 7300 -subj "/CN=MyBSP Root CA"
# Intermediate CA (10 years), needs the CA extension
openssl req -newkey rsa:4096 -nodes -keyout int.key -out int.csr -subj "/CN=MyBSP Intermediate"
printf "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n" > ca.ext
openssl x509 -req -CA root.crt -CAkey root.key -CAcreateserial -in int.csr -out int.crt -days 3650 -extfile ca.ext
# Bundle signer (1 year)
openssl req -newkey rsa:2048 -nodes -keyout bundle.key -out bundle.csr -subj "/CN=MyBSP Bundle Signer"
openssl x509 -req -CA int.crt -CAkey int.key -CAcreateserial -in bundle.csr -out bundle.crt -days 365
# The board trusts only the root CA
cat root.crt > keyring.pem
```

> ⚠️ `-nodes`는 비밀키를 암호화하지 않고 파일로 남깁니다. 시험에만 쓰고, 양산 키는 [Ch 20](/blog/embedded/bsp/chapter20-production#서명-키를-꺼낼-수-없게-둔다)처럼 꺼낼 수 없는 장치에 둡니다.

번들을 만들 때는 `--cert=bundle.crt --key=bundle.key`에 더해 `--intermediate=int.crt`로 중간 인증서를 함께 넣습니다. RAUC 1.13으로 만들어 검사하면 보드에 root만 있어도 통과합니다. 중간 인증서에 `CA:TRUE`를 빠뜨리면 `invalid CA certificate`로 거부됩니다.

### 창고에서 2년 지난 보드

공장 번들을 recovery에 넣고 출하했습니다. 2년 뒤에 이 번들로 복구하면 어떻게 될까요? 시계를 2028년으로 돌려 같은 번들을 검사한 결과입니다.

```text
$ faketime "2028-01-01 00:00:00" rauc info --keyring=pki/keyring.pem mybsp-1.5.0.raucb
rauc-Message: 00:00:00.238: Reading bundle: /root/rauc/mybsp-1.5.0.raucb
rauc-Message: 00:00:00.239: Verifying bundle signature...
signature verification failed: Verify error: certificate has expired
```

1년짜리 인증서로 서명한 번들은 1년 뒤의 보드에서 거부됩니다. 가장 필요한 날에 쓸 수 없는 비상용품입니다.

반대쪽 실패도 있습니다. 네트워크에 붙기 전의 recovery는 지금이 언제인지 모릅니다. 배터리 달린 시계가 없는 보드에서 작은 initramfs만 띄우면 1970년에서 시작합니다. 위의 체인을 1970년의 시각으로 검사하면 이번에는 아직 유효하지 않다고 나옵니다.

```text
$ openssl verify -attime 60 -CAfile root.crt -untrusted int.crt bundle.crt
CN=MyBSP Root CA
error 9 at 2 depth lookup: certificate is not yet valid or the system clock is incorrect
error bundle.crt: verification failed
```

두 문제를 함께 푸는 설정이 RAUC의 [`use-bundle-signing-time`](https://github.com/rauc/rauc/blob/v1.13/docs/reference.rst)입니다. recovery의 `system.conf`에서 켜면 지금 시각이 아니라 번들에 적힌 서명 시각으로 유효 기간을 봅니다.

```ini
[keyring]
path=/etc/rauc/keyring.pem
use-bundle-signing-time=true
```

대가는 분명합니다. 서명 시각은 서명한 사람이 적는 값입니다. 만료된 서명 키를 훔친 사람이 날짜를 과거로 적으면 통과합니다. 폐기 목록(CRL, Certificate Revocation List)도 이 구멍을 메우지 못합니다. RAUC가 정한 [검사 시각](https://github.com/rauc/rauc/blob/v1.13/src/signature.c#L1342-L1369)은 폐기 목록의 유효 기간에도 쓰이기 때문입니다. 공장 번들에 서명한 뒤에 발행한 목록을 넣으면, 그 서명 시각에는 목록이 아직 유효하지 않습니다. 같은 조건을 `openssl verify -attime`과 `-crl_check`로 만들어 보면 `CRL is not yet valid`로 거부됩니다. 키를 막으려던 목록이 공장 번들을 막는 셈입니다. RAUC로 실행한 결과는 아닙니다.

**그러므로 이 설정을 켠 recovery에서는 만료도 폐기도 기대하지 않습니다.** 서명 키가 새어 나갔다면 recovery가 믿는 인증서를 바꾸고, 공장 번들도 새 키로 서명한 것으로 바꿉니다.

root CA를 바꿀 때는 recovery의 인증서도 바꿔야 합니다. 잊으면 슬롯은 새 번들을 받는데 recovery만 거부하는 보드가 됩니다. 평소에는 드러나지 않고, 두 슬롯이 모두 실패한 날에야 알게 됩니다. 옛 버전의 진짜 번들로 되돌리는 공격은 [Embedded Security Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)에서 다룹니다.

## 부트로더가 깨지면 ROM의 USB 모드로 갑니다

U-Boot가 뜨지 않으면 횟수도 recovery도 쓸모가 없습니다. 그래서 먼저 부트로더를 덜 위험하게 바꾸는 법을 정합니다. 꼭 필요할 때만 바꾸고, eMMC라면 두 벌로 둡니다. eMMC에는 일반 영역과 따로 부트 파티션이 두 개 있고, 어느 쪽으로 부팅할지는 레지스터 하나가 정합니다. RAUC의 [`boot-emmc` 슬롯](https://github.com/rauc/rauc/blob/v1.13/docs/advanced.rst)은 쓰지 않는 쪽에 새 부트로더를 쓴 다음 이 레지스터를 한 번에 바꿉니다. SoC의 ROM이 이 부트 파티션으로 부팅하도록 설정된 보드에서만 뜻이 있습니다.

이 방법이 막는 것은 쓰는 도중의 정전입니다. 다 쓴 부트로더에 결함이 있어 DRAM 초기화에서 멈추면 되돌릴 주체가 없습니다. 부트로더는 보드 리비전마다, DRAM 부품마다 시험한 뒤에만 보냅니다.

그래도 깨졌다면 SoC의 ROM이 마지막 길입니다. ROM은 칩 안에 있어 지워지지 않고, USB로 받은 프로그램을 RAM에 올려 실행합니다.

| SoC | ROM 모드 | U-Boot v2024.04 문서 |
|-----|---------|------|
| i.MX | SDP(Serial Download Protocol) | [`doc/imx/misc/sdp.txt`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/misc/sdp.txt) |
| STM32MP1 | USB DFU 1.1 | [`doc/board/st/stm32mp1.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/st/stm32mp1.rst) |
| Rockchip | Mask ROM 모드 | [`doc/board/rockchip/rockchip.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/rockchip/rockchip.rst) |
| Allwinner | FEL | [`doc/board/allwinner/sunxi.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/allwinner/sunxi.rst) |

PC에서 쓸 도구는 [Ch 17의 표](/blog/embedded/bsp/chapter17-image-packaging#양산-라인의-flashing-도구)에 있습니다. i.MX의 `uuu`라면 [두 명령의 차이](https://github.com/nxp-imx/mfgtools/blob/uuu_1.5.243/README.md)가 데이터의 운명을 가릅니다.

| 명령 | 쓰는 곳 | 슬롯과 데이터 |
|---|---|---|
| `uuu -b emmc <부트로더>` | eMMC의 부트 파티션 | 그대로 |
| `uuu -b emmc_all <이미지>` | eMMC 전체 | 사라짐 |

부트로더만 깨졌으면 첫 명령으로 충분합니다. 부트로더가 살아나면 횟수와 recovery도 다시 일합니다. 전체를 덮는 명령은 데이터와 보드마다 넣은 키까지 버려도 될 때만 씁니다.

ROM이 저절로 USB를 기다려 줄 것으로 기대하지는 않습니다. 형식은 멀쩡한데 내용에 결함이 있는 부트로더라면 ROM은 그것을 그대로 실행합니다. USB 모드로 강제로 들어가는 부트 핀이나 버튼을 기판에 두고, USB 단자를 케이스를 연 상태에서 닿게 합니다. 이것은 소프트웨어로 나중에 더할 수 없으므로 회로도를 그릴 때 정합니다.

## 출하 전에 일부러 망가뜨립니다

복구 경로는 평소에 쓰지 않으므로 깨져도 모릅니다. 릴리스마다 시험용 보드에서 아래를 한 번씩 합니다. 오른쪽은 앞의 설계를 따랐을 때 나와야 하는 결과입니다.

| 낼 고장 | 방법 | 나와야 하는 결과 |
|---|---|---|
| 두 슬롯이 모두 실패 | `fw_setenv BOOT_A_LEFT 0; fw_setenv BOOT_B_LEFT 0; reboot` | recovery로 부팅 |
| 새 형식의 데이터 | 1.5.0이 만든 설정 파일을 1.4.0에 넣고 재부팅 반복 | recovery가 설정을 치우고 1.4.0이 뜸 |
| 설치 중 정전 | recovery에서 `rauc install` 도중 전원을 끊음 | 다음 부팅도 recovery, 다시 설치하면 성공 |
| 시계를 잃음 | recovery에서 `date -s @60` 뒤 설치 | 공장 번들이 통과 |
| 환경이 깨짐 | 환경 영역을 0으로 덮음 | 기본 환경으로 돌아가 A부터 부팅 |
| 부트로더가 깨짐 | 부트 파티션을 지우고 USB로 복구 | 데이터가 그대로 남음 |

> ⚠️ 마지막 두 줄은 저장 장치를 직접 지웁니다. 위치가 틀리면 파티션 표까지 잃습니다. USB 복구가 되는 것을 **먼저** 확인한 보드에서만 합니다.

어디까지 넣을지는 고장 난 보드에 사람이 가는 비용으로 정합니다.

| 제품 | 갖출 것 |
|---|---|
| 책상 위, 사용자가 USB를 꽂을 수 있음 | A/B와 ROM의 USB 모드 |
| 설치 기사가 가야 함 | 위에 더해 recovery와 버튼, 상태 LED |
| 사람이 가기 어려움 | 위에 더해 recovery 안의 공장 번들과 네트워크, 부트로더는 바꾸지 않음 |

## 더 알아둘 규칙

<details>
<summary>슬롯을 나누는 네 가지 방식</summary>

| 방식 | 두 벌인 것 | 새 버전이 실패하면 | 이 글의 고장에서 |
|---|---|---|---|
| 슬롯 하나와 recovery | 없음 | recovery가 다시 설치 | recovery가 유일한 길 |
| A/B, 데이터도 따로 | 부트 파일, rootfs, 데이터 | 다른 슬롯으로 재부팅 | 옛 데이터가 남지만 최근 기록은 잃음 |
| A/B와 공유 데이터 | 부트 파일, rootfs | 다른 슬롯으로 재부팅 | 데이터가 원인이면 둘 다 실패 |
| A/B와 recovery | 부트 파일, rootfs | 다른 슬롯, 그다음 recovery | 이 글의 구성 |

저장 공간이 두 벌을 담지 못하면 첫째를 씁니다. 업데이트하는 동안 제품을 쓸 수 없는 것이 대가입니다.

</details>

<details>
<summary>성공했다고 기록하는 때</summary>

`CONFIG_BOOTCOUNT_ENV`는 `upgrade_available`이 0이 아닐 때만 횟수를 저장합니다. 업데이트 프로그램은 새 슬롯을 쓴 뒤 `bootcount=0`, `upgrade_available=1`로 두고, 정상을 확인하면 `upgrade_available`부터 0으로 내립니다. RAUC라면 `rauc status mark-good`이 그 일입니다.

어느 쪽이든 앱이 뜨자마자 부르면 그 뒤에 앱이 죽어도 돌아오지 않습니다. 반대로 부르지 않으면 멀쩡한 보드가 재부팅 몇 번 만에 recovery로 갑니다. 카메라라면 설정을 읽고 첫 영상을 얻은 뒤에 부릅니다.

[Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)의 `camera.service`처럼 첫 영상을 얻고 `READY=1`을 보내는 앱이라면 서비스 하나로 묶을 수 있습니다. 앱이 준비된 뒤 60초를 더 기다리고, 그때도 살아 있으면 성공으로 기록합니다. 실행해 보지 않은 예입니다.

```ini
# /etc/systemd/system/mark-good.service
[Unit]
Requires=camera.service
After=camera.service

[Service]
Type=simple
ExecStart=/bin/sh -c 'sleep 60 && systemctl is-active --quiet camera.service && exec rauc status mark-good'

[Install]
WantedBy=multi-user.target
```

`mark-good`은 대상을 적지 않으면 [지금 부팅한 슬롯](https://github.com/rauc/rauc/blob/v1.13/src/mark.c)에 기록합니다. 60초 뒤에 앱이 살아 있지 않으면 `&&`에서 멈춰 기록하지 않습니다. `Type=oneshot`으로 두면 `multi-user.target`이 이 60초를 함께 기다리므로 `simple`로 둡니다.

</details>

<details>
<summary>파티션은 PARTUUID나 PARTLABEL로 찾습니다</summary>

두 rootfs를 같은 이미지로 만들면 파일 시스템의 `LABEL=`과 `UUID=`도 같습니다. 이것으로 마운트하면 어느 쪽이 잡힐지 정해지지 않습니다. RAUC의 `system.conf`에는 `/dev/disk/by-partlabel/rootfs-a`처럼 GPT의 이름으로 적습니다. 슬롯을 정의하는 파일 전체는 [Buildroot Ch 16](/blog/embedded/buildroot/chapter16-ota)에 있습니다. initramfs에 udev가 없으면 이 링크도 없으므로 recovery에서 실제로 보이는지 확인합니다.

</details>

<details>
<summary>바뀐 부분만 보내는 delta 업데이트</summary>

delta는 받는 양을 줄이지만 기준이 되는 옛 이미지가 온전해야 합니다. 두 슬롯이 깨진 recovery에서는 쓸 수 없으므로 전체 번들을 받을 길을 남겨 둡니다.

32 MB ext4 두 벌로 시험했습니다. 8 MB 파일은 같고, 버전 파일과 64 KB 파일 하나만 다릅니다. `casync`는 이미지를 내용에 따라 조각(chunk)으로 나눠 같은 조각을 한 번만 저장합니다.

```text
$ casync make --store=store rootfs-1.2.0.caibx rootfs-1.2.0.ext4
$ du -sk store; find store -name "*.cacnk" | wc -l
9028	store
138
$ casync make --store=store rootfs-1.3.0.caibx rootfs-1.3.0.ext4
$ du -sk store; find store -name "*.cacnk" | wc -l
9204	store
148
$ casync extract --store=store rootfs-1.3.0.caibx out.ext4 && cmp out.ext4 rootfs-1.3.0.ext4 && echo casync-identical
casync-identical
```

새 조각은 10개, 176 KB였습니다. 같은 두 벌에 Debian 13의 bsdiff 4.3을 돌리자 7분 29초 뒤 `Segmentation fault`로 끝났습니다. 1 MB 파일에서 6바이트만 바꾼 경우에는 0.147초에 169바이트짜리 patch가 나왔고 `bspatch`로 되돌린 결과도 같았습니다. bsdiff를 쓰려면 실제 크기의 이미지로 먼저 시험합니다.

</details>

## 정리

- 두 슬롯이 함께 실패하는 것은 함께 쓰는 것이 망가졌기 때문입니다. 공유 데이터가 원인이면 다시 설치해도 낫지 않습니다.
- 횟수가 모두 0일 때의 동작을 정해 두지 않으면 보드는 프롬프트에 머물거나 끝없이 재부팅합니다.
- recovery의 번들과 인증서도 늙습니다. 2년 뒤의 날짜와 1970년의 시계로 검사해 봅니다.
- 부트로더가 깨지면 사람이 가야 합니다. 부트 핀과 USB 단자는 회로도에서 정합니다.

## 다음 편 예고

[Ch 19: Stability testing](/blog/embedded/bsp/chapter19-stability-testing)에서는 출하 후보 이미지를 오래 돌리고 전원을 끊어 봅니다. 여기서 만든 고장 시험을 되풀이해 돌리고, 통과한 횟수로 무엇을 말할 수 있는지 계산합니다.

## 관련 항목

- [Ch 14: Thermal과 Watchdog](/blog/embedded/bsp/chapter14-thermal-watchdog) — 멈춘 슬롯이 reset되어야 횟수가 줄어듭니다
- [Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — A/B 파티션 배치와 굽는 도구
- [Bootloader Ch 17: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — 횟수와 슬롯 스크립트를 QEMU에서 실행한 기록
- [Buildroot Ch 16: OTA 업데이트](/blog/embedded/buildroot/chapter16-ota) — RAUC 번들을 만들고 B로 전환하는 과정
- [Embedded Security Ch 6: OTA Update 보안](/blog/embedded/embedded-security/chapter06-ota-update) — 옛 버전으로 되돌리는 공격과 카운터
