---
title: "Buildroot 외부 트리 — BR2_EXTERNAL 구성과 활용"
slug: "embedded/buildroot/chapter06-br2-external"
date: 2026-05-19T09:06:00
description: "회사 패키지와 보드 설정을 Buildroot 본체에서 떼어 내, 동료와 CI가 같은 이미지를 만들게 합니다. 외부 트리의 연결이 끊겨 말없이 없어진 패키지를 찾는 법과 두 트리의 이름이 겹칠 때의 규칙도 봅니다."
series: "Buildroot Practical"
seriesOrder: 6
tags: [embedded, buildroot, br2-external, layer]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **회사 파일은 외부 트리에 두고, Buildroot 본체는 받은 그대로 둡니다.** 외부 트리를 가리키는 `BR2_EXTERNAL`은 output 폴더마다 따로 기억됩니다. 그래서 새 폴더와 CI에서는 다시 알려 줘야 하고, 빠뜨리거나 다른 트리를 주면 오류 없이 패키지만 사라질 수 있습니다.

## 어떤 문제를 푸는가

[Ch 5](/blog/embedded/buildroot/chapter05-package-system)에서 센서 값을 읽는 `sensord` 패키지를 만들었습니다. 이것을 Buildroot 본체에 넣으면 세 곳을 고치게 됩니다. `package/sensord/`를 만들고, `package/Config.in`에 한 줄을 넣고, `configs/`에 보드 설정을 더합니다.

문제는 `package/Config.in`입니다. 패키지 수천 개의 목록이라 Buildroot 쪽도 계속 고치는 파일입니다. 본체를 새 버전으로 올릴 때 두 변경이 한 파일에서 만나 충돌합니다. 여기에 커널 패치와 보드 스크립트까지 본체 안에 섞이면, 몇 달 뒤에는 어느 줄이 회사 것인지 가려내는 일부터 해야 합니다.

`BR2_EXTERNAL`은 본체 바깥의 폴더를 본체의 일부처럼 읽게 합니다. 이 폴더가 외부 트리(external tree)입니다. 본체에는 고친 파일이 하나도 남지 않으므로, 버전을 올리는 일이 태그를 바꾸는 일이 됩니다. 이 장에서는 `sensord`와 보드 설정을 `br2-acme`라는 외부 트리로 옮기고, 다른 컴퓨터에서도 같은 결과가 나오는지 확인합니다.

출력은 **Buildroot 2026.02.3**에서 얻었습니다. 설정을 읽는 명령만 썼으므로 이미지를 끝까지 빌드하지는 않았습니다. 긴 경로는 `<work>`로 줄였습니다.

## 외부 트리 만들기

폴더 두 개를 나란히 둡니다.

```text
work/
├── buildroot/                     # tag 2026.02.3, never edited
└── br2-acme/                      # company repository
    ├── external.desc
    ├── external.mk
    ├── Config.in
    ├── configs/
    │   └── acme_gw_defconfig
    ├── board/acme/gw/
    │   └── rootfs-overlay/etc/sensord.yaml
    └── package/sensord/           # the files of Ch 5
        ├── Config.in
        ├── sensord.mk
        └── src/
```

위의 세 파일은 반드시 있어야 하고, 나머지는 필요한 만큼 둡니다. 폴더 이름은 본체의 규칙을 그대로 따릅니다.

`external.desc`는 트리의 이름을 정합니다.

```text
name: ACME
desc: ACME sensor board
```

이 이름으로 `BR2_EXTERNAL_ACME_PATH`라는 변수가 생기고, 값은 트리의 절대 경로입니다. 트리 안의 다른 파일은 모두 이 변수로 경로를 적으므로 폴더를 어디에 두어도 됩니다. 이름에는 영문자, 숫자, `_`만 쓸 수 있습니다. 한번 정하면 바꾸지 않는 편이 좋습니다. 이름을 바꾸면 변수 이름도 바뀌어, 이 변수를 쓰는 모든 줄을 고쳐야 합니다.

