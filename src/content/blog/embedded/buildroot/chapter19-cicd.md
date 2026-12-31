---
title: "Buildroot CI/CD 구축 — Container Build와 Cache 공유"
slug: "embedded/buildroot/chapter19-cicd"
date: 2026-05-19T09:19:00
description: "캐시를 붙였는데도 CI가 매번 처음부터 빌드하는 원인을 찾고, Buildroot의 dl과 ccache를 GitLab·GitHub에서 이어 쓰는 구성과 확인 방법을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 19
tags: [embedded, buildroot, ci-cd, docker, gitlab]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **캐시를 설정한 것과 Buildroot가 그 캐시를 쓰는 것은 다릅니다.** 경로가 맞는지, 이전 작업이 저장한 것을 이번 작업이 찾는지를 따로 확인해야 합니다. 그중 먼저 챙길 것은 컴파일 결과가 아니라 받은 소스입니다.

## 어떤 문제를 푸는가

보드 두 종의 이미지를 만드는 저장소에 CI(Continuous Integration)를 붙였습니다. 커밋마다 서버가 이미지를 빌드해 줍니다. 첫 빌드가 오래 걸리는 것은 예상했습니다. 그래서 캐시도 설정했습니다. 그런데 두 번째 빌드도 소스를 처음부터 받고, 컴파일도 처음부터 합니다.

CI 작업은 대개 빈 디렉터리에서 시작합니다. 내 컴퓨터에 쌓여 있던 `dl/`과 `output/`이 없습니다. 그래서 무엇을 저장했다가 돌려줄지 직접 정해야 하고, 한 군데만 어긋나도 오류 없이 느리기만 합니다.

이 글은 보드 `acme_bbb`(BeagleBone Black)와 `acme_qemu`(QEMU arm64)를 예로 구성을 만들고, 캐시가 이어지지 않는 원인을 하나씩 확인합니다. 기준은 **Buildroot 2026.02.3**입니다. 빌드 스크립트의 설정과 검사 부분은 macOS에서 실행했습니다. GitLab과 GitHub 설정은 공식 문서에 맞춰 쓰고 문법만 검사했으며, 실제 서버에서 돌리지는 않았습니다. 이 스크립트로 이미지를 끝까지 빌드하거나 부팅하지도 않았습니다.

## 무엇을 캐시해야 빨라지나

먼저 얼마나 줄일 수 있는지 봅니다. [Ch 14](/blog/embedded/buildroot/chapter14-build-caching)에서 vCPU 10개인 가상 머신으로 잰 값입니다. 외부 toolchain을 쓰는 QEMU arm64 설정이고, 각각 한 번씩 쟀습니다.

| 잰 것 | 시간 |
|---|---:|
| 소스 받기(`make source`) | 667초 |
| 소스가 있는 상태에서 빌드, ccache 없음 | 501초 |
| 같은 조건, 채워진 ccache | 424초 |
| 같은 조건, 빈 ccache | 916초 |

앞의 두 값을 더하면 캐시가 전혀 없는 빌드는 약 1,168초입니다. 여기서 `dl/`만 이어 쓰면 501초, ccache까지 이어 쓰면 424초가 됩니다. 합계는 계산한 값이며, 캐시를 받고 올리는 시간은 들어 있지 않습니다.

