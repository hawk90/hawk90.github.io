---
title: "부트로더 CI 구축 — build matrix와 자동 부팅 테스트"
slug: "embedded/bootloader/chapter30-bootloader-ci"
date: 2026-05-19T09:30:00
description: "U-Boot v2024.04 자체 CI(.gitlab-ci.yml)의 buildman·test/py 구성을 읽고, 이 시리즈에서 찾은 defconfig·SPL 크기·FIT 서명 문제를 QEMU 자동 검사로 바꿔 실제로 돌려 봅니다."
series: "Bootloader Internals"
seriesOrder: 30
tags: [embedded, bootloader, ci-cd, qemu, build-matrix]
draft: false
topics: ["embedded"]
---

이 시리즈를 쓰면서 찾은 문제 몇 가지는 공통점이 있습니다. [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)의 defconfig 옵션 누락은 빌드가 성공했는데 설정이 틀렸고, [Ch 29](/blog/embedded/bootloader/chapter29-distro-boot)의 `verify=n`은 서명 부팅이 켜져 있는데 꺼질 수 있었습니다. 둘 다 사람이 한 번 확인하고 넘어가면 다음 변경에서 다시 생깁니다. CI는 이런 확인을 사람 대신 매번 반복하는 장치입니다.

이 장은 두 부분입니다. 먼저 U-Boot 프로젝트 자신이 v2024.04에서 어떻게 CI를 돌리는지 소스 트리의 `.gitlab-ci.yml`로 봅니다. 그다음 이 시리즈에서 찾은 문제를 검사 스크립트로 바꿔 실제로 돌리고, 그 출력이 무엇을 잡고 무엇을 못 잡는지 봅니다.

## 한 줄 요약

U-Boot v2024.04 CI는 buildman으로 아키텍처별 전체 빌드(`-PEWM`, 빠진 blob 허용)를 하고, 38개 보드 job에서 `test/py`를 QEMU 등으로 실행합니다. 이 장의 로컬 검사에서는 defconfig 경고 5개, SPL 크기 여유, 비영속 환경의 동작을 재현하고, 실행 실패를 성공으로 오판하지 않는 조건도 확인했습니다. 빌드 성공과 부팅 성공, 그리고 보안 정책 성공은 각각 다른 검사가 필요합니다.

## U-Boot 자신의 CI

남의 CI를 볼 때는 무엇을 하는지보다 무엇을 **하지 않는지**가 더 중요합니다. 건물 소방 점검표에 "소화기 압력"은 있는데 "비상구 잠금"이 없다면, 점검 통과는 비상구에 대해 아무것도 말해 주지 않습니다.

v2024.04 `.gitlab-ci.yml`의 실행 이미지는 `trini/u-boot-gitlab-ci-runner:jammy-20240125-12Feb2024`입니다. job은 크게 두 종류입니다.

**전체 빌드(world build).** 아키텍처마다 모든 보드를 빌드합니다. 64비트 Arm job은 다음 명령을 씁니다.

```bash
./tools/buildman/buildman -o /tmp -PEWM aarch64
```

`tools/buildman/cmdline.py`에서 각 옵션의 뜻을 찾으면 `-P`는 "Use an O= (output) directory per board", `-E`는 "Treat all compiler warnings as errors", `-W`는 "Return success even if there are warnings", `-M`은 "Tell binman to allow missing blobs and generate fake ones as needed"입니다. 도움말만 보면 `-M`이 가짜 blob을 만들어 주는 것처럼 읽힙니다. 하지만 v2024.04 `tools/buildman/builderthread.py`의 실제 처리는 `BINMAN_ALLOW_MISSING=1`을 make에 넘기는 것이고, 최상위 `Makefile`은 이를 binman의 `--ignore-missing`으로 연결합니다(`--allow-missing`도 함께 전달). 이 경로는 별도 옵션인 `--fake-ext-blobs`를 요청하지 않습니다. 따라서 이 CI 설명에서 가짜 firmware가 채워진다고 단정할 수는 없습니다. [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)에서 DDR training firmware 없이 만든 i.MX8MM 이미지는 SPL 안의 firmware 크기가 0이었습니다. 전체 빌드의 누락 허용 경로도 이 비기능 이미지의 성공 처리를 허용하므로, 여기서 통과했다는 것은 "그 보드의 이미지가 만들어진다"는 뜻이지 "부팅된다"는 뜻이 아닙니다.