나머지 두 파일은 패키지를 Buildroot에 연결합니다. [Ch 5](/blog/embedded/buildroot/chapter05-package-system)에서 봤듯이 패키지 하나는 고르는 파일(`Config.in`)과 만드는 파일(`.mk`)로 되어 있으므로, 연결하는 곳도 둘입니다. 먼저 `Config.in`입니다.

```text
source "$BR2_EXTERNAL_ACME_PATH/package/sensord/Config.in"
```

다음은 `external.mk`입니다. `package/` 아래의 `.mk`를 모두 읽으므로 패키지가 늘어도 고치지 않습니다.

```makefile
include $(sort $(wildcard $(BR2_EXTERNAL_ACME_PATH)/package/*/*.mk))
```

새 패키지를 더할 때 고칠 곳은 `Config.in` 하나입니다. 이 줄을 잊으면 `make sensord`는 되는데 메뉴에는 없는 상태가 됩니다.

## 연결하고 확인하기

`acme_gw_defconfig`는 본체의 `configs/qemu_aarch64_virt_defconfig`를 `br2-acme/configs/acme_gw_defconfig`로 복사해 두 줄을 더한 것입니다.

```text
BR2_PACKAGE_SENSORD=y
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_ACME_PATH)/board/acme/gw/rootfs-overlay"
```

`BR2_EXTERNAL`에 트리 경로를 주고 이 설정을 적용합니다. 본체의 defconfig와 쓰는 법이 같습니다. 결과는 본체 밖의 output 폴더에 둡니다.

```bash
cd ~/work/buildroot
make O=$HOME/work/out-gw BR2_EXTERNAL=$HOME/work/br2-acme acme_gw_defconfig
```

확인할 것은 둘입니다. 이미지에 들어갈 목록에 `sensord`가 있는지, 경로가 제대로 펼쳐졌는지입니다.

```text
$ make -s O=$HOME/work/out-gw show-targets | tr ' ' '\n' | grep sensord
sensord
$ make -s O=$HOME/work/out-gw printvars VARS=BR2_ROOTFS_OVERLAY
BR2_ROOTFS_OVERLAY="<work>/br2-acme/board/acme/gw/rootfs-overlay"
```

두 번째부터는 `BR2_EXTERNAL`을 적지 않았습니다. Buildroot가 output 폴더의 `.br2-external.mk`에 경로를 적어 두고 다시 읽기 때문입니다.

> **메모** 경로는 절대 경로로 줍니다. 상대 경로는 명령을 친 곳이나 output 폴더가 아니라 Buildroot 소스 폴더를 기준으로 해석됩니다.

## 다른 컴퓨터에서 달라지는 것

경로가 output 폴더에 저장된다는 사실은 편리하지만, 다음 세 가지 문제의 원인이기도 합니다.

**새 output 폴더에는 기억이 없습니다.** 동료의 컴퓨터, CI, `O=`를 바꾼 빌드가 모두 여기에 해당합니다. `make acme_gw_defconfig`처럼 이름으로 적용하면 바로 멈춥니다. 외부 트리의 defconfig를 찾지 못하기 때문입니다.

```text
Makefile:1050: *** "Can't find acme_gw_defconfig".  Stop.
```

파일 경로로 적용하면 멈추지 않습니다. `make defconfig BR2_DEFCONFIG=<경로>`를 쓰거나 다른 폴더의 `.config`를 복사해 오면, 오류 없이 `sensord`만 빠지고 overlay 경로는 `/board/acme/gw/rootfs-overlay`로 잘못 펼쳐집니다. 이때도 `BR2_EXTERNAL`을 함께 줘야 합니다.

**다른 트리를 주면 더해지지 않고 바뀝니다.** 이미 `br2-acme`로 설정한 폴더에서 제품 트리를 써 보려고 `BR2_EXTERNAL=$HOME/work/br2-project-x`를 줬습니다. 오류는 없었습니다. 그런데 `.config`에는 `BR2_PACKAGE_SENSORD=y`가 아직 있는데도 `show-targets`에서는 `sensord`가 사라졌습니다. 패키지를 만드는 `.mk`를 더는 읽지 않기 때문입니다. 이어서 `make olddefconfig`를 하면 `.config`의 줄까지 지워집니다. 두 트리를 쓰려면 매번 둘을 함께 줘야 합니다. 빈 값(`BR2_EXTERNAL=`)을 주면 외부 트리를 모두 뗍니다. 이때도 오류는 없습니다.

