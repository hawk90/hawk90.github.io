---
title: "OTA Update 보안 — 서명·Rollback 방지·롤백 카운터"
slug: "embedded/embedded-security/chapter06-ota-update"
date: 2026-05-21T09:06:00
description: "서명이 맞는 업데이트가 장치를 망가뜨리거나 옛 취약점으로 되돌리는 때는 언제인가. MCUboot v2.5.0을 PC의 가상 플래시에서 돌려 확정, 되돌리기, 전원 차단, 옛 버전 거부, 카운터 순서를 확인하고 배포 전 시험 목록으로 정리합니다."
tags: [OTA, firmware-update, Rollback, MCUboot, Mender]
series: "Embedded Security"
seriesOrder: 6
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **서명은 누가 만들었는지만 말해 줍니다. 잘 도는지는 되돌리기가, 옛것이 아닌지는 카운터가 맡습니다.** 이 둘은 서로를 망칠 수 있습니다. 새 이미지가 확정되기 전에 카운터가 올라가면 돌아갈 이미지가 거부됩니다. 이 글은 MCUboot의 실제 코드를 PC에서 돌려 그 순간을 직접 만들어 보고, 자기 제품에서 시험할 목록까지 정리합니다.

## 서명이 맞는데 장치를 잃는 두 가지 길

장치 수천 대에 펌웨어 1.0.0이 깔려 있습니다. 여기서 보안 취약점이 발견되어 2.0.0을 만들고, 회사의 키로 서명해 배포합니다. 두 가지 일이 일어날 수 있습니다.

- 2.0.0이 어떤 보드에서 켜지자마자 죽습니다. 서명은 맞으므로 부트로더는 기꺼이 실행합니다.
- 누군가 예전에 배포된 1.0.0 파일을 장치에 다시 넣습니다. 이 파일도 회사가 서명한 진짜입니다. 고친 취약점이 되살아납니다.

첫 번째를 막으려면 옛 이미지로 **돌아갈 수 있어야** 하고, 두 번째를 막으려면 옛 이미지로 **돌아갈 수 없어야** 합니다. 둘 다 영어로 rollback이라고 불러서 헷갈리기 쉽습니다. 이 글에서는 다음 두 말로 나누어 부릅니다.

| 이름 | 하는 일 | 막는 것 | MCUboot의 이름 |
|------|------|------|------|
| **되돌리기** | 새 이미지가 확정되지 않았으면 직전 이미지로 돌아감 | 고장 난 새 이미지에 갇히는 일 | revert |
| **옛 버전 거부** | 장치가 기억하는 값보다 낮은 이미지를 받지 않음 | 고친 취약점이 되살아나는 일 | downgrade prevention, rollback protection |

그래서 이 글의 질문은 이것입니다. **서명, 되돌리기, 옛 버전 거부는 각각 무엇을 막고, 카운터를 언제 올려야 서로를 망치지 않을까요?**

서명과 해시의 원리는 [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)에서 다뤘습니다. 여기서는 서명 검사가 이미 켜져 있다고 보고, 그다음에 벌어지는 일을 봅니다.

## 시험대 — 진짜 MCUboot, 가짜 플래시

MCUboot는 MCU에서 많이 쓰는 오픈 소스 부트로더입니다. 플래시에 이미지를 두 벌 둘 자리를 마련합니다. **슬롯 1**(primary)은 실행하는 자리이고, **슬롯 2**(secondary)는 새로 받은 이미지를 놓는 자리입니다. 업데이트할 때는 두 슬롯의 내용을 맞바꿉니다. 이것을 **교체**(swap)라고 하겠습니다. 어디까지 맞바꿨는지, 새 이미지가 확정됐는지는 각 슬롯 끝의 **트레일러**(trailer)에 적습니다.

