---
title: "UEFI Secure Boot 인증서 만료 — 2011→2023 CA 롤오버와 PQC 대비"
slug: "embedded/bootloader/chapter37-secureboot-cert-rollover"
date: 2026-06-19T09:04:00
description: "2026년 6월부터 시작되는 Microsoft Secure Boot 2011 인증서 만료 — PK·KEK·db·dbx 계층, 2023 CA 체인과 Option ROM CA 분리, 임베디드 기기 영향, 그리고 post-quantum 서명으로의 길."
series: "Bootloader Internals"
seriesOrder: 37
tags: [embedded, bootloader, secure-boot, uefi, post-quantum]
draft: false
topics: ["embedded"]
---

[Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)에서는 U-Boot가 FIT 이미지를 자기 키로 검증하는 흐름을, [Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust)에서는 root key부터 커널 모듈까지 이어지는 chain of trust를 봤습니다. 그 체인은 *키를 신뢰한다*는 전제 위에 서 있습니다. UEFI Secure Boot에 널리 배포되어 온 Microsoft의 2011년 인증서들은 2026년 6월과 10월에 만료됐습니다.

## 한 줄 요약

인증서 파일에서 직접 읽은 만료일은 KEK CA 2011이 2026-06-24, UEFI CA 2011이 2026-06-27, Windows Production PCA 2011이 2026-10-19입니다. 세 날짜가 모두 지난 2026-11-15(게스트 시계 기준)에 Secure Boot를 켠 EDK2에서 Debian 13을 부팅했습니다. db에 만료된 UEFI CA 2011만 있어도, 2023 CA만 있어도 부팅됐습니다. Debian shim이 두 CA로 이중 서명돼 있기 때문입니다. 아래 네 가지 구성 중 db에 Windows UEFI CA 2023만 넣은 경우에는 펌웨어가 shim을 `Access Denied`로 거부했습니다. 이 비교에서는 만료일만으로 부팅 결과를 가를 수 없었습니다. 실제 판정은 db의 인증서·이미지 해시 허용과 dbx의 폐기 항목, 이미지 서명을 함께 봐야 합니다.

## 실험 환경

| 항목 | 값 |
| --- | --- |
| QEMU | 11.1.3, `-M virt -cpu max -smp 2 -m 2G` |
| 펌웨어 | Debian 13 `qemu-efi-aarch64` 2025.02-8+deb13u1의 `AAVMF_CODE.secboot.fd` (deb SHA256 `a00b2411…5276ed`) |
| 변수 저장소 | 같은 패키지의 `AAVMF_VARS.fd`(빈 템플릿)에 `virt-fw-vars` 26.9로 PK·KEK·db를 넣어 생성 |
| 인증서 | `virt-firmware` 26.9에 들어 있는 Microsoft 인증서 PEM 8개 |
| 게스트 | Debian 13 nocloud arm64, 커널 `6.12.116+deb13-arm64`, shim `shimaa64.efi` |

이 환경의 QEMU 번들 `edk2-aarch64-code.fd`에서는 Secure Boot가 활성화된 CA 비교 실험을 할 수 없었습니다. db를 채운 변수 저장소로 부팅해도 SecureBoot 변수가 없었고, 커널이 "Secure boot disabled"를 냈습니다. Windows CA만 넣은 db로도 shim이 그대로 부팅됐습니다. 이 실행에서 검증이 활성화되지 않았으므로 CA별 허용·거절을 비교하는 펌웨어로 쓰지 않았습니다. Debian 패키지가 secboot 빌드와 no-secboot 빌드(`AAVMF_CODE.fd`는 `AAVMF_CODE.no-secboot.fd`의 링크)를 따로 내는 이유입니다.

## PK·KEK·db·dbx

Secure Boot의 신뢰는 펌웨어 NVRAM의 네 UEFI 변수에 저장됩니다.

