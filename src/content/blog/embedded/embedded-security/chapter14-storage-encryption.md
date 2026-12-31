---
title: "eMMC를 떼어 가면 무엇이 읽힐까 — LUKS와 fscrypt, 그리고 키를 둘 자리"
slug: "embedded/embedded-security/chapter14-storage-encryption"
date: 2026-12-31T17:30:00
description: "기기에서 저장장치만 떼어 간 사람이 무엇을 읽는지 디스크 이미지로 확인합니다. 암호화하지 않은 디스크, 같은 디스크에 키 파일을 둔 LUKS, 키를 밖에 둔 LUKS, fscrypt를 차례로 열어 보고 키를 잃었을 때와 공장 초기화, 비용까지 정리합니다."
tags: [embedded-security, luks, dm-crypt, fscrypt, emmc]
series: "Embedded Security"
seriesOrder: 14
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **디스크를 암호화해도 키가 같은 디스크에 있으면 막은 것이 없습니다.** 저장장치 암호화의 어려운 부분은 LUKS 명령이 아니라 키를 둘 자리입니다. 키는 그 칩에서만 꺼낼 수 있어야 하고, 우리가 허락한 소프트웨어가 부팅했을 때만 나와야 합니다.

## 뜯어 간 저장장치

현장에 설치한 게이트웨이 한 대가 사라졌습니다. 안에는 고객의 Wi-Fi 비밀번호, 우리 서버에 붙는 토큰, 몇 달 치 측정 기록이 들어 있습니다. 가져간 사람은 로그인할 필요가 없습니다. eMMC를 떼거나 SD 카드를 뽑아서 PC에 꽂으면 됩니다.

[Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)의 말로 하면 기기를 손에 쥔 공격자입니다. [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)의 시큐어 부트는 이 사람을 막지 못합니다. 바뀐 이미지가 부팅되는 것을 막을 뿐, 내용을 읽는 것과는 관계가 없습니다.

### 실습 환경

QEMU 11.2.0의 arm64 VM, Debian 13, 커널 `6.12.123+deb13-arm64`, cryptsetup 2.7.5에서 돌렸습니다. eMMC 대신 160 MB 파일을 씁니다. 첫 파티션은 부트 파일이 있는 평범한 ext4(32 MB), 둘째 파티션이 데이터입니다. 훔친 사람의 역할은 이 파일을 복사해서 여는 것으로 대신합니다. 실제 eMMC에서만 생기는 일은 확인하지 못했고, 아래에서 따로 적습니다. 소스 링크는 v6.12입니다.

```bash
truncate -s 160M emmc.img
printf 'size=32M\nsize=+\n' | sudo sfdisk -q emmc.img
L=$(sudo losetup -fP --show emmc.img)      # ${L}p1 = boot, ${L}p2 = data
sudo mkfs.ext4 -q ${L}p1; sudo mkdir -p /data /boot2 /run/hw
```

절마다 `umount`와 `losetup -d $L`로 정리한 뒤 이 블록으로 이미지를 새로 만들고 시작합니다.

## 암호화하지 않으면

데이터 파티션에 파일 두 개를 만들고, 하나는 지웠습니다.

```bash
sudo mkfs.ext4 -q ${L}p2; sudo mount ${L}p2 /data
echo 'psk=correct-horse-battery' | sudo tee /data/wifi.conf
echo 'token=old-cloud-token-1234' | sudo tee /data/token
sync; sudo rm /data/token; sync
sudo umount /data; sudo losetup -d $L
strings emmc.img | grep -E 'psk=|token='
```

```text
psk=correct-horse-battery
token=old-cloud-token-1234
```

마운트도 하지 않았는데 둘 다 나옵니다. **지운 파일도 나왔습니다.** `rm`은 이름을 지울 뿐 내용을 덮지 않습니다. 출고 전에 시험용 키를 지웠다거나 초기화 때 파일을 지운다는 말이 안심이 되지 않는 이유입니다.

## 틀린 답: 키 파일을 부트 파티션에

LUKS는 파티션 전체를 암호화합니다. 커널의 dm-crypt가 블록을 읽고 쓸 때마다 풀고 잠급니다. 사람이 비밀번호를 칠 수 없는 기기라서, 부팅할 때 읽을 키 파일을 부트 파티션에 두었습니다. 자주 보이는 구성입니다.

```bash
sudo mount ${L}p1 /boot2
sudo sh -c 'head -c 32 /dev/urandom > /boot2/data.key'
sudo cryptsetup luksFormat -q --type luks2 --key-file /boot2/data.key ${L}p2
sudo cryptsetup open --key-file /boot2/data.key ${L}p2 data
sudo mkfs.ext4 -q /dev/mapper/data; sudo mount /dev/mapper/data /data
```

