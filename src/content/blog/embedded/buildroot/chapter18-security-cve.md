---
title: "Buildroot Security·CVE 추적 — pkg-stats와 Reproducible Builds"
slug: "embedded/buildroot/chapter18-security-cve"
date: 2026-05-19T09:18:00
description: "pkg-stats가 BusyBox의 CVE를 0건이라고 할 때 무엇을 확인하지 못했는지 실제 NVD 레코드로 찾습니다. 빠진 CVE를 골라내 제품에 해당하는지 판정하고 기록하는 순서와, 출하할 때 함께 남길 라이선스 자료, SBOM, 재현성, hardening 확인을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 18
tags: [embedded, buildroot, security, cve, sbom, reproducible-builds]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **`pkg-stats`가 "CVE 0건"이라고 해도 취약점이 없다는 뜻은 아닙니다.** 데이터베이스가 아직 제품 이름을 붙이지 않은 CVE는 보고서에 나타나지 않습니다. 빠진 것을 따로 찾고, 제품에 해당하는지 판정하고, 그 이유를 기록합니다.

## 어떤 문제를 푸는가

Buildroot 2026.02.3으로 만든 제품이 있습니다. 고객이 묻습니다. "BusyBox에 알려진 취약점이 있습니까?" `make pkg-stats`를 돌리니 BusyBox 1.37.0의 `cves`가 비어 있습니다. "없습니다"라고 답해도 될까요?

2026년 12월 30일의 기록으로 확인해 보면 안 됩니다. 미국의 취약점 데이터베이스인 NVD(National Vulnerability Database)에서 `busybox`로 검색한 117건 가운데 48건은 `pkg-stats`가 **비교하지 못하고 지나간** CVE였습니다. 그중에는 BusyBox의 `tar`와, 네트워크 주소를 받아 오는 DHCP 클라이언트의 취약점도 있습니다.

이 글은 이 질문에 제대로 답하는 순서를 따라갑니다. 뒤에서는 출하할 때 함께 남길 자료와 확인도 봅니다. 먼저 이름 몇 가지입니다.

| 이름 | 뜻 |
|---|---|
| CVE | 공개된 취약점마다 붙는 번호 |
| NVD | 미국 NIST가 운영하는 CVE 데이터베이스. CVE마다 어떤 제품의 어떤 버전이 해당하는지 덧붙임 |
| CPE | NVD에서 제품을 가리키는 이름. `cpe:2.3:a:busybox:busybox:1.37.0:...` |
| SBOM | 제품에 들어간 소프트웨어의 이름과 버전을 적은 목록 |

## pkg-stats는 어떻게 찾나

`make pkg-stats`는 설정에서 켠 패키지의 이름과 버전을 NVD의 레코드와 비교하고, `output/pkg-stats.json`과 `pkg-stats.html`을 만듭니다. 빌드가 끝나 있지 않아도 됩니다.

![pkg-stats가 CVE를 보고하기까지의 세 질문. 레코드에 제품 이름이 있고, 패키지의 이름과 같고, 버전이 범위 안이면 cves에 나온다. 앞의 두 질문에서 아니요가 되면 보고서에 아무 표시도 남지 않는다](/images/blog/buildroot/diagrams/chapter18-cve-match.svg)

