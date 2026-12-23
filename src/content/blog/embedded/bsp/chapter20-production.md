---
title: "BSP 양산 환경 구축 — CI/CD·재현 가능 빌드·서명"
slug: "embedded/bsp/chapter20-production"
date: 2026-05-18T09:20:00
description: "석 달 뒤 돌아온 보드 한 대에서 소스 커밋, 빌드 환경, 서명 키, 라인 기록, SBOM까지 거슬러 갈 수 있도록 빌드·서명·라인에 증거를 남깁니다."
series: "BSP Development"
seriesOrder: 20
tags: [embedded, bsp, ci-cd, signing, production]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"양산 준비는 돌아온 보드 한 대를 설명할 수 있게 만드는 일입니다."** 같은 소스에서 같은 바이너리가 나오게 하고, 허락받은 것만 꺼낼 수 없는 키로 서명하고, 보드마다 무엇을 썼는지 라인에서 기록합니다. 셋 중 하나가 빠지면 증거가 그 자리에서 끊깁니다.

## 어떤 상황에서 쓰나

출하 석 달 뒤 고객이 보드 한 대를 돌려보냈습니다. 로그가 저장 공간을 다 채워 멈춘다고 합니다. 개발팀이 책상 위의 보드로는 재현하지 못합니다. 받은 사람은 네 가지를 답해야 합니다.

1. 이 보드에 든 바이너리는 어느 소스로, 무엇으로 만들었나?
2. 누가 출하를 허락했고, 어느 키로 서명했나?
3. 라인에서 제대로 썼고, 시험을 통과했나?
4. 같은 문제를 가진 보드는 어느 것인가?

개발할 때는 이 질문이 나오지 않습니다. 보드가 책상 위에 있고, 빌드한 PC도 옆에 있기 때문입니다. 양산에서는 보드가 수천 대로 늘고, 만든 PC는 업그레이드되고, 담당자도 바뀝니다. 그때 가서 답을 만들 수는 없으므로 빌드하고, 서명하고, 보드에 쓰는 순간마다 증거를 남겨야 합니다.

![돌아온 보드의 시리얼에서 라인 기록과 이미지 해시를 거쳐 소스 커밋, 빌더 이미지, 서명 키, SBOM으로 이어지는 증거 사슬](/images/blog/bsp/diagrams/ch20-evidence-chain.svg)

그림의 왼쪽 아래, 두 갈래가 만나는 곳에 이미지의 SHA-256 해시가 있습니다. 라인은 "이 보드에 이 해시를 썼다"를 남기고, 빌드와 서명은 "이 해시는 이렇게 만들었다"를 남깁니다. SBOM(Software Bill of Materials, 소프트웨어 구성 목록)은 이미지에 든 소프트웨어의 이름과 버전 목록입니다. 이 글은 작은 BSP 하나로 그림의 화살표를 하나씩 만들고, 마지막에 돌아온 보드에서 거꾸로 따라갑니다.