**보드별 test.py.** `.buildman_and_testpy_template`을 쓰는 job이 `TEST_PY_BD`(38개 모두)와 `TEST_PY_ID`·`OVERRIDE`·`TEST_PY_TEST_SPEC` 같은 변수만 바꿔 38개 있습니다. 각 job은 그 보드 하나를 빌드한 뒤 `test/py`를 돌립니다.

```bash
tools/buildman/buildman -o ${UBOOT_TRAVIS_BUILD_DIR} -w -E -W -e \
    --board ${TEST_PY_BD} ${OVERRIDE}
./test/py/test.py -ra --bd ${TEST_PY_BD} ${TEST_PY_ID} \
    ${TEST_PY_TEST_SPEC:+"-k ${TEST_PY_TEST_SPEC}"} \
    --build-dir "$UBOOT_TRAVIS_BUILD_DIR"
```

이 시리즈에서 계속 쓴 보드도 목록에 있습니다.

```yaml
qemu_arm64 test.py:
  variables:
    TEST_PY_BD: "qemu_arm64"
    TEST_PY_TEST_SPEC: "not sleep"
  <<: *buildman_and_testpy_dfn
```

`test/py`가 QEMU를 어떻게 띄우는지는 U-Boot 트리 밖, `u-boot-test-hooks` 저장소에 있습니다. CI는 이 저장소를 `git clone --depth=1 https://source.denx.de/u-boot/u-boot-test-hooks`로 받고, v2024.04 출시 직전 커밋(`ed245c7`, 2024-03-07)의 `bin/travis-ci/conf.qemu_arm64_na`는 다음과 같은 QEMU 인자를 씁니다.

```bash
qemu_machine="virt"
qemu_extra_args="-cpu cortex-a57 -nographic -netdev user,id=net0,tftp=${UBOOT_TRAVIS_BUILD_DIR} -device e1000,netdev=net0 -device virtio-rng-pci -semihosting -chardev socket,id=chrtpm,path=/tmp/tpm/swtpm-sock -tpmdev emulator,id=tpm0,chardev=chrtpm -device tpm-tis-device,tpmdev=tpm0"
qemu_kernel_args="-bios ${U_BOOT_BUILD_DIR}/u-boot.bin"
```

이 시리즈의 QEMU 실험과 같은 `virt`·`cortex-a57`·`-bios u-boot.bin`에, 네트워크 시험용 TFTP와 swtpm으로 만든 가상 TPM이 더해져 있습니다. 같은 test.py를 이 Mac에서 돌려 보려고 swtpm 0.10.2까지 준비했지만, 받아 온 hook 스크립트를 실행하는 단계는 실행하지 않았습니다. 그래서 이 장에는 upstream test.py의 결과가 없습니다.

### upstream CI가 잡지 않는 것

이 시리즈에서 찾은 문제를 위 job에 비춰 보면 빈칸이 보입니다.

| 문제 | 찾은 장 | upstream CI가 잡나 |
|------|--------|-------------------|
| 호스트 전처리기 때문에 defconfig의 `# ... is not set`이 무시됨 | [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep) | CI 이미지는 Linux라 이 조건이 생기지 않음 |
| training firmware 없이 이미지가 만들어짐 | [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training) | `-M`으로 일부러 허용 |
| 장치보다 큰 `mtdparts`가 경고 후 잘림 | [Ch 28](/blog/embedded/bootloader/chapter28-flash-layout) | 보드별 런타임 설정이라 범위 밖 |
| `verify=n`으로 FIT 서명 강제가 꺼짐 | [Ch 29](/blog/embedded/bootloader/chapter29-distro-boot) | 제품 보안 정책이라 범위 밖 |

upstream CI는 U-Boot 코드가 깨지지 않았는지를 봅니다. 내 제품의 빌드 환경, firmware 묶음, 플래시 배치, 보안 정책은 제품 쪽 CI가 봐야 합니다.

## 이 시리즈의 문제를 검사로 바꾸기

검사를 만드는 원칙은 기대 결과와 실행 완료 조건을 함께 적는 것입니다. 특히 “잘못된 입력이 실행되지 않아야 한다”는 부정 시험에서, 실행됐다는 문자열이 없다는 이유만으로 성공 처리하면 안 됩니다. QEMU가 아예 시작되지 않았거나 중간에 멈춰도 같은 결과가 나오기 때문입니다.