**빈 폴더는 git에 저장되지 않습니다.** 앞으로 패치를 넣으려고 `patches/`를 만들고 `BR2_GLOBAL_PATCH_DIR`를 적어 두면, 내 컴퓨터에서는 되고 저장소를 새로 받은 곳에서는 멈춥니다.

```text
package/pkg-generic.mk:247: *** BR2_GLOBAL_PATCH_DIR contains nonexistent directory <work>/br2-acme/patches.  Stop.
```

빈 overlay 폴더도 저장소에는 남지 않습니다. 폴더를 남기려면 안에 `.empty`라는 빈 파일을 둡니다. Buildroot는 overlay를 복사할 때 이 이름의 파일을 빼므로 이미지에는 들어가지 않습니다.

그래서 CI와 동료에게는 명령을 외우게 하지 않고 스크립트로 줍니다. 스크립트는 `BR2_EXTERNAL`을 항상 같은 값으로 넘깁니다. [Ch 19](/blog/embedded/buildroot/chapter19-cicd#어디서나-같은-방법으로-빌드하기)의 `ci/build.sh`가 이 역할을 합니다.

### 본체의 버전도 함께 고정하기

외부 트리만 커밋해서는 같은 이미지가 나오지 않습니다. 어느 Buildroot와 함께 썼는지도 기록해야 합니다. 두 폴더를 한 저장소에 넣고 본체를 git submodule로 두면 커밋 하나가 둘을 모두 가리킵니다.

```bash
git submodule add https://gitlab.com/buildroot.org/buildroot.git buildroot
git -C buildroot checkout 2026.02.3
git add .gitmodules buildroot
git commit -m "Pin Buildroot to 2026.02.3"
```

본체를 올릴 때는 이 태그만 바꿉니다. 충돌은 없어지지만 외부 트리를 고칠 일까지 없어지지는 않습니다. 외부 트리의 `.mk`는 본체의 규칙에 기대고 있기 때문입니다. 예를 들어 2025.11에서는 Go 패키지의 `FOO_INSTALL_BINS` 변수가 없어졌습니다. 올리기 전에 매뉴얼의 ["Migrating from older Buildroot versions"](https://buildroot.org/downloads/manual/manual.html#migrating-from-ol-versions)를 읽고, 패치와 hash가 어디서 깨지는지는 [BSP Ch 16](/blog/embedded/bsp/chapter16-rootfs)에서 봅니다.

## 두 트리를 함께 쓸 때

제품이 둘 이상이면 회사 공통 트리와 제품 트리를 나눌 수 있습니다. 경로를 공백으로 구분하고 전체를 따옴표로 묶습니다.

```bash
make O=$HOME/work/out-x \
    BR2_EXTERNAL="$HOME/work/br2-acme $HOME/work/br2-project-x" acme_gw_defconfig
```

![본체, br2-acme, br2-project-x가 한 빌드로 합쳐진다. 패키지 이름이나 트리 이름이 겹치면 오류로 멈추고, defconfig 이름이 겹치면 뒤에 적은 트리의 것을 쓴다](/images/blog/buildroot/diagrams/chapter06-br2-external-layers.svg)

이름이 겹칠 때의 규칙이 종류마다 다릅니다.

| 겹친 이름 | 결과 |
|---|---|
| 패키지 | 멈춤. 본체의 패키지와 겹쳐도 같음 |
| `external.desc`의 `name` | 멈춤 |
| `configs/`의 defconfig | 오류 없이 **뒤에 적은 트리**의 것을 씀. 본체의 것도 가려짐 |

패키지가 겹치면 이렇게 나옵니다.

```text
<work>/br2-project-x/package/sensord/sensord.mk:21: *** Package 'sensord' defined a second time in '<work>/br2-project-x/package/sensord'; previous definition was in '<work>/br2-acme/package/sensord'.  Stop.
```

조용한 쪽은 defconfig입니다. 두 트리에 모두 `acme_gw_defconfig`를 두고 제품 트리의 것에만 `htop`을 켜 봤습니다. 제품 트리를 뒤에 적으면 `htop`이 켜지고, 순서를 바꾸면 켜지지 않았습니다. 두 파일이 합쳐지는 것이 아니라 하나만 쓰입니다. `make list-defconfigs`에는 두 트리의 것이 모두 나와서 어느 쪽이 쓰일지 알 수 없습니다. **defconfig 이름에 제품 이름을 넣어 겹치지 않게 합니다.** 패키지 이름도 `acme-sensord`처럼 회사 이름으로 시작하면, 본체에 같은 이름의 패키지가 새로 들어와도 겹치지 않습니다. 이 글은 5장의 이름을 그대로 씁니다.

Yocto를 써 봤다면 `.bbappend`처럼 다른 트리의 패키지를 덧붙여 고치는 방법을 찾게 됩니다. Buildroot에는 없습니다. 본체의 패키지를 바꾸는 방법은 목적에 따라 고릅니다.

- **코드를 조금 고친다**: `BR2_GLOBAL_PATCH_DIR` 아래 `<패키지 이름>/`에 패치를 둡니다. 값은 공백으로 구분한 폴더 목록입니다. 가져온 defconfig에 이미 값이 있으면 지우지 말고 뒤에 덧붙입니다.
- **설정 파일만 바꾼다**: overlay를 씁니다([Ch 7](/blog/embedded/buildroot/chapter07-board-customize)).
- **버전이나 빌드 옵션을 바꾼다**: 다른 이름의 패키지로 복사합니다. 그 뒤로 본체의 보안 수정은 따라오지 않으므로 직접 챙겨야 합니다. 여러 제품에 두루 쓸 변경이면 Buildroot에 보내는 편이 유지하기 쉽습니다.

트리를 나누는 데에도 비용이 듭니다. 저장소가 하나 늘고, 어느 조합을 시험했는지도 관리해야 합니다. 제품이 하나이거나 같은 팀이 함께 관리한다면 트리 하나에 defconfig를 여러 개 두는 것으로 충분합니다. 제품 쪽 파일을 다른 조직이나 고객이 관리하거나, 볼 수 있는 사람이 달라야 할 때 나눕니다.

## 이미 본체에 넣은 것을 옮기기

기존 파일을 옮길 때 가장 많이 빠뜨리는 것은 경로입니다. 본체 안에 있을 때는 Buildroot 폴더를 기준으로 한 상대 경로가 통했습니다.

```text
# Before: relative to the Buildroot source
BR2_ROOTFS_OVERLAY="board/acme/gw/rootfs-overlay"

# After
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_ACME_PATH)/board/acme/gw/rootfs-overlay"
```

남은 상대 경로는 defconfig에서 찾습니다. 외부 트리 폴더에서 실행합니다. 나온 줄 가운데 내가 옮긴 파일을 가리키는 것만 고칩니다. `board/qemu/...`처럼 본체의 파일을 가리키는 줄은 그대로 둡니다.

```bash
grep -nE '[" ](board|package|configs)/' configs/*_defconfig
```

다 옮긴 뒤 `git -C buildroot status --short`에도 아무것도 나오지 않으면 본체가 깨끗한 것입니다.

옮긴 전후의 설정도 비교합니다. 같은 옵션이라도 메뉴의 위치가 달라져 줄 순서가 바뀌므로 정렬해서 봅니다.

```bash
diff <(sort $HOME/work/out-before/.config) <(sort $HOME/work/out-gw/.config) | grep BR2_
```

`BR2_DEFCONFIG`, `BR2_EXTERNAL_…`, 그리고 직접 고친 경로만 나오면 됩니다. 패키지나 toolchain의 옵션이 나오면 옮기다가 빠뜨린 것입니다.

## 패키지가 보이지 않을 때

어느 연결이 끊겼는지에 따라 증상이 다릅니다. 하나씩 끊어 확인한 결과입니다.

| 끊긴 곳 | `.config`의 `SENSORD` | `show-targets` | `make sensord-show-version` |
|---|---|---|---|
| `Config.in`의 `source` 줄 | 없음 | 없음 | `1.0` |
| `external.mk`의 `include` | `=y` | 없음 | `No rule to make target` |
| 다른 트리로 바뀜 | `=y`가 남아 있음 | 없음 | `No rule to make target` |
| 경로 오류가 난 뒤 다시 `make` | `=y`가 남아 있음 | 없음 | 확인하지 않음 |

네 경우 모두 이 표의 명령을 칠 때 설정 오류는 없었습니다. 아래 세 줄이 특히 까다롭습니다. `.config`만 보면 정상이기 때문입니다. 그래서 **패키지가 들어가는지는 `.config`가 아니라 `show-targets`로 확인합니다.** 여기서 빠졌다면 다음 순서로 봅니다.

1. `cat $HOME/work/out-gw/.br2-external.mk`로 읽고 있는 트리의 이름과 경로를 봅니다. 빠졌으면 `BR2_EXTERNAL`을 다시 줍니다.
2. `make -s O=$HOME/work/out-gw sensord-show-version`을 칩니다. 버전이 나오면 `.mk`는 읽힌 것이므로 `Config.in`과 defconfig를 봅니다.
3. 버전이 나오지 않으면 `external.mk`의 경로와 `.mk` 파일 이름을 봅니다.

마지막 줄은 트리 폴더를 옮기거나 지웠을 때 생깁니다. 다음 `make`는 이렇게 멈춥니다.

```text
Makefile:195: *** '<work>/br2-acme': no such file or directory.  Stop.
```

**이 오류는 한 번만 나옵니다.** 멈추면서 [`.br2-external.mk`에 적혀 있던 경로도 지워지기](https://github.com/buildroot/buildroot/blob/2026.02.3/support/scripts/br2-external) 때문입니다. `make`를 한 번 더 치면 외부 트리가 없는 상태로 그냥 지나가고, 폴더를 제자리에 돌려놓아도 `sensord`는 돌아오지 않습니다. `BR2_EXTERNAL`의 경로를 한 번 잘못 쳤을 때도 같습니다. 이 오류를 봤다면 다시 `make`를 치기 전에 올바른 경로로 `BR2_EXTERNAL`을 줍니다.

## 정리

- 외부 트리에는 `external.desc`, `external.mk`, `Config.in`이 필요하고, 트리 안의 경로는 모두 `$(BR2_EXTERNAL_ACME_PATH)`로 시작합니다.
- 트리 경로는 output 폴더가 기억하지만, 경로 오류가 한 번 나면 지워집니다. CI와 동료는 스크립트로 같은 값을 넘기고, Buildroot의 태그도 함께 고정합니다.
- 두 트리에서 패키지 이름이 겹치면 멈추지만, defconfig는 뒤에 적은 것이 조용히 쓰입니다.
- 새 output 폴더에서 `show-targets`에 회사 패키지가 나오면 연결은 끝난 것입니다.

## 다음 장 예고

`sensord`가 읽을 설정 파일은 아직 폴더에 놓아두기만 했습니다. [Ch 7](/blog/embedded/buildroot/chapter07-board-customize)에서는 이 overlay와 스크립트가 어떤 순서로 이미지에 들어가는지, 같은 파일을 여럿이 건드리면 누가 이기는지 봅니다.

## 관련 항목

- [Ch 5: 패키지 시스템](/blog/embedded/buildroot/chapter05-package-system) — `sensord`의 `Config.in`과 `.mk`를 한 줄씩 설명합니다
- [Ch 9: 새 패키지 작성](/blog/embedded/buildroot/chapter09-new-package) — 외부 트리에 autotools·cmake·python 패키지를 더할 때
- [BSP Ch 16: rootfs](/blog/embedded/bsp/chapter16-rootfs) — 외부 트리로 보드 이미지를 끝까지 빌드하고 버전을 올려 본 예
- [Buildroot 매뉴얼: Keeping customizations outside of Buildroot](https://buildroot.org/downloads/manual/manual.html#outside-br-custom) — 이 장에서 다루지 않은 `provides/`(내 toolchain·init을 선택지에 추가)와 `linux/`(커널 확장)