MCUboot의 판단 코드(bootutil)는 플래시를 읽고 쓰는 함수만 채워 주면 어디서든 돕니다. 그래서 PC의 메모리 배열을 플래시로 삼아 [MCUboot v2.5.0](https://github.com/mcu-tools/mcuboot/tree/725d63c9d5bc1bb572d802e7a768daf504186daf)의 소스를 그대로 연결했습니다. 이 프로그램 `ota.c`가 흉내 내는 것은 다음과 같습니다.

- **플래시**: 4 KB 섹터 16개짜리 슬롯 두 개. 지우지 않은 곳에 다시 쓰거나 8바이트 단위를 어기면 바로 멈춥니다.
- **리셋**: 부팅할 때마다 새 프로세스를 만듭니다. RAM의 내용은 사라지고 플래시와 카운터만 남습니다.
- **전원 차단**: 몇 번째 쓰기나 지우기에서 끊을지 정할 수 있습니다. 그 동작을 시작하지 못한 경우와 절반만 한 경우를 나눠 봅니다.
- **앱**: 이미지 안에 적힌 단어대로 행동합니다. `good`은 스스로 확정하고, `crash`는 죽고, `hang`은 멈춥니다.

되돌리기의 약점까지 보려고 일부러 v2.5.0을 씁니다. 제품에는 뒤에서 볼 문제가 고쳐진 v2.5.2 이상을 쓰세요.

필요한 파일은 [글 끝](#전체-코드)에 있습니다. 한 폴더에 저장하고 다음과 같이 준비합니다. C 컴파일러, Python 3, git만 있으면 됩니다.

```bash
python3 -m venv venv && . venv/bin/activate
pip install cryptography==51.0.1 click==8.5.1 cbor2==6.3.0 intelhex==2.3.0 PyYAML==6.0.5
git clone --depth 1 --branch v2.5.0 https://github.com/mcu-tools/mcuboot.git mcuboot-2.5.0

export IMGTOOL_PYTHON=$PWD/venv/bin/python        # runs MCUboot's signing tool
export MCUBOOT_SOURCE=$PWD/mcuboot-2.5.0
bash images.sh                                    # two test keys, nine signed images

SWAP="-DMCUBOOT_SWAP_USING_MOVE"                  # exchange the slots
COUNTER="-DMCUBOOT_HW_ROLLBACK_PROT"              # refuse old versions with a counter
IDS="-DMCUBOOT_UUID_VID -DMCUBOOT_UUID_CID"       # refuse images for other products
bash build.sh "$MCUBOOT_SOURCE" ota $SWAP $COUNTER $IDS
```

명령은 bash에서 실행합니다. 여기서 만드는 키는 이 시험에만 씁니다. 출력은 macOS 27.2, Apple clang 21.0.0, Python 3.15.3에서 얻었습니다.

이 시험대가 알려 주는 것은 **MCUboot의 판단 순서**입니다. 전원이 떨어지는 동안 플래시 셀이 어중간한 값으로 남는 일, 실제 카운터 저장소가 전원 차단을 견디는지, watchdog이 부트로더 구간까지 덮는지는 보드에서만 알 수 있습니다. 그 항목은 끝의 시험 목록에 모았습니다.

## 정상 업데이트 — 시험 부팅과 확정

먼저 잘되는 경우입니다. 공장에서 1.0.0을 넣고, 2.0.0을 받아 두 번 부팅합니다. 1.0.0의 카운터 값은 1, 2.0.0은 2입니다.

```bash
bash run.sh factory v1.bin boot install v2.bin boot boot
```

```text
== factory v1.bin
== boot
[INF] Image index: 0, Swap type: none
  counter: 0 -> 1
  app 1.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 1.0.0, counter 1
== install v2.bin
== boot
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 2.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 2.0.0, counter 1
== boot
[INF] Image index: 0, Swap type: none
  counter: 1 -> 2
  app 2.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 2.0.0, counter 2
```

`[INF]`는 MCUboot가 찍은 로그이고, 들여쓴 줄은 시험대가 찍은 것입니다. 순서를 따라가 봅니다.

1. `install`은 옛 앱이 하는 일입니다. 새 이미지를 슬롯 2에 쓰고 `boot_set_pending(0)`을 부릅니다. 인자 `0`은 "시험 삼아 한 번"이라는 뜻입니다.
2. 리셋되면 MCUboot가 슬롯 2의 해시, 서명, 카운터를 검사하고 두 슬롯을 교체합니다. 로그의 `Swap type: test`가 이 상태입니다.
3. 새 앱이 자기 상태를 점검한 뒤 `boot_set_confirmed()`를 부릅니다. 이것이 **확정**(confirm)입니다.
4. 다음 리셋에서 MCUboot는 확정된 것을 보고 그대로 실행하며, **이때 비로소 카운터를 2로 올립니다.**

3번과 4번 사이를 눈여겨보세요. 확정된 순간에도 카운터는 아직 1입니다. 왜 한 번 늦게 올리는지는 뒤에서 실패를 만들어 보면 드러납니다.

### 서명이 막는 것

`forged.bin`은 버전과 카운터가 더 높지만 다른 키로 서명한 이미지입니다.

```bash
bash run.sh factory v1.bin boot install forged.bin boot
```

```text
== install forged.bin
== boot
[INF] Image index: 0, Swap type: test
[ERR] Image in the secondary slot is not valid!
  app 1.0.0 starts
```

교체를 시작하기도 전에 거부됩니다. 서명이 막는 것은 여기까지입니다. 회사의 키로 서명한 이미지라면 죽는 것이든 옛것이든 서명 검사는 통과합니다.

## 되돌리기 — 리셋이 있어야 일어난다

이번에는 켜지자마자 죽는 2.0.0을 넣습니다. 앞으로 공장 초기화와 첫 부팅의 출력은 줄입니다.

```bash
bash run.sh factory v1.bin boot install crash.bin boot boot
```

```text
== install crash.bin
== boot
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 2.0.0 starts
  app crashes and resets
  slot 1 holds 2.0.0, counter 1
== boot
[INF] Image index: 0, Swap type: revert
[INF] Starting swap using move algorithm.
  app 1.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 1.0.0, counter 1
```

확정되지 않은 채 리셋되자 `Swap type`이 `revert`로 바뀌고 두 슬롯이 다시 교체되었습니다. 장치는 1.0.0으로 살아났습니다.

### 멈춘 앱은 되돌아가지 않는다

죽는 대신 멈추기만 하면 어떻게 될까요?

```bash
bash run.sh factory v1.bin boot install hang.bin boot
bash run.sh watchdog factory v1.bin boot install hang.bin boot boot
```

```text
  app 2.0.0 starts
  app hangs, nothing resets the chip
  slot 1 holds 2.0.0, counter 1
```

첫 번째 명령은 여기서 끝입니다. 되돌리기는 부트로더가 하는 일이고, 부트로더는 리셋이 있어야 다시 돕니다. 멈춘 앱 아래에서는 아무도 되돌리기를 시작해 주지 않습니다. 두 번째 명령처럼 watchdog이 리셋을 걸어 주면 달라집니다.

```text
  app 2.0.0 starts
  app hangs, watchdog resets the chip
  slot 1 holds 2.0.0, counter 1
== boot
[INF] Image index: 0, Swap type: revert
[INF] Starting swap using move algorithm.
  app 1.0.0 starts
```

그래서 되돌리기를 쓰는 제품에는 watchdog이 꼭 필요합니다. 새 앱이 멈출 수 있는 가장 이른 지점보다 먼저 켜져 있어야 하므로, 앱의 초기화 끝이 아니라 부트로더에서 켜는 편이 안전합니다. MCUboot의 Zephyr 포트는 [`BOOT_WATCHDOG_SETUP_AT_BOOT`](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/zephyr/Kconfig#L1409-L1438)으로 부팅 때 watchdog을 설정합니다. 기본 제한 시간은 5분입니다. 이때부터는 앱이 시간 안에 watchdog을 계속 갱신해야 하고, 갱신을 빠뜨리면 멀쩡한 새 앱도 리셋되어 되돌아갑니다.

### 너무 이른 확정은 되돌리기를 없앤다

`okfirst.bin`은 시작하자마자 확정부터 하고 그다음에 죽습니다. 예제 코드의 확정 호출을 `main()` 첫 줄에 붙여 넣으면 이렇게 됩니다.

```bash
bash run.sh factory v1.bin boot install okfirst.bin boot boot boot
```

```text
  app 2.0.0 starts
  app calls boot_set_confirmed()
  app crashes and resets
  slot 1 holds 2.0.0, counter 1
== boot
[INF] Image index: 0, Swap type: none
  counter: 1 -> 2
  app 2.0.0 starts
  app calls boot_set_confirmed()
  app crashes and resets
  slot 1 holds 2.0.0, counter 2
```

MCUboot는 앱의 말을 믿습니다. 확정되었으니 되돌리지 않고, 카운터까지 올립니다. 이 장치는 끝없이 재부팅합니다. 되돌리기가 켜져 있어도 확정을 언제 하느냐가 틀리면 없는 것과 같습니다.

## 전원이 끊기는 모든 순간

교체는 플래시를 여러 번 지우고 쓰는 일입니다. 이 시험대에서는 백 번이 넘습니다. 그 사이 언제든 배터리가 빠질 수 있습니다. 한 지점씩 골라 끊어 보는 대신, 첫 번째 쓰기부터 마지막 쓰기까지 **모든 지점에서 한 번씩** 끊어 봅니다.

```bash
bash run.sh sweep v1.bin v2.bin sweep v1.bin crash.bin
```

```text
== sweep v1.bin
  not begun: 115 trials, 1.0.0 runs 1, 2.0.0 runs 114, 2.0.0 crashes forever 0, nothing boots 0
  half done: 115 trials, 1.0.0 runs 1, 2.0.0 runs 114, 2.0.0 crashes forever 0, nothing boots 0
== sweep v1.bin
  not begun: 233 trials, 1.0.0 runs 233, 2.0.0 runs 0, 2.0.0 crashes forever 0, nothing boots 0
  half done: 233 trials, 1.0.0 runs 233, 2.0.0 runs 0, 2.0.0 crashes forever 0, nothing boots 0
```

첫 묶음은 정상 이미지, 둘째 묶음은 죽는 이미지입니다. `not begun`은 그 동작을 시작하기 직전에, `half done`은 절반만 쓰고 끊은 경우입니다.

정상 이미지는 115개 지점 가운데 114곳에서 2.0.0으로 끝났습니다. 나머지 하나는 맨 마지막, 앱이 확정을 기록하려는 순간입니다. 기록이 남지 않았으니 되돌아가는 것이 맞습니다. 죽는 이미지는 교체하는 동안이든 되돌리는 동안이든 233곳 모두에서 1.0.0으로 돌아왔습니다. 켜지지 않는 장치는 없었습니다. MCUboot가 한 단계를 마칠 때마다 트레일러에 적어 두고, 다음 부팅에서 그 자리부터 이어 하기 때문입니다.

### 두 번 끊기면

배터리가 거의 빈 장치는 다시 켜지다 또 꺼집니다. `sweep2`는 한 번 끊은 뒤 이어진 부팅에서 같은 방식으로 다시 한번 끊는 모든 지점을 돌립니다. 10분쯤 걸립니다.

```bash
bash run.sh sweep2 v1.bin crash.bin
```

```text
  not begun: 27868 trials, 1.0.0 runs 27868, 2.0.0 runs 0, 2.0.0 crashes forever 0, nothing boots 0
  half done: 27640 trials, 1.0.0 runs 27636, 2.0.0 runs 0, 2.0.0 crashes forever 4, nothing boots 0
```

55,508가지 가운데 4가지가 죽는 2.0.0에 남았습니다. 네 가지 모두 118번째 쓰기가 절반에서 끊긴 뒤에 나왔습니다. 되돌리기를 시작하면서 슬롯 2의 트레일러에 16바이트짜리 표식을 쓰는 순간입니다. 8바이트만 남은 표식은 읽을 수 없고, 다음 부팅이 슬롯 1의 트레일러를 지우고 다시 쓰는 사이에 또 끊기면 "되돌리는 중"이라는 기록이 두 곳 모두에서 사라집니다. MCUboot는 평소의 부팅으로 여기고 2.0.0을 실행합니다. 이 문제는 [이슈 #3009](https://github.com/mcu-tools/mcuboot/issues/3009)로 보고되어 [v2.5.1](https://docs.mcuboot.com/release-notes.html)에서 고쳐졌습니다.

교체 방식도 결과를 바꿉니다. 두 슬롯을 맞바꾸려면 섹터 하나를 잠시 비켜 둘 자리가 필요합니다. scratch는 그 자리를 따로 둔 파티션이고, move와 offset은 슬롯 안에 남겨 둔 섹터 하나를 씁니다. 위의 결과는 `MCUBOOT_SWAP_USING_MOVE`의 것입니다. MCUboot의 Zephyr 포트는 따로 정하지 않고 scratch 파티션도 없으면 대부분 [swap using offset](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/zephyr/Kconfig#L577-L601)을 고릅니다. 이 방식으로 빌드하면 한 번 끊기는 경우는 167곳 모두 1.0.0으로 돌아왔지만, 두 번 끊기는 28,905가지 가운데 4가지는 2.0.0에 남고 2가지는 MCUboot가 `assert`에 걸려 아무것도 부팅하지 못했습니다. 아래는 `assert`에 걸리는 조합입니다. 숫자는 설치한 뒤부터 센 쓰기와 지우기의 번호입니다. 99번째는 되돌리는 도중이고, 106번째는 그것을 이어 하는 부팅입니다.

```bash
bash build.sh "$MCUBOOT_SOURCE" ota-offset -DMCUBOOT_SWAP_USING_OFFSET $COUNTER $IDS
OTA=./ota-offset bash run.sh factory v1.bin boot install crash.bin cut 99 boot boot cut 106 boot boot
```

```text
...
  power fails at flash operation 99
...
  power fails at flash operation 106
...
[INF] Image index: 0, Swap type: revert
Assertion failed: (rc == 0), function boot_swap_image, file loader.c, line 1117.
  MCUboot stops on an assert
```

이것도 [이슈 #3010](https://github.com/mcu-tools/mcuboot/issues/3010)으로 보고되어 v2.5.1에서 고쳐졌습니다. v2.5.2의 소스([커밋 d7a6b3d9](https://github.com/mcu-tools/mcuboot/tree/d7a6b3d9f4e3c3781c27bf7b6c401fff9c6d4b46))로 `sweep2`를 다시 돌리면 두 방식 모두 전부 1.0.0으로 돌아옵니다.

드문 조합이지만 수만 대를 배포하면 드문 일도 일어납니다. 먼저 부트로더를 v2.5.2 이상으로 올립니다. 이미 판 장치의 부트로더를 바꿀 수 없거나 배터리로 도는 제품이라면 잔량이 충분할 때만 교체를 시작하고, 슬롯이 모두 못 쓰게 된 장치를 살릴 복구 경로(시리얼 복구, 공장 이미지)를 따로 둡니다. Linux 보드의 복구 파티션과 USB 복구는 [BSP Ch 18](/blog/embedded/bsp/chapter18-ota-recovery#recovery에-무엇을-넣나)에 있습니다.

## 옛 버전 거부 — 진짜 서명이 붙은 옛 이미지

이제 두 번째 길입니다. 2.0.0이 확정되고 카운터가 2가 된 장치에 1.0.0을 넣습니다.

```bash
bash run.sh factory v1.bin boot install v2.bin boot boot install v1.bin boot
```

```text
== install v1.bin
== boot
[INF] Image index: 0, Swap type: test
[ERR] Image security counter value 1 lower than monotonic value 2
[ERR] Image in the secondary slot is not valid!
  app 2.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 2.0.0, counter 2
```

서명은 맞지만 이미지의 카운터 1이 장치의 2보다 낮아 거부되었습니다. 카운터는 버전 번호와 별개입니다. 버전이 더 낮은 `same.bin`(1.5.0, 카운터 2)을 넣으면 받아들입니다.

```bash
bash run.sh factory v1.bin boot install v2.bin boot boot install same.bin boot
```

```text
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 1.5.0 starts
```

덕분에 기능 문제로 한 단계 내려가는 길은 열어 두고, 취약점이 있는 버전만 막을 수 있습니다. 그래서 카운터는 릴리스마다가 아니라 **옛 이미지를 다시 쓰면 안 되는 릴리스에서만** 올립니다([MCUboot 설계 문서](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/docs/design.md#L1415-L1435)).

### 확정한 뒤 한 번 더 리셋해야 닫힌다

카운터는 확정한 다음 부팅에서 올라간다고 했습니다. 그 사이에 옛 이미지가 들어오면 어떻게 될까요? 앞의 명령에서 `boot` 하나를 뺍니다.

```bash
bash run.sh factory v1.bin boot install v2.bin boot install v1.bin boot
```

```text
== install v1.bin
== boot
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 1.0.0 starts
  app calls boot_set_confirmed()
  slot 1 holds 1.0.0, counter 1
```

2.0.0이 확정됐는데도 1.0.0이 들어갔습니다. 몇 달씩 켜 두는 장치라면 그동안 문이 열려 있는 셈입니다. 보안 업데이트에서는 확정한 뒤 적당한 때에 **한 번 더 리셋**하도록 앱을 만들고, 서버는 그 리셋까지 끝난 장치를 "완료"로 셉니다.

### 카운터가 없을 때 — 버전만 비교하기

신뢰할 수 있는 카운터 저장소가 없으면 `MCUBOOT_DOWNGRADE_PREVENTION`으로 두 슬롯의 버전을 비교할 수 있습니다. v2.5.0의 설계 문서는 덮어쓰기 방식에서만 된다고 적고 있지만, 코드에서는 [교체 방식에서도 동작합니다](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/bootutil/src/loader.c#L1638-L1680).

```bash
VERSION="-DMCUBOOT_DOWNGRADE_PREVENTION -DMCUBOOT_DOWNGRADE_PREVENTION_SECURITY_COUNTER=0"
bash build.sh "$MCUBOOT_SOURCE" ota-version $SWAP $VERSION
OTA=./ota-version bash run.sh factory v2.bin boot install v1.bin boot
```

```text
[INF] Image index: 0, Swap type: test
[INF] Image 0 in slot 1 erased due to downgrade prevention
  app 2.0.0 starts
```

로그의 `slot 1`은 0부터 센 번호라서 이 글의 슬롯 2입니다. 옛 버전은 거부하고 슬롯 2를 지웁니다.

이 방식에는 한계가 있습니다. 비교 기준이 슬롯 1의 이미지이므로, 디버그 포트로 슬롯 1을 직접 옛 이미지로 바꾸면 기준도 함께 내려갑니다. 카운터를 플래시 밖의 신뢰할 수 있는 곳에 두는 이유입니다.

## 카운터를 먼저 올리면

카운터를 올리는 때가 틀리면 옛 버전 거부가 되돌리기를 막습니다. `count.bin`은 새 앱이 시작하자마자 스스로 카운터를 2로 올리고, 자체 검사에서 죽습니다. "보안 업데이트니까 빨리 올리자"는 생각에서 나올 만한 순서입니다.

```bash
bash run.sh factory v1.bin boot install count.bin boot boot
```

```text
== install count.bin
== boot
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 2.0.0 starts
  app raises the counter before its self-test
  counter: 1 -> 2
  app crashes and resets
  slot 1 holds 2.0.0, counter 2
== boot
[INF] Image index: 0, Swap type: revert
[ERR] Image security counter value 1 lower than monotonic value 2
[ERR] Image in the secondary slot is not valid!
  app 2.0.0 starts
  app raises the counter before its self-test
  app crashes and resets
  slot 1 holds 2.0.0, counter 2
```

MCUboot는 되돌리려고 했습니다(`revert`). 그런데 돌아갈 1.0.0의 카운터가 1이라 옛 버전으로 거부되고, 슬롯 2는 지워집니다. 남은 것은 죽는 2.0.0뿐입니다. 서명도, 되돌리기도, 옛 버전 거부도 모두 제대로 동작했는데 장치를 잃었습니다.

아래 그림은 지금까지의 세 경우입니다. 가운데 '첫 부팅 뒤'의 카운터만 비교해 보세요. 1이면 되돌아갈 수 있고, 2이면 1.0.0이 거부됩니다.

![세 가지 업데이트에서 슬롯과 카운터의 변화. 정상 이미지는 첫 부팅 뒤 카운터가 1로 남고 둘째 부팅에서 2가 된다. 죽는 이미지는 카운터가 1이라 1.0.0으로 되돌아간다. 카운터를 먼저 올리는 이미지는 첫 부팅에 2가 되어 1.0.0이 거부되고 죽는 2.0.0만 남는다](/images/blog/embedded-security/diagrams/ch06-three-updates.svg)

### 부트로더도 이 순서를 틀린 적이 있다

앱만 조심하면 되는 일도 아닙니다. 같은 시험을 MCUboot v2.1.0(2024년 5월)으로 돌려 봅니다.

```bash
git clone --depth 1 --branch v2.1.0 https://github.com/mcu-tools/mcuboot.git mcuboot-2.1.0
bash build.sh mcuboot-2.1.0 ota-2.1.0 $SWAP $COUNTER
OTA=./ota-2.1.0 bash run.sh sweep v1.bin crash.bin
OTA=./ota-2.1.0 bash run.sh factory v1.bin boot install crash.bin cut 60 boot boot boot
```

```text
  not begun: 233 trials, 1.0.0 runs 130, 2.0.0 runs 0, 2.0.0 crashes forever 103, nothing boots 0
  half done: 233 trials, 1.0.0 runs 129, 2.0.0 runs 0, 2.0.0 crashes forever 104, nothing boots 0
...
== cut 60
== boot
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  power fails at flash operation 60
  slot 1 holds 2.0.0, counter 1
== boot
[INF] Starting swap using move algorithm.
  counter: 1 -> 2
  app 2.0.0 starts
  app crashes and resets
  slot 1 holds 2.0.0, counter 2
== boot
[INF] Image index: 0, Swap type: revert
[ERR] Image in the secondary slot is not valid!
  app 2.0.0 starts
```

교체 도중 전원이 한 번 끊기기만 해도 233곳 가운데 100곳 넘게 되돌리기가 사라집니다. v2.1.0은 "교체할 것이 없으면(NONE) 카운터를 올린다"고만 [판단했습니다](https://github.com/mcu-tools/mcuboot/blob/9c99326b9756dbcc35b524636d99ed5f3e6cb29b/boot/bootutil/src/loader.c#L1988-L2016). 끊긴 교체를 이어서 마치면 상태가 NONE이 되므로, 확정되지 않은 이미지인데도 카운터가 올라갔습니다. v2.2.0이 [이 문제를 고쳤고](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/docs/release-notes.md?plain=1#L683-L684), 같은 시험에서 233곳 모두 1.0.0으로 돌아옵니다. v2.5.0의 조건은 이렇습니다.

```c
/* boot/bootutil/src/loader.c, line 1601 */
if (swap_state.magic != BOOT_MAGIC_GOOD || swap_state.image_ok == BOOT_FLAG_SET) {
    rc = boot_update_security_counter(state, BOOT_SLOT_PRIMARY, BOOT_SLOT_PRIMARY);
```

앞쪽은 교체한 적이 없는 이미지, 뒤쪽은 확정된 이미지입니다. 상태를 추측하지 않고 트레일러에 적힌 확정 기록을 직접 봅니다.

### 순서를 한 장으로

![부트로더의 네 상태. 옛 이미지 실행(카운터 1)에서 test로 설치하고 리셋하면 새 이미지 시험 중이 된다. 확정 없이 리셋하면 되돌아가고, 자체 검사를 통과해 확정을 기록하면 새 이미지 확정이 된다. 그다음 리셋에서 부트로더가 카운터를 2로 올린다](/images/blog/embedded-security/diagrams/ch06-counter-states.svg)

규칙은 하나입니다. **카운터는 확정된 이미지로 다시 부팅했을 때, 부트로더만 올립니다.** 카운터가 오르는 순간 옛 이미지로 돌아가는 다리가 끊기기 때문입니다. 자기 부트로더를 직접 만든다면 이 순서부터 시험하세요.

앱에는 카운터를 올리는 함수를 아예 넣지 않습니다. 이것으로 실수는 막을 수 있습니다. 공격받은 앱까지 막으려면 앱이 그 저장소에 쓰지 못하게 하드웨어로 나눕니다.

## 업데이트 방식마다 되돌리기가 다르다

방금 본 순서는 교체 방식의 것입니다. MCUboot는 다른 방식도 지원하고, 되돌리기가 없는 것도 있습니다.

| 방식 | 되돌리기 | 카운터가 오르는 때 | 고를 때 볼 것 |
|------|------|------|------|
| 교체(move, offset, scratch) | 있음 | 확정한 다음 부팅 | 교체 시간, 플래시 수명, 전원 차단 |
| 교체, 처음부터 확정(`boot_set_pending(1)`) | 없음 | 교체 직후 | 되돌아갈 이유가 없는 경우에만 |
| 덮어쓰기(`MCUBOOT_OVERWRITE_ONLY`) | 없음 | 복사 직후 | 빠르고 단순하지만 새 이미지가 죽으면 끝 |
| 제자리 실행(direct-XIP) | `MCUBOOT_DIRECT_XIP_REVERT`를 켜야 있음 | 켜면 확정한 다음 부팅, 끄면 새 이미지의 첫 부팅 | 슬롯마다 주소가 달라 이미지를 따로 빌드 |

덮어쓰기 방식으로 죽는 이미지를 넣으면 전원을 끊지 않아도 죽는 2.0.0에 남습니다.

```bash
bash build.sh "$MCUBOOT_SOURCE" ota-overwrite -DMCUBOOT_OVERWRITE_ONLY $COUNTER $IDS
OTA=./ota-overwrite bash run.sh factory v1.bin boot install crash.bin boot boot
```

```text
[INF] Image index: 0, Swap type: test
[INF] Image 0 upgrade secondary slot -> primary slot
[INF] Erasing the primary slot
[INF] Image 0 copying the secondary slot to the primary slot: 0x10000 bytes
  counter: 1 -> 2
  app 2.0.0 starts
  app crashes and resets
  slot 1 holds 2.0.0, counter 2
== boot
[INF] Image index: 0, Swap type: none
  app 2.0.0 starts
  app crashes and resets
```

`test`로 설치했는데도 되돌아가지 않습니다. 앱 코드가 같아도 부트로더의 빌드 옵션 하나로 안전망이 사라집니다. 자기 보드가 어느 방식인지 부트로더의 설정 파일에서 확인하세요. 제자리 실행에서 되돌리기를 쓰려면 이미지를 서명할 때 [`--pad`로 트레일러까지](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/docs/design.md#L508-L545) 넣어야 합니다.

## 다른 제품용 이미지

회사가 제품 A와 B의 펌웨어를 같은 키로 서명한다면, B의 이미지는 A에서도 서명 검사를 통과합니다. 실수로 잘못 배포해도, 누가 일부러 넣어도 마찬가지입니다. 제품을 확인하는 옵션(`$IDS`)을 빼고 빌드해 봅니다.

```bash
bash build.sh "$MCUBOOT_SOURCE" ota-noid $SWAP $COUNTER
OTA=./ota-noid bash run.sh factory v1.bin boot install board-b.bin boot
bash run.sh factory v1.bin boot install board-b.bin boot
```

```text
[INF] Image index: 0, Swap type: test
[INF] Starting swap using move algorithm.
  app 3.0.0 starts
...
[INF] Image index: 0, Swap type: test
[ERR] Image in the secondary slot is not valid!
  app 1.0.0 starts
```

옵션이 없으면 다른 보드의 3.0.0이 실행됩니다. 실물이라면 핀 배치도 클록도 다른 코드가 도는 것입니다. 옵션을 켠 두 번째 명령에서는 거부됩니다.

MCUboot v2.5.0은 이미지에 제조사 ID(VID)와 제품군 ID(CID)를 넣고 부트로더가 비교하게 할 수 있습니다. 서명할 때 `--vid example.com --cid board-a`를 주고, 부트로더는 `MCUBOOT_UUID_VID`와 `MCUBOOT_UUID_CID`를 켜고 [비교 함수](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/bootutil/include/bootutil/mcuboot_uuid.h)를 채웁니다. 한번 켜면 ID가 없는 이미지도 거부하므로, 이미 판 제품에 도입할 때는 새 이미지부터 ID를 넣어 두어야 합니다. 이 기능은 v2.3.0부터 있습니다. 그 전 버전을 쓴다면 제품마다 서명 키를 따로 둡니다.

업데이트 설명서(manifest)에 담을 정보를 정리한 RFC 9124도 어느 제품용인지 적은 값은 [반드시 인증된 범위에 있어야 한다](https://www.rfc-editor.org/rfc/rfc9124.html#section-4.3.10)고 요구합니다. 파일 이름이나 서버의 분류만으로는 부족합니다.

## 이미지 안에는 무엇이 있나

지금까지의 판단은 모두 이미지에 적힌 값으로 이루어졌습니다. 작은 이미지를 하나 서명해서 열어 봅니다.

```bash title="mcuboot-fixture-sign.sh"
"$IMGTOOL_PYTHON" "$MCUBOOT_SOURCE/scripts/imgtool.py" sign \
  --key test.pem --align 4 --version 1.2.3 \
  --header-size 0x200 --pad-header --slot-size 0x2000 \
  --security-counter 5 payload.bin signed.bin
```

```bash
head -c 1024 /dev/urandom > payload.bin
bash mcuboot-fixture-sign.sh
"$IMGTOOL_PYTHON" "$MCUBOOT_SOURCE/scripts/imgtool.py" dumpinfo signed.bin
```

```text
#### Image header (offset: 0x0) ############################
magic:              0x96f3b83d
hdr_size:           0x200
protected_tlv_size: 0xc
img_size:           0x400
version:            1.2.3+0
#### Protected TLV area (offset: 0x600) ####################
magic:     0x6908
area size: 0xc
        type: SEC_CNT (0x50)
        len:  0x4
        data: 0x05 0x00 0x00 0x00
#### TLV area (offset: 0x60c) ##############################
magic:     0x6907
area size: 0x98
        type: SHA256 (0x10)     len:  0x20
        type: KEYHASH (0x1)     len:  0x20
        type: ECDSASIG (0x22)   len:  0x48
```

일부 줄은 줄이고 합쳤습니다. 이미지는 헤더, 본문, 꼬리표 묶음 두 개의 순서로 놓입니다. 꼬리표는 종류(type), 길이(length), 값(value)을 차례로 적는 **TLV** 형식입니다. 카운터의 12바이트는 묶음의 머리 4바이트, 종류와 길이 4바이트, 값 4바이트입니다.

두 묶음의 차이가 중요합니다. 앞의 보호된(protected) 묶음은 해시 계산에 들어갑니다. 서명은 그 해시에 하므로, 서명된 뒤에는 카운터를 5에서 9로 고쳐 쓸 수 없습니다. 뒤의 묶음은 해시와 서명 자신이라 해시 범위 밖에 있습니다. ECDSA 서명의 길이는 서명할 때마다 [조금씩 다를 수 있습니다](/blog/embedded/embedded-security/chapter02-secure-boot).

문제를 조사할 때 자주 보는 값만 모으면 이렇습니다([v2.5.0 `image.h`](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/bootutil/include/bootutil/image.h#L49-L147)).

| 값 | 뜻 | 보호된 묶음 |
|------|------|:---:|
| `0x96f3b83d` | 이미지 헤더의 시작. 헤더 구조체는 32바이트이고 나머지는 채움 | |
| `0x6908` / `0x6907` | 보호된 묶음 / 일반 묶음의 시작 | |
| `0x01` | 어느 공개 키로 확인할지 알려 주는 키 해시 | |
| `0x10` | SHA-256 해시 | |
| `0x20`, `0x23` | RSA-2048, RSA-3072 서명(PSS) | |
| `0x22`, `0x24` | ECDSA, Ed25519 서명 | |
| `0x30`~`0x34` | 암호화한 이미지의 키 | |
| `0x40` | 다른 이미지의 최소 버전 요구 | ○ |
| `0x50` | 카운터(security counter) | ○ |
| `0x74`, `0x75` | 제조사 ID, 제품군 ID | ○ |

### 키를 빠뜨린 verify는 서명을 보지 않는다

빌드 서버에서는 배포 직전에 `imgtool verify`로 한 번 더 확인하곤 합니다. `verify.sh`로 정상 파일과 손댄 파일들을 넣어 봅니다. 맨 앞의 숫자는 종료 코드이고 0이 통과입니다.

```bash
bash verify.sh
```

```text
0  --key test.pem signed.bin          Image was correctly validated
0  signed.bin                         Image was correctly validated
1  --key other.pem signed.bin         No signature found for the given key
1  --key test.pem bad-body.bin        Image has an invalid hash
1  --key test.pem bad-counter.bin     Image has an invalid hash
1  --key test.pem bad-signature.bin   No signature found for the given key
0  bad-signature.bin                  Image was correctly validated
1  --key test.pem bad-magic.bin       Invalid image magic; is this an MCUboot image?
0  --key test.pem low.bin             Image was correctly validated
0  --key test.pem other-board.bin     Image was correctly validated
```

일곱째 줄은 **서명이 깨진 파일**인데도 통과했습니다. `--key`를 주지 않으면 `imgtool`은 해시만 맞춰 보고 "correctly validated"라고 말합니다. 해시는 누구나 다시 계산할 수 있으므로 출처를 확인한 것이 아닙니다. 빌드 서버의 명령에 `--key`가 있는지 지금 확인해 보세요.

마지막 두 줄은 카운터가 낮은 이미지와 다른 보드용 이미지입니다. 둘 다 통과하는 것이 맞습니다. 도구는 어느 장치에 들어갈지 모르기 때문입니다. 이 두 가지는 장치의 부트로더만 판단할 수 있고, 배포 서버가 미리 거르려면 장치의 현재 카운터와 제품군을 알고 있어야 합니다.

## 제품에서 정할 것

### 업데이트의 일곱 단계

이제 한 번의 업데이트를 처음부터 끝까지 늘어놓고, 단계마다 무엇이 지키는지 적을 수 있습니다.

| 단계 | 확인할 것 | 지키는 것 | 빠지면 |
|------|------|------|------|
| 1. 빌드와 서명 | 승인한 소스, 제품군 ID, 카운터 값 | 서명 절차, `imgtool verify --key` | 잘못된 이미지에 진짜 서명이 붙음 |
| 2. 내려받기 | 서버 신원, 장치에 맞는 제품과 버전 | TLS, 서버의 배포 규칙 | 엉뚱한 파일로 대역폭과 배터리를 낭비 |
| 3. 저장 | 빈 슬롯의 크기, 중단된 쓰기 | 옛 앱 | 반쪽 이미지. 다음 단계에서 걸러짐 |
| 4. 검증 | 서명, 카운터, 제품군 | 부트로더 | 위조, 옛 버전, 다른 제품용이 실행됨 |
| 5. 시험 부팅 | 새 앱이 할 일을 하는가 | 자체 검사, watchdog | 멈춘 채 방치됨 |
| 6. 확정과 카운터 | 확정 뒤 리셋, 카운터 증가 | 앱은 확정만, 부트로더가 카운터 | 되돌리기가 막히거나 옛 버전이 열림 |
| 7. 복구와 운영 | 실패 이유와 현재 버전 보고, 두 슬롯이 모두 못 쓰게 된 장치 | 복구 경로, 배포 중지 | 고장 난 장치를 늦게 알아챔 |

### 언제 확정할까

확정이 이르면 되돌리기가 사라지고, 너무 늦으면 멀쩡한 장치가 우연한 리셋으로 되돌아갑니다. 다음 순서로 정합니다.

1. **다음 업데이트를 받을 수 있는가**를 첫 조건으로 둡니다. 네트워크에 붙고 업데이트 서버와 말이 통하면, 나머지 버그는 다음 업데이트로 고칠 수 있습니다.
2. 제품의 핵심 기능을 하나 더합니다. 온도계라면 센서값을 한 번 읽는 것입니다.
3. 시간 제한을 둡니다. 정한 시간 안에 조건을 채우지 못하면 앱이 스스로 리셋해 되돌리기를 부릅니다.
4. 서버 장애와 새 이미지의 고장을 구분합니다. 서버가 죽은 날 모든 장치가 한꺼번에 되돌아가지 않도록, 서버에 닿지 못했을 때 몇 번 더 시도할지 정합니다.
5. 확정한 뒤 한가한 때에 한 번 더 리셋해 카운터를 올립니다.

### 카운터는 어디에 두고 언제 올릴까

카운터가 앱도 쓸 수 있는 플래시에 있으면 공격자가 되돌려 쓸 수 있습니다. 앱이 값을 되돌릴 수 없는 저장소(OTP, eMMC의 RPMB, TrustZone 안쪽에서만 쓸 수 있는 저장소)가 필요합니다. [TF-M 문서](https://trustedfirmware-m.readthedocs.io/en/latest/design_docs/booting/secure_boot_rollback_protection.html)는 이런 카운터가 오르기만 하고, 넘쳐도 0으로 돌아가지 않으며, 전원이 꺼져도 남아야 한다고 정리합니다. [Ch 5](/blog/embedded/embedded-security/chapter05-tee)의 보안 저장소는 RPMB를 켰거나 플랫폼이 되돌릴 수 없는 카운터를 구현했을 때만 후보가 됩니다. 장치 고유 키(HUK)도 채워져 있어야 합니다. 둘 다 없는 기본 빌드는 전체를 옛 상태로 되돌려도 알아채지 못합니다. 보호가 있어도 객체 파일을 지우면 두 번째 읽기부터 "없음"이 되므로, 값이 없을 때 0으로 새로 만들지 않습니다.

MCUboot는 `boot_nv_security_counter_get()`과 `boot_nv_security_counter_update()`라는 이름만 정하고 구현은 포트에 맡깁니다. 자기 부트로더의 소스에서 이 두 이름을 찾아보세요. 구현이 비어 있는지 꼭 확인해야 합니다. MCUboot 저장소의 Cypress 포트가 좋은 예입니다. 읽기 함수는 [언제나 30을 돌려주고 쓰기 함수는 아무것도 하지 않습니다](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/cypress/MCUBootApp/cy_security_cnt.c#L27-L45). 옵션을 켰고 빌드도 되지만, 카운터 31을 배포한 뒤에도 30짜리 이미지를 계속 받아들입니다. 이를 고치자는 [PR #2795](https://github.com/mcu-tools/mcuboot/pull/2795)가 열려 있습니다.

OTP는 올릴 수 있는 횟수가 정해져 있습니다. 제품 수명 동안의 보안 릴리스 수보다 넉넉한지 계산하고, 다 쓴 뒤에 어떻게 할지도 정합니다. Zephyr 포트의 [`MCUBOOT_HW_DOWNGRADE_PREVENTION_COUNTER_LIMITED`](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/zephyr/Kconfig#L1222-L1231)는 더 올릴 수 없으면 업데이트를 시작하기 전에 거부합니다.

### 데이터는 되돌아가지 않는다

되돌리기는 이미지만 되돌립니다. 새 앱이 설정 영역을 새 형식으로 바꿔 놓고 죽으면, 돌아온 옛 앱은 읽을 수 없는 데이터를 만납니다. 그래서 **데이터 변환은 확정한 뒤에** 합니다. 확정 전에 꼭 필요하면 원본을 남기고 사본을 바꾸거나, 옛 앱도 읽을 수 있게 항목을 더하기만 합니다. 형식에 버전을 붙이는 방법은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

## 순서 바깥에서 지킬 것

여기부터는 카운터의 순서와 따로 정하는 일입니다. 이미 정해 둔 제품이라면 [증상표](#증상에서-원인으로)로 건너뛰어도 됩니다.

### TLS는 서명을 대신하지 않는다

TLS는 내려받는 동안 상대 서버가 맞는지 확인하고 내용을 숨깁니다. 이미지가 플래시에 앉고 나면 TLS는 끝난 일이고, 부트로더는 서명만 봅니다. 반대로 서명만 있으면 이미지는 지키지만, 어떤 장치가 무엇을 받는지는 드러납니다. 그래서 둘 다 씁니다.

서버를 믿는 방법은 둘입니다. **CA(Certificate Authority, 인증 기관)를 믿는 방식**은 그 CA가 발급한 인증서면 모두 받으므로 서버 인증서를 바꾸기 쉽습니다. **고정**(pinning)은 특정 인증서나 공개 키만 받으므로 다른 CA가 잘못 발급한 인증서를 막지만, 그 키를 잃으면 장치가 서버에 붙지 못합니다. 고정한다면 예비 키를 처음부터 함께 넣습니다. 어느 쪽이든 인증서의 이름이 접속하려는 서버와 같은지([RFC 9525](https://www.rfc-editor.org/rfc/rfc9525.html)), 유효 기간이 맞는지, 폐기된 인증서를 어떻게 알아챌지 정합니다. 시계가 없는 장치는 부팅 직후의 시각부터 정해야 유효 기간을 볼 수 있습니다.

### 서명 키는 어디에 두나

장치에는 **공개 키**만 들어갑니다. 장치 한 대를 뜯어 공개 키를 읽어도 새 이미지에 서명할 수는 없습니다. 지켜야 할 것은 회사에 있는 **개인 키**이고, 이것이 새면 앞의 모든 검사가 공격자의 이미지를 통과시킵니다. 장치마다 하나씩 넣는 신원 확인용 키와도 구분합니다. 그 키가 새면 한 대의 문제로 끝납니다.

- 개인 키는 HSM(Hardware Security Module)이나 네트워크에서 떼어 놓은 서명 장비에 둡니다. 빌드 서버는 서명을 요청할 뿐 키 파일을 갖지 않습니다. 구성 방법은 [BSP Ch 20](/blog/embedded/bsp/chapter20-production#서명-키를-꺼낼-수-없게-둔다)에 있습니다.
- 개발용 키와 양산용 키를 나누고, 양산 부트로더에는 개발용 공개 키를 넣지 않습니다.
- 누가 언제 어떤 이미지에 서명했는지 기록을 남깁니다.
- 키를 바꿀 길을 출고 전에 만듭니다. MCUboot는 [공개 키를 여러 개](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/boot/bootutil/src/bootutil_find_key.c#L56-L80) 품고 이미지의 키 해시로 맞는 것을 고릅니다. 예비 공개 키를 미리 넣어 두면 새 키로 서명을 옮길 수 있습니다. 다만 샌 키를 부트로더에서 빼려면 부트로더 자체를 바꿔야 하므로, 부트로더를 갱신할 수 있는지도 함께 정합니다.

RFC 9124는 장치의 신뢰 기준(trust anchor)을 바꾸기가 어렵고 위험하므로, 실제 서명에는 거기서 위임받은 키를 쓰고 때때로 바꾸라고 [권합니다](https://www.rfc-editor.org/rfc/rfc9124.html#section-4.3.18).

### 바뀐 부분만 보내기(delta)

이미지 전체 대신 옛 이미지와의 차이만 보내면 통신량이 줄어듭니다. 대신 정확히 그 옛 이미지 위에서만 맞습니다. RFC 9124는 차이만 보낼 때 [바탕 이미지의 해시를 적고 그 값도 인증하라](https://www.rfc-editor.org/rfc/rfc9124.html#section-4.3.9)고 요구합니다. 정할 순서는 이렇습니다.

1. 장치의 현재 이미지 해시가 바탕과 같은지 먼저 봅니다. 다르면 전체 이미지를 받습니다.
2. 결과는 슬롯 2에 만듭니다. 실행 중인 이미지를 그 자리에서 고치지 않습니다.
3. 풀린 크기의 상한을 정하고, 넘으면 멈춥니다. 압축된 작은 파일이 슬롯보다 크게 풀릴 수 있습니다.
4. **완성된 이미지**를 부트로더가 평소처럼 검증합니다. 차이 파일의 서명만 확인하고 끝내지 않습니다.

## Linux 장치라면 누가 맡나

Linux 장치에서는 한 프로그램이 다 하지 않습니다. 같은 역할을 부트로더, 설치 프로그램, 서버가 나눠 맡습니다.

| 역할 | MCU | Linux 장치 |
|------|------|------|
| 이미지 확인 | MCUboot | 설치 프로그램이 업데이트 파일을, 부트로더가 [커널을](/blog/embedded/bootloader/chapter16-verified-boot) |
| 슬롯 고르기, 되돌리기 | MCUboot. 확정 없이 한 번 리셋되면 되돌아감 | [U-Boot의 시도 횟수](/blog/embedded/bootloader/chapter17-ab-update). 정한 횟수를 다 쓰면 되돌아감 |
| 확정 | 앱의 `boot_set_confirmed()` | 업데이트 프로그램이나 systemd 서비스 |
| 옛 버전 거부 | 카운터 | [TF-A의 카운터](/blog/embedded/bootloader/chapter27-chain-of-trust), 설치 프로그램의 버전 비교 |
| 배포와 현황 | 직접 만든 서버 | Mender 서버, hawkBit 등 |

**SWUpdate**는 장치 안에서 설치를 맡습니다. 업데이트 파일은 여러 이미지를 cpio로 묶은 것이고, 서명은 설명 파일 `sw-description`에 합니다. 그 안에 이미지마다 해시가 있어서, 각각 진짜 서명이 붙은 서로 다른 릴리스의 이미지를 [섞어 넣는 일을 막습니다](https://sbabic.github.io/swupdate/2025.12/signed_images.html). 옛 버전은 [`-N` 옵션](https://sbabic.github.io/swupdate/2025.12/swupdate.html)이나 설정 파일의 [`no-downgrading`](https://sbabic.github.io/swupdate/2025.12/sw-description.html)으로 거부합니다. 실제로 서명하고 설치하는 과정은 [Bootloader Ch 20](/blog/embedded/bootloader/chapter20-rauc-swupdate)에 있습니다.

**Mender**는 서버와 장치의 클라이언트를 함께 제공합니다. 새 파티션으로 부팅한 뒤 클라이언트가 확정(commit)하고, 그 전에 재부팅되면 부트로더가 [옛 파티션으로 돌아갑니다](https://docs.mender.io/3.7/overview/introduction). 업데이트 파일에는 [맞는 장치 종류](https://docs.mender.io/3.7/overview/artifact)가 적혀 있습니다. 확정 직전에 돌릴 검사는 [`ArtifactCommit_Enter` 스크립트](https://docs.mender.io/3.7/artifact-creation/state-scripts)에 넣습니다.

이름은 달라도 질문은 같습니다. 멈춘 새 이미지를 누가 리셋하는지, 누가 언제 확정하는지, 옛 버전을 무엇과 비교하는지입니다. 루트 파일시스템을 읽기 전용으로 두면 실수로 바뀌는 일은 줄지만, [내용이 진짜인지는 서명이 따로 확인해야 합니다](/blog/embedded/buildroot/chapter08-filesystems).

## 증상에서 원인으로

| 증상 | 먼저 볼 것 | 흔한 원인 |
|------|------|------|
| 업데이트했는데 옛 버전으로 돌아와 있음 | 로그의 `Swap type: revert` | 확정하지 않았거나, 확정 전에 다른 이유로 리셋됨 |
| 업데이트했는데 아무 일도 없음. `not valid!` | 바로 앞줄의 카운터 메시지 | 있으면 카운터가 낮음. 없으면 서명 키, 제품군 ID, 빠진 카운터를 차례로 확인. 이 메시지는 v2.3.0부터 나오므로 그 전 버전은 카운터도 직접 비교 |
| 새 버전이 끝없이 재부팅 | 첫 부팅에서 확정했는지, 카운터가 올랐는지 | 너무 이른 확정, 확정 전에 오른 카운터, 덮어쓰기 방식 |
| 화면이 멈춘 채 되돌아가지 않음 | watchdog이 켜진 시점 | 리셋이 없음 |
| 되돌아왔는데 앱이 설정을 못 읽음 | 데이터 형식의 버전 | 확정 전에 데이터를 변환함 |
| 옛 버전이 설치됨 | 장치의 카운터 값, 두 이미지의 카운터 값 | 확정 뒤 리셋하지 않음, 같은 카운터, 비어 있는 저장소 함수 |
| 빌드 서버는 통과, 장치는 거부 | `imgtool verify`에 `--key`가 있는지 | 다른 키로 서명했는데 해시만 확인함 |
| 전원 불안정 뒤 아무것도 부팅하지 않음 | 시리얼 로그의 `assert`, 두 슬롯의 트레일러 | 연속된 전원 차단. 복구 경로로 살리고 부트로더 버전과 교체 방식을 확인. v2.5.0 이하면 v2.5.2 이상으로 올림 |

`Image in the secondary slot is not valid!`는 서명이 틀려도, 제품이 달라도 똑같이 나옵니다. 앱이나 서버가 설치 전에 이미지의 버전, 카운터, 제품군을 따로 기록해 두면 현장에서 구분하기 쉽습니다.

## 배포 전에 돌릴 실패 시험

아래는 자기 보드에서 돌릴 목록입니다. 1, 2번과 5~8번은 이 글의 이미지와 같은 방법으로 만들 수 있습니다. 3, 4, 9번은 자기 앱을 고쳐서 만듭니다. 10번과 11번은 PC에서 부트로더의 판단 순서를 먼저 거른 뒤 실물에서 다시 하고, 12번과 13번은 실물에서만 확인할 수 있습니다. 시험용 보드와 시험용 키를 쓰고, OTP에 기록하는 시험은 버려도 되는 보드에서 합니다.

> ⚠️ 카운터를 OTP에 두었다면 **1번 시험만으로도 되돌릴 수 없는 기록이 남습니다.** 그 보드는 카운터가 낮은 옛 펌웨어를 다시는 받지 않습니다.

| # | 시험 | 만드는 법 | 통과 기준 |
|:---:|------|------|------|
| 1 | 정상 업데이트 | 카운터를 1 올린 이미지 | 확정하고 리셋한 뒤 새 버전, 카운터 증가 |
| 2 | 시작하자마자 죽음 | 앱 첫 줄에서 리셋 | 다음 부팅에 옛 버전, 카운터 그대로 |
| 3 | 멈춤 | 인터럽트를 끄고 무한 반복. 초기화 전과 후 두 곳 | watchdog 시간 안에 옛 버전 |
| 4 | 검사 실패 | 서버 주소를 틀리게 설정 | 정한 횟수만 시도하고 되돌아감 |
| 5 | 서명과 내용 변조 | 다른 키로 서명, 본문 1비트 변경 | 설치 거부, 옛 버전 계속 실행 |
| 6 | 옛 이미지 | 실제로 배포했던, 카운터가 더 낮은 지난 릴리스 | 확정하고 리셋한 뒤에는 거부. 확정 직후에는 들어갈 수 있으므로 앱이 언제 리셋하는지 함께 확인 |
| 7 | 다른 제품용 | 같은 키로 서명한 다른 제품의 이미지 | 거부 |
| 8 | ID나 카운터가 없는 이미지 | 서명할 때 옵션을 뺌 | 거부 |
| 9 | 데이터 형식 | 새 앱이 데이터를 만진 뒤 죽게 함 | 옛 앱이 데이터를 읽음 |
| 10 | 교체 중 전원 차단 | 전원을 릴레이로 끊음. 시점을 조금씩 옮기며 수백 번 | 새 버전으로 끝남. 확정 기록 전에 끊겼으면 옛 버전. 그 뒤 다음 업데이트도 설치됨 |
| 11 | 되돌리는 중 전원 차단, 연속 두 번 차단 | 2번 이미지에 10번을 겹침 | 옛 버전으로 돌아옴. 새 버전에 남으면 실패이고, 복구 경로로 살아나는지 따로 확인 |
| 12 | 카운터 기록 중 전원 차단 | 확정 뒤 첫 부팅에서 차단 | 값이 옛 값이나 새 값 가운데 하나 |
| 13 | 두 슬롯이 모두 못 쓰게 된 장치 | 두 슬롯을 지움 | 복구 경로로 살아나고, 거기서도 서명을 확인 |

10번과 11번은 PC에서 먼저 돌리면 시간을 아낍니다. 부트로더의 버전이나 교체 방식을 바꿀 때마다 `sweep`을 돌리고, 통과한 것만 릴레이 앞으로 가져갑니다. MCUboot 저장소에도 같은 목적의 [시뮬레이터](https://github.com/mcu-tools/mcuboot/tree/725d63c9d5bc1bb572d802e7a768daf504186daf/sim)가 있습니다.

하나라도 실패하면 배포를 멈춥니다. 모두 통과했더라도 한꺼번에 보내지 않고, 적은 수의 장치부터 보내 되돌아간 비율을 보며 늘립니다.

## 정리

- **서명**은 만든 사람을 확인합니다. 죽는 이미지도, 옛 이미지도, 다른 제품의 이미지도 서명은 맞습니다.
- **되돌리기**는 죽는 이미지에서 장치를 구합니다. 리셋이 있어야 시작되므로 watchdog이 필요하고, 너무 이른 확정은 이 안전망을 없앱니다.
- **옛 버전 거부**는 고친 취약점이 되살아나는 것을 막습니다. 확정한 뒤 한 번 더 부팅해야 효력이 생깁니다.
- 카운터는 **확정된 이미지로 다시 부팅했을 때 부트로더만** 올립니다. 먼저 올리면 되돌아갈 이미지를 스스로 거부합니다.
- MCUboot v2.1.0은 교체 중에 전원이 끊기면 이 순서를 어겼습니다. v2.2.0이 이를 고쳤지만, 연속된 전원 차단까지 고친 v2.5.2 이상을 쓰고 [보안 권고](https://github.com/mcu-tools/mcuboot/security/advisories)를 확인합니다.
- 제품군 ID가 없으면 같은 키로 서명한 다른 제품의 이미지가 실행됩니다.
- `imgtool verify`에는 반드시 `--key`를 줍니다.

처음 질문의 답은 순서 하나로 모입니다. **검증하고, 시험 부팅하고, 확정하고, 리셋하고, 그다음에 카운터를 올립니다.** 이 순서가 전원이 끊겨도 지켜지는지 자기 부트로더에서 시험한 뒤에 배포하세요.

## 다음 편 예고

이 장의 검사는 부트로더가 비교 명령을 제대로 실행한다는 믿음 위에 있습니다. [Ch 7: 사이드채널 공격](/blog/embedded/embedded-security/chapter07-side-channel)에서는 전력과 타이밍으로 키를 엿보거나 그 비교를 건너뛰게 만드는 물리 공격을 봅니다.

## 전체 코드

여섯 파일을 한 폴더에 저장하고 본문의 순서대로 실행합니다. 이미지의 난수는 고정했으므로 `sweep`의 횟수는 같게 나옵니다. 키와 서명은 매번 달라집니다. 다 마치면 폴더를 통째로 지우면 됩니다.

<details>
<summary>images.sh, build.sh, run.sh, verify.sh, ota.c (mcuboot-fixture-sign.sh는 본문에 있습니다)</summary>

```bash title="images.sh"
#!/bin/bash
# usage: images.sh    make two test keys and nine signed images
set -e
cd "$(dirname "$0")"
imgtool() { "$IMGTOOL_PYTHON" "$MCUBOOT_SOURCE/scripts/imgtool.py" "$@"; }
[ -f test.pem ] || imgtool keygen -t ecdsa-p256 -k test.pem
[ -f other.pem ] || imgtool keygen -t ecdsa-p256 -k other.pem
imgtool getpub -k test.pem -e lang-c > keys.h
python3 - > ids.h <<'PY'
import uuid
vid = uuid.uuid5(uuid.NAMESPACE_DNS, "example.com")
for name, value in ("vid", vid), ("cid", uuid.uuid5(vid, "board-a")):
    print(f"static const uint8_t device_{name}[16] = {{{', '.join(map(str, value.bytes))}}};")
PY
# usage: make_image OUTPUT VERSION COUNTER BEHAVIOUR [KEY] [CLASS]
make_image() {
    python3 -c 'import sys, random
random.seed(sys.argv[1])
sys.stdout.buffer.write(sys.argv[2].encode().ljust(16, b"\0") + random.randbytes(20000))' "$2$4" "$4" > app.bin
    imgtool sign --key "${5:-test.pem}" --align 8 --version "$2" --header-size 0x200 --pad-header \
        --slot-size 0x10000 --security-counter "$3" --vid example.com --cid "${6:-board-a}" app.bin "$1"
}
make_image v1.bin      1.0.0 1 good
make_image v2.bin      2.0.0 2 good
make_image crash.bin   2.0.0 2 crash
make_image hang.bin    2.0.0 2 hang
make_image okfirst.bin 2.0.0 2 ok-first
make_image count.bin   2.0.0 2 count-first
make_image same.bin    1.5.0 2 good
make_image forged.bin  3.0.0 3 good other.pem
make_image board-b.bin 3.0.0 3 good test.pem board-b
rm app.bin
```

```bash title="build.sh"
#!/bin/bash
# usage: build.sh SOURCE_DIR OUTPUT [-DOPTION...]    link ota.c with MCUboot's own source files
set -e
cd "$(dirname "$0")"
src=$1; out=$2; shift 2
boot=$src/boot/bootutil; sim=$src/sim/mcuboot-sys/csupport; ext=$src/ext
files=()
for f in "$boot"/src/*.c; do
    case $f in *_psa.c|*delay_rng*|*encrypted*|*ram_load*) ;; *) files+=("$f") ;; esac
done
cc -std=gnu11 -O1 -g -o "$out" ota.c "${files[@]}" \
    "$ext"/tinycrypt/lib/source/{utils,sha256,ecc,ecc_dsa,ecc_platform_specific}.c \
    "$ext"/mbedtls-asn1/src/{asn1parse,platform_util}.c \
    -I. -I"$boot/include" -I"$boot/src" -I"$sim" -I"$ext/tinycrypt/lib/include" -I"$ext/mbedtls-asn1/include" \
    -DMCUBOOT_IMAGE_NUMBER=1 -DMCUBOOT_MAX_IMG_SECTORS=128 -DMCUBOOT_BOOT_MAX_ALIGN=8 \
    -DMCUBOOT_SIGN_EC256 -DMCUBOOT_USE_TINYCRYPT -DMCUBOOT_VALIDATE_PRIMARY_SLOT \
    -DMCUBOOT_HAVE_LOGGING -DMCUBOOT_USE_FLASH_AREA_GET_SECTORS \
    -DMCUBOOT_USE_TLV_ALLOW_LIST '-DMBEDTLS_CONFIG_FILE=<config-asn1.h>' -Dmbedtls_calloc=calloc -Dmbedtls_free=free "$@"
```

```bash title="run.sh"
#!/bin/bash
# usage: [OTA=./program] run.sh COMMAND...    run the harness and hide the trailer dump lines
"${OTA:-./ota}" "$@" 2>&1 | grep -vE 'magic=|Boot source'
```

```bash title="verify.sh"
#!/bin/bash
# usage: verify.sh    ask imgtool verify about signed.bin and seven changed copies
imgtool() { "$IMGTOOL_PYTHON" "$MCUBOOT_SOURCE/scripts/imgtool.py" "$@"; }
sign() { imgtool sign --key test.pem --align 4 --version 1.2.3 --header-size 0x200 \
    --pad-header --slot-size 0x2000 "$@" > /dev/null; }
sign --security-counter 4 payload.bin low.bin
sign --security-counter 5 --vid example.com --cid board-b payload.bin other-board.bin
python3 - <<'PY'
data = open("signed.bin", "rb").read()
for name, offset in ("magic", 0), ("body", 0x300), ("counter", 0x608), ("signature", len(data) - 1):
    copy = bytearray(data)
    copy[offset] ^= 1                  # flip one bit
    open(f"bad-{name}.bin", "wb").write(copy)
PY
check() {
    out=$(imgtool verify "$@" 2>&1); rc=$?
    printf '%d  %-34s %s\n' $rc "$*" "$(head -1 <<< "$out")"
}
check --key test.pem signed.bin
check signed.bin
check --key other.pem signed.bin
check --key test.pem bad-body.bin
check --key test.pem bad-counter.bin
check --key test.pem bad-signature.bin
check bad-signature.bin
check --key test.pem bad-magic.bin
check --key test.pem low.bin
check --key test.pem other-board.bin
```

```c title="ota.c"
/* ota.c - run MCUboot's own bootutil code against a flash array.
 * Every boot is a new process: RAM contents are lost, flash and counter stay. */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include "bootutil/bootutil.h"
#include "bootutil/bootutil_public.h"
#include "bootutil/image.h"
#include "bootutil/security_cnt.h"
#include "bootutil/sign_key.h"
#include "flash_map_backend/flash_map_backend.h"
#include "sysflash/sysflash.h"
#include "keys.h"                      /* public key made by imgtool getpub */
#ifdef MCUBOOT_UUID_CID
#include "bootutil/mcuboot_uuid.h"
#include "ids.h"                       /* this device's vendor and class IDs */
#endif

enum { SECTOR = 4096, SECTORS = 16, SLOT = SECTOR * SECTORS, ALIGN = 8 };
#ifdef MCUBOOT_SWAP_USING_OFFSET
enum { STAGE = SECTOR };               /* swap-offset wants the new image one sector in */
#else
enum { STAGE = 0 };
#endif
enum { RUNS = 10, RESET, HUNG, NOTHING, CUT };      /* how one boot ended */

static struct device {                 /* everything that survives a reset */
    uint8_t flash[2 * SLOT];
    uint32_t counter;                  /* model of the trusted counter */
    int ops, cut_at, torn;             /* power fails at operation cut_at */
} *dev;
static int quiet, watchdog;

const struct bootutil_key bootutil_keys[] = {{ecdsa_pub_key, &ecdsa_pub_key_len}};
const int bootutil_key_cnt = 1;
int sim_log_enabled(int level) { return !quiet && level <= 3; }
#define SAY(...) do { if (!quiet) { printf(__VA_ARGS__); fflush(stdout); } } while (0)

/* ---- flash port: erase whole sectors, program each erased unit once ---- */
static const struct flash_area areas[2] = {
    {.fa_id = FLASH_AREA_IMAGE_PRIMARY(0), .fa_off = 0, .fa_size = SLOT},
    {.fa_id = FLASH_AREA_IMAGE_SECONDARY(0), .fa_off = SLOT, .fa_size = SLOT}};

static uint32_t step(uint32_t len)     /* bytes finished before the power fails */
{
    if (++dev->ops != dev->cut_at) return len;
    return dev->torn ? len / 2 : 0;
}
static void check(int ok, const char *what)
{
    if (!ok) { fprintf(stderr, "flash rule broken: %s\n", what); kill(getppid(), SIGTERM); exit(2); }
}
int flash_area_open(uint8_t id, const struct flash_area **fa)
{
    for (int i = 0; i < 2; i++) if (areas[i].fa_id == id) { *fa = &areas[i]; return 0; }
    return -1;
}
void flash_area_close(const struct flash_area *fa) { (void)fa; }
int flash_area_read(const struct flash_area *fa, uint32_t off, void *dst, uint32_t len)
{
    if (off > fa->fa_size || len > fa->fa_size - off) return -1;
    memcpy(dst, dev->flash + fa->fa_off + off, len);
    return 0;
}
int flash_area_write(const struct flash_area *fa, uint32_t off, const void *src, uint32_t len)
{
    uint8_t *p = dev->flash + fa->fa_off + off;
    check(off % ALIGN == 0 && len % ALIGN == 0 && off + len <= fa->fa_size, "write unit");
    for (uint32_t i = 0; i < len; i++) check(p[i] == 0xff, "program without erase");
    uint32_t done = step(len);
    memcpy(p, src, done);
    if (dev->ops == dev->cut_at) _exit(CUT);
    return 0;
}
int flash_area_erase(const struct flash_area *fa, uint32_t off, uint32_t len)
{
    check(off % SECTOR == 0 && len % SECTOR == 0 && off + len <= fa->fa_size, "erase unit");
    for (uint32_t s = off; s < off + len; s += SECTOR) {
        memset(dev->flash + fa->fa_off + s, 0xff, step(SECTOR));
        if (dev->ops == dev->cut_at) _exit(CUT);
    }
    return 0;
}
uint32_t flash_area_align(const struct flash_area *fa) { (void)fa; return ALIGN; }
uint8_t flash_area_erased_val(const struct flash_area *fa) { (void)fa; return 0xff; }
int flash_area_get_sector(const struct flash_area *fa, uint32_t off, struct flash_sector *s)
{
    if (off >= fa->fa_size) return -1;
    s->fs_off = off / SECTOR * SECTOR;
    s->fs_size = SECTOR;
    return 0;
}
int flash_area_get_sectors(int id, uint32_t *count, struct flash_sector *s)
{
    (void)id;
    if (*count < SECTORS) return -1;
    for (*count = 0; *count < SECTORS; ++*count)
        s[*count] = (struct flash_sector){*count * SECTOR, SECTOR};
    return 0;
}
int flash_area_id_from_multi_image_slot(int image, int slot)
{
    (void)image;
    return slot ? FLASH_AREA_IMAGE_SECONDARY(0) : FLASH_AREA_IMAGE_PRIMARY(0);
}
int flash_area_id_from_image_slot(int slot) { return flash_area_id_from_multi_image_slot(0, slot); }
int flash_area_id_to_multi_image_slot(int image, int id)
{
    (void)image;
    return id == FLASH_AREA_IMAGE_SECONDARY(0);
}

/* ---- counter port: a real product keeps this in OTP, RPMB or secure storage ---- */
fih_ret boot_nv_security_counter_init(void) { return FIH_SUCCESS; }
fih_ret boot_nv_security_counter_get(uint32_t id, fih_int *value)
{
    (void)id;
    *value = fih_int_encode(dev->counter);
    FIH_RET(FIH_SUCCESS);
}
static int locked;                     /* cleared by every reset */
int32_t boot_nv_security_counter_lock(uint32_t id)
{
    (void)id;
    locked = 1;
    SAY("  counter locked until the next reset\n");
    return 0;
}
int32_t boot_nv_security_counter_update(uint32_t id, uint32_t value)
{
    (void)id;
    if (locked) { SAY("  counter is locked\n"); return -1; }
    if (value <= dev->counter) return 0;
    if (++dev->ops == dev->cut_at) _exit(CUT);
    SAY("  counter: %u -> %u\n", dev->counter, value);
    dev->counter = value;
    return 0;
}
#ifdef MCUBOOT_UUID_CID
fih_ret boot_uuid_init(void) { return FIH_SUCCESS; }
fih_ret boot_uuid_vid_match(uint32_t id, const struct image_uuid *v)
{
    (void)id;
    FIH_RET(memcmp(v->raw, device_vid, 16) ? FIH_FAILURE : FIH_SUCCESS);
}
fih_ret boot_uuid_cid_match(uint32_t id, const struct image_uuid *c)
{
    (void)id;
    FIH_RET(memcmp(c->raw, device_cid, 16) ? FIH_FAILURE : FIH_SUCCESS);
}
#endif

/* ---- one boot: MCUboot picks an image, then the "application" runs ---- */
static void boot_once(void)
{
    struct boot_rsp rsp;
    FIH_DECLARE(rc, FIH_FAILURE);

    FIH_CALL(boot_go, rc, &rsp);
    if (FIH_NOT_EQ(rc, FIH_SUCCESS)) { SAY("  NOTHING BOOTS\n"); _exit(NOTHING); }

    const struct image_header *h = rsp.br_hdr;
    const char *app = (char *)dev->flash + rsp.br_image_off + h->ih_hdr_size;
    SAY("  app %u.%u.%u starts\n", h->ih_ver.iv_major, h->ih_ver.iv_minor, h->ih_ver.iv_revision);
    if (!strcmp(app, "count-first")) {                 /* the wrong order */
        SAY("  app raises the counter before its self-test\n");
        boot_nv_security_counter_update(0, 2);
    }
    if (!strcmp(app, "good") || !strcmp(app, "ok-first")) {
        if (boot_set_confirmed()) abort();
        SAY("  app calls boot_set_confirmed()\n");
    }
    if (!strcmp(app, "good")) _exit(RUNS);
    if (!strcmp(app, "hang")) {
        SAY("  app hangs%s\n", watchdog ? ", watchdog resets the chip" : ", nothing resets the chip");
        _exit(watchdog ? RESET : HUNG);
    }
    SAY("  app crashes and resets\n");
    _exit(RESET);
}
static int boot(void)
{
    int st;
    fflush(NULL);
    if (fork() == 0) boot_once();
    wait(&st);
    if (!WIFEXITED(st)) { SAY("  MCUboot stops on an assert\n"); return NOTHING; }
    if (WEXITSTATUS(st) == CUT) SAY("  power fails at flash operation %d\n", dev->ops);
    return WEXITSTATUS(st);
}

/* ---- what the factory and the old application do ---- */
static void put(int slot, const char *file)
{
    FILE *f = fopen(file, "rb");
    if (!f) { perror(file); exit(2); }
    uint32_t off = slot ? SLOT + STAGE : 0;
    memset(dev->flash + slot * SLOT, 0xff, SLOT);
    if (fread(dev->flash + off, 1, SLOT - STAGE, f) == 0) exit(2);
    fclose(f);
}
static void factory(const char *file)
{
    memset(dev, 0, sizeof *dev);
    memset(dev->flash, 0xff, sizeof dev->flash);
    put(0, file);
}
static void install(const char *file)
{
    put(1, file);
    if (boot_set_pending(0)) abort();                  /* 0 = test, not permanent */
    dev->ops = 0;
}
static const char *version(void)
{
    static char s[16];
    struct image_header *h = (struct image_header *)dev->flash;
    snprintf(s, sizeof s, "%u.%u.%u", h->ih_ver.iv_major, h->ih_ver.iv_minor, h->ih_ver.iv_revision);
    return s;
}

/* Cut the power at operation n, and once more gap operations later (0 = only once),
 * then keep booting. Returns how the last boot ended, or 0 if a cut never happened. */
static int trial(const char *old, const char *new, int n, int gap)
{
    int end, resets = 0, cuts = 0, torn = dev->torn;
    factory(old);
    boot();
    install(new);
    dev->torn = torn;
    dev->cut_at = n;
    do {
        end = boot();
        if (end == CUT) dev->cut_at = ++cuts == 1 && gap ? n + gap : 0;
    } while ((end == CUT || end == RESET) && ++resets < 12);
    return cuts == (gap ? 2 : 1) ? end : 0;
}
static void sweep(const char *old, const char *new, int twice)
{
    quiet = 1;
    for (int torn = 0; torn <= 1; torn++) {
        int total = 0, on_old = 0, on_new = 0, looping = 0, dead = 0, end;
        for (int n = 1, gap = twice;; twice ? gap++ : n++) {
            dev->torn = torn;
            if (!(end = trial(old, new, n, gap))) {
                if (gap > 1) { n++; gap = 0; continue; }    /* no later point: next n */
                break;
            }
            total++;
            if (end == NOTHING) dead++;
            else if (end == RESET) looping++;               /* still crashing after 12 boots */
            else if (!strcmp(version(), "1.0.0")) on_old++;
            else on_new++;
        }
        printf("  %s: %d trials, 1.0.0 runs %d, 2.0.0 runs %d, 2.0.0 crashes forever %d, nothing boots %d\n",
               torn ? "half done" : "not begun", total, on_old, on_new, looping, dead);
        fflush(stdout);
    }
    quiet = 0;
}

int main(int argc, char **argv)
{
    dev = mmap(NULL, sizeof *dev, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANON, -1, 0);
    for (int i = 1; i < argc; i++) {
        const char *cmd = argv[i];
        printf("== %s", cmd);
        if (!strcmp(cmd, "watchdog")) { watchdog = 1; puts(""); continue; }
        if (!strcmp(cmd, "torn")) { dev->torn = 1; puts(""); continue; }
        if (!strcmp(cmd, "boot")) { puts(""); boot();
            printf("  slot 1 holds %s, counter %u\n", version(), dev->counter); continue; }
        if (i + 1 >= argc) return 2;
        printf(" %s\n", argv[i + 1]);
        if (!strcmp(cmd, "factory")) factory(argv[++i]);
        else if (!strcmp(cmd, "install")) install(argv[++i]);
        else if (!strcmp(cmd, "cut")) dev->cut_at = atoi(argv[++i]);
        else if (!strncmp(cmd, "sweep", 5) && i + 2 < argc) {
            sweep(argv[i + 1], argv[i + 2], !strcmp(cmd, "sweep2"));
            i += 2;
        }
        else return 2;
    }
    return 0;
}
```

</details>

## 관련 항목

- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — 서명과 해시, 신뢰의 출발점. 이 글의 서명 검사가 무엇 위에 서 있는지
- [Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone) — 앱이 카운터 저장소를 건드리지 못하게 나누는 경계
- [Ch 5: OP-TEE](/blog/embedded/embedded-security/chapter05-tee) — Linux 장치에서 카운터와 키를 둘 보안 저장소
- [Ch 7: 사이드채널 공격](/blog/embedded/embedded-security/chapter07-side-channel) — 검증 코드 자체를 노리는 물리 공격과 방어
- [Bootloader Ch 17: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — Linux 장치의 슬롯, 시도 횟수, 데이터 형식
- [Bootloader Ch 20: RAUC와 SWUpdate](/blog/embedded/bootloader/chapter20-rauc-swupdate) — 서명된 업데이트 파일을 실제로 만들고 설치하기
- [Practical RTOS Internals 4-11: TrustZone과 TF-M](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) — RTOS에서 보안 영역의 서비스를 부르는 방법
- [Buildroot Ch 8: 파일시스템](/blog/embedded/buildroot/chapter08-filesystems) — 슬롯에 들어갈 루트 파일시스템 만들기
- [MCUboot v2.5.0 설계 문서](https://github.com/mcu-tools/mcuboot/blob/725d63c9d5bc1bb572d802e7a768daf504186daf/docs/design.md) — 교체 알고리즘과 트레일러의 전체 구조
- [RFC 9019](https://www.rfc-editor.org/rfc/rfc9019.html) — IoT 장치 펌웨어 업데이트의 구조와 역할 나누기
