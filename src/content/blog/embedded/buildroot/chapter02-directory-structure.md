---
title: "Buildroot 디렉터리 구조 분해 — board·configs·dl·output"
slug: "embedded/buildroot/chapter02-directory-structure"
date: 2026-05-19T09:02:00
description: "Buildroot에서 고친 파일이 다음 빌드에 사라지지 않으려면 어디를 고쳐야 하는지, 디스크가 찼을 때 무엇을 지워도 되는지 디렉터리별로 정리합니다. output/target만 지우면 왜 복구되지 않는지도 확인합니다."
series: "Buildroot Practical"
seriesOrder: 2
tags: [embedded, buildroot, directory]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **Buildroot의 디렉터리는 사람이 고치는 곳, 받아 두는 곳, 빌드가 만드는 곳으로 나뉩니다.** 빌드가 만드는 `output/`을 고치면 그 변경은 언젠가 사라집니다.

## 어떤 문제를 푸는가

보드에 로그인할 때마다 쓸 `alias` 하나를 `output/target/etc/profile`에 더했습니다. `make`를 다시 실행하고 부팅하니 잘 됩니다. 그런데 며칠 뒤 `make clean all`을 했더니 `alias`가 없어졌고, 같은 저장소를 받은 동료의 이미지에는 처음부터 없었습니다.

**처음에는 되던 변경이 왜 사라졌을까요? 그리고 어디를 고쳤어야 할까요?** 이 질문에 답하면 Buildroot의 디렉터리 구조가 거의 다 보입니다. 이어서 같은 기준으로, 디스크가 찼을 때 무엇을 지워도 되는지도 정합니다.

목록과 개수는 **Buildroot 2026.02.3**(지원 종료) 소스에서, `output/`과 `dl/`의 크기는 [Ch 1](/blog/embedded/buildroot/chapter01-problem)에서 `qemu_aarch64_virt_defconfig`를 빌드한 결과에서 가져왔습니다.

## 세 종류로 나누기

받은 직후의 트리에는 디렉터리가 열두 개 있고(`.github` 같은 숨은 것 제외), `output/`과 `dl/`은 빌드를 시작한 뒤에 생깁니다.

| 종류 | 디렉터리 | 고치면 |
|---|---|---|
| 사람이 고치는 곳 | `configs/`, `board/`, `package/`, `fs/`, `boot/`, `linux/` 등 | git에 남고 다음 빌드에도 쓰임 |
| 받아 두는 곳 | `dl/` | 고치지 않음. 지우면 다시 받음 |
| 빌드가 만드는 곳 | `output/` | 다시 빌드하면 사라질 수 있음 |

`.gitignore`가 `/output*`과 `/dl`을 제외하므로, 뒤의 두 곳은 커밋되지 않습니다. 동료의 PC에 변경이 없었던 이유입니다.

한 번의 빌드에서 데이터는 위에서 아래로 흐릅니다.

![defconfig가 .config가 되고, dl에 받은 소스가 output/build에서 빌드되어 output/target에 모인 뒤 output/images의 이미지가 된다](/images/blog/buildroot/diagrams/chapter02-build-flow.svg)