| 변수 | 이름 | 역할 |
|------|------|------|
| PK | Platform Key | PK·KEK 및 db·dbx 갱신 권한의 기준 |
| KEK | Key Exchange Key | db·dbx 갱신을 인가하는 키 목록 |
| db | Signature Database | 부팅을 허용할 서명자 인증서·해시 |
| dbx | Forbidden Signatures | 부팅을 금지할 서명자·해시(revocation) |

UEFI 2.10 32장(Secure Boot and Driver Signing)에 따르면 User Mode의 KEK 갱신은 현재 PK의 private key로 서명해야 합니다. db·dbx 갱신은 등록된 KEK 또는 PK의 private key로 인가합니다. 따라서 db에 새 CA를 넣는 갱신은 **현재 PK 또는 등록된 KEK**로 인가할 수 있습니다. KEK 목록 자체의 User Mode 갱신은 현재 PK 소유자(보통 OEM)가 인가합니다. 항상 KEK 교체를 먼저 해야만 db를 바꿀 수 있다는 뜻은 아닙니다. 이 글에서는 VM의 변수 저장소를 부팅 전에 직접 만들었습니다. 이 초기 프로비저닝과 운영 중 `SetVariable()`의 인증된 갱신은 다른 경로이며, 후자의 실행 결과는 이 실험에 없습니다.

부팅 후 게스트에서 읽은 상태 변수입니다. efivarfs 파일의 앞 4바이트는 속성(0x06 = BOOTSERVICE_ACCESS | RUNTIME_ACCESS)이고 마지막 바이트가 값입니다.

```text
# mokutil --sb-state
SecureBoot enabled
# od -A n -t x1 /sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c
 06 00 00 00 01
# od -A n -t x1 /sys/firmware/efi/efivars/SetupMode-8be4df61-93ca-11d2-aa0d-00e098032b8c
 06 00 00 00 00
```

SecureBoot=1, SetupMode=0입니다. PK가 등록된 User Mode에서 검증이 강제된 상태입니다.

## 인증서 파일에서 읽은 만료일

`virt-firmware`에 들어 있는 Microsoft 인증서를 `openssl x509 -subject -issuer -startdate -enddate`로 읽었습니다.

| 인증서 (CN) | 들어가는 변수 | 발급자 | notAfter |
|--------|------|------|------|
| Microsoft Corporation KEK CA 2011 | KEK | Third Party Marketplace Root | 2026-06-24 20:51:29 GMT |
| Microsoft Corporation UEFI CA 2011 | db | Third Party Marketplace Root | 2026-06-27 21:32:45 GMT |
| Microsoft Windows Production PCA 2011 | db | Microsoft Root Certificate Authority 2010 | 2026-10-19 18:51:42 GMT |
| Microsoft Corporation KEK 2K CA 2023 | KEK | Microsoft RSA Devices Root CA 2021 | 2038-03-02 |
| Microsoft UEFI CA 2023 | db | Microsoft RSA Devices Root CA 2021 | 2038-06-13 |
| Microsoft Option ROM UEFI CA 2023 | db | Microsoft RSA Devices Root CA 2021 | 2038-10-26 |
| Windows UEFI CA 2023 | db | Microsoft Root Certificate Authority 2010 | 2035-06-13 |

2011 인증서 세 개는 모두 발급 후 15년, 2023 인증서는 대체로 15년(Windows UEFI CA 2023은 12년)입니다. 날짜는 Microsoft 안내의 일정과 같습니다. 이 표의 인증서 파일로 sha256 fingerprint도 확인할 수 있습니다. 예를 들어 UEFI CA 2011은 `48:E9:9B:99:…:24:85:07`입니다.

2011 체계에서는 `Microsoft Corporation UEFI CA 2011` 하나가 서드파티 부트로더(shim 등)와 option ROM을 함께 서명했습니다. 2023 체계는 이를 `Microsoft UEFI CA 2023`과 `Microsoft Option ROM UEFI CA 2023` 둘로 나눕니다. add-in 카드의 option ROM은 신뢰하되 서드파티 부트로더는 신뢰하지 않으려면, db에 Option ROM CA만 넣으면 됩니다.