[비교하는 코드](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/support/scripts/pkg-stats#L639-694)는 레코드에서 제품 이름을 꺼내는 일부터 합니다. 이름이 하나도 없으면 비교할 패키지를 고를 수 없으므로 그대로 다음 레코드로 넘어갑니다. 경고는 없습니다. CVE가 공개된 뒤 NVD가 제품 이름을 붙이기까지는 시간이 걸리고, 끝까지 붙지 않는 것도 있습니다.

실행하기 전에 두 가지를 준비합니다.

- **NVD의 복사본을 받습니다.** 처음 실행하면 [GitHub의 복사본](https://github.com/fkie-cad/nvd-json-data-feeds)을 전체 이력과 함께 `dl/buildroot-nvd/git`에 받고, 다음부터는 `git pull`만 합니다. 이력은 필요 없으므로 미리 얕게 받아 두면 줄일 수 있습니다. CI에서는 이 폴더를 캐시합니다.
- **Python 모듈 `aiohttp`와 `distutils`가 필요합니다.** `distutils`는 Python 3.12에서 빠졌습니다. `No module named 'distutils'`가 나오면 `setuptools`를 설치합니다.

```bash
git clone --depth 1 https://github.com/fkie-cad/nvd-json-data-feeds dl/buildroot-nvd/git
make pkg-stats
```

BusyBox의 결과에서 CVE에 관한 부분입니다. 네트워크로 전체를 받는 대신, NVD에서 `busybox`로 검색한 117건만 같은 폴더 구조로 넣고 `pkg-stats -p busybox`를 실행했습니다.

```json
{
  "current_version": "1.37.0",
  "cves": [],
  "unsure_cves": [],
  "ignored_cves": ["CVE-2022-28391", "CVE-2025-46394", "CVE-2025-60876"],
  "stale_cve_ignores": ["CVE-2022-28391"]
}
```

- `cves`: 버전이 범위 안에 든 CVE입니다.
- `unsure_cves`: 버전을 비교하지 못한 CVE입니다. 사람이 봐야 합니다.
- `ignored_cves`: Buildroot가 이미 처리했다고 적어 둔 CVE입니다. 나머지 두 건은 1.37.0이 범위에 들지만 [패치가 들어 있어](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/package/busybox/busybox.mk#L14-23) `cves`에서 빠졌습니다.
- `stale_cve_ignores`: 적어 두었지만 NVD의 버전 범위로는 해당하지 않는 CVE입니다. 바로 지우지 말고 이유부터 확인합니다. CVE-2022-28391은 NVD에 1.35.0까지로 적혀 있지만, 1.37.0의 원본에도 수정이 없어 Buildroot가 패치로 고칩니다. 이런 줄은 남겨 둡니다.

지나친 48건은 이 네 목록 어디에도 없습니다.

## 빠진 CVE 찾기

같은 폴더에서 제품 이름이 없는 레코드를 골라, 설명에 패키지 이름이 나오는 것만 보여 줍니다.

```python title="unmatched.py"
#!/usr/bin/env python3
"""List CVEs that pkg-stats cannot match: the NVD record names no product yet.
usage: python3 unmatched.py dl/buildroot-nvd busybox [dropbear ...]"""
import json
import pathlib
import re
import sys

if len(sys.argv) < 3:
    sys.exit(__doc__)
names = re.compile(r"\b(" + "|".join(map(re.escape, sys.argv[2:])) + r")\b", re.I)
files = list(pathlib.Path(sys.argv[1], "git").glob("CVE-*/*/CVE-*.json"))
if not files:
    sys.exit(f"no CVE files under {sys.argv[1]}/git")
found = 0
for path in sorted(files, key=lambda p: [int(n) for n in p.stem.split("-")[1:]]):
    cve = json.loads(path.read_text(encoding="utf-8"))
    text = next((d["value"] for d in cve["descriptions"] if d["lang"] == "en"), "")
    if cve.get("configurations") or cve["vulnStatus"] == "Rejected" or not names.search(text):
        continue
    found += 1
    print(f"{cve['id']}  {cve['vulnStatus']}\n    {' '.join(text.split())[:150]}")
print(f"{found} of {len(files)} records")
```

```text
$ python3 unmatched.py dl/buildroot-nvd busybox
...
CVE-2024-58251  Deferred
    In netstat in BusyBox through 1.37.0, local users can launch of network application with an argv[0] containing an ANSI terminal escape sequence, leadi
...
CVE-2026-29004  Awaiting Analysis
    BusyBox versions 1.27.0 before 1.38.0, fixed in commit 42202bf, contain a heap buffer overflow vulnerability in the DHCPv6 client (udhcpc6) DNS_SERVER
...
CVE-2026-108119  Awaiting Analysis
    A flaw was found in busybox. The tar applet's deferred link-creation handling for symlink and hardlink entries with unsafe-looking targets does not va
...
48 of 117 records
```

48건 모두가 BusyBox의 취약점은 아닙니다. 리눅스 커널이나 다른 제품의 설명에 이름만 나온 것도 섞여 있습니다. 반대로 설명에 패키지 이름을 적지 않은 CVE는 놓칩니다. 다른 제품의 이름만 붙은 레코드도 이 목록에 나오지 않습니다. 117건 가운데 21건이 그랬고, 이번에는 모두 공유기 펌웨어나 다른 프로그램의 CVE였습니다. 모든 패키지를 넣으면 `file`이나 `make`처럼 흔한 낱말 때문에 쓸 수 없게 되므로, **외부 입력을 처리하는 패키지부터** 고릅니다. 네트워크 서비스, 압축을 푸는 도구, 암호 라이브러리입니다.

이름이 달라서 빠지는 경우도 있습니다. 외부 toolchain을 쓰면 glibc가 `toolchain-external-...`이라는 이름으로 잡혀 glibc의 CVE가 나오지 않습니다. 이미지에 든 버전을 읽는 방법은 [Ch 11](/blog/embedded/buildroot/chapter11-toolchain#제품에-실리는-glibc)에 있습니다. 직접 만든 패키지에 외부 코드를 복사해 넣었다면 그것도 이름이 없습니다.

## 제품에 해당하는지 판정하기

찾은 CVE마다 네 가지를 차례로 묻습니다. 앞에서 "아니요"가 나오면 그 이유를 적고 끝냅니다.

1. 우리 버전이 해당하는가?
2. 그 코드가 우리 설정에서 컴파일되는가?
3. 공격자가 그 코드에 입력을 줄 수 있는가?
4. 고친 패치가 있는가?

네 건에 적용해 봅시다. 앞의 세 건은 위 출력에 나온 것이고, CVE-2026-88833은 `...`로 줄인 부분에 있던 DHCP 클라이언트의 취약점입니다. 설정은 Buildroot의 기본 [`busybox.config`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/package/busybox/busybox.config)입니다.

| CVE | 버전 | 컴파일되는가 | 판정 |
|---|---|---|---|
| CVE-2026-29004 | 1.27.0부터 1.38.0 앞까지. 해당 | `# CONFIG_UDHCPC6 is not set` | 해당 없음 |
| CVE-2024-58251 | 1.37.0까지. 해당 | `CONFIG_NETSTAT=y`, `# CONFIG_FEATURE_NETSTAT_PRG is not set` | 해당 없음 |
| CVE-2026-108119 | 설명에 범위가 없음 | `CONFIG_TAR=y` | 3번으로 |
| CVE-2026-88833 | 설명에 범위가 없음. 1.37.0의 소스에 길이 검사가 빠져 있음 | `CONFIG_UDHCPC=y` | 3번으로 |

두 번째 줄이 함정입니다. `netstat`이 켜져 있으니 해당한다고 답하기 쉽습니다. 그런데 [고친 패치](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.08/package/busybox/0012-netstat-sanitize-argv0-for-p-CVE-2024-58251.patch)를 보면 바꾼 곳은 `netstat -p`가 프로세스 이름을 읽는 함수입니다. 이 함수는 `ENABLE_FEATURE_NETSTAT_PRG`가 켜졌을 때만 컴파일됩니다. **설명에 나온 명령의 이름이 아니라, 패치가 고친 줄이 우리 설정에 들어 있는지를 봅니다.** 반대로 제품의 BusyBox 설정에서 이 옵션을 켰다면 판정이 뒤집힙니다. 기본 설정이 아니라 `output/build/busybox-1.37.0/.config`에서 확인합니다.

세 번째는 압축 파일을 푸는 폴더 밖에 파일을 만들 수 있는 `tar`의 취약점입니다. 패치가 고친 함수는 1.37.0의 `archival/libarchive/unsafe_symlink_target.c`에도 있고 `tar`가 이를 씁니다. 1.37.0에서 공격이 되는지까지는 시험하지 않았으므로 해당한다고 보고 진행합니다. 이제 제품을 알아야 답할 수 있습니다. 업데이트 파일을 서명 확인 **전에** `tar`로 푼다면 급한 문제입니다. 제품이 외부의 tar 파일을 풀지 않는다면 급하지 않습니다.

네 번째는 이름이 비슷해서 놓치기 쉽습니다. 첫 줄의 `udhcpc6`는 IPv6용이라 꺼져 있지만, IPv4용 `udhcpc`는 기본으로 켜져 있습니다. 1.37.0의 `networking/udhcp/dhcpc.c`는 받은 패킷의 IP 헤더에 적힌 길이가 최솟값보다 작은지 다시 검사하지 않고 씁니다. 같은 네트워크에 있는 공격자가 DHCP 클라이언트를 멈출 수 있습니다. 제품이 DHCP로 주소를 받는다면 해당합니다.

나머지도 같은 순서로 하나씩 판정합니다. 기본 설정에는 `wget`, `tftp`, `cpio`도 켜져 있고, 48건에는 이 명령들의 CVE도 있습니다.

### 고치기

고칠 때는 쉬운 것부터 봅니다.

1. **Buildroot를 올립니다.** 패치가 이미 들어간 버전이 있으면 가장 적게 관리합니다. `netstat`의 패치는 2026.08에 있습니다. `tar`의 CVE는 2026.11의 `package/busybox/`에도 패치나 언급이 없습니다.
2. **기능을 끕니다.** 쓰지 않는 명령이면 BusyBox 설정에서 뺍니다.
3. **패치를 직접 넣습니다.** 외부 트리의 `BR2_GLOBAL_PATCH_DIR` 아래 `busybox/` 폴더에 두면 Buildroot의 패치 다음에 적용됩니다.

3번이 언제나 쉬운 것은 아닙니다. `netstat`의 패치는 Buildroot의 패치 14개를 적용한 1.37.0에 그대로 들어갔습니다. `tar`를 고친 커밋 [`382008b`](https://github.com/vda-linux/busybox_mirror/commit/382008b3f07d78e3abbc50d00bb857622dbbfac6)는 들어가지 않았습니다. 그 사이의 다른 변경에 맞춰 만든 패치라서, 앞선 커밋까지 가져오거나 손으로 옮겨야 합니다. 이 CVE를 고친 커밋은 하나 더 있습니다. [`5da2010`](https://github.com/vda-linux/busybox_mirror/commit/5da20102b5db249c76edddd2cf608394a1ad34dc)은 1.37.0에 그대로 들어가지만, 둘 다 넣어야 합니다. 이럴 때는 `tar`를 끄고 GNU tar 패키지를 쓰는 방법도 비교합니다. 고친 함수를 `unzip`과 `cpio`도 쓰므로 이 둘도 함께 봐야 합니다. GNU tar의 CVE는 물론 새로 확인해야 합니다.

패치를 넣은 다음에는 그 패키지를 처음부터 다시 빌드합니다.

```bash
make busybox-dirclean && make
```

### 이유를 남기기

판정은 `<패키지>_IGNORE_CVES`에 적습니다. 바로 위에 이유를 주석으로 다는 것이 Buildroot의 규칙입니다. 본체를 고치지 않고 외부 트리의 `external.mk`에 적어도 `pkg-stats`와 `show-info`에 반영됩니다.

```makefile title="external.mk"
# udhcpc6 is off in board/acme/edge/busybox.config (checked 2026-12-31)
BUSYBOX_IGNORE_CVES += CVE-2026-29004
```

⚠️ 이 줄은 앞으로 그 CVE를 **보고서에서 숨깁니다.** 나중에 `udhcpc6`를 켜도 아무도 알려 주지 않습니다. 그래서 주석에는 "해당 없음"이 아니라 어떤 조건 때문에 해당하지 않는지를 적습니다. 그 조건이 바뀌면 줄도 지웁니다. 누가 언제 어떤 근거로 판정했는지 제품 버전별로 남기는 방법은 [임베디드 보안 Ch 10](/blog/embedded/embedded-security/chapter10-sdlc#판정을-적어-둡니다--vex)에 있습니다.

## 매일 달라진 것만 보기

CVE는 제품이 그대로여도 늘어납니다. 매일 밤 `pkg-stats`를 돌리고 어제와 달라진 것만 봅니다. JSON을 통째로 비교하면 날짜와 통계까지 다르게 나오므로, 패키지와 CVE와 종류의 묶음만 꺼내 비교합니다.

```js title="cve-diff.mjs"
import {readFileSync, realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function findings(document) {
    const packages = document?.packages;
    if (!packages || Array.isArray(packages) || typeof packages !== 'object' ||
        Object.keys(packages).length === 0) throw new TypeError('packages required');
    const rows = new Map();
    for (const [name, pkg] of Object.entries(packages)) {
        if (!pkg || typeof pkg !== 'object') throw new TypeError('package object');
        for (const kind of ['cves', 'unsure_cves']) {
            if (!Array.isArray(pkg[kind])) throw new TypeError(`${name}.${kind} array required`);
            for (const id of pkg[kind]) {
                if (typeof id !== 'string' || !/^CVE-[0-9]{4}-[0-9]{4,}$/.test(id))
                    throw new TypeError('invalid CVE ID');
                rows.set(JSON.stringify([name, id, kind]), {package: name, id, kind});
            }
        }
    }
    return rows;
}

export function addedFindings(previous, current) {
    const before = findings(previous), after = findings(current);
    return [...after].filter(([key]) => !before.has(key)).map(([, row]) => row)
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
}

export function main(paths) {
    if (paths.length !== 2) throw new Error('usage: cve-diff.mjs PREVIOUS.json CURRENT.json');
    const [previous, current] = paths.map(path => JSON.parse(readFileSync(path, 'utf8')));
    const added = addedFindings(previous, current);
    console.log(JSON.stringify({added}, null, 2));
    return added.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    try { process.exitCode = main(process.argv.slice(2)); }
    catch (error) { console.error(String(error)); process.exitCode = 2; }
}
```

핵심은 `addedFindings()`입니다. 어제의 묶음에 없는 것만 남깁니다. `unsure_cves`에서 `cves`로 옮겨 간 것도 종류가 달라졌으므로 새 항목으로 나옵니다. 앞의 `findings()`는 입력을 검사합니다. 빈 파일이나 형식이 바뀐 파일을 "새 CVE 없음"으로 읽지 않기 위해서입니다.

```bash
node cve-diff.mjs previous-pkg-stats.json current-pkg-stats.json
```

종료 코드는 0이 새 항목 없음, 1이 있음, 2가 입력 오류입니다. 0은 이미 알고 있던 CVE가 해결됐다는 뜻이 아닙니다. 이 도구도 `pkg-stats`가 지나친 CVE는 모르므로, `unmatched.py`의 출력도 날마다 저장해 `diff`로 함께 비교합니다. 매일 밤 실행하는 예약 작업은 [Ch 19](/blog/embedded/buildroot/chapter19-cicd#언제-무엇을-빌드할까)에 있습니다. 그 작업에는 이 검사가 들어 있지 않으므로 `make pkg-stats`, `unmatched.py`, 두 비교를 직접 더하고 `dl/buildroot-nvd`를 캐시합니다.

## 출하할 때 함께 남기는 것

나중에 "그때 내보낸 제품에 이 라이브러리가 들어 있었나"에 답하려면 출하한 날의 자료가 있어야 합니다. 다음 네 가지는 서로를 대신하지 못합니다.

### make legal-info — license 산출

라이선스 검토에 쓸 자료를 `output/legal-info/`에 모읍니다. [Ch 9](/blog/embedded/buildroot/chapter09-new-package)의 `htop-acme`를 넣은 QEMU용 빌드에서는 이렇게 나왔습니다.

| 파일 | 내용 |
|---|---|
| `manifest.csv` | 타깃 패키지 7개의 버전, 라이선스, 소스 위치 |
| `host-manifest.csv` | 빌드 도구 47개의 같은 정보 |
| `licenses/`, `host-licenses/` | 라이선스 본문 |
| `sources/`, `host-sources/` | 재배포할 수 있는 패키지의 소스와 적용한 패치 |
| `buildroot.config` | 그 빌드의 `.config` |
| `README` | **저장하지 못한 것**의 목록 |

`README`부터 읽습니다. Buildroot 자신의 소스는 저장되지 않으므로 따로 보관해야 합니다. 직접 만든 패키지에 `_LICENSE`를 적지 않으면 `manifest.csv`에 `unknown`으로 나옵니다. 이 명령이 성공했다고 라이선스의 의무를 다한 것은 아닙니다. 무엇을 공개해야 하는지는 이 자료로 사람이 판단합니다.

### SBOM — show-info와 generate-cyclonedx

`make show-info`의 결과를 표준 형식인 CycloneDX로 바꾸는 도구가 들어 있습니다. 빌드하지 않아도 만들 수 있습니다.

```bash
make -s show-info > show-info.json
utils/generate-cyclonedx < show-info.json > sbom.json
```

QEMU용 설정에서 `show-info`에는 32개, SBOM에는 27개가 나왔습니다. 빠진 다섯은 `rootfs-common`과 `rootfs-tar`, 그리고 `toolchain`처럼 다른 패키지를 가리키기만 하는 가상 패키지였습니다. 실제 소프트웨어가 빠진 것은 아닙니다. 다른 설정에서도 두 목록을 비교해 봅니다.

SBOM에는 `_IGNORE_CVES`에 적은 CVE도 들어갑니다. 상태는 둘로 나뉩니다. 패치의 머리말에 `CVE: CVE-2025-46394` 같은 줄이 있으면 `resolved_with_pedigree`(패치로 해결), 없으면 `in_triage`(검토 중)입니다. 직접 넣는 패치에도 이 줄을 적어야 고객이 받는 SBOM에 해결된 것으로 나옵니다.

이 SBOM에 NVD의 결과를 더하는 `support/scripts/cve-check`도 있습니다. `pkg-stats`와 같은 비교 코드를 쓰므로 같은 CVE를 지나칩니다. CPE가 없는 패키지는 아예 비교하지 않습니다.

### Reproducible builds — 조건을 고정한 비교

같은 소스로 만들었다고 말하려면 다시 빌드해서 같은 파일이 나와야 합니다. 보통은 그렇지 않습니다. 빌드한 시각이 파일의 날짜와 커널 안에 적히기 때문입니다. `BR2_REPRODUCIBLE=y`를 켜면 그 자리에 빌드한 시각 대신 Buildroot 버전의 날짜를 넣습니다.

같은 VM, 같은 출력 폴더에서 두 번씩 빌드해 비교했습니다.

| 산출물 | 옵션을 끔 | 옵션을 켬 |
|---|---|---|
| `rootfs.tar` | 다름 | **같음** |
| `Image`(커널) | 다름 | **같음** |
| `rootfs.ext2` | 다름 | 다름 |

ext4 이미지는 옵션을 켜도 달랐습니다. `mkfs.ext4`가 만들 때마다 파일시스템의 고유 번호(UUID)와 해시용 값을 난수로 정하는데 Buildroot가 이를 고정하지 않습니다. 이미지까지 같게 만드는 방법은 [BSP Ch 20](/blog/embedded/bsp/chapter20-production#파일시스템에도-시각과-난수가-들어간다)에 있습니다. 여기서 확인한 것은 출력 폴더까지 같은 경우입니다. 옵션의 설명도 [같은 출력 폴더](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/Config.in#L775-793)일 때로 범위를 정해 두었습니다. CI와 개발자의 PC에서 비교하려면 폴더의 경로를 맞춥니다.

### Hardening flags

모르는 취약점이 남아 있어도 악용하기 어렵게 만드는 컴파일 옵션입니다. 이 QEMU용 설정에서는 따로 고르지 않아도 다음이 켜졌습니다.

| 옵션 | 하는 일 | 실행 파일에서 확인할 것 |
|---|---|---|
| `BR2_PIC_PIE` | 실행할 때마다 다른 주소에 올림 | `Type: DYN` |
| `BR2_SSP_STRONG` | 스택이 덮였는지 함수가 끝날 때 검사 | `__stack_chk`로 시작하는 심볼 |
| `BR2_RELRO_FULL` | 함수 주소 표를 읽기 전용으로 바꿈 | `GNU_RELRO`와 `BIND_NOW` |
| `BR2_FORTIFY_SOURCE_1` | `snprintf` 등에서 버퍼 크기를 검사 | `__snprintf_chk` 같은 심볼 |

패키지의 빌드 스크립트가 이 옵션을 무시할 수 있으므로 설정이 아니라 **완성된 파일**에서 확인합니다.

```text
$ aarch64-buildroot-linux-gnu-readelf -h output/target/bin/busybox | grep Type
  Type:                              DYN (Position-Independent Executable file)
$ aarch64-buildroot-linux-gnu-readelf -lW output/target/bin/busybox | grep GNU_RELRO
  GNU_RELRO      0x0c4248 0x00000000000c4248 0x00000000000c4248 0x002db8 0x002db8 R   0x1
$ aarch64-buildroot-linux-gnu-readelf -d output/target/bin/busybox | grep -E "BIND_NOW|FLAGS"
 0x0000000000000018 (BIND_NOW)           
 0x000000006ffffffb (FLAGS_1)            Flags: NOW PIE
```

나머지 두 옵션은 심볼로 봅니다. 같은 설정에 `htop`을 넣은 빌드의 결과입니다.

```text
$ aarch64-buildroot-linux-gnu-readelf -sW --dyn-syms output/target/usr/bin/htop | grep -oE "__[a-z_]+_chk" | sort -u
__fdelt_chk
__realpath_chk
__snprintf_chk
__stack_chk
__strncat_chk
```

readelf는 `output/host/bin/`에 있습니다. 직접 만든 데몬처럼 외부 입력을 받는 파일부터 봅니다. 외부 toolchain에 들어 있던 라이브러리에는 이 설정이 적용되지 않습니다. 이미 컴파일된 파일을 복사하기 때문입니다.

## 출하 전에 막을 설정

CVE가 하나도 없어도 이 두 가지가 열려 있으면 소용이 없습니다.

⚠️ **root 암호의 기본값은 비어 있습니다.** 그대로 출하하면 시리얼 콘솔에 연결한 누구나 암호 없이 root로 들어옵니다. 암호를 쓰지 않을 제품이면 암호 로그인을 막습니다.

```text
# BR2_TARGET_ENABLE_ROOT_LOGIN is not set
```

이 설정이 막는 것은 암호로 하는 root 로그인입니다. SSH 키를 넣어 두었다면 키로는 들어올 수 있습니다. 암호를 쓴다면 `.config`와 빌드 로그에 그대로 남으므로 평문 대신 해시를 넣고, 해시 안의 `$`는 `$$`로 적습니다. 완성된 이미지에서 `/etc/shadow`의 root 줄을 확인합니다. overlay의 파일이 이 설정을 덮을 수 있습니다([Ch 7](/blog/embedded/buildroot/chapter07-board-customize#겹치면-어떻게-되는지-확인하기)).

⚠️ **암호화하지 않는 원격 접속을 끕니다.** Buildroot의 기본 BusyBox 설정에서 telnet 서버는 꺼져 있습니다. 하지만 자체 설정으로 `telnetd`를 켜면 시작 스크립트까지 [자동으로 설치됩니다](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/package/busybox/busybox.mk#L407-413). 다른 패키지가 서비스를 열 수도 있으므로 마지막에는 제품을 켜고 열린 포트를 봅니다.

```bash
netstat -tuln
```

## 정리

- "CVE 0건"은 NVD가 제품 이름을 붙인 CVE 중에 해당하는 것이 없다는 뜻입니다. 이름이 없는 CVE는 따로 찾습니다.
- 판정은 버전, 컴파일 여부, 입력 경로, 패치의 순서로 합니다. 컴파일 여부는 명령의 이름이 아니라 패치가 고친 줄로 확인합니다.
- `_IGNORE_CVES`에는 해당하지 않는 조건을 적습니다. 조건이 바뀌면 줄을 지웁니다.
- 출하할 때 `legal-info`, SBOM, `pkg-stats.json`, `unmatched.py`의 출력, `.config`를 한곳에 보관합니다.

고객에게는 이렇게 답할 수 있습니다. "12월 30일의 NVD에서 1.37.0에 해당하는 것은 두 건이고 모두 패치했습니다. NVD가 제품 이름을 붙이지 않은 48건은 따로 판정했습니다. 그중 `tar`와 DHCP 클라이언트의 취약점은 코드가 제품에 들어 있습니다. 이 제품은 외부의 tar 파일을 풀지 않고, 고정 주소를 써서 DHCP 클라이언트를 실행하지 않습니다." 48건의 판정과 마지막 문장은 제품마다 직접 확인해서 채워야 합니다.

## 다음 장 예고

[Ch 19: CI/CD](/blog/embedded/buildroot/chapter19-cicd)에서는 빌드를 매일 자동으로 돌리고 산출물을 보관합니다. 이 글의 검사를 더할 자리가 그 예약 작업입니다.

## 관련 항목

- [Ch 11: Toolchain 선택](/blog/embedded/buildroot/chapter11-toolchain) — 외부 toolchain의 glibc가 보고서에 나오지 않는 이유와 버전을 읽는 명령
- [Ch 16: OTA 업데이트](/blog/embedded/buildroot/chapter16-ota) — 고친 이미지를 이미 나간 제품에 보내는 방법
- [임베디드 보안 Ch 10: Secure SDLC](/blog/embedded/embedded-security/chapter10-sdlc) — 출고한 버전마다 해당 여부를 판정하고 VEX로 남기기
- [Buildroot 매뉴얼](https://buildroot.org/downloads/manual/manual.html) — `LIBFOO_IGNORE_CVES`와 패치의 `CVE:` 줄에 관한 규칙
- [Reproducible Builds](https://reproducible-builds.org/) — 재현 가능한 빌드를 깨는 원인과 비교 도구