처음의 `etc/profile`은 `output/target/`에서 고쳤습니다. 그 아래 단계인 이미지에는 반영됐지만, 위에서 다시 흘러 내려오면 원래 파일로 돌아갑니다. 매뉴얼의 [대상 파일시스템 고치기](https://buildroot.org/downloads/manual/manual.html#rootfs-custom) 절도 이 방법을 "only useful for quick tests"라고 적습니다.

시험조차 되지 않는 파일도 있습니다. `etc/hostname`과 로그인 문구 `etc/issue`는 `make`를 할 때마다 설정값으로 다시 씁니다. 이런 값은 menuconfig의 System configuration 메뉴에서 바꿉니다.

## 사람이 고치는 곳

### package/ — 프로그램을 어떻게 만드나

패키지 하나가 디렉터리 하나입니다. 2026.02.3에는 2,941개가 있습니다. busybox를 보면 어떤 파일이 들어가는지 알 수 있습니다.

| 파일 | 역할 | busybox의 예 |
|---|---|---|
| `Config.in` | menuconfig에 보일 옵션 | `Config.in` |
| `<name>.mk` | 버전, 소스 주소, 의존성, 빌드·설치 방법 | `busybox.mk` |
| `NNNN-*.patch` | 소스에 순서대로 적용할 패치 | 14개 |
| `<name>.hash` | 받은 파일이 맞는지 확인할 hash | `busybox.hash` |
| `S<NN><name>` | 부팅할 때 실행할 init 스크립트 | `S01syslogd`, `S50crond` |
| `<name>.service` | systemd용 서비스 파일 | `telnetd.service` |

앞의 두 파일이 짝을 이룹니다. 둘이 어떻게 이어지는지는 [Ch 5](/blog/embedded/buildroot/chapter05-package-system)에서 봅니다.

### configs/와 board/ — 어떤 보드용으로 만드나

`configs/`에는 보드마다 시작점이 되는 defconfig가 있습니다. 308개이고 그중 46개가 QEMU용이라, 보드 없이도 여러 CPU 아키텍처를 빌드해 볼 수 있습니다. defconfig에는 기본값과 다른 옵션만 적습니다. `qemu_aarch64_virt_defconfig`는 18줄뿐이지만 `make`가 이를 펼치면 수천 줄의 `.config`가 됩니다.

`.config`도 고칠 수는 있지만 `.gitignore`가 제외하는 파일입니다. menuconfig로 바꾼 것은 `make savedefconfig`로 defconfig에 옮겨야 남습니다([Ch 3](/blog/embedded/buildroot/chapter03-kconfig)).

`board/`에는 defconfig의 옵션만으로 적을 수 없는 파일이 있습니다. BeagleBone의 자료는 만든 회사 이름 아래에 있습니다.

```text
$ ls board/beagleboard/beaglebone/
extlinux.conf
genimage.cfg
linux-sgx.fragment
patches
post-build.sh
readme.txt
rootfs_overlay
uEnv.txt
```

`genimage.cfg`는 SD 카드의 파티션 배치이고, `post-build.sh`는 이미지를 만들기 직전에 실행되는 스크립트입니다. `readme.txt`에는 그 보드의 빌드 명령과 결과 파일, SD 카드에 쓰는 방법이 있으니 처음 쓰는 보드라면 먼저 읽습니다. 이 디렉터리에 파일을 넣는 것만으로는 아무 일도 없습니다. **defconfig가 경로를 적어야 쓰입니다.**

```text
BR2_ROOTFS_POST_BUILD_SCRIPT="board/beagleboard/beaglebone/post-build.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="-c board/beagleboard/beaglebone/genimage.cfg"
```

### 처음 문제의 답: overlay에 둡니다

사라진 `alias`도 `board/`에 두면 됩니다. overlay 폴더를 만들고, 그 안에 이미지와 같은 경로로 파일을 둡니다. 여기서는 알아보기 쉽게 Buildroot 트리 안에 만듭니다. 제품이라면 뒤에 나오는 `BR2_EXTERNAL`로 트리 밖에 둡니다.

```bash
mkdir -p board/acme/rootfs-overlay/etc/profile.d
echo "alias ll='ls -l'" > board/acme/rootfs-overlay/etc/profile.d/acme.sh
```

defconfig에는 이 폴더를 가리키는 줄을 적습니다. 두 가지를 모두 커밋하면 동료의 이미지에도 들어갑니다.

```text
BR2_ROOTFS_OVERLAY="board/acme/rootfs-overlay"
```

defconfig를 고친 것만으로는 바뀌지 않습니다. `.config`가 이미 있으면 `make`는 defconfig를 다시 읽지 않기 때문입니다. `make <이름>_defconfig`로 다시 적용한 뒤 `make`를 실행합니다. 이때 `.config`를 새로 쓰므로, menuconfig에서 바꾼 것이 있으면 먼저 defconfig에 저장합니다([Ch 3](/blog/embedded/buildroot/chapter03-kconfig)).

그러면 빌드할 때마다 이 파일이 `output/target/`에 복사됩니다. 기본 `etc/profile`은 `profile.d/`의 `.sh` 파일을 모두 읽으므로, 원래 파일을 바꾸지 않아도 됩니다([Ch 7](/blog/embedded/buildroot/chapter07-board-customize)).

### 나머지 디렉터리

| 디렉터리 | 열어 볼 때 |
|---|---|
| `fs/` | 이미지 형식(ext2, squashfs 등 16종)의 옵션과 만드는 명령. 고르는 법은 [Ch 8](/blog/embedded/buildroot/chapter08-filesystems) |
| `linux/` | 커널을 받고 빌드하는 규칙. 커널은 `package/`에 없음 |
| `boot/` | U-Boot, GRUB2, TF-A 등 부트로더 21종 |
| `toolchain/` | 컴파일러를 직접 만들지, 받아 쓸지 정하는 규칙 |
| `arch/` | CPU 종류와 ABI 옵션 |
| `system/` | rootfs의 기본 디렉터리, 권한 표 |
| `support/` | menuconfig, `genimage.sh` 등 빌드가 부르는 도구 |
| `utils/` | `check-package`, `docker-run` 등 사람이 직접 부르는 도구 |
| `docs/` | 매뉴얼의 원본 |

실제 제품에서는 이 트리에 직접 쓰지 않는 편이 낫습니다. Buildroot를 올릴 때 충돌하기 때문입니다. 같은 모양의 `configs/`, `board/`, `package/`를 트리 밖에 두는 방법이 `BR2_EXTERNAL`입니다([Ch 6](/blog/embedded/buildroot/chapter06-br2-external)).

## output/ — 빌드가 만드는 곳

위의 QEMU 빌드가 만든 `output/`은 약 14 GB였습니다.

| 경로 | 크기 | 들어 있는 것 |
|---|---:|---|
| `build/` | 13 GB | 패키지마다 푼 소스와 컴파일 결과. 단계 기록 파일 |
| `host/` | 1.1 GB | PC에서 실행할 도구와 cross toolchain |
| `target/` | 4.4 MB | 보드에 들어갈 파일을 모으는 곳 |
| `images/` | 21 MB | `Image`, `rootfs.ext2` 등 보드에 넣을 결과 |
| `staging/` | — | `host/` 안의 sysroot를 가리키는 링크 |

`staging/`과 `target/`은 이름만으로 구별하기 어렵습니다. `staging/`은 다른 패키지를 컴파일할 때 쓸 헤더와 라이브러리이고, `target/`은 보드에서 실행할 때 필요한 파일입니다. 헤더는 보드에 필요 없으므로 `target/`에는 없습니다.

**`target/`을 그대로 보드에 복사하면 안 됩니다.** 일반 사용자로 빌드하므로 파일 소유자가 root가 아니고 장치 파일도 없습니다. 이미지를 만들 때 복사본에 소유자와 권한을 입힙니다. 보드에는 `images/`의 파일을 씁니다. `target/` 안의 `THIS_IS_NOT_YOUR_ROOT_FILESYSTEM`이 이 실수를 막으려고 둔 파일입니다.

### target/만 지우면 복구되지 않습니다

`output/target/`에 시험한 흔적이 쌓였으니 이 폴더만 지우고 `make`를 하면 깨끗해질 것 같습니다. 실제로는 그렇지 않습니다. Buildroot는 패키지의 각 단계를 마치면 `output/build/<패키지>/`에 `.stamp_target_installed` 같은 빈 파일을 남깁니다. 다음 `make`는 **설치된 파일이 아니라 이 기록만 보고** 단계를 건너뜁니다.

모든 패키지의 기록이 있는 상태에서 `target/`을 지우고, `make`가 실행하려는 단계를 `make -n`으로 뽑았습니다.

```text
>>>   Finalizing host directory
>>>   Finalizing target directory
>>>   Sanitizing RPATH in target tree
>>>   Sanity check in overlays
>>>   Generating root filesystems common tables
>>>   Generating filesystem image rootfs.ext2
>>>   Executing post-image script board/qemu/post-image.sh
```

`busybox … Installing to target` 같은 줄이 하나도 없습니다. `target/`이 멀쩡할 때와 똑같은 목록입니다. `make -n`은 할 일을 적기만 하므로 끝까지 나오지만, 실제로 실행하면 둘째 줄 `Finalizing target directory`에서 멈춥니다. 고치려는 파일이 없기 때문입니다.

```text
sed: can't read .../target/etc/inittab: No such file or directory
make: *** [Makefile:759: target-finalize] Error 2
```

두 결과는 빌드한 트리 대신 기록 파일만 만들어 놓고 얻었습니다. 지운 파일을 다시 설치하는 단계가 없으므로, 이때는 `make clean all`로 처음부터 빌드합니다.

반대로 `output/build/busybox-1.37.0/`을 지우면 기록도 함께 없어지므로, busybox만 다운로드 확인부터 다시 합니다. `make busybox-dirclean`이 하는 일입니다.

`host/`도 같습니다. 도구를 설치했다는 기록이 `output/build/`에 남아 있어, 폴더만 지우면 `make`가 다시 설치하지 않습니다.

### 무엇을 지워도 되나

![output의 네 디렉터리와 지운 뒤의 결과. build를 지우면 모든 패키지를 다시 빌드하고, host와 target은 make로 복구되지 않으며, images는 rootfs만 다시 생긴다](/images/blog/buildroot/diagrams/chapter02-output-layout.svg)

| 하려는 일 | 명령 | 치르는 값 |
|---|---|---|
| 패키지 하나를 처음부터 | `make <pkg>-dirclean` 뒤 `make` | 그 패키지의 빌드 시간 |
| 지운 `images/`의 커널을 되살리기 | `make linux-reinstall` 뒤 `make` | 짧음. rootfs는 `make`만으로 생김. 부트로더를 쓰는 보드는 `make uboot-reinstall`도 함께 |
| `output/`을 비워 14 GB 확보 | `make clean` | 다음에 전체 빌드. `.config`와 `dl/`은 남음 |
| 설정까지 처음으로 | `make distclean` | 전체 빌드. **`.config`와 트리 안의 `dl/`도 지워짐** |

> ⚠️ `make distclean`은 저장하지 않은 menuconfig 변경도 지웁니다. 먼저 `make savedefconfig`로 defconfig에 옮깁니다.

`make clean`도 `output/build/`에서 직접 고친 소스를 지웁니다. 남겨야 할 수정은 `package/<pkg>/`의 패치 파일로 만듭니다. ccache를 켰다면 그 저장소는 기본으로 `~/.buildroot-ccache`에 있어서 두 명령 모두 건드리지 않습니다.

## dl/ — 받아 두는 곳

받은 소스가 패키지마다 하나의 폴더에 쌓입니다.

```text
$ ls dl/busybox dl/linux
dl/busybox:
busybox-1.37.0.tar.bz2

dl/linux:
linux-6.18.7.tar.xz
```

QEMU 빌드 하나에 1.2 GB였고, 그중 631 MB가 저장소째 받는 glibc였습니다. 지워도 다시 받을 수 있지만, 인터넷의 원본이 사라졌다면 다시 받지 못할 수 있습니다. 그래서 `dl/`은 트리 밖에 두는 편이 안전합니다. 환경 변수 `BR2_DL_DIR`은 `.config`의 값보다 먼저 적용되고, 여러 트리가 함께 쓸 수 있습니다.

```bash
export BR2_DL_DIR=$HOME/buildroot-dl
```

회사 안에서 인터넷 접근이 막혀 있으면 내부 서버를 먼저 찾게 합니다. 둘째 줄을 켜면 다른 곳은 시도하지 않으므로, 내부 서버에 없는 소스는 바로 실패합니다.

```text
BR2_PRIMARY_SITE="https://mirror.corp.example.com/buildroot"
BR2_PRIMARY_SITE_ONLY=y
```

## 문제가 생기면 어디를 보나

빌드가 흐르는 순서대로, 결과가 처음으로 어긋난 곳을 찾습니다.

| 증상 | 볼 곳 |
|---|---|
| 켠 옵션이 적용되지 않음 | `.config`에 그 줄이 있는지. 없으면 조건이 안 맞아 빠진 것([Ch 3](/blog/embedded/buildroot/chapter03-kconfig)) |
| 다운로드나 hash 오류 | `dl/<pkg>/`의 파일과 `package/<pkg>/<pkg>.hash` |
| 컴파일 오류 | `output/build/<pkg>-<version>/`. autotools 패키지는 `config.log`도 |
| 파일이 이미지에 없음 | 먼저 `output/target/`에 있는지 확인 |
| `target/`에는 있고 이미지에는 없음 | `<pkg>-rebuild`만 하고 `make`를 하지 않았는지 |
| `Maybe you need to increase the filesystem size` | rootfs가 커짐. `BR2_TARGET_ROOTFS_EXT2_SIZE` |
| 뺀 패키지의 파일이 남음 | Buildroot는 뺀 패키지의 파일을 지우지 않음. `make clean all` |

`target/`의 파일을 어느 패키지가 설치했는지 모르면 설치 목록에서 찾습니다. 목록은 `패키지,./경로` 형식입니다.

```bash
grep 'etc/init.d/S50crond' output/build/packages-file-list.txt
```

아무것도 나오지 않으면 패키지가 아니라 overlay나 post-build 스크립트가 넣은 파일일 수 있습니다. `make O=...`로 출력 폴더를 따로 정했다면 이 장의 `output/`을 그 폴더로 바꿔 읽습니다. `.config`도 그 안에 있습니다.

## 정리

- 고치기 전에 "이 파일은 누가 만들었나"를 묻습니다. `output/`에 있다면 빌드가 만든 것이므로, 그 파일을 만든 `board/`, `package/`, defconfig를 고칩니다.
- `output/target/`을 고치는 것은 잠깐 시험할 때만 씁니다. 되는 것을 확인하면 overlay로 옮깁니다.
- `output/`의 일부만 지우면 단계 기록과 실제 파일이 어긋납니다. 패키지 하나는 `dirclean`, 전체는 `make clean`을 씁니다.
- `distclean`은 `.config`와 트리 안의 `dl/`까지 지웁니다.

## 다음 장 예고

[Ch 3](/blog/embedded/buildroot/chapter03-kconfig)에서는 흐름의 맨 위에 있는 defconfig와 `.config`를 다룹니다. menuconfig에서 고른 것이 어떻게 저장되고, 어떤 줄이 말없이 빠지는지 봅니다.

## 관련 항목

- [Ch 4: 첫 빌드](/blog/embedded/buildroot/chapter04-first-build) — 단계 기록 파일의 종류와, `rebuild`·`reconfigure`가 어디부터 다시 하는지
- [Ch 5: 패키지 시스템](/blog/embedded/buildroot/chapter05-package-system) — 고친 것이 반영되지 않을 때와 이미지에 파일이 없을 때 좁히는 순서
- [Ch 14: 빌드 캐시](/blog/embedded/buildroot/chapter14-build-caching) — `dl/`과 ccache를 여러 빌드가 함께 쓰는 법
- [Buildroot 매뉴얼: full rebuild가 필요한 때](https://buildroot.org/downloads/manual/manual.html#full-rebuild) — 어떤 변경에 `make clean all`이 필요한지