## Debian shim은 누구의 서명을 달고 있나

Debian 이미지의 ESP(FAT, LBA 2048부터 127 MiB)에서 `EFI/debian/shimaa64.efi`와 `grubaa64.efi`를 꺼냈습니다. PE optional header의 Certificate Table(data directory 4번)을 따라가 `WIN_CERTIFICATE`를 하나씩 잘라 `openssl pkcs7 -print_certs`로 읽었습니다.

```text
### shimaa64
cert table off 0xfdfe0 size 19360
entry 0 len 9792 rev 0x200 type 0x2
entry 1 len 9568 rev 0x200 type 0x2
subject=C=US, ST=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Windows UEFI Driver Publisher
issuer=C=US, ST=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Corporation UEFI CA 2011
subject=C=US, ST=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Corporation UEFI CA 2011
issuer=C=US, ST=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Corporation Third Party Marketplace Root
subject=C=US, ST=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft UEFI CA 2023 signer
issuer=C=US, O=Microsoft Corporation, CN=Microsoft UEFI CA 2023
subject=C=US, O=Microsoft Corporation, CN=Microsoft UEFI CA 2023
issuer=C=US, O=Microsoft Corporation, CN=Microsoft RSA Devices Root CA 2021
### grubaa64
cert table off 0x2b9000 size 1472
entry 0 len 1472 rev 0x200 type 0x2
subject=CN=Debian Secure Boot Signer 2022 - grub2
issuer=CN=Debian Secure Boot CA
```

type 0x2는 `WIN_CERT_TYPE_PKCS_SIGNED_DATA`(Authenticode)입니다. shim에는 서명이 두 개 있습니다. 하나는 UEFI CA 2011 체인, 다른 하나는 UEFI CA 2023 체인입니다. grub은 Microsoft가 아니라 Debian 자신의 CA로 서명돼 있습니다. 펌웨어 db는 shim까지만 검증하고, shim은 자기 안에 내장한 Debian CA로 grub과 커널을 검증합니다. 부팅 로그에 그 키가 따로 등록되는 것이 보입니다.

```text
[    1.658375] integrity: Loaded X.509 cert 'Debian Secure Boot CA: 6ccece7e4c6c0d1f6149f3dd27dfcc5cbb419ea1'
```

## 네 가지 db로 부팅하기

PK는 `virt-fw-vars --enroll-generate`로 만든 테스트 키 하나로 고정했습니다. KEK에는 그 테스트 키와 Microsoft KEK 2011·2023을 모두 넣었습니다. db만 바꿔 가며 같은 디스크를 부팅했습니다.

| 구성 | db 내용 | 결과 |
| --- | --- | --- |
| A | UEFI CA 2011만 (만료됨) | 부팅. `SecureBoot enabled` |
| B | UEFI CA 2023만 | 부팅. `SecureBoot enabled` |
| C | Windows UEFI CA 2023만 | 펌웨어가 shim 거부 |
| D | Debian 패키지의 `AAVMF_VARS.ms.fd` 그대로 | 부팅. `SecureBoot enabled` |

구성 A의 게스트 로그입니다. 커널은 db의 인증서를 platform keyring에 올리며 그 이름을 남깁니다.

```text
Sun Nov 15 23:52:23 UTC 2026
SecureBoot enabled
[    0.000000] Kernel is locked down from EFI Secure Boot; see man kernel_lockdown.7
[    0.000000] secureboot: Secure boot enabled
[    1.600331] integrity: Loaded X.509 cert 'Microsoft Corporation UEFI CA 2011: 13adbf4309bd82709c8cd54f316ed522988a1bd4'
[    1.601369] integrity: secureboot mode enabled
...
```