실험 환경은 arm64 Debian 13(gcc 14.2, e2fsprogs 1.47.2, OpenSSL 3.5, SoftHSM 2.6.1)입니다. BSP는 버전을 출력하는 프로그램 `mybsp-id`, BusyBox, 설정 파일 하나를 담은 8 MB ext4 이미지이고, 보드는 16 MB 파일로 대신합니다. 준비 명령과 긴 파일은 [글 끝](#전체-코드로-재현하기)에 있고, 본문의 명령은 위에서부터 차례로 실행하면 됩니다.

## 같은 소스면 같은 바이너리인가

재현 가능 빌드(reproducible build)는 같은 소스, 같은 빌드 환경, 같은 절차로 누가 다시 빌드해도 바이트까지 같은 결과가 나오는 빌드입니다. 이것이 되면 "이 바이너리는 저 커밋에서 나왔다"는 말을 믿을 필요가 없습니다. 다시 빌드해서 비교하면 됩니다. 되지 않으면 해시가 달라도 소스가 다른 것인지 빌드한 날이 다른 것인지 가릴 수 없습니다.

### 두 환경에서 빌드해 비교한다

재료가 되는 프로그램은 자기가 어느 빌드인지 출력합니다. 현장에서 흔히 쓰는 모양이고, 재현성을 깨는 것도 골고루 들어 있습니다.

```c title="mybsp/mybsp-id.c"
/* mybsp-id: print which build is running on this board */
#include <stdio.h>

int main(void)
{
    puts("version " VERSION "\ncommit  " COMMIT
         "\nbuilt   " __DATE__ " " __TIME__ " UTC by " BUILDER);
    return 0;
}
```

환경 A는 개발자 PC의 일반 사용자이고, 환경 B는 컨테이너 안의 root입니다. 사용자 이름, 경로, locale, umask가 모두 다릅니다. `steps.sh`는 `FIX` 값이 하나 오를 때마다 차이의 원인을 하나씩 더 없앱니다. strip은 실행에 필요 없는 디버그 정보를 지워 파일을 줄이는 작업이고, `steps.sh`는 지우기 전과 후의 파일을 모두 남깁니다.

```bash title="steps.sh"
#!/bin/bash
# usage: FIX=0..5 steps.sh SRC OUT    each level removes one more difference
set -e; PATH=$PATH:/usr/sbin
src=$(realpath "$1") fix=${FIX:-0} map="" by=$(whoami)@$(uname -n)
rm -rf "$2"; mkdir -p "$2"/root/{bin,etc}; out=$(realpath "$2")
[ "$fix" -ge 1 ] && export SOURCE_DATE_EPOCH=1700000000
[ "$fix" -ge 2 ] && by=release
[ "$fix" -ge 3 ] && map="-ffile-prefix-map=$src=."
[ "$fix" -ge 4 ] && export LC_ALL=C
cd "$src"
${CC:-gcc} -O2 -g $map -DVERSION='"1.5.0"' -DCOMMIT='"test"' -DBUILDER="\"$by\"" \
    -o "$out/mybsp-id" mybsp-id.c
strip -o "$out/root/bin/mybsp-id" "$out/mybsp-id"
cat conf.d/*.conf > "$out/root/etc/mybsp.conf"
if [ "$fix" -lt 5 ]; then
    mke2fs -q -t ext4 -d "$out/root" "$out/mybsp.img" 8M
else
    id=6d796273-7000-4000-8000-000000010500
    tar -C "$out/root" --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 \
        --numeric-owner --mode=u=rwX,go=rX -cf "$out/root.tar" .
    mke2fs -q -t ext4 -d "$out/root.tar" -U $id -E hash_seed=$id "$out/mybsp.img" 8M
fi
```

```bash
for n in 0 1 2 3 4 5; do
    FIX=$n ./steps.sh mybsp out/a$n
    podman run --rm --network none -v "$PWD:/work" -w /work -e FIX=$n \
        mybsp-builder ./steps.sh mybsp out/b$n
    echo "FIX=$n"; ./compare.sh out/a$n out/b$n
done
```

```text
...
FIX=2
  mybsp-id             DIFFERENT
  root/bin/mybsp-id    DIFFERENT
  root/etc/mybsp.conf  DIFFERENT
  mybsp.img            DIFFERENT
FIX=3
  mybsp-id             same
  root/bin/mybsp-id    same
  root/etc/mybsp.conf  DIFFERENT
  mybsp.img            DIFFERENT
...
```

여섯 단계를 모두 모으면 이렇습니다. 고친 것은 위에서부터 쌓입니다.

| `FIX` | 더 고친 것 | 프로그램(디버그 정보 포함) | 프로그램(strip) | 설정 파일 | 이미지 |
|---:|---|---|---|---|---|
| 0 | 없음 | 다름 | 다름 | 다름 | 다름 |
| 1 | 시각: `SOURCE_DATE_EPOCH` | 다름 | 다름 | 다름 | 다름 |
| 2 | 사용자와 호스트 이름: 고정한 값 | 다름 | 다름 | 다름 | 다름 |
| 3 | 경로: `-ffile-prefix-map` | 같음 | 같음 | 다름 | 다름 |
| 4 | 정렬 순서: `LC_ALL=C` | 같음 | 같음 | 같음 | 다름 |
| 5 | 파일시스템의 UUID, 소유자, 권한 | 같음 | 같음 | 같음 | 같음 |

`SOURCE_DATE_EPOCH`는 "지금" 대신 쓸 시각을 빌드 도구에 알려 주는 환경 변수입니다. GCC는 `__DATE__`와 `__TIME__`에 이 값을 씁니다. 이 변수는 꼭 필요하지만, 그것만 넣은 `FIX=1`에서는 네 파일이 하나도 같아지지 않았습니다. 원인이 여러 개 겹쳐 있으면 하나를 고쳐도 결과가 "다름"에서 움직이지 않으므로, 무엇이 다른지 직접 봐야 합니다.

### 무엇이 다른지 diffoscope로 본다

`FIX=2`에서 출하용 바이너리(strip한 것)를 비교하면 20바이트만 다릅니다.

```bash
cmp -l out/a2/root/bin/mybsp-id out/b2/root/bin/mybsp-id | wc -l
readelf -n out/a2/root/bin/mybsp-id | grep Build
readelf -n out/b2/root/bin/mybsp-id | grep Build
```

```text
20
    Build ID: e80d55895ad33070734d4a407d1b69f9e0c45854
    Build ID: 59d8ee7d4327e0d9f0d45d6d1fbdce2c03177eb4
```

다른 20바이트는 build-id 전체입니다. build-id는 링커가 결과물의 내용으로 계산해 ELF 파일에 넣는 식별 값이고, strip하기 전에 계산하므로 디버그 정보가 다르면 같이 달라집니다. 원인인 디버그 정보는 strip이 지웠으니 이 파일만 봐서는 이유를 알 수 없습니다. strip하기 전의 파일을 diffoscope로 비교합니다. diffoscope는 파일 형식을 풀어서 어느 부분이 다른지 보여 주는 도구입니다.

```bash
diffoscope --text - out/a2/mybsp-id out/b2/mybsp-id |
    grep -E '^ *│ [-+].*(/lab/|/work/)' | sort -u | head -4
```

```text
│ -  [     0]  /home/alice/lab/mybsp
│ -  0	(line_strp)	(offset: 0): /home/alice/lab/mybsp
│ +  0	(line_strp)	(offset: 0): /work/mybsp
│ +  [     0]  /work/mybsp
```

디버그 정보에 빌드한 디렉터리가 들어 있습니다. `-ffile-prefix-map=<실제 경로>=.`는 GCC가 결과물에 적는 경로를 바꾸므로 이 차이가 사라집니다.

### 순서가 바뀌면 동작이 바뀐다

`FIX=3`에서 남은 설정 파일의 차이는 더 위험합니다. `cat conf.d/*.conf`는 셸이 정렬한 순서로 파일을 이어 붙이는데, 그 순서가 locale마다 다릅니다.

```bash
head -3 out/a3/root/etc/mybsp.conf out/b3/root/etc/mybsp.conf
```

```text
==> out/a3/root/etc/mybsp.conf <==
log_level=debug
log_level=warn

==> out/b3/root/etc/mybsp.conf <==
log_level=warn
log_level=debug
```

`en_US.UTF-8`은 대소문자를 섞어 정렬해 `audit.conf`가 먼저이고, 컨테이너의 C locale은 대문자를 앞에 두어 `Board.conf`가 먼저입니다. 같은 키가 두 번 나오면 뒤의 값을 쓰는 프로그램이라면, A에서 만든 보드는 `warn`으로, B에서 만든 보드는 `debug`로 돕니다. 소스는 한 줄도 다르지 않은데 한쪽 보드만 로그가 많이 쌓입니다. `LC_ALL=C`로 고정하면 두 빌드가 같아지지만, 두 순서 중 어느 쪽이 맞는지까지 정해 주지는 않습니다. 재현 가능하다는 것은 결과가 늘 같다는 뜻이지 옳다는 뜻이 아닙니다. 병렬 빌드가 끝난 순서대로 파일을 묶는 스크립트도 같은 문제를 만들므로, 묶기 전에 이름순으로 정렬합니다.

### 파일시스템에도 시각과 난수가 들어간다

`FIX=4`에서는 이미지에 들어갈 파일이 모두 같은데 이미지가 다릅니다.

```bash
for x in a b; do
    /usr/sbin/dumpe2fs -h out/${x}4/mybsp.img 2> /dev/null | grep -E 'UUID|Hash Seed'
    /usr/sbin/debugfs -R 'stat /bin/mybsp-id' out/${x}4/mybsp.img 2> /dev/null | grep -E 'Mode|User'
done
```

```text
Filesystem UUID:          944788a0-08d7-49e2-ac4d-4b40323be574
Directory Hash Seed:      ea6f31ec-c6ce-4184-a241-fdfa61433f76
Inode: 14   Type: regular    Mode:  0775   Flags: 0x80000
User:  1000   Group:  1000   Project:     0   Size: 67600
Filesystem UUID:          c4488570-2017-489e-8114-b570829f1acc
Directory Hash Seed:      b21c50f2-6484-4aa2-a7d6-b03b70142585
Inode: 14   Type: regular    Mode:  0755   Flags: 0x80000
User:     0   Group:     0   Project:     0   Size: 67600
```

`mke2fs`는 부를 때마다 UUID와 디렉터리 해시 seed를 난수로 만들고, 파일의 소유자와 권한은 빌드한 사용자의 것을 그대로 옮깁니다. 이 상태로 출하하면 보드의 `/bin/mybsp-id` 소유자가 UID 1000입니다. `FIX=5`는 소유자, 권한, 순서, 시각을 고정한 tar를 먼저 만들고, UUID와 seed를 지정한 `mke2fs`에 그 tar를 넣습니다. Reproducible Builds 프로젝트가 시스템 이미지에 권하는 방법이고, `mke2fs -d`에 tar를 넣으려면 e2fsprogs 1.47.1 이상이 필요합니다.

### 컴파일러 버전은 옵션으로 고정할 수 없다

`FIX=5`에서 컴파일러만 gcc 13으로 바꾸면 다시 달라집니다.

```bash
CC=gcc-13 FIX=5 ./steps.sh mybsp out/a13; ./compare.sh out/a13 out/b5
size -A out/a13/mybsp-id out/b5/mybsp-id | grep -E '^\.text'
```

```text
  mybsp-id             DIFFERENT
  root/bin/mybsp-id    DIFFERENT
  root/etc/mybsp.conf  same
  mybsp.img            DIFFERENT
.text                 344     1664
.text                 360     1664
```

기계어 자체가 다르므로 옵션으로 없앨 수 없습니다. 빌드 환경을 고정하고 무엇으로 고정했는지 기록해야 합니다. 이 글은 빌드 환경을 컨테이너 이미지로 만듭니다.

```dockerfile title="Containerfile"
FROM docker.io/library/debian@sha256:ce37a7687975666b0c8a9df65d81d466f03c8bc7296f4e1d36ecc5e4a592e0e7
RUN apt-get update && apt-get install -y --no-install-recommends \
        busybox-static=1:1.37.0-6+b9 \
        e2fsprogs=1.47.2-3+b12 \
        gcc=4:14.2.0-1 \
        libarchive13t64=3.7.4-4+deb13u1 \
        libc6-dev=2.41-12+deb13u6 \
    && rm -rf /var/lib/apt/lists/*
```

`FROM`의 digest는 바탕 이미지 하나만 고정합니다. 그 위에 설치하는 패키지는 버전을 적어도, 저장소에서 옛 버전이 사라지면 설치가 실패합니다. 그래서 **완성된 빌더 이미지를 통째로 보관하고 그 ID를 출하 기록에 적습니다.** ID는 이미지의 설정과 내용으로 계산한 해시라서, 파일로 보관했다가 다시 불러와도 그대로입니다. 저장소에서 쓰는 digest는 보관하면서 압축이 바뀌면 달라질 수 있습니다. 석 달 뒤에는 `Containerfile`로 다시 만들지 않고 보관한 이미지를 꺼내 씁니다. 태그 `mybsp-builder:latest`는 언제든 다른 이미지를 가리킬 수 있으므로 기록으로 쓸 수 없습니다.

실제 BSP는 Buildroot나 Yocto가 이 일을 대부분 맡습니다. Buildroot의 `BR2_REPRODUCIBLE`이 고치는 범위와 남는 차이는 [Buildroot Ch 18](/blog/embedded/buildroot/chapter18-security-cve#reproducible-builds--조건을-고정한-비교)에, 빌드용 컨테이너를 만드는 방법은 [Buildroot Ch 19](/blog/embedded/buildroot/chapter19-cicd)에 있습니다. 커널은 `__DATE__` 대신 자기 변수를 쓰므로 `KBUILD_BUILD_TIMESTAMP`, `KBUILD_BUILD_USER`, `KBUILD_BUILD_HOST`를 따로 고정합니다. 도구가 무엇이든 확인하는 방법은 같습니다. 서로 다른 환경에서 두 번 빌드해 비교합니다.

## 서명 키를 꺼낼 수 없게 둔다

서명은 이미지가 허락받은 것임을 보드가 스스로 확인하게 해 줍니다. 그 대신 개인키를 가진 사람은 누구나 출하 이미지를 만들 수 있습니다. 키가 한 번 복사되면 되돌릴 방법이 없고, 복사된 사실도 알 수 없습니다.

### 등급마다 키를 나눈다

표의 HSM(Hardware Security Module)은 키를 안에 둔 채 서명만 해 주는 장치입니다.

| 등급 | 쓰는 곳 | 보관 | 이 키를 믿는 보드 |
|---|---|---|---|
| 개발(dev) | 개발자 PC, 매일 빌드 | 파일. 저장소에 올리지 않음 | 책상 위의 개발 보드 |
| 시험(QA) | 내부 배포, 시험 장비 | CI의 외부 비밀 관리 서비스나 양산용과 분리한 HSM | 시험용 보드 |
| 양산(production) | 출하 이미지 | 꺼낼 수 없는 HSM | 고객에게 가는 보드 |

개발 키는 여러 PC에 복사되므로 언젠가 새어 나간다고 봅니다. 그래도 괜찮으려면 양산 보드가 개발 키를 믿지 않아야 합니다. 인증서를 쓰는 도구라면 등급마다 CA(Certificate Authority, 인증 기관)를 따로 둡니다. RAUC 번들로 만든 3단 인증서 체인과 만료 시험은 [Ch 18](/blog/embedded/bsp/chapter18-ota-recovery#서명과-보안)에 있습니다.

### 토큰 안에서 키를 만든다

HSM을 쓰면 빌드 서버는 키를 받아 오지 않고 해시를 보내 서명을 받습니다. 이때 쓰는 표준 인터페이스가 PKCS#11이고, PKCS#11에서는 키를 담은 장치를 토큰(token)이라고 부릅니다. 여기서는 같은 인터페이스를 가진 소프트웨어 토큰 SoftHSM2로 연습합니다.

```bash title="token.sh"
# usage: . ./token.sh    a software token that stands in for the HSM
T=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); mkdir -p "$T/tokens"
echo "directories.tokendir = $T/tokens" > "$T/softhsm2.conf"
[ -s "$T/pin" ] || (umask 077; printf 123456 > "$T/pin")
export SOFTHSM2_CONF=$T/softhsm2.conf PIN=$(cat "$T/pin") M=/usr/lib/softhsm/libsofthsm2.so
[ -n "$(ls "$T/tokens")" ] || softhsm2-util --init-token --free --label mybsp-prod \
    --so-pin 87654321 --pin "$PIN" > /dev/null
token() { pkcs11-tool --module $M --token-label mybsp-prod --login --pin env:PIN "$@"; }
export SIGN_KEY="pkcs11:token=mybsp-prod;object=fw-2026;type=private?pin-source=file:$T/pin"
```

토큰은 처음 한 번만 만들어집니다. 새 터미널을 열었을 때는 `. ./token.sh`만 다시 실행합니다.

실제 HSM에서는 키를 만들기 전에 [예비 장치로 옮기는 방법](#소프트웨어-토큰과-진짜-hsm의-차이)부터 정합니다. YubiHSM 2라면 옮겨도 되는 키인지를 만들 때 주는 권한으로 정하기 때문입니다.

이제 키 셋을 만듭니다. `fw-2026`은 토큰 안에서 만든 출하용 키이고, `careless`는 꺼내기를 허용한 키, `imported`는 파일로 있던 키를 넣은 것입니다. `softhsm2-util`은 토큰을 관리하고, `pkcs11-tool`은 토큰에 키를 만들거나 물어보고, `openssl`은 서명과 파일 키를 맡습니다. 옵션은 넘어가도 됩니다. 출력의 `Access` 줄에 `never extractable`과 `local`이 있는지만 봅니다.

```bash
. ./token.sh
new() { echo "$1"; token --keypairgen --key-type EC:prime256v1 --usage-sign \
    --label "$1" --id "$2" $3 2> /dev/null | grep -m1 Access; }
new fw-2026 01
new careless 02 --extractable
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out was-a-file.key
softhsm2-util --import was-a-file.key --token mybsp-prod --label imported --id 03 --pin "$PIN" > /dev/null
echo imported; token --list-objects --type privkey --id 03 2> /dev/null | grep Access

# the public half leaves the token; this is the key that boards will trust
token --read-object --type pubkey --id 01 -o prod.der > /dev/null 2>&1
openssl pkey -pubin -inform DER -in prod.der -out mybsp/keys/prod.pem
cp mybsp/keys/prod.pem .
```

```text
fw-2026
  Access:     sensitive, always sensitive, never extractable, local
careless
  Access:     sensitive, always sensitive, extractable, local
imported
  Access:     sensitive
```

`Access` 줄은 키가 걸어온 길을 말해 줍니다. `never extractable`(한 번도 꺼낼 수 있던 적이 없음)과 `local`(이 토큰 안에서 만들었음)이 함께 있어야 사본이 없다고 볼 수 있습니다. `imported`에는 둘 다 없습니다. 지금은 토큰 안에 있어도 전에 파일이었으므로 어딘가에 사본이 있을 수 있습니다.

> ⚠️ 위의 PIN `123456`은 실험용입니다. 실제 장치도 공장 출하 상태의 암호가 문서에 공개되어 있습니다. YubiHSM 2는 Authentication Key ID 1, 암호 `password`로 출하되고, PKCS#11 PIN으로는 `0001password`입니다. Yubico 문서도 양산에 쓰기 전에 이 키를 지우거나 바꾸라고 적습니다. **새 Authentication Key를 만들고, 그 키로 로그인해 필요한 작업이 되는지 확인한 다음에 기본 키를 지웁니다.** 기본 키는 모든 권한을 갖고 있으므로, 새 키의 권한이 모자란 채로 기본 키를 지우면 장치를 관리할 수 없게 됩니다. 그러면 안에 든 키까지 모두 지우는 공장 초기화밖에 남지 않습니다.

### 꺼내기를 시도해 본다

속성 이름만 믿지 않고 실제로 꺼내 봅니다. `try_export.py`는 토큰에 두 가지를 요청합니다. 개인키 값을 그대로 읽는 것과, 공격자가 만든 AES 키로 감싸서(wrap) 내보내는 것입니다. 감싼 키는 AES 키를 아는 사람이 풀 수 있으므로 감싸기에 성공하면 꺼낸 것과 같습니다.

```bash
./try_export.py $M mybsp-prod
```

```text
careless
  read: CKR_ATTRIBUTE_SENSITIVE
  wrap: CKR_OK, 80 bytes left the token
fw-2026
  read: CKR_ATTRIBUTE_SENSITIVE
  wrap: CKR_KEY_UNEXTRACTABLE (0x0000006A)
imported
  read: CKR_ATTRIBUTE_SENSITIVE
  wrap: CKR_KEY_UNEXTRACTABLE (0x0000006A)
```

`fw-2026`은 두 요청을 모두 거절합니다. `careless`는 읽기를 똑같이 거절하면서도 감싸기로는 80바이트를 내보냅니다. PKCS#11의 `CKA_SENSITIVE`는 평문으로 읽는 길만 막고, 감싸서 내보내는 길은 `CKA_EXTRACTABLE`이 정합니다. 그래서 "읽어 봤더니 거절당했다"는 검사로는 부족합니다. 출하용 키를 만든 날 두 가지를 모두 시도하고 결과를 남깁니다.

### 소프트웨어 토큰과 진짜 HSM의 차이

위의 거절은 SoftHSM2라는 프로그램이 한 것입니다. 키는 결국 PC의 파일에 있습니다. 토큰 디렉터리를 복사하고 원본을 치워 보면 차이가 드러납니다.

```bash
mkdir -p stolen && cp -r tokens stolen/ && mv tokens tokens.away
echo "directories.tokendir = $PWD/stolen/tokens" > stolen/softhsm2.conf
echo "any firmware" > evil.img
SOFTHSM2_CONF=$PWD/stolen/softhsm2.conf OPENSSL_CONF=openssl-token.cnf \
    openssl dgst -sha256 -sign "$SIGN_KEY" -out evil.sig evil.img
openssl dgst -sha256 -verify prod.pem -signature evil.sig evil.img
mv tokens.away tokens; rm -r stolen
```

```text
Verified OK
```

파일과 PIN만 있으면 다른 곳에서 양산 서명을 만들 수 있습니다. SoftHSM2는 절차를 연습하고 CI 스크립트를 시험하는 데 쓰고, 양산 키는 하드웨어에 둡니다. 스크립트는 같은 PKCS#11로 말하므로 모듈 경로, 토큰 이름, PIN만 바꾸면 됩니다. 문서에서 확인할 수 있는 두 제품의 차이는 이렇습니다.

| | YubiHSM 2 | AWS CloudHSM |
|---|---|---|
| 형태 | USB 장치 | 한 고객만 쓰는 클라우드 HSM |
| 키 보호 | 개인키는 평문으로 나오지 않음. `exportable-under-wrap` 권한이 있는 객체만 감싸서 내보냄 | FIPS 모드 클러스터는 FIPS 140-2 또는 140-3 level 3 검증 |
| PKCS#11 PIN | `<Authentication Key ID 16진수 4자리><암호>` | `<CU 사용자 이름>:<암호>` |

> ⚠️ 꺼낼 수 없는 키는 장치가 고장 나면 함께 사라집니다. 출하한 보드가 그 키만 믿는다면 다시는 업데이트할 수 없습니다. **첫 보드를 출하하기 전에** 예비 장치로 키를 옮기는 방법(YubiHSM 2는 wrap key로 감싸 두 번째 장치에 넣는 절차)을 정하고, 예비 장치로 서명한 이미지가 보드에서 통과하는지 확인합니다.
>
> 이 방법을 쓰려면 키를 만들 때 `exportable-under-wrap`을 줘야 하고, 앞의 감싸기 시험에서 기대할 결과도 달라집니다. 감싸서 내보내기는 `export-wrapped` 권한이 있는 Authentication Key로만 할 수 있습니다. 그 권한은 백업 담당자의 Authentication Key에만 주고, 빌드 서버의 것으로는 감싸기가 거절되는지 확인합니다. 감싸는 키는 원래 키만큼 엄격하게 보관합니다.

### 종료 코드 0이 서명을 뜻하지는 않는다

실제 BSP에서는 단계마다 서명 도구가 다릅니다. U-Boot의 FIT(Flattened Image Tree) 이미지는 `mkimage`가 서명하고, `-N pkcs11`을 주면 토큰의 키를 씁니다. 키 이름은 FIT 소스의 `key-name-hint`에서 가져옵니다.

```bash
token --keypairgen --key-type RSA:2048 --label fit-2026 --id 04 --usage-sign > /dev/null 2>&1
export PKCS11_MODULE_PATH=$M MKIMAGE_SIGN_PIN=$PIN
sign() { mkimage -f "$1" -N pkcs11 -k "token=mybsp-prod" -r "$2" > mkimage.log 2>&1
         echo "$2: exit $?"; mkimage -l "$2" | grep 'Sign value' | cut -c1-40; }
sign fit.its rsa.itb
sed 's/rsa2048/ecdsa256/; s/fit-2026/fw-2026/' fit.its > ecdsa.its
sign ecdsa.its ecdsa.itb
grep -E 'Can not|Failed' mkimage.log
```

```text
rsa.itb: exit 0
  Sign value:   202faac66ece85ac50423529
ecdsa.itb: exit 0
  Sign value:   unavailable
Can not get key file 'token=mybsp-prod/fw-2026.pem'
Failed to sign 'signature-1' signature node in 'conf-1' conf node
```

RSA 키는 서명되었습니다. ECDSA 키는 서명에 실패했는데도 종료 코드가 0이고 `.itb` 파일도 생겼습니다. Debian 13의 `mkimage` 2025.01에서 ECDSA 경로는 `-N`을 무시하고 `.pem` 파일을 찾았습니다. `mkimage`는 키 파일이 없는 것을 오류로 보지 않습니다. 종료 코드만 보는 CI라면 서명 없는 이미지를 출하 폴더에 넣었을 것입니다. FIT은 U-Boot 소스에 든 도구 `fit_check_sign`으로 확인합니다. `-k`에 공개키가 든 DTB를 주면 보드의 U-Boot처럼 검증하고, 실행 예는 [Buildroot Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep#u-boot-빌드-디렉터리의-mkimage로-서명)에 있습니다. FIT은 설정마다 따로 서명하므로, 설정이 여러 개면 `-c`에 이름을 하나씩 주어 모두 확인합니다. **서명한 직후, 보드가 믿는 공개키로 검증하는 단계를 항상 둡니다.**

다른 서명 단계는 각 글에서 깊게 다룹니다.

- 부트 ROM이 첫 부트로더를 검증하는 i.MX HABv4와 CST(Code Signing Tool): [Embedded Security Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot#nxp-habv4--imx의-부트-rom이-하는-검증). U-Boot v2024.04의 안내는 `./cst -i csf_uboot.txt -o csf_uboot.bin`으로 서명 블록인 CSF(Command Sequence File)를 만들고, 입력 파일의 예를 `doc/imx/habv4/csf_examples/`에 둡니다.
- TF-A의 `cert_create`가 만드는 인증서와 FIP: [Bootloader Ch 27](/blog/embedded/bootloader/chapter27-chain-of-trust#tbb-빌드와-fip-안의-인증서). 최상위 키는 `rot-key`, 되돌리기를 막는 카운터는 `tfw-nvctr`와 `ntfw-nvctr` 옵션으로 줍니다.
- FIT 공개키를 U-Boot에 넣고 필수로 지정하는 방법: [Bootloader Ch 16](/blog/embedded/bootloader/chapter16-verified-boot#-r을-빼면-아무것도-막지-않는다)
- RAUC 번들: `rauc bundle`의 `--cert`와 `--key`에 파일 이름 대신 `pkcs11:` 주소를 줄 수 있습니다.

> ⚠️ 부트 ROM이 믿을 키의 해시는 eFuse에 굽고, **eFuse는 되돌릴 수 없습니다.** 틀린 해시를 굽고 보드를 닫으면 그 보드는 다시 부팅하지 못합니다. 버릴 수 있는 보드 한 대에서 양산 키로 서명한 이미지가 부팅되는지, 검증 이벤트가 남지 않는지 확인한 다음에 닫습니다. 확인 순서는 [Bootloader Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp#닫기-전에-hab_status)에 있습니다. 키를 폐기하는 fuse도 마찬가지입니다. 새 키로 서명한 이미지가 현장 보드에 모두 퍼진 뒤에 굽습니다.

## 허락받은 것만 서명한다

키를 잘 지켜도 서명 서버가 아무 이미지나 서명해 주면 소용이 없습니다. 서명하기 전에 기계가 확인할 수 있는 조건으로 "출하해도 된다"를 바꿔 둡니다.

### 사람의 허락은 서명된 태그로 남긴다

출하를 허락하는 사람은 커밋에 서명된 Git 태그를 답니다. 태그의 서명은 누가 어느 커밋을 허락했는지 증명하고, 저장소와 함께 남습니다. 서명 서버는 믿는 사람의 공개키를 `allowed_signers`에 따로 갖고 있습니다.

```bash
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out dev.key
openssl pkey -in dev.key -pubout -out mybsp/keys/dev.pem
ssh-keygen -q -t ed25519 -N '' -C release-manager -f approver
echo "release-manager@example.com $(cat approver.pub)" > allowed_signers
git init -q -b main mybsp
git -C mybsp config user.name "Release Manager"
git -C mybsp config user.email release-manager@example.com
git -C mybsp config gpg.format ssh
git -C mybsp config user.signingkey "$PWD/approver"
git -C mybsp config gpg.ssh.allowedSignersFile "$PWD/allowed_signers"
git -C mybsp add . && git -C mybsp commit -q -m "mybsp 1.5.0"
git -C mybsp tag -s v1.5.0 -m "Release 1.5.0"
```

### 두 번 빌드하고, 확인하고, 서명한다

출하용 빌드 스크립트 `mybsp/build.sh`는 앞에서 찾은 다섯 가지를 처음부터 고정하고, 버전과 커밋을 받지 못하면 멈춥니다. 보드가 업데이트를 검증할 때 쓸 공개키도 이미지의 `/etc/update-keys/`에 넣습니다. `two-builds.sh`는 태그의 소스를 꺼내 두 환경에서 빌드합니다. 실제로는 서로 다른 기계 두 대에서 돌려야 한 대가 침해된 경우도 드러납니다.

서명은 `release.sh`가 맡습니다. 검사한 뒤에 파일이 바뀌지 않도록 두 빌드를 자기만 쓰는 임시 폴더로 복사하고 시작합니다.

```bash title="release.sh"
#!/bin/bash
# usage: release.sh TAG BUILDS    runs on the signing host, after a person signed TAG
set -euo pipefail; cd "$(dirname "$0")"; PATH=$PATH:/usr/sbin
tag=$1 tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cp -r "$2/a" "$2/b" "$tmp"; a=$tmp/a b=$tmp/b           # nobody can swap a file after the checks
[ -n "${SIGN_KEY:-}" ] || . ./token.sh
stop() { echo "STOP: $*" >&2; exit 1; }
fingerprint() { openssl pkey -pubin -in "$1" -outform DER | sha256sum | cut -d' ' -f1; }

# 1. a person we know approved exactly this commit
git -C mybsp verify-tag "$tag" 2> "$tmp/tag" || stop "$tag has no valid approval signature"
approver=$(sed -n 's/^Good "git" signature for \([^ ]*\) .*/\1/p' "$tmp/tag")
commit=$(git -C mybsp rev-parse "$tag^{commit}")
[ "$(git -C mybsp cat-file tag "$tag" | sed -n '3s/^tag //p')" = "$tag" ] || stop "the approval names another tag"
grep -qx "VERSION=${tag#v}" "$b/build.env" && grep -qx "COMMIT=$commit" "$b/build.env" ||
    stop "this build is not from $tag"
grep -qxE '[0-9a-f]{64}' "$b/builder.txt" || stop "no builder image on record"

# 2. two environments gave the same bytes
cmp "$a/mybsp.img" "$b/mybsp.img" || stop "the two builds differ"

# 3. the image will accept updates signed with the production key, and no other
debugfs -R "rdump /etc/update-keys $tmp" "$b/mybsp.img" 2> /dev/null
shopt -s dotglob
for key in "$tmp"/update-keys/*; do
    [ ! -L "$key" ] && cmp -s "$key" prod.pem ||
        stop "the image also trusts $(basename "$key")"
done
cmp -s "$tmp/update-keys/prod.pem" prod.pem || stop "the image does not trust the production key"

# 4. sign inside the token, check with the public key we pinned
OPENSSL_CONF=openssl-token.cnf openssl dgst -sha256 -sign "$SIGN_KEY" \
    -out "$b/mybsp.img.sig" "$b/mybsp.img"
openssl dgst -sha256 -verify prod.pem -signature "$b/mybsp.img.sig" "$b/mybsp.img"

# 5. keep the evidence
python3 record.py "$b" "$approver" "$(fingerprint prod.pem)"
```

```bash
podman save -q --format oci-archive -o archive/builder.tar mybsp-builder
./two-builds.sh v1.5.0 prod rel
./release.sh v1.5.0 rel
```

```text
Verified OK
released 1.5.0 as 28aea29afad7, approved by release-manager@example.com
```

### 개발용 이미지는 어떻게 걸리나

개발 이미지가 양산으로 새는 길은 두 가지입니다. 개발 키로 서명한 이미지는 `prod.pem`으로 검증하면 바로 떨어집니다. 더 찾기 어려운 것은 **양산 키로 서명했지만 안에서 개발 키도 믿는 이미지**입니다. 서명 검사는 통과하고, 보드는 출하된 뒤 개발 키로 서명한 업데이트를 받아들입니다. 개발 중에 편하려고 넣은 키 파일 하나를 빼지 않으면 생기는 일입니다.

```bash
./two-builds.sh v1.5.0 "prod dev" dev
openssl dgst -sha256 -sign dev.key -out dev/b/mybsp.img.sig dev/b/mybsp.img
openssl dgst -sha256 -verify prod.pem -signature dev/b/mybsp.img.sig dev/b/mybsp.img 2> /dev/null
./release.sh v1.5.0 dev
git -C mybsp tag v1.5.1
./release.sh v1.5.1 rel
```

```text
Verification failure
STOP: the image also trusts dev.pem
STOP: v1.5.1 has no valid approval signature
```

첫 검사는 개발 키의 서명을, 둘째 검사는 이미지 안의 `dev.pem`을, 셋째 검사는 서명 없는 태그를 거절했습니다. `release.sh`가 파일 이름이 아니라 내용을 통째로 비교하는 것은, `prod.pem`이라는 이름으로 개발 키를 넣어 두는 실수가 있기 때문입니다. U-Boot의 제어 DTB에 든 키는 `fdtget -l u-boot.dtb /signature`로 이름을 봅니다. 이름은 키가 맞다는 증거가 아니므로, 그 노드의 `rsa,modulus`가 양산 공개키의 modulus(`openssl rsa -pubin -modulus -noout`)와 같은지까지 비교합니다.

이 검사가 막지 못하는 것도 있습니다. `build.env`의 커밋은 빌드한 기계가 적은 값이라, 소스를 꺼낸 뒤에 고쳐서 두 번 빌드하면 통과합니다. 빌드한 기계를 믿지 못한다면 서명 기계가 태그의 소스로 한 번 더 빌드해 비교합니다. 또 여기서는 `/etc/update-keys`만 봅니다. 제품에 키를 두는 곳이 더 있으면 검사할 곳도 늘립니다.

### 출하 기록과 SBOM

`release.sh`는 끝에 `record.py`를 불러 이미지 해시, 커밋, build-id, 빌더 이미지 ID, 허락한 사람, 키 지문을 데이터베이스에 한 줄로 남깁니다. 이미지, 서명, strip하기 전의 프로그램, 빌드에 쓴 패키지 목록은 `archive/<해시>/`에 보관합니다. 빌더 이미지는 앞에서 `podman save`로 `archive/builder.tar`에 담아 두었습니다.

SBOM도 이때 만듭니다. 무엇이 들어갔는지 정확히 아는 것은 빌드하는 순간뿐입니다.

```bash
cat rel/b/components.txt
pyspdxtools -i archive/*/sbom.spdx.json && echo "valid SPDX 2.3"
```

```text
mybsp-id 1.5.0
busybox-static 1:1.37.0-6+b9
libc6-dev 2.41-12+deb13u6
libgcc-14-dev 14.2.0-19
glibc 2.41-12+deb13u4
valid SPDX 2.3
```

`busybox-static`은 라이브러리를 안에 품은 정적 바이너리입니다. Debian은 그 사실을 패키지의 `Built-Using` 항목에 적어 두고, 이 목록의 `glibc` 줄이 거기서 나왔습니다. 빌더에 설치된 `libc6-dev`는 `deb13u6`이지만 BusyBox 안의 glibc는 그보다 오래된 `deb13u4`입니다. 설치된 패키지 이름만 적은 SBOM이라면 이 glibc를 놓쳤을 것입니다.

실제 이미지는 빌드 시스템이 목록을 만듭니다. Buildroot에서는 `make legal-info`가 소스와 라이선스를, `utils/generate-cyclonedx`가 SBOM을 냅니다([Buildroot Ch 18](/blog/embedded/buildroot/chapter18-security-cve#make-legal-info--license-산출)). Yocto 5.0은 `create-spdx` class를 기본으로 켜 두어 이미지마다 `IMAGE-MACHINE.spdx.tar.zst`를 만듭니다.

출하마다 함께 보관할 자료는 여섯 가지입니다.

| 자료 | 나중에 답하는 질문 |
|---|---|
| 서명된 이미지와 서명 | 돌아온 보드의 것과 같은가 |
| strip하지 않은 바이너리와 `vmlinux` | crash 주소가 소스의 어느 줄인가 |
| 소스 커밋, 서명된 태그, 빌더 이미지 | 다시 만들 수 있는가, 누가 허락했나 |
| SBOM | 취약점이 나온 부품이 들어 있는가 |
| 라이선스 문서와 대응하는 소스 | 소스 공개 요청에 답할 수 있는가 |
| 변경 이력과 보안 공지 | 이 버전에서 무엇이 바뀌었나 |

## CI는 순서를 지키게 한다

지금까지의 스크립트는 사람이 순서대로 돌렸습니다. CI(Continuous Integration)의 역할은 판단이 아니라, 이 순서를 건너뛸 수 없게 하는 것입니다. GitLab 문서의 문법으로 쓰면 이런 모양입니다. 앞의 스크립트와 달리 이 파일은 GitLab에서 돌려 보지 않았습니다.

```yaml title=".gitlab-ci.yml"
stages: [build, release]

build:
  stage: build
  tags: [mybsp-builder]
  rules:
    - if: $CI_COMMIT_TAG
  script:
    - git -C /srv/mybsp/mybsp fetch --tags
    - /srv/mybsp/two-builds.sh "$CI_COMMIT_TAG" prod rel
    - cp -r /srv/mybsp/rel .
  artifacts:
    paths: [rel/]
    expire_in: 1 week

release:
  stage: release
  needs: [build]
  tags: [signing-host]
  rules:
    - if: $CI_COMMIT_TAG
      when: manual
  environment: production
  resource_group: production
  script:
    - sudo -u mybsp-sign git -C /srv/mybsp/mybsp fetch --tags
    - sudo -u mybsp-sign /srv/mybsp/release.sh "$CI_COMMIT_TAG" "$PWD/rel"
```

- `rules`의 `$CI_COMMIT_TAG`는 태그로 시작한 파이프라인에만 있는 변수입니다. 브랜치에 push해도 두 job은 만들어지지 않습니다.
- `tags`는 job을 돌릴 runner를 고르는 이름표입니다. 서명 토큰이 꽂힌 기계는 `signing-host` 하나이고, 보드가 연결된 시험 장비도 같은 방법으로 고릅니다.
- `when: manual`은 사람이 눌러야 시작합니다. 누를 수 있는 사람을 정하는 protected environment는 GitLab Premium 이상의 기능입니다.
- `script`는 저장소 안의 파일이 아니라 서명 기계에 미리 설치한 `/srv/mybsp/release.sh`를 부릅니다. 저장소의 스크립트를 부르면, 출하할 커밋이 자기를 검사하는 코드까지 바꿀 수 있습니다.
- 그것만으로는 모자랍니다. `.gitlab-ci.yml`도 그 커밋에 들어 있으므로 `script` 자체를 바꿀 수 있습니다. 그래서 runner 계정은 PIN과 토큰을 읽지 못하게 하고, 서명은 `mybsp-sign`이라는 다른 계정이 합니다. `sudoers`에서 runner 계정에 위의 두 명령만 허용합니다.
- `expire_in`이 지나면 파이프라인의 산출물은 지워집니다. 브랜치나 태그마다 가장 최근 것은 기본 설정에서 남지만, 이 설정은 끌 수 있습니다. 증거는 CI가 아니라 `archive/`와 데이터베이스에 남깁니다.

PIN을 CI 변수에 두고 masked로 표시하면 안전하다고 생각하기 쉽습니다. masking은 job 로그에서 값을 가리는 기능입니다. GitLab 문서는 masking이 악의적인 사용자를 막는다고 보장하지 않으며, 악성 코드는 masked 변수와 protected 변수를 모두 빼낼 수 있다고 적습니다. PIN은 서명 기계에만 두거나 외부 비밀 관리 서비스에서 받고, `v*` 태그와 서명 runner를 protected로 지정합니다.

빌드 앞에는 빠른 검사를 둡니다. 커널 패치의 `checkpatch.pl`은 [Ch 21](/blog/embedded/bsp/chapter21-maintenance#업스트림-기여-워크플로), 디바이스 트리의 `dtbs_check`는 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에 있습니다. 서명한 뒤 태그별 저장소로 올리는 예와 Buildroot용 전체 파이프라인은 [Buildroot Ch 19](/blog/embedded/buildroot/chapter19-cicd#gitlab-ci-예)에 있습니다.

이미지를 조립하는 단계와 보드에서 돌리는 시험은 위의 두 job 사이에 들어갑니다. 방법은 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging#genimage로-이미지-조립)과 [Ch 19](/blog/embedded/bsp/chapter19-stability-testing#회귀-감시-자동화)에서 다뤘습니다. 시험 job은 시험한 이미지의 SHA-256을 결과와 함께 남기고, `release.sh`는 그 해시가 서명할 이미지와 같은지도 확인해야 합니다. 이 글의 스크립트에는 이 조건이 없습니다.

빌드가 느려 캐시나 분산 컴파일을 쓴다면, 출하용 두 빌드 중 하나는 캐시와 분산 없이 만들어 비교합니다.

<details>
<summary>빌드가 느릴 때 — ccache와 분산 컴파일</summary>

[Ch 8](/blog/embedded/bsp/chapter08-kernel-config)의 커널 `defconfig` 빌드는 4 vCPU 가상 머신에서 다른 작업과 함께 돌렸을 때 18분 48초가 걸렸습니다. 매일 여러 번 돌리면 줄이고 싶어집니다. ccache는 전에 한 컴파일의 결과를 다시 쓰고, distcc와 icecream은 새 컴파일을 여러 기계에 나눕니다. 하는 일이 다르므로 함께 쓸 수 있습니다.

distcc는 참여하는 기계의 컴파일러 버전을 같게 맞추라고 권합니다. icecream은 중앙 스케줄러가 빈 기계를 고르며 컴파일러 환경을 묶어 보낼 수 있습니다. 스케줄러는 한 대에서 `icecc-scheduler -d`로, 데몬은 참여하는 기계마다 `iceccd -d`로 띄웁니다. 빌드하는 기계에서는 `export PATH=/usr/lib/icecc/bin:$PATH`로 컴파일러 앞에 icecream을 두고 `make -j<작업 수>`를 실행합니다. icecream 문서는 신뢰할 수 없는 환경에서 쓰지 말라고 경고합니다.

</details>

## 라인에서 보드마다 기록한다

이제 이미지 한 개를 보드 수천 대에 씁니다. 라인의 작업대 하나는 보통 이런 순서로 돕니다.

1. 작업자가 보드를 지그(jig)에 꽂습니다.
2. 라벨의 바코드를 읽어 시리얼을 얻습니다.
3. USB로 연결해 이미지를 씁니다.
4. 쓴 내용을 다시 읽어 비교합니다.
5. 첫 부팅의 콘솔 로그를 저장하고 자체 시험(self-test)을 돌립니다.
6. MAC 주소, 시리얼, 보드 인증서처럼 보드마다 다른 값을 넣습니다.
7. 결과를 생산 관리 시스템(MES, Manufacturing Execution System)에 보냅니다.

3번의 도구는 SoC마다 다르고 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging#양산-라인의-flashing-도구)에 표가 있습니다. i.MX의 `uuu`는 `uuu -b emmc_all <파일>.wic.zst`가 eMMC 전체를, `uuu -b emmc u-boot.imx`가 부트 파티션만 씁니다. 두 명령은 `_all` 하나 차이이므로 작업자가 손으로 치게 두지 않습니다.

6번의 값은 보드에 쓰기 전에 먼저 기록합니다. 두 보드에 같은 MAC 주소를 주면 안 되므로, `board` 표에 `UNIQUE` 칸을 두고 번호를 배정한 다음 보드에 씁니다. MAC 주소를 OTP(One-Time Programmable, 한 번만 쓸 수 있는 메모리)에 넣는 칩이라면 다시 고칠 수 없으므로 시험을 통과한 보드에만 씁니다. 이 글의 스크립트에는 이 단계가 없습니다.

### '합격'은 마지막에만 적는다

가장 흔한 라인 스크립트는 쓰기 도구의 종료 코드가 0이면 "OK"를 적습니다. 그러면 시험이 끝나기 전에 전원이 나간 보드도, 시험을 건너뛴 보드도 기록에는 합격입니다. 석 달 뒤에는 둘을 가를 수 없습니다. 그래서 시도마다 상태를 두고, 데이터베이스가 순서를 강제하게 합니다.

| 상태 | 뜻 | 다음에 갈 수 있는 상태 |
|---|---|---|
| `writing` | 쓰기 시작함. **쓰기 전에** 적음 | `written`, `fail` |
| `written` | 다시 읽은 해시가 이미지와 같음 | `pass`, `fail` |
| `pass` | 자체 시험을 통과했고 로그가 있음 | 없음 |
| `fail` | 이유를 적음 | 없음 |

순서를 강제하는 부분만 옮기면 이렇습니다. 전체 `schema.sql`은 [글 끝](#전체-코드로-재현하기)에 있습니다.

```sql
-- schema.sql (excerpt), table attempt
    CHECK (state IN ('writing', 'written', 'pass', 'fail')),
    -- IS, not =: a comparison with NULL would let the row through
    CHECK (state NOT IN ('written', 'pass') OR readback_sha256 IS image_sha256),
    CHECK (state <> 'pass' OR coalesce(test_log, '') <> ''));
CREATE TRIGGER IF NOT EXISTS attempt_moves BEFORE UPDATE ON attempt
WHEN OLD.state || '>' || NEW.state NOT IN
    ('writing>written', 'writing>fail', 'written>pass', 'written>fail') BEGIN
    SELECT RAISE(ABORT, 'a finished attempt cannot change, and no step can be skipped'); END;
```

검사를 Python이 아니라 데이터베이스에 두면, 누가 다른 스크립트로 기록해도 같은 규칙이 걸립니다. `IS`를 쓴 것은 SQL에서 `NULL`과 `=`로 비교한 결과가 거짓이 아니라 `NULL`이고, `CHECK`는 `NULL`을 통과시키기 때문입니다. 외래 키 검사는 SQLite에서 연결마다 따로 켜야 하므로, 모르는 보드나 이미지로 시도를 넣는 것과 시도를 지우는 것은 트리거로 막습니다.

보드를 맡는 스크립트는 `line.py`입니다. 핵심인 쓰기 함수는 첫 4 KB를 마지막에 씁니다. 도중에 전원이 끊기면 첫 블록이 비어 있어서, 반쯤 쓴 보드가 정상 보드처럼 보이지 않습니다. 실제 보드에서는 부트로더가 있는 영역을 마지막에 쓰는 것과 같습니다. 전체 파일은 [글 끝](#전체-코드로-재현하기)에 있습니다.

```python
# line.py (excerpt)
with open(image, "rb") as src, open(emmc, "r+b", buffering=0) as dst:
    first = src.read(4096)
    dst.write(bytes(4096)); os.fsync(dst.fileno())
    dst.seek(4096)
    while part := src.read(CHUNK):
        dst.write(part)
    os.fsync(dst.fileno())
    dst.seek(0); dst.write(first); os.fsync(dst.fileno())
```

### 정상 보드와 라벨 실수

가짜 보드 세 대를 만듭니다. `cid`는 eMMC 칩의 CID(Card Identification) 레지스터 값입니다. 칩을 만들 때 넣은 제조사 정보와 일련번호가 들어 있고, 리눅스에서는 `/sys/class/block/mmcblk0/device/cid`로 읽습니다. 라벨은 잘못 붙일 수 있지만 CID는 보드에 붙어 있으므로 둘을 묶어 기록합니다.

```bash
board() { mkdir -p boards/$1; echo "$2" > boards/$1/cid; head -c 16M /dev/urandom > boards/$1/emmc; }
board A 150100524d3634473404a1b2c3d4e5f6
board B 150100524d3634473404a1b2c3d4e6aa
board C 150100524d3634473404a1b2c3d4e7bb
IMG=$(ls archive/*/mybsp.img)
./line.py MB-000001 boards/A "$IMG"
./line.py MB-000001 boards/B "$IMG"
./line.py MB-000009 boards/A "$IMG"
./line.py MB-000002 boards/B dev/b/mybsp.img
```

```text
MB-000001: PASS 1.5.0 (attempt 1)
STOP: label MB-000001 is on eMMC ..c3d4e6aa, but MB-000001 belongs to ..c3d4e5f6
STOP: label MB-000009 is on eMMC ..c3d4e5f6, but MB-000001 belongs to ..c3d4e5f6
STOP: this image is not a signed release
```

둘째 줄은 같은 라벨을 두 보드에 붙인 경우, 셋째 줄은 한 보드에 라벨을 두 번 붙인 경우입니다. 넷째 줄은 개발용 이미지를 라인에 가져온 경우입니다. 세 경우 모두 보드에 한 바이트도 쓰지 않고 멈춥니다. 수리하면서 eMMC를 교체한 보드도 여기서 걸리므로, 교체는 새 CID와 이유를 남기는 별도 절차로 둡니다.

### 쓰다가 실패한 보드

`FAULT=flip`은 쓴 뒤에 1바이트가 바뀐 경우를 흉내 냅니다. 쓰기 도구는 성공을 돌려주지만 저장된 값은 다릅니다.

```bash
FAULT=flip ./line.py MB-000002 boards/B "$IMG"
./line.py MB-000002 boards/B "$IMG"
./line.py MB-000002 boards/B "$IMG"
```

```text
STOP: MB-000002: attempt 2 failed, the eMMC does not hold what was written
MB-000002: PASS 1.5.0 (attempt 3)
MB-000002: already passed with 1.5.0, nothing written
```

합격한 보드를 다시 꽂으면 쓰지 않고 내용만 다시 읽어 비교합니다. 한 번이라도 부팅해 파일시스템이 바뀐 보드라면 `STOP`으로 멈추고 수리 절차로 보냅니다.

다시 읽을 때 주의할 점이 있습니다. 방금 쓴 데이터는 PC의 메모리(페이지 캐시)에 남아 있어서, 그냥 읽으면 보드가 아니라 메모리를 읽습니다. `line.py`는 `fsync`로 다 내보낸 뒤 `posix_fadvise(POSIX_FADV_DONTNEED)`로 캐시를 비우고 읽습니다. loop 장치 뒤의 파일을 몰래 0으로 바꾸고 두 방법으로 읽으면 차이가 보입니다([글 끝](#전체-코드로-재현하기)의 `cache.py`).

```text
plain read       b'AAAA'
cache dropped    b'\x00\x00\x00\x00'
```

그냥 읽은 쪽은 이미 사라진 `AAAA`를 돌려주었습니다. 이 방식의 검사는 불량 eMMC도 모두 합격시킵니다.

### 전원이 끊긴 보드

`FAULT=cut`은 절반쯤 쓰고 멈춰 있습니다. 그때 프로세스를 강제로 죽입니다.

```bash
FAULT=cut timeout -s KILL 3 ./line.py MB-000003 boards/C "$IMG"
sqlite3 evidence.db "SELECT id, serial, state FROM attempt WHERE serial = 'MB-000003'"
/usr/sbin/debugfs -R 'ls /' boards/C/emmc 2>&1 | grep magic
FAULT=test ./line.py MB-000003 boards/C "$IMG"
./line.py MB-000003 boards/C "$IMG"
```

```text
half written, cut the power now
Killed
4|MB-000003|writing
debugfs: Bad magic number in super-block while trying to open boards/C/emmc
MB-000003: attempt 4 was interrupted, starting over
STOP: MB-000003: attempt 5 failed the self-test
MB-000003: PASS 1.5.0 (attempt 6)
```

쓰기 전에 적어 둔 `writing`이 남아 있어서, 다음에 같은 보드를 꽂으면 끊긴 시도임을 압니다. 이어서 나온 `FAULT=test`는 쓰기는 성공했지만 자체 시험에 실패한 경우입니다. 이 보드는 `written`까지 갔어도 `pass`가 되지 않습니다.

이제 기록을 고쳐 합격시켜 봅니다.

```bash
H=$(sha256sum "$IMG" | cut -c1-64)
sqlite3 evidence.db "INSERT INTO attempt (serial, image_sha256, station, started, state)
                     VALUES ('MB-000003', '$H', 'ST-1', 'now', 'pass')"
sqlite3 evidence.db "UPDATE attempt SET state = 'pass' WHERE state = 'fail'"
```

```text
Error: stepping, an attempt starts with writing (19)
Error: stepping, a finished attempt cannot change, and no step can be skipped (19)
```

시험 없이 `pass`를 넣는 것도, `fail`을 `pass`로 바꾸는 것도 거절됩니다. 다만 이 규칙은 실수를 막는 것이지 데이터베이스 파일을 지우거나 통째로 고치는 사람까지 막지는 못합니다. 기록은 작업대에서 지울 수 없는 다른 서버로 바로 복사해 둡니다.

> ⚠️ 라인은 틀린 이미지도 빠르게 수천 대에 씁니다. 새 이미지를 라인에 올릴 때는 **첫 한 대를 쓰고, 부팅과 자체 시험을 사람이 확인하고, 그 보드의 해시와 출하 기록을 대조한 다음** 나머지를 시작합니다. eFuse를 굽는 단계가 있으면 그 단계만 따로 떼어, 앞 단계가 모두 `pass`인 보드에만 실행합니다.

실패도 지우지 않고 남기는 이유는 하나 더 있습니다. 실패를 시리얼, 작업대, 부품 lot과 함께 기록하면 특정 lot의 eMMC나 특정 작업대에 실패가 몰리는지 나중에 볼 수 있습니다. 한 번 실패하고 다시 해서 합격한 `MB-000002`의 `readback differs`도 합격만 적었다면 보이지 않습니다.

## 돌아온 보드에서 거슬러 간다

처음의 질문으로 돌아갑니다. 라벨에 `MB-000003`이라고 적힌 보드가 도착했습니다.

```bash
./trace.py board MB-000003
```

```text
board      MB-000003, eMMC 150100524d3634473404a1b2c3d4e7bb
line       2026-12-22T19:16:47+00:00 ST-1 1.5.0 fail (interrupted)
line       2026-12-22T19:16:50+00:00 ST-1 1.5.0 fail (self-test failed)
line       2026-12-22T19:16:51+00:00 ST-1 1.5.0 pass
image      1.5.0 sha256 28aea29afad7ebf88ca2dd5331e95be13d0013cac114ffce1ccfd9ca76fbd592
build-id   718f55cd8dd6137af3dc670eb763f4fd611a4e63
source     commit 170e258fdd4998ed4b297cbd85b32dd5d3353b8b
approved   release-manager@example.com
builder    16768e8229da9debe143faa6cd0d01194b80e61a66c9af0eb67c36a9851bd6cf
key        sha256 ecc364c7a12009157d453fd422e6658afb3f028e6bcf22fa72b1ab5a1a51e5d8
sbom       sha256 c86fd15b2f0a869dff89f376a8c549477c384a946f053e57dfc5db81051aba46
           mybsp-id 1.5.0
           busybox-static 1:1.37.0-6+b9
           libc6-dev 2.41-12+deb13u6
           libgcc-14-dev 14.2.0-19
           glibc 2.41-12+deb13u4
same image 3 board(s) passed the line with it
```

네 가지 질문에 이렇게 답합니다. 소스는 `source`의 커밋이고 `builder`의 이미지로 만들었습니다. 허락한 사람은 `approved`, 서명 키는 `key`에 있습니다. 라인에서는 두 번 실패하고 세 번째에 합격했습니다. 같은 이미지를 쓴 보드는 세 대입니다.

### 라벨이 없다면

라벨이 떨어졌으면 eMMC의 CID로 찾습니다. eMMC까지 교체되어 CID도 기록에 없으면, 지금 보드에 든 바이너리의 build-id를 읽습니다. 그 보드의 라인 기록은 찾지 못해도 지금 도는 프로그램이 어느 출하판인지는 알 수 있습니다. 이미지 전체의 해시는 이때 쓸모가 없습니다. 보드를 한 번이라도 쓰면 로그와 설정이 저장되어 파일시스템이 바뀌기 때문입니다.

```bash
echo "3 months of logs" > field.log
/usr/sbin/debugfs -w -R 'write field.log field.log' boards/C/emmc > /dev/null 2>&1
head -c 8M boards/C/emmc | cmp - "$IMG"
/usr/sbin/debugfs -R 'dump /bin/mybsp-id returned' boards/C/emmc 2> /dev/null
ID=$(readelf -n returned | sed -n 's/.*Build ID: //p')
./trace.py board "$ID" | head -3
readelf -n dev/b/mybsp-id | grep -c "$ID"
```

```text
- archive/28aea29afad7ebf88ca2dd5331e95be13d0013cac114ffce1ccfd9ca76fbd592/mybsp.img differ: byte 1037, line 1
image      1.5.0 sha256 28aea29afad7ebf88ca2dd5331e95be13d0013cac114ffce1ccfd9ca76fbd592
build-id   718f55cd8dd6137af3dc670eb763f4fd611a4e63
source     commit 170e258fdd4998ed4b297cbd85b32dd5d3353b8b
1
```

이미지는 달라졌지만 프로그램의 build-id는 그대로여서 출하 버전을 찾았습니다. 다만 build-id는 그 프로그램 하나만 가리킵니다. 마지막 줄의 `1`은 앞에서 거절된 개발용 이미지에도 build-id가 같은 프로그램이 들어 있다는 뜻입니다. 이미지가 무엇이었는지 정하는 것은 라인 기록이고, build-id는 기록이 끊겼을 때 후보를 좁히는 단서입니다. build-id는 보관한 디버그 정보를 고르는 열쇠이기도 합니다. crash 주소를 소스 줄로 바꾸는 방법은 [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging#oops--pc를-소스-줄로)에 있습니다. `-Wl,--build-id=none`은 build-id를 고정하는 것이 아니라 없애는 옵션이므로 쓰지 않습니다.

### 기록이 맞는지 다시 만들어 본다

재현 가능 빌드가 여기서 값을 합니다. PC가 바뀌었다고 치고 빌더 이미지를 지운 다음, 보관한 파일에서 불러와 기록에 적힌 커밋과 빌더 ID로 다시 빌드합니다.

```bash
podman rmi -f mybsp-builder > /dev/null && podman load -q -i archive/builder.tar > /dev/null
BUILDER=$(cat "archive/$H/builder.txt") ./two-builds.sh v1.5.0 prod again
sha256sum again/b/mybsp.img | cut -c1-64
echo "$H"
```

```text
28aea29afad7ebf88ca2dd5331e95be13d0013cac114ffce1ccfd9ca76fbd592
28aea29afad7ebf88ca2dd5331e95be13d0013cac114ffce1ccfd9ca76fbd592
```

같습니다. 데이터베이스의 "이 커밋에서 만들었다"가 주장이 아니라 확인된 사실이 되었습니다. 디버그 출력을 넣은 빌드를 만들 때도 같은 자리에서 출발할 수 있습니다.

### 원인과 같은 문제를 가진 보드를 찾는다

이제 출하된 바이너리가 무엇인지 확실하므로, 보드의 설정을 개발팀의 빌드와 비교할 수 있습니다.

```bash
/usr/sbin/debugfs -R 'cat /etc/mybsp.conf' boards/C/emmc 2> /dev/null
LC_ALL=en_US.UTF-8 bash -c 'cat mybsp/conf.d/*.conf'
```

```text
log_level=warn
log_level=debug
log_level=debug
log_level=warn
```

위의 두 줄이 돌아온 보드, 아래의 두 줄이 개발자 PC의 순서입니다. 출하 빌드는 `LC_ALL=C`로 돌았으므로 `debug`가 뒤에 옵니다. 로그를 남기는 프로그램이 뒤의 값을 쓴다면, 출하한 보드는 `debug`로 돌며 로그를 훨씬 많이 쌓고 저장 공간도 먼저 찹니다. 개발자가 PC에서 만들어 책상 위의 보드에 넣은 이미지에서는 `warn`이 뒤에 오므로 재현되지 않습니다. 이 실험의 BSP에는 그런 프로그램이 없습니다. 실제 제품이라면 보드에서 적용된 로그 수준까지 확인해야 원인이 확정됩니다.

고칠 곳은 빌드 환경이 아니라 소스입니다. `10-audit.conf`, `20-Board.conf`처럼 번호를 붙이면 어느 locale에서도 순서가 같습니다. 절차도 하나 고칩니다. 책상 위의 보드와 시험 장비에는 개발자 PC에서 만든 이미지가 아니라 `two-builds.sh`가 만든 출하 후보를 넣고, 시험을 통과한 바로 그 해시에 서명합니다.

원인이 이미지 안에 있으므로 같은 버전을 쓴 보드는 모두 같은 문제를 가집니다. 부품 이름과 버전으로 그 보드들을 찾습니다. 마지막 시도가 합격이 아닌 보드는 상태를 함께 적습니다. 취약점이 나온 라이브러리도 같은 방법으로 찾습니다. BusyBox 안에 든 glibc로 찾아 보면 이렇습니다.

```bash
./trace.py with mybsp-id 1.5.0
./trace.py with glibc 2.41-12+deb13u4 | wc -l
```

```text
MB-000001 1.5.0 28aea29afad7
MB-000002 1.5.0 28aea29afad7
MB-000003 1.5.0 28aea29afad7
3
```

이 목록이 고객에게 알릴 범위이자 업데이트할 대상입니다. 공개된 취약점을 SBOM과 대조하는 방법은 [Embedded Security Ch 10](/blog/embedded/embedded-security/chapter10-sdlc#cve--cwe--osv--추적)에 있습니다. 출하한 뒤에 업데이트로 버전이 바뀐 보드는 라인 기록만으로 알 수 없으므로, 업데이트 서버의 기록도 같은 이미지 해시로 남깁니다.

## 전체 코드로 재현하기

arm64 Debian 13에서 준비합니다. 다른 아키텍처라면 `Containerfile`의 패키지 버전 끝(`+b9` 등)이 다를 수 있습니다. 가상 머신이나 버릴 수 있는 환경을 권합니다.

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends git gcc gcc-13 libc6-dev binutils \
    e2fsprogs busybox-static diffoscope-minimal locales \
    podman crun uidmap slirp4netns netavark aardvark-dns passt nftables \
    dbus-user-session libpam-systemd ca-certificates \
    openssl softhsm2 opensc pkcs11-provider python3-pykcs11 libengine-pkcs11-openssl \
    u-boot-tools device-tree-compiler sqlite3 python3-spdx-tools openssh-client
sudo sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && sudo locale-gen
export LANG=en_US.UTF-8
mkdir -p lab/mybsp/conf.d lab/mybsp/keys lab/archive && cd lab
```

본문과 아래의 파일을 제목에 적힌 이름으로 `lab`에 저장하고 이어서 실행합니다.

```bash
echo "log_level=warn"  > mybsp/conf.d/Board.conf
echo "log_level=debug" > mybsp/conf.d/audit.conf
chmod +x *.sh *.py mybsp/build.sh
podman build -q --network host -t mybsp-builder .
```

`cache.py`는 root 권한이 필요합니다. `sudo ./cache.py /var/tmp/backing.img`로 실행하며, 이미 있는 파일 이름을 주면 그 내용이 지워집니다. 키, 커밋, 시각이 매번 새로 만들어지므로 해시와 build-id는 본문과 다르게 나옵니다. 비교할 것은 값이 아니라 같고 다름입니다.

`line.py`의 자체 시험은 첫 부팅을 대신해 보드에 쓴 프로그램을 꺼내 PC에서 실행합니다. 실제 라인에서는 이 함수를 보드를 부팅해 콘솔 로그를 읽는 코드로 바꿉니다. 보드의 eMMC를 PC에 디스크로 내보이는 방법(`ums`)은 [Bootloader Ch 12](/blog/embedded/bootloader/chapter12-usb-boot)에 있습니다.

> ⚠️ `line.py`는 `emmc`가 가리키는 장치를 묻지 않고 덮어씁니다. PC의 디스크를 가리키면 **PC의 데이터가 지워지고 되돌릴 수 없습니다.** 보드를 연결하기 전과 후의 `lsblk` 출력을 비교해 새로 생긴 장치인지, 크기와 모델명이 맞는지 확인합니다. 라인에서는 장치 이름 대신 USB 포트로 고정한 경로를 씁니다.

<details>
<summary><code>compare.sh</code> — 두 빌드의 네 파일을 비교</summary>

```bash title="compare.sh"
#!/bin/bash
# usage: compare.sh OUT-A OUT-B
for f in mybsp-id root/bin/mybsp-id root/etc/mybsp.conf mybsp.img; do
    cmp -s "$1/$f" "$2/$f" && r=same || r=DIFFERENT
    printf '  %-20s %s\n' "$f" $r
done
```

</details>

<details>
<summary><code>mybsp/build.sh</code> — 출하용 빌드</summary>

```bash title="mybsp/build.sh"
#!/bin/bash
# usage: build.sh OUT    needs VERSION COMMIT SOURCE_DATE_EPOCH KEYS in the environment
set -euo pipefail; PATH=$PATH:/usr/sbin
: "${VERSION:?}" "${COMMIT:?}" "${KEYS:?}"
export LC_ALL=C SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:?}
rm -rf "$1"; mkdir -p "$1"/root/{bin,etc/update-keys}; out=$(realpath "$1")
cd "$(dirname "$0")"; src=$PWD

gcc -static -O2 -g -ffile-prefix-map="$src=." -Wl,--build-id=sha1 -DVERSION="\"$VERSION\"" \
    -DCOMMIT="\"$COMMIT\"" -DBUILDER='"release"' -o "$out/mybsp-id" mybsp-id.c
strip -o "$out/root/bin/mybsp-id" "$out/mybsp-id"
cp /bin/busybox "$out/root/bin/"
cat conf.d/*.conf > "$out/root/etc/mybsp.conf"
for key in $KEYS; do cp "keys/$key.pem" "$out/root/etc/update-keys/"; done

# owner, mode, order and times come from here, not from the build machine
tar -C "$out/root" --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 \
    --numeric-owner --mode=u=rwX,go=rX -cf "$out/root.tar" .
id=$(printf '%s' "mybsp $VERSION" | sha256sum |
     sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*/\1-\2-4\3-8\4-\5/')
mke2fs -q -t ext4 -d "$out/root.tar" -U "$id" -E "hash_seed=$id" "$out/mybsp.img" 8M

# what went in (static programs carry their libraries inside), and what it was built with
{ printf 'mybsp-id %s\n' "$VERSION"
  dpkg-query -W -f '${Package} ${Version}\n' busybox-static libc6-dev libgcc-14-dev
  dpkg-query -W -f '${Built-Using}\n' busybox-static | tr ',' '\n' |
      sed -E 's/^ *([^ ]+) \(= ([^)]+)\)$/\1 \2/'; } > "$out/components.txt"
dpkg-query -W > "$out/build-packages.txt"
printf '%s=%s\n' VERSION "$VERSION" COMMIT "$COMMIT" KEYS "$KEYS" \
    SOURCE_DATE_EPOCH "$SOURCE_DATE_EPOCH" > "$out/build.env"
```

</details>

<details>
<summary><code>two-builds.sh</code> — 태그의 소스를 두 환경에서 빌드</summary>

```bash title="two-builds.sh"
#!/bin/bash
# usage: two-builds.sh TAG "KEYS" OUT    build a tag here (OUT/a) and in the builder image (OUT/b)
set -euo pipefail; cd "$(dirname "$0")"
rm -rf "$3"; mkdir -p "$3/src"
git -C mybsp archive "$1" | tar -x -C "$3/src"
{ echo "VERSION=${1#v}"
  echo "COMMIT=$(git -C mybsp rev-parse "$1^{commit}")"
  echo "SOURCE_DATE_EPOCH=$(git -C mybsp log -1 --format=%ct "$1")"
  echo "KEYS=$2"; } > "$3/env"
builder=$(podman image inspect "${BUILDER:-mybsp-builder}" --format '{{.Id}}')
( while IFS= read -r line; do export "$line"; done < "$3/env"; "$3/src/build.sh" "$3/a" )
podman run --rm --network none --env-file "$3/env" -v "$PWD/$3:/work" -w /work \
    "$builder" src/build.sh b
echo "$builder" > "$3/b/builder.txt"
```

</details>

<details>
<summary><code>openssl-token.cnf</code> — OpenSSL이 토큰을 쓰게 하는 설정</summary>

```ini title="openssl-token.cnf"
openssl_conf = init
[init]
providers = providers
[providers]
default = default_sect
pkcs11 = pkcs11_sect
[default_sect]
activate = 1
[pkcs11_sect]
pkcs11-module-path = /usr/lib/softhsm/libsofthsm2.so
pkcs11-module-quirks = no-deinit
activate = 1
```

</details>

<details>
<summary><code>try_export.py</code> — 개인키를 읽고 감싸 보기</summary>

```python title="try_export.py"
#!/usr/bin/env python3
"""Ask a PKCS#11 token for the private keys themselves: read, then wrap."""
import os, sys
from PyKCS11 import *

module, label = sys.argv[1:]
lib = PyKCS11Lib()
lib.load(module)
slot = next(s for s in lib.getSlotList(tokenPresent=True)
            if lib.getTokenInfo(s).label.strip() == label)
session = lib.openSession(slot, CKF_SERIAL_SESSION | CKF_RW_SESSION)
session.login(os.environ["PIN"])

# an AES key of our own: whatever it wraps, we could unwrap at home
wrapper = session.generateKey([(CKA_CLASS, CKO_SECRET_KEY), (CKA_KEY_TYPE, CKK_AES),
                               (CKA_VALUE_LEN, 32), (CKA_WRAP, CK_TRUE)])
def label_of(key):
    return session.getAttributeValue(key, [CKA_LABEL])[0]
for key in sorted(session.findObjects([(CKA_CLASS, CKO_PRIVATE_KEY)]), key=label_of):
    print(label_of(key))
    value = LowLevel.ckattrlist(1)
    value[0].SetType(CKA_VALUE)
    print("  read:", CKR[lib.lib.C_GetAttributeValue(session.session, key, value)])
    try:
        blob = session.wrapKey(wrapper, key, Mechanism(CKM_AES_KEY_WRAP_PAD))
        print(f"  wrap: CKR_OK, {len(blob)} bytes left the token")
    except PyKCS11Error as e:
        print("  wrap:", e)
```

</details>

<details>
<summary><code>fit.its</code> — mkimage 시험용 FIT 소스</summary>

```dts title="fit.its"
/dts-v1/;
/ {
    description = "mybsp";
    images {
        kernel {
            data = /incbin/("/bin/busybox");    /* any file will do for this test */
            type = "kernel"; arch = "arm64"; os = "linux"; compression = "none";
            load = <0x40200000>; entry = <0x40200000>;
            hash-1 { algo = "sha256"; };
        };
    };
    configurations {
        default = "conf-1";
        conf-1 {
            kernel = "kernel";
            signature-1 {
                algo = "sha256,rsa2048"; key-name-hint = "fit-2026"; sign-images = "kernel";
            };
        };
    };
};
```

</details>

<details>
<summary><code>record.py</code> — 출하 기록과 SBOM</summary>

```python title="record.py"
#!/usr/bin/env python3
"""usage: record.py BUILD APPROVER KEY    archive one signed build and its SBOM"""
import hashlib, json, re, shutil, sqlite3, subprocess, sys
from datetime import datetime, timezone
from pathlib import Path

build, approver, key = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
def sha256(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()

env = dict(line.split("=", 1) for line in (build / "build.env").read_text().splitlines())
image = sha256(build / "mybsp.img")
components = [line.split() for line in (build / "components.txt").read_text().splitlines()]
notes = subprocess.run(["readelf", "-n", build / "root/bin/mybsp-id"],
                       capture_output=True, text=True, check=True).stdout
build_id = re.search(r"Build ID: (\w+)", notes)[1]

def package(ref, name, version, **more):
    return {"SPDXID": f"SPDXRef-{ref}", "name": name, "versionInfo": version,
            "downloadLocation": "NOASSERTION", "filesAnalyzed": False, **more}
created = datetime.fromtimestamp(int(env["SOURCE_DATE_EPOCH"]), timezone.utc)
sbom = {
    "spdxVersion": "SPDX-2.3", "dataLicense": "CC0-1.0", "SPDXID": "SPDXRef-DOCUMENT",
    "name": f"mybsp-{env['VERSION']}",
    "documentNamespace": f"https://example.com/spdx/mybsp-{env['VERSION']}-{image}",
    "creationInfo": {"created": created.strftime("%Y-%m-%dT%H:%M:%SZ"),
                     "creators": ["Tool: record.py"]},
    "packages": [package("image", "mybsp.img", env["VERSION"],
                         checksums=[{"algorithm": "SHA256", "checksumValue": image}])]
              + [package(name, name, version) for name, version in components],
    "relationships": [{"spdxElementId": "SPDXRef-DOCUMENT", "relationshipType": "DESCRIBES",
                       "relatedSpdxElement": "SPDXRef-image"}]
                   + [{"spdxElementId": "SPDXRef-image", "relationshipType": "CONTAINS",
                       "relatedSpdxElement": f"SPDXRef-{name}"} for name, _ in components],
}
(build / "sbom.spdx.json").write_text(json.dumps(sbom, indent=1) + "\n")

db = sqlite3.connect("evidence.db")
db.executescript("PRAGMA foreign_keys = ON;" + Path("schema.sql").read_text())
with db:
    db.execute("INSERT INTO release VALUES (?,?,?,?,?,?,?,?)",
               (image, env["VERSION"], env["COMMIT"], build_id,
                (build / "builder.txt").read_text().strip(), approver, key,
                sha256(build / "sbom.spdx.json")))
    db.executemany("INSERT INTO component VALUES (?,?,?)", [(image, *c) for c in components])
    keep = Path("archive") / image
    keep.mkdir(parents=True, exist_ok=True)
    for name in ("mybsp.img", "mybsp.img.sig", "mybsp-id", "sbom.spdx.json", "build.env",
                 "build-packages.txt", "builder.txt"):
        shutil.copy(build / name, keep)
print(f"released {env['VERSION']} as {image[:12]}, approved by {approver}")
```

</details>

<details>
<summary><code>schema.sql</code> — 출하 기록과 라인 기록의 표와 규칙</summary>

```sql title="schema.sql"
CREATE TABLE IF NOT EXISTS release (
    image_sha256 TEXT PRIMARY KEY, version TEXT NOT NULL, commit_id TEXT NOT NULL,
    build_id TEXT NOT NULL, builder TEXT NOT NULL, approved_by TEXT NOT NULL,
    key_sha256 TEXT NOT NULL, sbom_sha256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS component (
    image_sha256 TEXT NOT NULL REFERENCES release, name TEXT NOT NULL, version TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS board (
    serial TEXT PRIMARY KEY, cid TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS attempt (
    id INTEGER PRIMARY KEY, serial TEXT NOT NULL REFERENCES board,
    image_sha256 TEXT NOT NULL REFERENCES release, station TEXT NOT NULL,
    started TEXT NOT NULL, state TEXT NOT NULL,
    readback_sha256 TEXT, test_log TEXT, note TEXT,
    CHECK (state IN ('writing', 'written', 'pass', 'fail')),
    -- IS, not =: a comparison with NULL would let the row through
    CHECK (state NOT IN ('written', 'pass') OR readback_sha256 IS image_sha256),
    CHECK (state <> 'pass' OR coalesce(test_log, '') <> ''));
CREATE TRIGGER IF NOT EXISTS attempt_starts BEFORE INSERT ON attempt
WHEN NEW.state <> 'writing' BEGIN
    SELECT RAISE(ABORT, 'an attempt starts with writing'); END;
CREATE TRIGGER IF NOT EXISTS attempt_moves BEFORE UPDATE ON attempt
WHEN OLD.state || '>' || NEW.state NOT IN
    ('writing>written', 'writing>fail', 'written>pass', 'written>fail') BEGIN
    SELECT RAISE(ABORT, 'a finished attempt cannot change, and no step can be skipped'); END;
CREATE TRIGGER IF NOT EXISTS attempt_known BEFORE INSERT ON attempt
WHEN NOT EXISTS (SELECT 1 FROM release WHERE image_sha256 = NEW.image_sha256)
  OR NOT EXISTS (SELECT 1 FROM board WHERE serial = NEW.serial)
  OR EXISTS (SELECT 1 FROM attempt WHERE id = NEW.id) BEGIN
    SELECT RAISE(ABORT, 'unknown board or image, or an attempt that already exists'); END;
CREATE TRIGGER IF NOT EXISTS attempt_stays BEFORE DELETE ON attempt BEGIN
    SELECT RAISE(ABORT, 'attempts are never deleted'); END;
```

</details>

<details>
<summary><code>line.py</code> — 보드 한 대를 쓰고 기록</summary>

```python title="line.py"
#!/usr/bin/env python3
"""usage: line.py SERIAL BOARD IMAGE    write, read back, test and record one board

BOARD is a directory with `cid` (what the eMMC says it is) and `emmc` (a file or a
block device). FAULT=cut|flip|test breaks the run on purpose."""
import hashlib, os, re, sqlite3, subprocess, sys, tempfile, time
from datetime import datetime, timezone
from pathlib import Path

FAULT, STATION, CHUNK = os.environ.get("FAULT"), os.environ.get("STATION", "ST-1"), 1 << 20

def stop(why):
    sys.exit(f"STOP: {why}")

def sha256(path, size):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)   # from the medium, not RAM
        while size and (part := f.read(min(CHUNK, size))):
            h.update(part); size -= len(part)
    return h.hexdigest()

def write(image, emmc):
    """The first block goes last: until then the board has nothing it could boot."""
    with open(image, "rb") as src, open(emmc, "r+b", buffering=0) as dst:
        first = src.read(4096)
        dst.write(bytes(4096)); os.fsync(dst.fileno())
        dst.seek(4096)
        while part := src.read(CHUNK):
            dst.write(part)
            if FAULT == "cut" and src.tell() > 4 * CHUNK:
                print("half written, cut the power now", flush=True); time.sleep(60)
        if FAULT == "flip":                          # a cell that did not keep its value
            dst.seek(5 * CHUNK); dst.write(b"\xff")
        os.fsync(dst.fileno())
        dst.seek(0); dst.write(first); os.fsync(dst.fileno())

def self_test(emmc, commit):
    """Stands in for the first boot: run the program that is on the board."""
    with tempfile.TemporaryDirectory() as tmp:
        program = Path(tmp, "mybsp-id")
        subprocess.run(["/usr/sbin/debugfs", "-R", f"dump /bin/mybsp-id {program}", emmc],
                       capture_output=True)
        if FAULT == "test" or not program.exists():
            return None
        program.chmod(0o755)
        log = subprocess.run([program], capture_output=True, text=True).stdout
    return log if re.search(rf"^commit +{commit}$", log, re.M) else None

serial, board, image = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
if not re.fullmatch(r"MB-\d{6}", serial):
    stop(f"{serial!r} is not a serial number")
cid, emmc = (board / "cid").read_text().strip(), board / "emmc"
if not re.fullmatch(r"[0-9a-f]{32}", cid):
    stop(f"{cid!r} is not a CID")
db = sqlite3.connect("evidence.db", isolation_level=None)       # every statement commits
db.execute("PRAGMA foreign_keys = ON")

# is this image a release, signed with the production key?
size = os.path.getsize(image)
want = sha256(image, size)
release = db.execute("SELECT version, commit_id FROM release WHERE image_sha256 = ?",
                     (want,)).fetchone()
signed = subprocess.run(["openssl", "dgst", "-sha256", "-verify", "prod.pem", "-signature",
                         f"{image}.sig", image], capture_output=True).returncode == 0
if not release or not signed:
    stop("this image is not a signed release")

with open(emmc, "rb") as f:
    if f.seek(0, os.SEEK_END) < size:
        stop("the eMMC is smaller than the image")

# one label, one board; the lock keeps another station out until our row is in
db.execute("BEGIN IMMEDIATE")
for row in db.execute("SELECT serial, cid FROM board WHERE serial = ? OR cid = ?", (serial, cid)):
    if row != (serial, cid):
        stop(f"label {serial} is on eMMC ..{cid[-8:]}, but {row[0]} belongs to ..{row[1][-8:]}")
db.execute("INSERT OR IGNORE INTO board VALUES (?, ?)", (serial, cid))
last = db.execute("SELECT id, state, image_sha256 FROM attempt WHERE serial = ? "
                  "ORDER BY id DESC LIMIT 1", (serial,)).fetchone()
if last and last[1:] == ("pass", want):
    if sha256(emmc, size) != want:
        stop(f"{serial}: passed before, but the eMMC has changed since; send it to rework")
    print(f"{serial}: already passed with {release[0]}, nothing written")
    sys.exit()
if last and last[1] in ("writing", "written"):
    db.execute("UPDATE attempt SET state = 'fail', note = 'interrupted' WHERE id = ?", last[:1])
    print(f"{serial}: attempt {last[0]} was interrupted, starting over")

now = datetime.now(timezone.utc).isoformat(timespec="seconds")
attempt = db.execute("INSERT INTO attempt (serial, image_sha256, station, started, state) "
                     "VALUES (?, ?, ?, ?, 'writing')", (serial, want, STATION, now)).lastrowid
db.execute("COMMIT")
def finish(state, note=None, **columns):
    names = "".join(f", {name} = ?" for name in columns)
    db.execute(f"UPDATE attempt SET state = ?, note = ?{names} WHERE id = ?",
               (state, note, *columns.values(), attempt))

try:
    write(image, emmc)
    got = sha256(emmc, size)
except OSError as e:
    finish("fail", f"I/O error: {e.strerror}")
    stop(f"{serial}: attempt {attempt} failed, {e.strerror}")
if got != want:
    finish("fail", "readback differs", readback_sha256=got)
    stop(f"{serial}: attempt {attempt} failed, the eMMC does not hold what was written")
finish("written", readback_sha256=got)
log = self_test(emmc, release[1])
if log is None:
    finish("fail", "self-test failed")
    stop(f"{serial}: attempt {attempt} failed the self-test")
finish("pass", test_log=log)
print(f"{serial}: PASS {release[0]} (attempt {attempt})")
```

</details>

<details>
<summary><code>trace.py</code> — 돌아온 보드에서 거슬러 가기</summary>

```python title="trace.py"
#!/usr/bin/env python3
"""usage: trace.py board SERIAL|CID|BUILD-ID     what is on this board, and why
       trace.py with COMPONENT VERSION         which shipped boards contain it"""
import sqlite3, sys
db = sqlite3.connect("file:evidence.db?mode=ro", uri=True)
db.row_factory = sqlite3.Row
def rows(sql, *args): return db.execute(sql, args).fetchall()

if sys.argv[1] == "with":
    for r in rows("SELECT DISTINCT a.serial, a.state, r.version, r.image_sha256 FROM component c "
                  "JOIN release r USING (image_sha256) JOIN attempt a USING (image_sha256) "
                  "WHERE c.name = ? AND c.version = ? AND a.id = "
                  "(SELECT max(id) FROM attempt WHERE serial = a.serial) ORDER BY 1", *sys.argv[2:4]):
        print(r["serial"], r["version"], r["image_sha256"][:12]
              + ("" if r["state"] == "pass" else f" (last attempt: {r['state']})"))
    sys.exit()

what = sys.argv[2]
boards = rows("SELECT * FROM board WHERE serial = ?1 OR cid = ?1", what)
if boards:
    print(f"board      {boards[0]['serial']}, eMMC {boards[0]['cid']}")
    history = rows("SELECT a.*, r.version FROM attempt a JOIN release r USING (image_sha256) "
                   "WHERE serial = ? ORDER BY id", boards[0]["serial"])
    for a in history:
        print(f"line       {a['started']} {a['station']} {a['version']} {a['state']}"
              + (f" ({a['note']})" if a["note"] else ""))
    found = rows("SELECT * FROM release WHERE image_sha256 = ?", history[-1]["image_sha256"]) if history else []
    if history and history[-1]["state"] != "pass":
        print("WARNING    the last attempt did not pass; the eMMC may hold a part of this image")
else:
    found = rows("SELECT * FROM release WHERE build_id = ?", what)
if not found:
    sys.exit(f"{what}: no shipped release on record")
for r in found:
    print(f"image      {r['version']} sha256 {r['image_sha256']}\nbuild-id   {r['build_id']}\n"
          f"source     commit {r['commit_id']}\napproved   {r['approved_by']}\n"
          f"builder    {r['builder']}\nkey        sha256 {r['key_sha256']}\n"
          f"sbom       sha256 {r['sbom_sha256']}")
    for c in rows("SELECT * FROM component WHERE image_sha256 = ?", r["image_sha256"]):
        print(f"           {c['name']} {c['version']}")
    count = rows("SELECT count(*) n FROM attempt a WHERE state = 'pass' AND image_sha256 = ? "
                 "AND id = (SELECT max(id) FROM attempt WHERE serial = a.serial)", r["image_sha256"])[0]["n"]
    print(f"same image {count} board(s) passed the line with it")
```

</details>

<details>
<summary><code>cache.py</code> — 다시 읽기가 매체까지 가는지 확인</summary>

```python title="cache.py"
#!/usr/bin/env python3
"""usage: cache.py BACKING-FILE    does a readback after a write reach the medium? (root)"""
import os, subprocess, sys
backing = sys.argv[1]
def run(*cmd): return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout.strip()
with open(backing, "wb") as f: f.truncate(1 << 20)
dev = run("losetup", "--direct-io=on", "--show", "-f", backing)
try:
    fd = os.open(dev, os.O_RDWR)
    os.pwrite(fd, b"A" * 4096, 0); os.fsync(fd)
    with open(backing, "r+b") as f:                 # the "cell" loses its value
        f.write(b"\0" * 4096); os.fsync(f.fileno())
    print("plain read      ", os.pread(fd, 4, 0))
    os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
    print("cache dropped   ", os.pread(fd, 4, 0))
    os.close(fd)
finally:
    run("losetup", "-d", dev)
```

</details>

## 자주 하는 실수

**개발 키를 저장소에 올려 두고 양산 이미지도 그 키를 믿습니다.** 저장소를 읽을 수 있는 사람은 누구나 출하된 보드에 자기 이미지를 넣을 수 있습니다. 출하 전에 이미지 안의 공개키를 꺼내 세어 봅니다.

**라이선스 자료를 요청받은 뒤에 만듭니다.** 석 달 뒤에는 그때의 소스 주소가 사라졌을 수 있습니다. 출하마다 `make legal-info`나 SPDX 결과를 이미지와 함께 보관합니다.

## 정리

- 양산 준비의 기준은 돌아온 보드의 시리얼 하나로 소스, 빌드 환경, 키, 라인 기록, SBOM을 모두 찾을 수 있는가입니다.
- 재현 가능 빌드는 두 환경에서 빌드해 비교해야 확인됩니다. 실험에서는 시각, 사용자 이름, 경로, 정렬 순서, 파일시스템의 다섯 가지를 고쳐야 이미지가 같아졌고, 컴파일러 버전은 빌더 이미지로 고정했습니다.
- 출하용 키는 HSM 안에서 만들고, 빌드 서버의 권한으로 읽기와 감싸기를 모두 시도해 거절되는지 확인합니다. 소프트웨어 토큰은 파일 복사로 도난당합니다.
- 서명하기 전에 허락한 사람의 태그, 두 빌드의 일치, 이미지가 믿는 키를 기계가 확인합니다. 서명한 뒤에는 공개키로 검증합니다.
- 라인은 쓰기 전에 `writing`을 적고, 다시 읽은 해시와 시험 로그가 있을 때만 `pass`를 적습니다.
- 이미지 해시로 모든 기록을 묶고, build-id는 라벨과 기록이 끊겼을 때의 단서로 씁니다.

## 다음 편 예고

[Ch 21: 유지보수](/blog/embedded/bsp/chapter21-maintenance)에서는 출하한 BSP를 몇 년 동안 유지하는 방법을 다룹니다. 업스트림에 코드를 보내 부담을 줄이는 방법, LTS 커널 선택, 커널 버전을 올리는 전략을 보고 시리즈를 마무리합니다.

## 근거 자료

- Reproducible Builds: [정의](https://reproducible-builds.org/docs/definition/), [`SOURCE_DATE_EPOCH` 규격](https://reproducible-builds.org/specs/source-date-epoch/), [시스템 이미지](https://reproducible-builds.org/docs/system-images/)(tar와 `mke2fs`로 ext4를 고정하는 방법)
- GCC 14.2 [`-ffile-prefix-map`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Overall-Options.html), [`SOURCE_DATE_EPOCH`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/cpp/Environment-Variables.html), binutils 2.44 [`ld --build-id`](https://sourceware.org/binutils/docs-2.44/ld/Options.html)
- Linux v6.12 [`reproducible-builds.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/kbuild/reproducible-builds.rst)(`KBUILD_BUILD_*`), [`mmc-dev-attrs.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/mmc/mmc-dev-attrs.rst)(CID를 읽는 속성)
- [OASIS PKCS #11 3.1](https://docs.oasis-open.org/pkcs11/pkcs11-spec/v3.1/os/pkcs11-spec-v3.1-os.html) §4.9 Private key objects(`CKA_SENSITIVE`, `CKA_EXTRACTABLE`, `CKA_NEVER_EXTRACTABLE`), [SoftHSM 2.6.1 README](https://github.com/softhsm/SoftHSMv2/blob/2.6.1/README.md)
- YubiHSM 2 User Guide: [Core Concepts](https://docs.yubico.com/hardware/yubihsm-2/hsm-2-user-guide/hsm2-intro-core-concepts.html), [PKCS#11](https://docs.yubico.com/hardware/yubihsm-2/hsm-2-user-guide/hsm2-tools-pkcs11.html), [Backup and Restore](https://docs.yubico.com/hardware/yubihsm-2/hsm-2-user-guide/hsm2-backup-restore.html)
- AWS CloudHSM User Guide: [What is AWS CloudHSM?](https://docs.aws.amazon.com/cloudhsm/latest/userguide/introduction.html), [PKCS #11 library](https://docs.aws.amazon.com/cloudhsm/latest/userguide/pkcs11-library.html), [PIN 형식](https://docs.aws.amazon.com/cloudhsm/latest/userguide/pkcs11-pin.html)
- U-Boot v2024.04 [`signature.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/usage/fit/signature.rst)(Hardware Signing with PKCS#11 or with HSM), [`mx6_mx7_secure_boot.txt`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/habv4/guides/mx6_mx7_secure_boot.txt)(CST 명령), 키 파일이 없어도 멈추지 않는 [`tools/image-host.c`](https://github.com/u-boot/u-boot/blob/v2025.01/tools/image-host.c), TF-A v2.15.0 `cert_create`의 [`tbb_key.c`](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/tools/cert_create/src/tbbr/tbb_key.c)와 [`tbb_ext.c`](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/tools/cert_create/src/tbbr/tbb_ext.c)(옵션 이름), RAUC v1.13 [PKCS#11 Support](https://github.com/rauc/rauc/blob/v1.13/docs/advanced.rst)
- [SPDX 2.3](https://spdx.github.io/spdx-spec/v2.3/), [Yocto 5.0.17 SBOM](https://docs.yoctoproject.org/5.0.17/dev-manual/sbom.html)과 [`defaultsetup.conf`](https://git.openembedded.org/openembedded-core/tree/meta/conf/distro/defaultsetup.conf?h=yocto-5.0.17#n17)(`create-spdx`를 기본으로 켜는 곳)
- GitLab: [CI/CD YAML](https://docs.gitlab.com/ci/yaml/), [CI/CD variables](https://docs.gitlab.com/ci/variables/)(masking의 한계), [Job artifacts](https://docs.gitlab.com/ci/jobs/job_artifacts/)(`expire_in`과 최근 산출물), [Protected environments](https://docs.gitlab.com/ci/environments/protected_environments/)
- NXP [`mfgtools` README](https://github.com/nxp-imx/mfgtools/blob/uuu_1.5.243/README.md)(`uuu -b emmc`, `-b emmc_all`), [distcc 매뉴얼](https://www.distcc.org/man/distcc_1.html), [icecream README](https://github.com/icecc/icecream/blob/1.4/README.md)

## 관련 항목

- [Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — 라인에 올릴 이미지를 조립하는 방법
- [Ch 18: OTA와 field recovery](/blog/embedded/bsp/chapter18-ota-recovery) — 서명된 번들로 출하한 보드를 업데이트하기
- [Embedded Security Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — 부트 ROM에서 시작하는 서명 검증
- [Bootloader Ch 30: 부트로더 CI](/blog/embedded/bootloader/chapter30-bootloader-ci#서명-키와-ci) — 시험 job과 출하 키를 떼어 놓는 이유
- [Buildroot Ch 18: 보안과 CVE](/blog/embedded/buildroot/chapter18-security-cve#sbom--show-info와-generate-cyclonedx) — Buildroot 이미지의 SBOM과 라이선스 자료