같은 파일을 쓰고 지운 뒤 `strings`로 찾으니 0줄입니다. 검사 목록의 "저장 데이터 암호화"에 표시할 수 있을 것 같습니다. 이제 기기 쪽을 정리하고(`umount`, `cryptsetup close data`), 훔친 사람이 이미지를 복사해 엽니다. 복사본을 `losetup`으로 연결한 것이 아래의 `$L`입니다.

```bash
sudo mount -o ro ${L}p1 /boot2
sudo cryptsetup open --readonly --key-file /boot2/data.key ${L}p2 stolen
sudo mount -o ro /dev/mapper/stolen /data; cat /data/wifi.conf
sudo strings /dev/mapper/stolen | grep token=
```

```text
psk=correct-horse-battery
token=old-cloud-token-1234
```

지운 토큰까지 그대로입니다. 문을 잠그고 열쇠를 문고리에 걸어 둔 셈입니다. 숨기는 방법을 바꿔도 결과는 같습니다. 키를 initramfs에 넣거나, 스크립트 안에 적거나, 일련번호로 계산하면 찾는 데 몇 분이 더 걸릴 뿐입니다. **부팅에 필요한 것이 모두 그 저장장치에 있다면, 저장장치를 가진 사람은 부팅이 하는 일을 똑같이 할 수 있습니다.**

## 키는 어디에 있어야 하나

키를 디스크 밖에 두었습니다. 실험에서는 RAM에 있는 `/run/hw/data.key`가 칩 안의 비밀을 대신합니다. 훔친 사람에게는 이 파일이 없습니다.

```text
# cryptsetup open --key-file /tmp/guess /dev/loop0p2 stolen
No key available with this passphrase.
# strings stolen.img | grep -cE 'psk=|token='
0
```

이제 읽히지 않습니다. 남은 질문은 "실제 보드에서 `/run/hw/data.key`는 무엇인가"입니다. 흔한 방법은 키를 그대로 저장하지 않고 **그 칩만 풀 수 있게 싸서** 저장하는 것입니다. 싼 덩어리는 같은 디스크에 있어도 됩니다. 푸는 데 필요한 비밀이 칩 안에 있기 때문입니다.

커널에는 이 일을 하는 trusted key가 있습니다. 키는 커널 안에서 만들어지고 사용자 공간은 싸인 덩어리만 봅니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/security/keys/trusted-encrypted.rst)가 드는 비밀의 출처 네 가지입니다.

| 출처 | 비밀이 있는 곳 | 확인할 것 |
|---|---|---|
| TPM | 별도 칩 안의 저장용 루트 키 | 부팅 상태(PCR)에 묶을 수 있음. 묶지 않으면 다른 OS로 부팅해도 풀어 줌 |
| OP-TEE | SoC 퓨즈의 HUK | HUK가 정말 기기마다 다른가([Ch 5](/blog/embedded/embedded-security/chapter05-tee)) |
| CAAM(NXP) | SoC 퓨즈의 키 | **HAB를 켜지 않으면 모든 칩에 같은 시험용 키가 쓰임** |
| DCP(일부 i.MX) | SoC 퓨즈의 키 | 풀린 키가 일반 메모리에서 다뤄짐 |

dm-crypt는 키 대신 이 trusted key의 이름을 받을 수 있습니다([dm-crypt 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/device-mapper/dm-crypt.rst)의 `<key_type>`). 이 네 가지는 하드웨어가 필요해서 여기서 돌려 보지 않았습니다.

### 시큐어 부트 없이는 반쪽입니다

키가 칩 안에 있어도, 훔친 사람이 **eMMC를 떼지 않고 기기에서 자기 커널을 부팅하면** 그 커널이 키를 꺼내 달라고 합니다. 칩은 누가 묻는지 모릅니다. 그래서 순서가 있습니다.

1. 서명한 부트로더와 커널만 부팅합니다([Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot), [신뢰 체인](/blog/embedded/bootloader/chapter27-chain-of-trust)).
2. 키를 꺼내는 initramfs와 루트 파일 시스템도 그 검증 안에 넣습니다. U-Boot 콘솔에서 커널 명령줄을 바꿀 수 있거나 시리얼 콘솔에 root 로그인이 남아 있으면 여기서 샙니다.
3. 그다음에 데이터 파티션을 암호화합니다.