게스트 시계는 UEFI CA 2011의 notAfter(2026-06-27)를 넉 달 넘긴 시점입니다. 이 실행에서 펌웨어는 만료된 CA로 이어지는 shim 서명을 받아들였습니다. 구성 B에서는 같은 자리에 `Microsoft UEFI CA 2023: 81aa6b3244c935bce0d6628af39827421e32497d`가 올라갔고, 나머지 로그는 같았습니다.

구성 C는 로그인 프롬프트까지 가지 못했습니다.

```text
UEFI firmware (version 2025.02-8+deb13u1 built at 18:06:17 on Nov  8 2025)
BdsDxe: loading Boot0001 "UEFI Misc Device" from PciRoot(0x0)/Pci(0x1,0x0)
BdsDxe: failed to load Boot0001 "UEFI Misc Device" from PciRoot(0x0)/Pci(0x1,0x0): Access Denied
BdsDxe: No bootable option or device was found.
BdsDxe: Press any key to enter the Boot Manager Menu.
```

Windows UEFI CA 2023은 Windows 부트 관리자용이고, shim의 두 서명 어느 쪽 체인에도 없습니다. "Windows만 신뢰하는" db는 Linux shim을 막습니다.

구성 D, 즉 Debian 13이 "Microsoft 키가 등록된" 프로파일로 배포하는 변수 저장소의 내용은 이렇습니다.

```text
name=KEK guid=guid:EfiGlobalVariable size=2565 time=2026-01-04 18:11:43+00:00
    subject CN=Debian UEFI Secure Boot (PK/KEK key)
    subject CN=Microsoft Corporation KEK CA 2011
name=PK guid=guid:EfiGlobalVariable size=1005 time=2026-01-04 18:11:43+00:00
    subject CN=Debian UEFI Secure Boot (PK/KEK key)
name=db guid=guid:EfiImageSecurityDatabase size=3143 time=2026-01-04 18:11:43+00:00
  siglist type=guid:EfiCertX509 count=1
    subject CN=Microsoft Windows Production PCA 2011
  siglist type=guid:EfiCertX509 count=1
    subject CN=Microsoft Corporation UEFI CA 2011
```

(`virt-fw-vars -p -v` 출력에서 PK·KEK·db 부분 발췌)

검사한 패키지 템플릿의 KEK와 db에는 Microsoft 2011 인증서가 있고 2023 CA는 없습니다. 여기의 `time=2026-01-04`는 변수에 기록된 timestamp이며, 패키지의 빌드일이나 템플릿 생성일을 증명하지 않습니다. 이 템플릿으로 만든 VM의 부팅 허용 목록은 해당 db 내용에서 시작합니다. 이 구성의 shim 부팅은 2011 체인 서명이 남아 있어 가능했으며, 다른 버전의 Debian 템플릿도 같다고 일반화하지 않습니다.

## 추가 재검증 — 부팅 시각과 해시 허용·폐기

2026-12-01 재검증에서는 QEMU의 RTC를 **펌웨어 부팅 전** `2026-12-01T00:00:00`으로 지정했습니다. 로그인 후 시계만 바꾸어 만료 후 부팅으로 해석하지 않도록 조건을 고정한 것입니다. Debian `6.12.118+deb13-arm64`에서 A·B·D의 SecureBoot=1·SetupMode=0과 C의 펌웨어 거절을 다시 확인했습니다. 앞의 `6.12.116`·11월15일 로그는 당시 기록으로 유지합니다.

같은 shim으로 다음 조건도 비교했습니다. 각 시험은 별도 VM 변수 저장소와 디스크 overlay를 사용했습니다.