- **`dl/`은 먼저 캐시합니다.** 이 설정에서 줄어드는 시간의 대부분이 여기서 나옵니다. `.hash`가 있는 패키지는 빌드할 때마다 받은 파일을 검사하므로, 캐시에 깨진 파일이 섞여도 걸러집니다. `.hash`가 없는 패키지는 경고만 나오고 지나갑니다([Ch 5](/blog/embedded/buildroot/chapter05-package-system#받은-소스를-확인하고-고치는-파일)). 공유하기 전에 외부 트리의 패키지에도 `.hash`를 두고, 버전을 직접 정한 커널까지 검사하도록 defconfig에 `BR2_DOWNLOAD_FORCE_CHECK_HASHES=y`를 넣습니다.
- **ccache는 이어질 때만 켭니다.** 이득은 77초였는데, 매번 빈 상태로 시작하면 오히려 415초를 잃었습니다.
- **`output/`은 캐시하지 않습니다.** QEMU 빌드 하나가 14 GB였습니다([Ch 1](/blog/embedded/buildroot/chapter01-problem)). 게다가 Buildroot는 설정이 바뀌었을 때 무엇을 다시 빌드할지 판단하지 않으므로, 이전 커밋의 결과가 섞일 수 있습니다.

직접 만드는 toolchain을 쓰거나 C++ 패키지가 많으면 컴파일 비중이 커져 ccache의 이득도 달라집니다. 비율은 자기 설정에서 다시 잽니다. 빌드마다 남는 `output/build/build-time.log`에 단계별 시각이 있습니다.

## 어디서나 같은 방법으로 빌드하기

CI에서만 실패하는 빌드는 고치기 어렵습니다. 그래서 빌드 방법을 CI 설정 파일이 아니라 스크립트에 두고, 내 컴퓨터에서도 같은 스크립트를 씁니다. 저장소 구성은 다음과 같습니다.

```text
product/
├── buildroot/                 # git submodule, tag 2026.02.3
├── external/                  # BR2_EXTERNAL tree
│   └── configs/
│       ├── acme_bbb_defconfig
│       └── acme_qemu_defconfig
└── ci/build.sh
```

`ci/build.sh`는 보드를 설정하고, 설정이 제대로 됐는지 검사한 다음, 넘겨받은 타깃을 빌드합니다.

```bash title="ci/build.sh"
#!/usr/bin/env bash
# usage: ci/build.sh <board> [make targets...]
set -euo pipefail

board=${1:?usage: ci/build.sh <board> [targets]}
shift
top=$PWD
out=$top/output/$board
export BR2_EXTERNAL=$top/external

br() {
    make -C "$top/buildroot" O="$out" BR_FORCE_CHECK_DEPENDENCIES=YES "$@"
}

br "${board}_defconfig"
"$top/buildroot/support/scripts/check-dotconfig.py" \
    "$out/.config" "$top/external/configs/${board}_defconfig"

if (( $# )); then
    br "$@"
fi
```

### 설정이 조용히 빠지는 것을 막기

가운데의 `check-dotconfig.py`는 Buildroot 자신의 CI도 쓰는 검사입니다. defconfig의 줄이 최종 `.config`에 모두 남았는지 봅니다. Kconfig는 모르는 옵션이나 조건이 안 맞는 옵션을 오류 없이 버리기 때문입니다. `acme_qemu_defconfig`에 철자를 틀린 줄을 넣어 봤습니다. make와 Kconfig가 찍는 진행 줄은 빼고, 경로를 줄였습니다.

```text
$ ci/build.sh acme_qemu
WARN: defconfig .../external/configs/acme_qemu_defconfig can't be used:
      Missing: BR2_PACKAGE_SENSROD=y
```

스크립트는 종료 코드 1로 끝났습니다. `sensord`는 [Ch 5](/blog/embedded/buildroot/chapter05-package-system)에서 만든, 센서 값을 읽는 패키지입니다. 이 검사가 없으면 `sensord`가 빠진 이미지가 초록불로 통과합니다.

철자가 맞아도 걸릴 수 있습니다. 본체의 `beaglebone_defconfig`는 Bootlin toolchain을 고르는데, 이 toolchain은 x86_64 머신에서만 고를 수 있습니다. 그래서 arm64 머신에서는 이 검사에 실패합니다. 반대로 [Ch 10](/blog/embedded/buildroot/chapter10-real-board)이 arm64에서 저장한 `acme_bbb_defconfig`는 통과합니다. 저장할 때 Bootlin 줄이 이미 사라졌기 때문입니다. 두 머신의 설정을 비교하면 이렇습니다. 빌드 머신의 종류는 `HOSTARCH`로 바꿔 줬습니다.

| defconfig | arm64에서 | x86_64에서 |
|---|---|---|
| 본체의 `beaglebone_defconfig` | 실패. Arm toolchain으로 바뀐다 | 통과. Bootlin |
| Ch 10이 저장한 `acme_bbb_defconfig` | 통과. Arm toolchain | 통과. Arm toolchain |

**이 검사는 적힌 줄이 남았는지만 봅니다.** 저장하기 전에 사라진 줄은 찾지 못합니다. Bootlin을 쓸 생각이었다면 두 줄을 defconfig에 다시 적고 x86_64 서버에서 빌드합니다.

### 타깃을 적어도 의존성 검사하기

`br()`의 `BR_FORCE_CHECK_DEPENDENCIES=YES`는 `_DEPENDENCIES`에는 있지만 `.config`에서는 꺼진 패키지를 찾는 검사를 켭니다. Buildroot는 타깃 없이 `make`만 쳤을 때 이 검사를 합니다(`Makefile` 577행). CI는 늘 `all`이나 `source` 같은 타깃을 적으므로 직접 켜야 합니다. `sensord`의 `select BR2_PACKAGE_LIBYAML`을 지우고 확인했습니다. 이 변수가 없으면 그대로 지나갔고, 넣으면 멈췄습니다.

```text
Makefile:593: *** libyaml is in the dependency chain of sensord that has added it to its _DEPENDENCIES variable without selecting it or depending on it from Config.in.  Stop.
```

### 빌드 도구는 컨테이너로 고정하기

컴파일러나 `tar` 같은 도구의 버전이 다르면 같은 소스도 결과가 달라질 수 있습니다. 컨테이너를 쓰면 이 도구들까지 고정됩니다. Buildroot는 자기 CI에서 쓰는 이미지를 공개하고, 그 이미지를 만드는 `support/docker/Dockerfile`과 실행하는 `utils/docker-run`을 함께 제공합니다.

```bash
buildroot/utils/docker-run ci/build.sh acme_qemu all
```

이 명령은 Buildroot와 현재 디렉터리를 컨테이너 안의 같은 경로에 연결하고, 내 사용자 번호로 실행합니다. 그래서 결과물의 소유자가 root가 되지 않습니다. `docker run`을 직접 쓴다면 같은 옵션 `--user "$(id -u):$(id -g)"`를 붙입니다. 한 번 root로 만든 `ccache/`에는 일반 사용자의 빌드가 새 결과를 저장하지 못합니다. 캐시가 늘 비어 있다면 `ls -ln ccache`로 소유자를 봅니다. 이미지 이름은 `buildroot/.gitlab-ci.yml`에서 읽으므로 Buildroot를 올리면 이미지도 함께 바뀝니다. 2026.02.3에서는 `buildroot/base:20250218.2110`입니다.

직접 이미지를 만든다면 이 Dockerfile의 세 가지를 따릅니다. 바탕 이미지를 날짜가 붙은 태그(`debian:bookworm-20250203`)로 고정하고, 일반 사용자로 빌드하며, 소스 트리는 이미지에 넣지 않습니다. 트리를 넣으면 커밋마다 이미지를 다시 만들어야 합니다.

## 캐시 경로를 Buildroot에 알려 주기

CI가 `dl/`과 `ccache/`를 돌려줘도 Buildroot가 다른 디렉터리를 보면 소용이 없습니다. 경로는 환경 변수 두 개로 정합니다.

| 캐시 | 환경 변수 | 정하지 않으면 |
|---|---|---|
| 받은 소스 | `BR2_DL_DIR` | `buildroot/dl` |
| ccache | `BR2_CCACHE_DIR` | `$HOME/.buildroot-ccache` |

ccache는 `external/configs/`의 각 defconfig에 `BR2_CCACHE=y`가 있어야 켜집니다. 환경 변수는 위치만 바꿉니다.

여기서 자주 하는 실수는 ccache의 원래 변수인 `CCACHE_DIR`를 쓰는 것입니다. Buildroot는 자기가 빌드한 ccache를 고쳐서 이 변수를 읽지 않게 만듭니다(`package/ccache/ccache.mk` 34~52행). 각각을 정하고 Buildroot가 보는 경로를 출력했습니다. `BR_CACHE_DIR` 줄만 남기고 경로를 줄였습니다.

```text
$ CCACHE_DIR=$PWD/ccache ci/build.sh acme_qemu printvars VARS=BR_CACHE_DIR
BR_CACHE_DIR=~/.buildroot-ccache
$ BR2_CCACHE_DIR=$PWD/ccache ci/build.sh acme_qemu printvars VARS=BR_CACHE_DIR
BR_CACHE_DIR=.../product/ccache
```

첫 번째 경우 CI는 빈 `ccache/`를 저장하고 돌려주기를 반복합니다. 오류는 없습니다. 통계를 볼 때도 같은 함정이 있습니다. 컨테이너에 따로 설치한 `ccache -s`는 다른 캐시의 통계를 보여 줍니다. **Buildroot가 쓴 캐시는 `make ccache-stats`로 봅니다.**

## 다음 작업이 캐시를 찾게 하기

캐시는 이름(key)으로 저장하고 찾습니다. 보드가 둘이면 무엇을 나누고 무엇을 함께 쓸지 정해야 합니다.

![download 작업이 모든 보드의 소스를 받아 dl 캐시에 저장하고, 보드별 build 작업은 이를 읽기만 함. ccache는 보드마다 따로 읽고 쓰며, output은 작업이 끝나면 버리고 이미지와 SDK만 산출물로 남김](/images/blog/buildroot/diagrams/chapter19-cache-flow.svg)

- **`dl/`은 함께 씁니다.** 같은 버전의 busybox나 gcc 소스는 어느 보드에서나 같은 파일입니다.
- **ccache는 보드마다 나눕니다.** 두 작업이 한 이름으로 동시에 저장하면 나중 것이 먼저 것을 덮어써, 한쪽 보드는 다음에 빈 캐시나 다름없는 상태로 시작합니다. 컴파일러 버전을 바꿀 때는 key도 `ccache-v2-…`처럼 바꿔 새로 시작합니다. `BR2_CCACHE`의 도움말은 컴파일러가 바뀌어도 Buildroot가 옛 캐시를 비우지 않으니 직접 지우라고 적습니다.
- **`dl/`을 쓰는 작업은 하나로 모읍니다.** 같은 이유입니다. 소스를 받는 작업만 저장하고, 빌드 작업은 읽기만 합니다.

### GitLab CI 예

그림을 그대로 옮긴 설정입니다.

```yaml
# .gitlab-ci.yml
image: registry.gitlab.com/buildroot.org/buildroot/base:20250218.2110

variables:
  GIT_SUBMODULE_STRATEGY: recursive
  BR2_DL_DIR: $CI_PROJECT_DIR/dl
  BR2_CCACHE_DIR: $CI_PROJECT_DIR/ccache

stages: [download, build]

before_script:
  - git config --global --add safe.directory "*"
  - mkdir -p "$BR2_DL_DIR" "$BR2_CCACHE_DIR"

download:
  stage: download
  cache:
    key: dl
    paths: [dl/]
    when: always
  script:
    - ci/build.sh acme_bbb source
    - ci/build.sh acme_qemu source

build:
  stage: build
  parallel:
    matrix:
      - BOARD: [acme_bbb, acme_qemu]
  cache:
    - key: dl
      paths: [dl/]
      policy: pull
    - key: ccache-$BOARD
      paths: [ccache/]
      when: always
  script:
    - ci/build.sh "$BOARD" all ccache-stats legal-info sdk
  artifacts:
    expire_in: 2 weeks
    paths:
      - output/$BOARD/.config
      - output/$BOARD/build/build-time.log
      - output/$BOARD/images/
      - output/$BOARD/legal-info/*.csv
      - output/$BOARD/legal-info/licenses/
      - output/$BOARD/legal-info/host-licenses/
```

`policy: pull`이 읽기만 하는 부분입니다. `when: always`는 작업이 실패해도 캐시를 저장하게 합니다. 기본값은 성공했을 때만 저장하므로, 마지막 패키지에서 멈춘 빌드의 컴파일 결과가 모두 버려집니다. `cache`의 `paths`는 프로젝트 디렉터리 안이어야 하므로 두 변수도 `$CI_PROJECT_DIR` 아래로 잡았습니다.

SDK는 이미지와 같은 작업에서 만듭니다. 다음 작업에는 `output/`이 없어서, 거기서 `make sdk`를 부르면 처음부터 다시 빌드합니다. `legal-info/`에서는 목록과 라이선스 본문만 올렸습니다. 나머지인 `sources/`와 `host-sources/`에는 모든 패키지의 소스 묶음이 들어 있어 큽니다. 제품을 배포할 때는 이 소스도 필요할 수 있으니 뒤의 "산출물 남기기"처럼 저장소에 따로 보관합니다.

그래도 캐시가 이어지지 않으면 두 가지를 봅니다.

- **빌드 서버(runner)가 여러 대인가.** 캐시는 기본으로 그 서버에 남습니다. 여러 대가 나눠 쓰려면 S3 같은 저장소를 쓰는 분산 캐시를 설정해야 합니다.
- **브랜치의 보호 상태가 다른가.** GitLab은 key 뒤에 `-protected`나 `-non_protected`를 붙입니다. Developer 권한의 사용자가 `feature` 브랜치에서 돌린 작업은 보호된 `main`이 만든 캐시를 찾지 못합니다.

### GitHub Actions 예

GitHub의 캐시는 규칙이 다릅니다. **한 번 저장한 key는 고칠 수 없습니다.** 같은 key를 찾으면 끝날 때 저장하지 않습니다. 그래서 `dl`처럼 고정된 이름을 쓰면 첫날의 내용에서 멈춥니다. 내용이 바뀔 때 key도 바뀌어야 합니다.

```yaml
# .github/workflows/build.yml
name: buildroot
on:
  push:
    branches: [main]
  pull_request:

jobs:
  build:
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix:
        board: [acme_bbb, acme_qemu]
    env:
      BOARD: ${{ matrix.board }}
      BR2_DL_DIR: ${{ github.workspace }}/dl
    steps:
      - uses: actions/checkout@v7
        with:
          submodules: recursive

      - name: Configure and list the sources
        run: |
          mkdir -p dl ccache
          buildroot/utils/docker-run ci/build.sh "$BOARD"
          buildroot/utils/docker-run make -s --no-print-directory \
              -C buildroot O="$PWD/output/$BOARD" external-deps > sources.txt

      - uses: actions/cache/restore@v6
        id: dl
        with:
          path: dl
          key: dl-${{ matrix.board }}-${{ hashFiles('sources.txt') }}
          restore-keys: |
            dl-${{ matrix.board }}-
            dl-

      - name: Download
        run: buildroot/utils/docker-run ci/build.sh "$BOARD" source

      - uses: actions/cache/save@v6
        if: steps.dl.outputs.cache-hit != 'true'
        with:
          path: dl
          key: ${{ steps.dl.outputs.cache-primary-key }}

      - uses: actions/cache/restore@v6
        id: ccache
        with:
          path: ccache
          key: ccache-${{ matrix.board }}-${{ github.run_id }}-${{ github.run_attempt }}
          restore-keys: ccache-${{ matrix.board }}-

      - name: Build
        run: |
          buildroot/utils/docker-run \
              env BR2_CCACHE_DIR="$PWD/ccache" \
              ci/build.sh "$BOARD" all ccache-stats

      - uses: actions/cache/save@v6
        if: always()
        with:
          path: ccache
          key: ${{ steps.ccache.outputs.cache-primary-key }}

      - uses: actions/upload-artifact@v7
        with:
          name: image-${{ matrix.board }}
          path: output/${{ matrix.board }}/images/
          retention-days: 14
```

캐시를 찾는 단계(`restore`)와 저장하는 단계(`save`)를 나눴습니다. 둘을 합친 `actions/cache`는 작업이 성공했을 때만 저장합니다. 나누면 저장할 때를 고를 수 있습니다.

- **`dl`은 다 받은 직후에 저장합니다.** 그 뒤의 빌드가 실패해도 소스는 남습니다. 받다가 실패했을 때는 저장하지 않습니다. key를 고칠 수 없으므로, 일부만 받은 `dl`을 저장하면 다음 실행도 그 상태에서 시작합니다.
- **ccache는 `if: always()`로 늘 저장합니다.** 실패한 빌드가 만든 결과도 다음에 쓸 수 있습니다.

ccache는 빌드할 때마다 내용이 바뀌므로 key에 실행 번호와 재시도 번호를 넣습니다. 정확히 같은 key는 없지만, `restore-keys`가 앞부분이 같은 최근 캐시를 찾아 줍니다. `restore-keys`를 빠뜨리면 매번 빈 캐시로 시작합니다. `docker-run`은 `BR2_DL_DIR`만 컨테이너에 넘겨주므로 `BR2_CCACHE_DIR`는 `env`로 직접 넘겼습니다.

`dl`의 key는 `make external-deps`의 출력으로 만들었습니다. 이 설정이 받아야 할 파일 이름의 목록입니다. defconfig 파일만 hash하면 Buildroot를 올려 패키지 버전이 바뀌어도 key가 그대로입니다. 흔히 쓰는 `hashFiles('package/**/*.hash')`에는 두 방향의 문제가 있습니다. 쓰지 않는 패키지의 hash가 바뀌어도 key가 바뀌고, 커널 버전을 defconfig에서 바꾸면 받을 파일이 달라졌는데도 key가 그대로입니다. 커널만 6.18.7에서 6.18.8로 바꿔 목록을 비교했습니다.

```text
$ diff 6.18.7.txt 6.18.8.txt
29c29
< linux-6.18.7.tar.xz
---
> linux-6.18.8.tar.xz
```

48줄 중 바뀐 한 줄이 그대로 드러납니다. 목록을 만드는 데는 이 PC에서 약 1분이 걸렸습니다.

GitHub에서 캐시가 이어지지 않을 때 볼 곳도 둘입니다.

- **`main`에서 도는 빌드가 있는가.** PR(Pull Request)이 저장한 캐시는 그 PR에서만 보입니다. 다른 PR이 함께 쓸 수 있는 것은 `main`이 저장한 캐시입니다. 위 설정에 `push: branches: [main]`이 있는 이유입니다.
- **용량을 넘지 않았는가.** 기본 한도는 저장소마다 10 GB이고, 7일 동안 쓰지 않은 캐시는 지워집니다. 이 시리즈의 QEMU 설정은 `dl/`만 1.2 GB였습니다. 보드와 key가 늘면 금방 차고, 새 캐시가 옛 캐시를 밀어냅니다.

`fail-fast: false`도 필요합니다. 기본값은 `true`라서 한 보드가 실패하면 다른 보드의 작업까지 취소됩니다.

**디스크도 미리 계산합니다.** GitHub 문서가 적은 `ubuntu-24.04` 기본 runner의 저장 공간은 14 GB입니다. Ch 1의 QEMU 빌드는 `output/`만 14 GB였으므로 `acme_qemu`를 그 설정 그대로 두면 도중에 공간이 모자랄 수 있습니다. 그 빌드에서는 toolchain과 QEMU를 직접 만들었습니다. 외부 toolchain을 쓰고 QEMU를 뺀 Ch 14의 설정은 `output/build/`가 2.7 GB였습니다. 줄일 수 없다면 디스크가 큰 runner를 쓰거나 직접 운영하는 서버를 연결합니다.

## 캐시가 이어졌는지 확인하기

두 번째 빌드의 로그에서 순서대로 봅니다. 처음 어긋난 곳이 고칠 곳입니다.

| 순서 | 확인 | 어긋났다면 |
|---:|---|---|
| 1 | CI 로그에 캐시를 찾았다는 줄이 있는가 | key, 브랜치, 서버, 용량 |
| 2 | 빌드 전 `du -sh dl ccache`가 비어 있지 않은가 | 저장한 경로와 빌드가 쓴 경로가 다르다 |
| 3 | `printvars`의 `DL_DIR`, `BR_CACHE_DIR`가 그 디렉터리인가 | 환경 변수 이름, 컨테이너에 전달됐는지 |
| 4 | `build-time.log`의 `download` 단계가 짧은가 | `dl/`이 이 보드의 소스를 담고 있지 않다 |
| 5 | `make ccache-stats`의 hit 비율이 높은가 | 컴파일러나 옵션이 바뀌었다. `BR2_CCACHE_USE_BASEDIR`도 본다 |

Ch 14에서 같은 설정을 다시 빌드했을 때 hit 비율은 99.79%, 캐시 크기는 114 MB였습니다. 기본 상한은 5 GB이고, 모자라면 `make CCACHE_OPTIONS="--max-size=10G" ccache-options`로 늘립니다. 다섯 칸이 모두 맞는데 느리다면 캐시로 줄일 수 있는 만큼은 줄인 것입니다. 압축 풀기, configure, 설치는 캐시가 있어도 다시 합니다. 그때는 빌드하는 횟수를 줄입니다.

## 언제 무엇을 빌드할까

앞의 두 설정은 실행될 때마다 모든 보드를 끝까지 빌드합니다. 보드가 늘면 나눠야 합니다. 보드 3종에 개발용·제품용 설정과 toolchain 2종을 곱하면 12개 작업입니다. 빨리 끝나고 자주 걸리는 검사를 앞에 둡니다.

| 언제 | 무엇을 | 찾아내는 것 |
|---|---|---|
| 모든 PR | 모든 보드의 `ci/build.sh <board>` | 빠진 설정. 컴파일하지 않는다 |
| 모든 PR | 바뀐 보드의 이미지 | 컴파일과 설치 오류 |
| `main`에 합칠 때 | 모든 보드 | 다른 보드에 생긴 문제. 공유 캐시도 채운다 |
| 매일 밤 | 빈 `output/`과 빈 ccache로 전체 | 캐시가 가리고 있던 오류 |
| 태그 | 제품 설정, 산출물 배포 | 새로 찾는 것은 없음. 배포할 이미지를 만든다 |

GitLab에서는 앞의 설정에 다음을 더합니다. `build`에는 `rules`만 새로 넣고 나머지 줄은 그대로 둡니다.

```yaml
check:
  stage: download
  script:
    - ci/build.sh acme_bbb
    - ci/build.sh acme_qemu

build:
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule"
      variables:
        BR2_CCACHE_DIR: $CI_PROJECT_DIR/ccache-nightly   # never cached, so empty
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_TAG
```

`check`는 설정만 검사하므로 브랜치에 올릴 때마다 돕니다. `rules`가 없는 `download`도 함께 돕니다. 이미지를 빌드할 때만 소스를 받으려면 `build`의 `if` 세 줄을 `download`에도 적습니다. 이미지는 `main`, 예약 실행, 태그에서만 빌드합니다. 예약 실행에서는 ccache의 위치를 캐시하지 않는 디렉터리로 바꿔 빈 상태로 시작합니다. 표의 둘째 줄까지 하려면 보드마다 `build` 작업을 나누고, 그 보드의 파일 경로를 `rules:changes`에 적습니다.

### 부팅까지 시키기

Buildroot 자신의 CI는 defconfig마다 네 단계를 차례로 실행합니다(`support/misc/gitlab-ci.yml.in`).

1. `make <이름>_defconfig`
2. `check-dotconfig.py`로 설정 검사
3. `make world legal-info`. 전체 로그는 `build.log`에 남긴다
4. `boot-qemu-image.py <이름>_defconfig`로 QEMU에서 부팅

앞의 셋은 이 글의 `ci/build.sh`에도 있습니다. 넷째를 더하면 "빌드는 됐는데 켜지지 않는" 이미지를 보드에 올리기 전에 거를 수 있습니다. 하지만 **이 스크립트를 `acme_qemu`에 그대로 쓰면 부팅하지 않고 성공으로 끝납니다.** 다음 세 경우에 종료 코드가 0이기 때문입니다.

- 이름이 `qemu_`로 시작하지 않는다.
- `output/images/start-qemu.sh`가 없다. 이 글의 결과물은 `output/acme_qemu/images/`에 있다.
- `start-qemu.sh`가 QEMU 실행 파일을 찾지 못했다.

`support/scripts/boot-qemu-image.py`를 `ci/boot-qemu.py`로 복사해 세 곳을 고칩니다.

```diff
-    # Ignore non Qemu defconfig
-    if not sys.argv[1].startswith('qemu_'):
-        sys.exit(0)
-
-    if not os.path.exists('output/images/start-qemu.sh'):
+    qemu_start = os.path.abspath(f'output/{sys.argv[1]}/images/start-qemu.sh')
+    if not os.path.exists(qemu_start):
         print('qemu-start.sh is missing, cannot test.')
-        sys.exit(0)
+        sys.exit(1)
 
-    qemu_start = os.path.join(os.getcwd(), 'output/images/start-qemu.sh')
-
@@
             print('qemu-start.sh could not find the qemu binary')
-            sys.exit(0)
+            sys.exit(1)
```

`start-qemu.sh`도 저절로 생기지 않습니다. `board/qemu/post-image.sh`는 defconfig 이름을 `board/qemu/*/readme.txt`에서 찾아 QEMU 명령을 가져오는데, `acme_qemu_defconfig`는 거기에 없습니다. 바탕으로 삼은 defconfig의 이름을 대신 넘깁니다.

```text
BR2_ROOTFS_POST_IMAGE_SCRIPT="board/qemu/post-image.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="qemu_aarch64_virt_defconfig"
```

그다음 빌드 뒤에 `buildroot/utils/docker-run ci/boot-qemu.py acme_qemu`를 실행합니다. 스크립트는 `buildroot login:`이 나오기를 기다리므로 호스트 이름을 바꿨다면 그 문구도 고칩니다. 실제 이미지를 부팅하지는 않았고, QEMU 대신 가짜 `start-qemu.sh`로 종료 코드를 확인했습니다. 파일이 없을 때와 QEMU를 찾지 못할 때는 원본이 0, 고친 것이 1이었습니다. 로그인 문구와 종료까지 흉내 낸 경우에는 고친 것이 0으로 끝났습니다.

## CI 밖에서도 함께 쓰는 dl

개발자 컴퓨터까지 소스를 함께 쓰려면 CI의 캐시로는 부족합니다. 규모에 맞춰 둘 곳을 정합니다.

| 상황 | 둘 곳 | 주의할 점 |
|---|---|---|
| 컴퓨터 한 대 | 로컬 디렉터리를 `BR2_DL_DIR`로 | `buildroot/dl`은 `make distclean`이 지운다 |
| 한 사무실 | NFS 공유 디렉터리 | 서버가 멈추면 모두 멈춘다 |
| 여러 곳, 클라우드 | S3 같은 객체 저장소 | 처음에는 받는 시간이 든다 |

S3라면 빌드 앞뒤에 한 줄씩 넣습니다.

```bash
aws s3 sync s3://buildroot-cache/dl "$BR2_DL_DIR" --only-show-errors
# ... build ...
aws s3 sync "$BR2_DL_DIR" s3://buildroot-cache/dl --only-show-errors --size-only
```

올릴 때 `--size-only`를 붙입니다. 기본 동작은 크기가 같아도 로컬 파일의 수정 시각이 더 새로우면 다시 올립니다. 새로 받은 파일은 늘 시각이 새로우므로, 붙이지 않으면 같은 파일을 반복해서 올리게 됩니다. ccache를 S3에 둘 때는 작은 파일이 많으므로 `tar`로 묶어 하나로 올립니다.

## 산출물 남기기

몇 달 뒤 현장의 보드에서 문제가 나오면 그 이미지를 만든 커밋부터 찾습니다. 이미지만 남기지 말고 함께 필요한 것을 같은 이름 아래 둡니다.

| 산출물 | 만드는 곳 | 쓰는 때 |
|---|---|---|
| `sdcard.img`, rootfs | `output/<board>/images/` | 생산, 재현 |
| `.config`, `build-time.log` | `output/<board>/` | 설정 비교, 느려진 단계 찾기 |
| SDK | `make sdk` | 응용 프로그램 개발([Ch 17](/blog/embedded/buildroot/chapter17-sdk)) |
| 라이선스 자료, SBOM(Software Bill of Materials) | `make legal-info`, `make show-info \| utils/generate-cyclonedx` | 배포 심사, 취약점 추적([Ch 18](/blog/embedded/buildroot/chapter18-security-cve)) |
| 업데이트 번들 | 서명 단계 | 현장 업데이트([Ch 16](/blog/embedded/buildroot/chapter16-ota)) |

경로에 보드 이름과 커밋을 넣습니다. 보드 이름이 없으면 두 보드의 `sdcard.img`가 서로를 덮어씁니다.

```bash
set -eu
rev=$(git describe --tags --always --dirty)
aws s3 cp --recursive --no-follow-symlinks "output/$BOARD/images/" \
    "s3://artifacts.example.com/$BOARD/$rev/images/"
aws s3 cp "output/$BOARD/.config" \
    "s3://artifacts.example.com/$BOARD/$rev/config"
```

보드마다 결과물이 다르므로(`acme_qemu`에는 `sdcard.img`가 없습니다) `images/`를 통째로 올립니다. `--no-follow-symlinks`가 없으면 `rootfs.ext4`처럼 다른 파일을 가리키는 링크도 같은 내용으로 한 번 더 올라갑니다. `--dirty`는 커밋하지 않은 변경이 있으면 이름에 표시합니다. 앞의 두 설정은 예를 짧게 하려고 `images/` 전체를 CI 산출물로 올립니다. 용량 한도에 걸리면 큰 파일은 이렇게 저장소로 보내고, `artifacts`와 `upload-artifact`의 경로에는 `.config`와 `build-time.log`만 남깁니다. 이 시리즈에서 `sdcard.img`는 208 MB(Ch 10), SDK는 277 MB(Ch 17)였습니다.

서명 키는 PR 빌드에 주지 않습니다. PR의 코드가 그대로 실행되므로 키를 읽을 수 있습니다. 서명은 보호된 태그에서 도는 작업에만 둡니다. 태그별 저장과 서명 순서는 [BSP Development Ch 20](/blog/embedded/bsp/chapter20-production)에 있습니다.

## 정리

- 먼저 `dl/`을 이어 쓰고, 그것이 확인되면 ccache를 더합니다. ccache가 매번 비어 있으면 끄는 편이 빠릅니다.
- Buildroot에 경로를 알리는 변수는 `BR2_DL_DIR`와 `BR2_CCACHE_DIR`입니다. `CCACHE_DIR`는 무시됩니다.
- GitLab에서는 저장하는 작업을 하나로 모으고, GitHub에서는 내용이 바뀔 때 key가 바뀌게 합니다.
- 초록불을 믿으려면 `check-dotconfig.py`와 `BR_FORCE_CHECK_DEPENDENCIES=YES`를 넣습니다. 부팅 검사는 일부러 실패하게 해 보고 빨간불이 켜지는지 확인합니다. 캐시는 빌드를 빠르게 할 뿐, 원하는 설정으로 빌드됐는지는 알려 주지 않습니다.

## 다음 장 예고

[Ch 20: Yocto 마이그레이션](/blog/embedded/buildroot/chapter20-yocto-migration)에서는 지난 릴리스에서 반복한 일로 이전 여부를 정하고, 앱 하나를 두 시스템에서 빌드해 차이를 확인합니다.

## 관련 항목

- [Ch 14: 빌드 캐싱](/blog/embedded/buildroot/chapter14-build-caching)에서 이 글이 쓴 시간을 어떻게 쟀는지 봅니다.
- [Ch 18: Security·CVE 추적](/blog/embedded/buildroot/chapter18-security-cve)의 취약점 검사를 매일 밤 작업에 넣을 수 있습니다.
- [GitLab 문서: Caching in GitLab CI/CD](https://docs.gitlab.com/ci/caching/)에 분산 캐시와 key의 접미사 규칙이 있습니다.
- [GitHub 문서: Dependency caching reference](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)에 캐시가 보이는 범위와 용량 한도가 있습니다.
- [Buildroot 2026.02.3의 `support/misc/gitlab-ci.yml.in`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/support/misc/gitlab-ci.yml.in)은 defconfig마다 도는 작업의 원본입니다.