예를 들어 명령을 실행한 결과를 받는 판정 함수는 다음 조건을 모두 확인해야 합니다. `REVIEW_DONE`은 시험 명령 뒤에 별도로 출력하는 완료 표식이며, 아래의 `result`는 `spawnSync()`가 반환한 객체입니다.

```javascript
function rejectedAsExpected(result) {
  if (result.error || result.status !== 0) return false;
  const output = result.stdout ?? '';
  return /REVIEW_DONE/.test(output)
    && /Failed to verify required signature/.test(output)
    && !/ATTACKER script ran/.test(output);
}
```

실행 래퍼도 완료 표식을 확인한 뒤 정상 종료해야 합니다. 시간 초과로 종료했다면 종료 코드가 비정상이어야 합니다. `t ... | grep ... && ng ... || ok ...` 같은 연쇄 표현은 실행 실패를 “금지된 문자열이 없음”으로 오판하고, `ng`의 실패 반환 뒤에도 `ok`를 실행할 수 있습니다. 로그 수집·실행 성공·결과 판정을 각각 확인하는 편이 명확합니다.

이 저장소의 `scripts/verify-bootloader-ci-contracts.mjs`는 실제 자식 프로세스를 띄워 정상 거절·허용된 실행·비정상 종료·빈 출력·완료 표식 누락·시간 초과를 비교했습니다. 서명 검증 자체를 이 fixture로 대체한 것은 아니며, 판정기가 실패를 성공으로 숨기지 않는지 확인한 시험입니다. 같은 실행에서 다음 항목도 확인했습니다.

| 검사 | 입력·기준 | 실제 결과 |
| --- | --- | --- |
| upstream CI 구성 | v2024.04 소스의 job과 buildman 인자 | `TEST_PY_BD` 38개, `-M`은 누락 허용 경로 |
| 기본 환경 | 두 실제 빌드의 `u-boot-initial-env` | i.MX8MM 43개·QEMU 21개, 옛 bootcmd·bootstd 차이 확인 |
| defconfig | 같은 보드를 cross compiler 지정 유무로 각각 새 출력 폴더에 처리 | 지정 시 경고 0개, 미지정 시 `unexpected data` 5개 |
| SPL 크기 | 실제 ELF 심볼과 DTB 포함 바이너리 | 링크 범위 144,400 B, 바이너리 152,599 B |
| 부정 시험 판정 | 성공·실패·빈 출력·미완료·시간 초과 | 완료된 정상 거절만 성공으로 판정 |
| 비영속 환경 | `ENV_IS_NOWHERE`만 쓰는 별도 QEMU 빌드 | 런타임 변수 변경 가능, 저장 명령 없음, reset 뒤 변수 소멸 |

실행한 검증의 여섯 묶음은 모두 통과했습니다. defconfig 경고 자체가 사라졌다는 뜻은 아닙니다. 경고가 생기는 조건을 재현했고 정상 조건과 구분했다는 뜻입니다. 특히 로그 파일이 없거나 읽기에 실패한 경우에도 검증은 실패해야 합니다. `grep`의 “일치 없음” 종료 코드 1은 검사 실행 오류인 종료 코드 2 이상과 구분해야 합니다.

SPL 검사는 두 여유를 따로 계산합니다. 이 빌드에서 `CONFIG_SPL_MAX_SIZE`는 159,744 B이고, ELF의 `__image_copy_start`부터 `_end`까지 144,400 B라 링크 여유는 15,344 B입니다. DTB까지 붙은 `spl/u-boot-spl.bin`은 152,599 B이며 `CONFIG_SPL_PAD_TO`(159,744 B) 대비 여유는 7,145 B입니다. [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)의 링크 검사는 앞의 범위를 보므로, 제품 CI가 최종 바이너리와 저장 영역의 경계도 별도로 검사해야 합니다. 4,096 B 같은 추가 여유 기준을 쓴다면 제품에서 정한 기준임을 기록합니다.

[Ch 29](/blog/embedded/bootloader/chapter29-distro-boot)의 서명 정책 결과도 같은 방식으로 별도 검사해야 합니다. 기능 시험이 관측된 동작을 재현하는 것과, 제품에서 허용할 정책을 만족하는 것은 다른 판정입니다. 이 장의 이번 로컬 검사에서는 해당 서명 시험을 다시 실행하지 않았습니다.