켜져 있는 기기도 이 방법이 지키지 못합니다. 데이터는 이미 풀려 있고 키는 RAM에 있습니다. 네트워크로 들어온 공격자는 평범한 파일처럼 읽습니다. 암호화가 내용이 바뀐 것까지 알아채 주지도 않습니다. LUKS의 기본 설정은 읽지 못하게 할 뿐 무결성을 검사하지 않습니다.

## 파티션 전체냐, 폴더만이냐

LUKS 말고 fscrypt도 있습니다. ext4, F2FS, UBIFS가 폴더 단위로 암호화합니다. 빈 폴더에 정책을 걸면 그 안에 만드는 파일이 암호화됩니다. 짧은 프로그램 [`fsc.c`](#fscc)로 커널 호출을 직접 불러 봤습니다.

```bash
sudo mkfs.ext4 -q -O encrypt ${L}p2; sudo mount ${L}p2 /data
sudo sh -c 'head -c 64 /dev/urandom > /run/hw/fs.key'
ID=$(sudo ./fsc addkey /data /run/hw/fs.key)
sudo mkdir /data/secret /data/public
sudo ./fsc protect /data/secret $ID
```

`secret`에 `wifi.conf`와 5,000바이트짜리 `history.db`를, `public`에 `ui.conf`를 만든 뒤 키를 뺐습니다.

```text
# ./fsc rmkey /data 947088d1c61d877f939906700dd5623c
# ls -l /data/secret /data/public
/data/public:
-rw-r--r-- 1 root root 8 Dec 31 07:49 ui.conf

/data/secret:
-rw-r--r-- 1 root root   26 Dec 31 07:49 5oB7NNhFi-XjafX9Tel6S2yYEEpCeQRglxaOUKzYSAErDLndwh4L7Q
-rw-r--r-- 1 root root 5000 Dec 31 07:49 JIfKytZ6gGOz_BAhPA45Zhhc6Bgxn7ZVHxvWC-yH_cMM1ySR_aduig
# cat /data/secret/*
cat: ...: Required key not available
# strings emmc.img | grep -E 'psk=|lang='
lang=ko
```

내용과 이름은 가려졌지만 **파일의 개수, 크기, 시각, 권한은 그대로 보입니다.** 밖에 둔 `ui.conf`는 내용까지 읽힙니다. LUKS였다면 `blkid`에 `crypto_LUKS`라고만 나옵니다.

| | LUKS / dm-crypt | fscrypt |
|---|---|---|
| 범위 | 파티션 전체 | 고른 폴더 |
| 보이는 것 | LUKS라는 사실과 크기 | 파일 수, 크기, 시각, 밖에 둔 파일 |
| 키 | 파티션에 하나 | 폴더마다 다르게 할 수 있음 |
| 키 없이 부팅 | 그 파티션을 못 씀 | 나머지 파일은 씀 |
| 실수하기 쉬운 곳 | 헤더가 깨지면 전부 잃음 | 비밀을 폴더 밖에 씀. 임시 파일과 로그 |
| 저장장치 | 블록 장치(eMMC, SD) | 파일 시스템이 지원해야 함. 원시 NAND의 UBIFS도 됨 |

사용자 없이 켜지는 기기에 데이터 파티션이 하나라면 LUKS가 단순하고 새는 곳이 적습니다. 사용자마다 키가 다르거나, 키가 없을 때도 기기가 켜져서 화면을 보여 줘야 하면 fscrypt가 맞습니다. 제품에서는 `fsc.c` 대신 커널 문서가 권하는 `fscrypt`나 `fscryptctl`을 씁니다. 그리고 fscrypt는 **이미 있는 파일을 그 자리에서 암호화하지 않습니다.** 옮겨 담고 나서도 옛 내용은 저장장치에 남습니다.

## 키를 잃는 일과 버리는 일

키를 잃으면 데이터도 끝입니다. 돌아갈 길이 없다는 것이 암호화의 뜻이므로, 언제 잃을 수 있는지 미리 적어 둡니다. 메인보드를 교체했을 때, TPM을 초기화했을 때, 부팅 상태에 묶어 두고 부트로더를 업데이트했을 때입니다. 데이터가 서버에도 있다면 새로 포맷하면 됩니다. 없다면 복구용 키를 둘째 자리에 등록하고(`cryptsetup luksAddKey`) 그 키는 기기 밖에 보관합니다.

이 성질을 거꾸로 쓰면 공장 초기화가 됩니다. 데이터를 다 덮는 대신 키만 없앱니다.

> ⚠️ 아래 명령은 파티션의 모든 데이터를 못 쓰게 만듭니다. 시험용 이미지에서만 돌립니다.

```text
# time cryptsetup luksErase -q /dev/loop0p2
real	0m0.096s
# cryptsetup open --key-file /run/hw/data.key /dev/loop0p2 stolen
No usable keyslot is available.
```

0.1초 만에 옳은 키로도 열리지 않습니다. 그런데 미리 떠 둔 헤더 백업을 되돌리니 다시 열렸습니다.

```text
# cryptsetup luksHeaderRestore -q /dev/loop0p2 --header-backup-file /run/hw/header.bak
# cryptsetup open --key-file /run/hw/data.key ... && cat /data/wifi.conf
psk=correct-horse-battery
```

LUKS 헤더에는 데이터 키가 싸여서 들어 있고, `luksErase`는 그 자리를 덮습니다. 사본이 있으면 되살아납니다. eMMC는 스스로 사본을 만들 수 있습니다. 같은 자리에 다시 써도 내부에서는 다른 블록에 쓰고 옛 블록이 한동안 남기 때문입니다. [cryptsetup FAQ 5.19](https://gitlab.com/cryptsetup/cryptsetup/-/blob/v2.7.5/FAQ.md)도 플래시에서는 덮어쓰기를 믿을 수 없다고 경고합니다. 그래서 초기화할 때는 **칩 쪽의 키도 함께 버리고 새로 만듭니다.** 헤더의 옛 사본이 나와도 풀 키가 없습니다. 기기마다 고정된 퓨즈 키를 바로 LUKS 키로 쓰면 이것이 불가능합니다.

## 비용

**속도.** VM에서 `cryptsetup benchmark`로 잰 메모리 안의 속도입니다.

```text
#            Algorithm |       Key |      Encryption |      Decryption
               aes-xts        512b      1384.8 MiB/s      1737.6 MiB/s
xchacha12,aes-adiantum        256b       875.7 MiB/s       974.5 MiB/s
```

두 번에 나눠 잰 것을 한 표로 모았습니다. 호스트가 바쁠 때의 값이고 CPU도 보드의 것이 아니므로 숫자는 옮겨 쓸 수 없습니다. 볼 것은 순서입니다. 이 CPU는 AES 명령이 있어서(`/proc/cpuinfo`의 `aes`, 드라이버 `xts-aes-ce`) AES가 빠릅니다. AES 명령이 없는 SoC라면 커널 문서는 [Adiantum](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/fscrypt.rst)을 권합니다. 보드에서 같은 명령을 돌려 eMMC의 속도와 비교합니다. 암호화가 더 느리면 그만큼 느려집니다.

**부팅 시간과 메모리.** 여기에 함정이 있습니다. `luksFormat`을 기본값으로 돌렸더니 키를 푸는 데 메모리 약 858 MB(`Memory: 878202`)가 필요한 설정이 됐고, 여는 데 1.9초가 걸렸습니다. 사람이 만든 약한 비밀번호를 하나씩 맞혀 보기 어렵게 하려는 비용이고, 포맷한 기계의 성능에 맞춰 정해집니다. **PC에서 만든 이미지를 RAM 512 MB 보드에서 열 때 문제가 됩니다.**

키가 32바이트 난수라면 맞혀 볼 수 없으므로 이 비용이 필요 없습니다.

```bash
sudo cryptsetup luksFormat -q --type luks2 --pbkdf pbkdf2 --pbkdf-force-iterations 1000 \
    --key-file /run/hw/data.key ${L}p2
```

여는 시간이 0.04초가 됐습니다. 사람이 정한 비밀번호에는 이 설정을 쓰지 않습니다.

**공간.** LUKS2는 앞쪽 16 MB를 헤더로 씁니다. 작은 파티션에서는 무시할 수 없습니다.

## 출고 전에 확인하는 순서

| 확인 | 방법 | 통과 조건 |
|---|---|---|
| 키가 디스크에 없음 | 완성된 이미지만 가지고 PC에서 열어 봄 | 열리지 않음 |
| 비밀이 새지 않음 | 이미지 전체에서 시험용 비밀번호를 `strings`로 찾음 | 0줄. 로그와 스왑 포함 |
| 기기마다 다름 | A 기기의 저장장치를 B 기기에 끼움 | 열리지 않음 |
| 다른 커널로 못 엶 | 서명하지 않은 커널, 바꾼 명령줄로 부팅 | 부팅이 안 되거나 키가 나오지 않음 |
| 업데이트 뒤에도 열림 | 부트로더와 커널을 바꾸고 재부팅 | 열림 |
| 초기화 | 초기화 전의 헤더 사본을 되돌림 | 열리지 않음 |

첫 줄은 가장 싸고 가장 많은 것을 걸러 냅니다. 이 글의 틀린 구성도 첫 줄에서 걸립니다.

`strings`가 0줄이라고 안전한 것은 아닙니다. 압축되거나 인코딩된 값은 나오지 않고, 틀린 구성에서도 0줄이었습니다. 넣어 둔 것을 아는 상태에서 새는 곳을 찾는 용도로만 씁니다.

## fsc.c

```bash
gcc -O2 -Wall -Wextra -o fsc fsc.c
```

<details>
<summary>fsc.c 전체</summary>

```c title="fsc.c"
/* fsc.c - the three fscrypt calls, without a library
 *   fsc addkey MOUNTPOINT KEYFILE   load a 64-byte key, print its identifier
 *   fsc protect EMPTY_DIR ID        encrypt everything created in this directory
 *   fsc rmkey MOUNTPOINT ID         forget the key
 */
#include <fcntl.h>
#include <linux/fscrypt.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static void die(const char *what)
{
	perror(what);
	exit(1);
}

static void parse_id(const char *hex, unsigned char *id)
{
	for (int i = 0; i < FSCRYPT_KEY_IDENTIFIER_SIZE; i++)
		if (sscanf(hex + 2 * i, "%2hhx", &id[i]) != 1) {
			fprintf(stderr, "bad key identifier\n");
			exit(2);
		}
}

int main(int argc, char **argv)
{
	if (argc != 4)
		return 2;
	int fd = open(argv[2], O_RDONLY | O_DIRECTORY);
	if (fd < 0)
		die(argv[2]);

	if (!strcmp(argv[1], "addkey")) {
		struct fscrypt_add_key_arg *a = calloc(1, sizeof(*a) + 64);
		int k = open(argv[3], O_RDONLY);

		if (!a || k < 0 || read(k, a->raw, 64) != 64)
			die(argv[3]);
		a->key_spec.type = FSCRYPT_KEY_SPEC_TYPE_IDENTIFIER;
		a->raw_size = 64;
		if (ioctl(fd, FS_IOC_ADD_ENCRYPTION_KEY, a))
			die("add key");
		for (int i = 0; i < FSCRYPT_KEY_IDENTIFIER_SIZE; i++)
			printf("%02x", a->key_spec.u.identifier[i]);
		putchar('\n');
		explicit_bzero(a->raw, 64);
	} else if (!strcmp(argv[1], "protect")) {
		struct fscrypt_policy_v2 p = {
			.version = FSCRYPT_POLICY_V2,
			.contents_encryption_mode = FSCRYPT_MODE_AES_256_XTS,
			.filenames_encryption_mode = FSCRYPT_MODE_AES_256_CTS,
			.flags = FSCRYPT_POLICY_FLAGS_PAD_32,
		};

		parse_id(argv[3], p.master_key_identifier);
		if (ioctl(fd, FS_IOC_SET_ENCRYPTION_POLICY, &p))
			die("set policy");
	} else if (!strcmp(argv[1], "rmkey")) {
		struct fscrypt_remove_key_arg r = {
			.key_spec.type = FSCRYPT_KEY_SPEC_TYPE_IDENTIFIER,
		};

		parse_id(argv[3], r.key_spec.u.identifier);
		if (ioctl(fd, FS_IOC_REMOVE_ENCRYPTION_KEY, &r))
			die("remove key");
		if (r.removal_status_flags)
			printf("key removed, but some files are still open\n");
	} else {
		return 2;
	}
	return 0;
}
```

</details>

## 정리

- 암호화하지 않은 저장장치에서는 지운 파일까지 읽힙니다.
- 같은 저장장치의 키 파일은 아무것도 막지 못합니다. 이미지만 가지고 열어 보면 바로 드러납니다.
- 키는 칩 안의 비밀로 싸고, 서명한 소프트웨어가 부팅했을 때만 풀리게 합니다.
- LUKS는 전부를, fscrypt는 고른 폴더를 가립니다. fscrypt에서는 파일 수와 크기가 보입니다.
- 공장 초기화는 키를 버리는 일입니다. 플래시의 옛 사본을 생각해 칩 쪽 키도 바꿉니다.
- 난수 키라면 PBKDF 설정을 낮춰 부팅 시간과 메모리를 줄입니다.

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 기기를 손에 쥔 공격자를 막을지 정하기
- [Ch 5: TEE](/blog/embedded/embedded-security/chapter05-tee) — OP-TEE 저장소의 키가 어디서 오는지
- [Bootloader Ch 27: 신뢰 체인](/blog/embedded/bootloader/chapter27-chain-of-trust) — 키를 내주기 전에 확인할 부팅 단계