| 추가 구성 | db·dbx 또는 펌웨어 조건 | 결과 |
| --- | --- | --- |
| E | db에 CA 없이 해당 shim의 PE 이미지 SHA-256 해시만 등록 | Secure Boot 상태로 Debian 부팅 |
| F | db는 UEFI CA 2023, dbx에는 같은 이미지 해시 등록 | 펌웨어가 `Access Denied`로 거절 |
| G | Windows용 CA만 등록하고 Debian의 no-secboot 펌웨어 사용 | Debian 부팅, Secure Boot는 비활성 |

E는 Microsoft CA가 db에 없어도 해당 이미지를 해시로 허용할 수 있다는 반례입니다. F는 신뢰하는 CA가 있어도 이미지 해시 폐기가 우선하는 경우를 보여 줍니다. 여기의 이미지 해시는 파일 전체의 단순 SHA-256이 아니라 PE/COFF Authenticode 해시입니다. 또 G처럼 검증 기능이 없는 펌웨어에서 단지 부팅됐다는 사실은 신뢰 체인 검증의 증거가 아닙니다. 이 환경의 QEMU 번들 `edk2-aarch64-code.fd`도 같은 Windows용 CA 조건에서 Secure Boot 비활성 상태로 부팅됐습니다.

## 무엇이 깨지고, 무엇이 안 깨지나

위 결과와 Microsoft 안내를 함께 놓으면 다음과 같이 정리됩니다.

- **이미 서명된 이미지의 부팅:** 이 실행에서는 만료 후에도 구성 A가 부팅했습니다. Microsoft 안내도 새 인증서를 받지 않은 Windows 기기가 계속 시작·동작한다고 설명합니다.
- **새로 서명되는 이미지:** 앞으로 나오는 shim이 2023 체인 서명만 달고, 이미지 해시 같은 별도 허용 경로가 없다면 db에 2011 CA만 있는 기기(구성 A·D)는 그 새 체인을 신뢰할 수 없습니다. 지금 Debian shim이 이중 서명이라는 사실이 그 시점을 늦추고 있을 뿐입니다.
- **db·dbx 갱신:** 현재 PK 또는 등록된 KEK로 인가해야 합니다. 2023 KEK만으로 서명된 갱신 패키지를 그대로 적용하려면 해당 KEK가 등록돼 있어야 하고, KEK 목록에 그 키를 추가하는 User Mode 갱신은 현재 PK가 인가합니다. PK가 db를 직접 인가하는 경로도 있으므로, 모든 기기에 KEK 교체가 반드시 선행된다고 단정하지 않습니다.

Microsoft 안내가 미갱신 기기의 영향으로 꼽는 것(새 DBX revocation, Boot Manager 갱신, 새 bootkit 완화를 받지 못함)은 이 세 번째 항목에 해당합니다. 이 글의 실험은 db·dbx 갱신 자체를 실행하지 않았습니다.

## 임베디드·OEM 관점

영향은 기기가 누구의 키를 신뢰하느냐로 갈립니다.

- **자체 키 Secure Boot:** 제품의 실제 부팅·갱신 경로가 Microsoft 2011 CA에 의존하지 않는다면 그 CA 교체의 직접 대상은 아닙니다. 다만 자체 키 체계라는 이름만으로 Microsoft 서명 shim을 부팅하지 않는다고 단정할 수는 없습니다. UEFI db는 인증서 외에 이미지 해시도 허용할 수 있으므로, 어떤 경로로 해당 이미지를 신뢰하는지 확인해야 합니다.
- **Microsoft 서드파티 CA를 신뢰하는 Linux 기기:** 표준 UEFI 펌웨어에서 shim으로 배포판을 부팅하는 x86·arm64 게이트웨이와 엣지 서버가 여기에 해당합니다. db에 `Microsoft UEFI CA 2023`이 있는지, 부팅하는 shim이 어느 체인으로 서명됐는지 둘 다 확인해야 합니다. 위의 PE 인증서 테이블 읽기가 두 번째 확인입니다.
- **VM 이미지와 펌웨어 템플릿:** 구성 D처럼 배포판의 펌웨어 템플릿이 2011 인증서만 담고 있을 수 있습니다. 템플릿으로 만든 VM은 출하 시점의 db를 그대로 갖습니다.
- **펌웨어 갱신 경로가 없는 현장 기기:** User Mode의 KEK 갱신과 db 갱신은 각각 현재 PK, 현재 PK 또는 등록 KEK의 인가 조건을 따르므로 OS 업데이트만으로 끝나지 않을 수 있습니다. [Ch 20](/blog/embedded/bootloader/chapter20-rauc-swupdate)의 펌웨어 업데이트 인프라가 보안 요구사항이 됩니다.