## QEMU 검사가 증명하지 않는 것

이번 QEMU 검사는 비영속 환경의 변수 변경과 reset 동작을 확인합니다. 서명 검증 논리는 앞 장의 별도 실험 범위입니다. [Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)의 BootROM과 fuse, [Ch 26](/blog/embedded/bootloader/chapter26-ddr-training)의 DDR training, [Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)의 실제 SD 카드 배치는 QEMU `virt`에 없습니다. 그 부분은 실제 보드를 전원 제어기와 시리얼 콘솔에 연결한 장비(board farm)에서 시험해야 하고, 결과에는 보드 revision과 부트 매체를 함께 남겨야 합니다. `u-boot-test-hooks`의 `bin/` 디렉터리에 `poweron.ykush`, `reset.usbrelay`, `writer.imx_raw`, `writer.sunxi_raw` 같은 스크립트가 있는 것이 그 흔적입니다. upstream도 실제 보드 시험은 hook으로 연결하는 구조입니다.

## 서명 키와 CI

[Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)과 [Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust)에서 쓴 키는 모두 시험용이었습니다. 앞 장의 FIT 시험도 시험용 키를 썼습니다. 이번 CI 판정기·환경 시험에는 서명 키가 필요하지 않았습니다. 제품 서명 키는 이 검사 job에 들어가면 안 됩니다. 검사 job은 누구나 바꿀 수 있는 스크립트를 실행하므로, 그 job이 키에 닿으면 어떤 이미지에도 서명할 수 있게 됩니다. 시험은 시험 키로, 출시 서명은 접근이 통제된 별도 단계에서 하는 구조가 이 장의 검사와 같은 원칙입니다.

## 정리

- U-Boot v2024.04 CI는 `buildman -PEWM`으로 아키텍처별 전체 빌드를 하고, 38개 보드 job에서 `test/py`를 돌립니다. `qemu_arm64`는 `-k "not sleep"`입니다.
- 전체 빌드의 `-M`은 `BINMAN_ALLOW_MISSING=1`을 전달합니다. 도움말의 가짜 blob 표현과 달리 실제 make 경로는 `--fake-ext-blobs`를 요청하지 않으며, 누락 허용 이미지의 성공은 부팅을 뜻하지 않습니다.
- `test/py`의 QEMU 실행 방법은 `u-boot-test-hooks`에 있고, `qemu_arm64`는 `virt`·`cortex-a57`·TFTP·swtpm TPM을 씁니다. 이 장에서는 그 hook을 실행하지 않았습니다.
- 새 출력 폴더의 defconfig 시험에서 경고 0개·5개를 구분했습니다. 부정 시험 판정기는 실행 실패·빈 출력·미완료·시간 초과를 성공으로 처리하지 않아야 합니다.
- SPL은 링커가 보는 여유(15,344 B)와 DTB를 포함한 여유(7,145 B)를 따로 검사합니다.
- 이번 QEMU 시험에서 `ENV_IS_NOWHERE`도 실행 중 변수 변경은 허용했습니다. ROM·fuse·DDR·실제 저장 매체는 board farm에서 따로 시험합니다.

## 다음 장

다음 장은 **Ch 31: TF-A BL31 EL3 Runtime**입니다. [Ch 25](/blog/embedded/bootloader/chapter25-tfa-optee)에서 U-Boot의 `reset`이 SMC로 들어간 BL31 안에서 런타임 서비스가 어떻게 등록되고 요청이 어떻게 나뉘는지 봅니다.

## 관련 항목

- [Ch 21: 새 보드 포팅](/blog/embedded/bootloader/chapter21-board-porting) — defconfig를 `savedefconfig`로 관리하기
- [Ch 24: SPL·TPL 내부 해부](/blog/embedded/bootloader/chapter24-spl-deep) — defconfig 함정과 SPL 크기
- [Ch 29: Distro Boot](/blog/embedded/bootloader/chapter29-distro-boot) — `verify=n` 서명 우회
- [U-Boot v2024.04 — .gitlab-ci.yml](https://github.com/u-boot/u-boot/blob/v2024.04/.gitlab-ci.yml)
- [U-Boot: pytest suite](https://docs.u-boot.org/en/latest/develop/py_testing.html)
- [u-boot-test-hooks](https://source.denx.de/u-boot/u-boot-test-hooks)