## 현재 상태를 읽는 방법

이 글에서 쓴 읽기 방법을 정리하면 다음과 같습니다. 모두 읽기만 합니다.

```bash title="secureboot-inventory.sh"
# 게스트: Secure Boot 상태와 커널이 읽은 db 인증서
mokutil --sb-state
dmesg | grep -E "secureboot|integrity: Loaded X.509"

# 호스트: 펌웨어 변수 저장소 파일의 PK·KEK·db 목록 (virt-firmware)
virt-fw-vars -i VARS.fd -p -v

# 호스트: 인증서 만료일과 fingerprint
openssl x509 -in cert.pem -noout -subject -enddate -fingerprint -sha256
```

EFI 바이너리의 서명자는 PE Certificate Table에서 `WIN_CERTIFICATE`를 잘라 `openssl pkcs7 -inform DER -print_certs`로 읽었습니다. PKCS#7의 인증서 목록은 포함된 인증서를 보여 주며, 그 목록을 출력한 것만으로 이미지 서명 검증이 끝난 것은 아닙니다. subject 문자열만 grep해서 갱신 완료를 판정하지 말고, fingerprint·서명 체인·실제 펌웨어의 허용/거절 결과를 함께 대조합니다. shim의 MOK 목록(`mokutil --list-enrolled`)은 펌웨어 db와 별개의 신뢰 계층입니다.

## Post-Quantum 서명과의 관계

이번 전환은 알고리즘 전환이 아닙니다. 위 표의 KEK·UEFI CA·Windows CA를 `openssl x509 -text`로 보면 2011과 2023 인증서가 모두 RSA 2048비트 공개키입니다. 다만 이 경험은 서명 알고리즘을 바꿀 때 무엇이 필요한지 미리 보여 줍니다.

[NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)의 ML-DSA는 디지털 서명이고, [FIPS 203](https://csrc.nist.gov/pubs/fips/203/final)의 ML-KEM은 키 캡슐화입니다. 펌웨어 이미지 서명에 해당하는 것은 ML-DSA 쪽입니다. 위 shim처럼 서명을 여러 개 다는 방식은 서명 기반 허용 경로에서 전환 기간의 호환성을 줄 수 있습니다. 이 경우 검증하는 펌웨어가 적어도 하나의 서명을 이해해야 합니다. PQC 서명 자체를 검증하려면 필요한 신뢰 데이터를 배포하는 PK·KEK 권한 경로와 새 서명 형식을 해석하는 펌웨어 verifier의 지원 범위를 함께 검토해야 합니다. 모든 PK·KEK·db 알고리즘을 한 번에 바꿔야 한다는 뜻은 아닙니다. 이 글은 PQC 서명 검증을 실행하지 않았습니다.

## 자주 하는 실수

- **"만료되면 기기가 안 켜진다"** — 이 실행에서는 만료된 CA만 있는 db로도 부팅됐습니다. 확인할 것은 앞으로 배포될 이미지의 신뢰 경로와 db·dbx 갱신을 인가할 현재 키입니다.
- **만료일만 보고 판단** — 구성 B와 C는 둘 다 2023 인증서였지만 결과가 반대였습니다. db의 인증서·이미지 해시와 dbx의 폐기 항목, 실제 이미지 서명을 함께 확인합니다.
- **배포판 펌웨어 템플릿이 최신 키를 담았다고 가정** — 검사한 패키지 템플릿은 Microsoft 2011 인증서만 가졌습니다. 변수 timestamp로 템플릿 제작 시점이나 키의 최신성을 판단하지 않습니다.
- **Secure Boot가 켜졌다고 가정** — 이 환경의 QEMU 번들 펌웨어는 db를 채워도 검증하지 않았습니다. `SecureBoot` 변수와 커널 로그로 확인합니다.

## 정리

- 2011 Microsoft 인증서의 notAfter는 KEK 2026-06-24, UEFI CA 2026-06-27, Windows PCA 2026-10-19이고, 모두 지났습니다.
- Debian 13 shim은 UEFI CA 2011과 2023 두 체인으로 이중 서명돼 있어, db에 둘 중 하나만 있어도 Secure Boot로 부팅했습니다.
- 이 실험에서 db에 Windows UEFI CA 2023만 있고 별도 이미지 해시 허용이 없으면 shim이 거절됐습니다. 이미지 해시 허용과 dbx의 해시 폐기도 별도로 검증했습니다.
- 검사한 Debian 패키지의 Microsoft 프로파일 변수 템플릿은 Microsoft 2011 인증서만 담고 있습니다. 변수 timestamp는 제작일의 증거가 아닙니다.
- User Mode의 KEK 갱신은 현재 PK가, db·dbx 갱신은 현재 PK 또는 등록된 KEK가 인가합니다. 2023 CA 전환은 실제로 제공되는 갱신 경로까지 확인해야 합니다.

## 다음 확인

이 장은 현재 공개된 시리즈의 마지막 편입니다. [Ch 27: Chain of Trust](/blog/embedded/bootloader/chapter27-chain-of-trust)로 돌아가 제품이 실제로 사용하는 root key와 각 단계의 업데이트·복구 권한을 대조하면 인증서 전환 범위를 구체화할 수 있습니다.

## 근거 자료

- [Microsoft 인증서 만료·CA 갱신 안내](https://support.microsoft.com/en-us/servicing/os/secure-boot/2025/06/windows-secure-boot-certificate-expiration-and-ca-updates): 일정, 새 CA 명칭, 미갱신 Windows 기기의 영향.
- [UEFI 2.10 32장 Secure Boot and Driver Signing](https://uefi.org/specs/UEFI/2.10/32_Secure_Boot_and_Driver_Signing.html?highlight=authenticated+variable): KEK과 db·dbx 갱신 인가.
- Debian 13 `qemu-efi-aarch64` 2025.02-8+deb13u1: `AAVMF_CODE.secboot.fd`, `AAVMF_VARS.fd`, `AAVMF_VARS.ms.fd`.
- `virt-firmware` 26.9: `virt-fw-vars`와 `virt/firmware/certs/microsoft.com/*.pem`.
- [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), [FIPS 203](https://csrc.nist.gov/pubs/fips/203/final): 서명과 키 캡슐화의 역할.

## 관련 항목

- [Ch 16: Verified Boot — RSA 서명과 public key 임베딩](/blog/embedded/bootloader/chapter16-verified-boot)
- [Ch 18: U-Boot의 EFI 호환 — bootefi와 EFI loader](/blog/embedded/bootloader/chapter18-efi-in-uboot)
- [Ch 27: 임베디드 Chain of Trust — 다단계 서명 검증](/blog/embedded/bootloader/chapter27-chain-of-trust)
- [Ch 35: EFI·UEFI에서 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init)
- [원문 — Microsoft: Secure Boot playbook for certificates expiring in 2026](https://techcommunity.microsoft.com/blog/windows-itpro-blog/secure-boot-playbook-for-certificates-expiring-in-2026/4469235)
- [원문 — UEFI Specification (Secure Boot, 변수 db/dbx/KEK)](https://uefi.org/specifications)
