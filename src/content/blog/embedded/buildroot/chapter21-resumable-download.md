---
title: "업데이트 다운로드가 80%에서 끊긴다 — 이어받기와 설치 전 검사"
slug: "embedded/buildroot/chapter21-resumable-download"
date: 2026-12-31T14:10:00
description: "망이 나쁜 장치가 업데이트를 처음부터 다시 받지 않게 합니다. 연결을 끊는 서버로 HTTP Range 이어받기를 시험하고, 서버의 파일이 바뀌면 두 버전이 섞이는 문제를 ETag와 If-Range로 막은 뒤 공간 확인, 재시도 간격, 체크섬까지 한 스크립트로 묶습니다."
series: "Buildroot Practical"
seriesOrder: 21
tags: [embedded, buildroot, ota, http-range, curl, etag]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **받은 만큼 남겨 두고 이어받되, 서버의 파일이 그대로일 때만 잇습니다.** 다 받은 뒤에는 전체 체크섬을 확인하고 나서 설치기에 넘깁니다.

## 매번 80%에서 처음으로

LTE로 붙은 장치에 100 MB짜리 업데이트를 보냅니다. 80 MB를 받았을 때 연결이 끊깁니다. 스크립트는 다시 시도하지만 처음부터입니다. 이번에는 60 MB에서 끊깁니다. 하룻밤 사이 데이터 요금은 1 GB가 넘었는데 업데이트는 끝나지 않았습니다.

[16장](/blog/embedded/buildroot/chapter16-ota)은 번들이 장치에 다 도착한 뒤의 일을 다뤘습니다. 이 장은 그 앞, 번들이 `/data`에 온전히 도착할 때까지를 다룹니다. 서명과 버전 검사는 받은 뒤 [RAUC](/blog/embedded/bootloader/chapter20-rauc-swupdate)나 [MCUboot](/blog/embedded/embedded-security/chapter06-ota-update) 같은 설치기가 합니다.

### 실습 환경

실제 무선망 대신 **응답마다 4 MB만 보내고 연결을 끊는** 작은 HTTP 서버를 씁니다. 파일은 임의의 내용 10 MB이고, `/data`는 64 MB짜리 ext4입니다. Debian 13 arm64 VM에서 curl 8.14.1로 돌렸습니다. Buildroot 이미지나 실제 LTE망에서는 돌려 보지 않았습니다.

<details>
<summary>flaky.py: 연결을 끊는 서버</summary>

```python title="flaky.py"
#!/usr/bin/env python3
"""HTTP file server that cuts every connection. usage: flaky.py DIR PORT CUT_BYTES"""
import os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT, PORT, CUT = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = os.path.join(ROOT, os.path.basename(self.path))
        if not os.path.isfile(path):
            self.send_error(404)
            return
        st = os.stat(path)
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        start, rng = 0, self.headers.get("Range")
        # If-Range: honour Range only while the file is still the same one.
        if rng and self.headers.get("If-Range", etag) == etag:
            start = int(rng.removeprefix("bytes=").split("-")[0])
        if start >= st.st_size and start:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{st.st_size}")
            self.end_headers()
            return
        self.send_response(206 if start else 200)
        if start:
            self.send_header("Content-Range", f"bytes {start}-{st.st_size - 1}/{st.st_size}")
        self.send_header("ETag", etag)
        self.send_header("Content-Length", str(st.st_size - start))
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            try:
                self.wfile.write(f.read(CUT))   # shorter than promised: a cut line
            except ConnectionError:
                pass                            # the client hung up first

    def log_message(self, fmt, *args):
        sys.stderr.write(f"  server: {self.headers.get('Range', 'no Range')} -> {args[1]}\n")

ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
```

</details>

```bash
mkdir srv && head -c 10000000 /dev/urandom > srv/update.bin
python3 flaky.py srv 8000 4000000 &
```

## 이어받기만 하면 생기는 일

HTTP에는 파일의 일부만 달라는 `Range` 헤더가 있습니다. `bytes=4000000-`은 4,000,000번째 바이트부터 끝까지라는 뜻입니다. 서버가 응하면 `206 Partial Content`로 그 부분만 보냅니다. curl에서는 `-C -`가 이미 받은 크기를 보고 헤더를 만들어 줍니다.

```bash title="naive.sh"
#!/bin/sh
# Wrong: resumes whatever is there, without asking whether it is the same file.
until curl -sf -C - -o "$2" "$1"; do sleep 1; done
```

```text
$ sh naive.sh http://127.0.0.1:8000/update.bin a.bin
  server: no Range -> 200
  server: bytes=4000000- -> 206
  server: bytes=8000000- -> 206
```

세 번 만에 10 MB를 받았고 체크섬도 원본과 같았습니다. 여기서 멈추기 쉽습니다.

이번에는 첫 4 MB를 받은 직후에 서버의 파일을 같은 크기의 새 버전으로 바꿨습니다. 배포 서버에서 `latest.raucb` 같은 이름을 덮어쓰면 생기는 일입니다.

```text
  server: no Range -> 200
  -- new release published --
  server: bytes=4000000- -> 206
  server: bytes=8000000- -> 206
-rw-r--r-- 1 root root 10000000 Dec 31 07:14 a.bin
489bed9f4be4e65e3c95ef78f96c03f8ad8da31e0c1abeea2e0aa192f3333e2c  srv/update.bin
a33f699e0eacc2b5d83fd2ccd0f36df722d2d7a00200348289c07f79f4c979e3  a.bin
```

curl은 성공했고 크기도 정확합니다. 그런데 내용은 **앞 4 MB가 옛 버전, 뒤 6 MB가 새 버전**입니다. 서명 검사가 있으면 설치는 막히지만, 이유를 모르는 장치는 이 파일을 지우고 처음부터 다시 받습니다. 검사가 없으면 그대로 플래시에 들어갑니다.

## 같은 파일일 때만 잇기

서버는 응답에 `ETag`라는 헤더를 붙입니다. 파일의 지금 상태를 가리키는 이름표이고, 파일이 바뀌면 값도 바뀝니다. 이어받을 때 그 이름표를 `If-Range`에 적어 보내면 서버가 대신 비교해 줍니다([RFC 9110 13.1.5절](https://www.rfc-editor.org/rfc/rfc9110#section-13.1.5)).

- 이름표가 같으면 `206`으로 나머지만 보냅니다.
- 다르면 `Range`를 무시하고 `200`으로 새 파일을 처음부터 보냅니다.

curl은 이어받기를 요청했는데 `200`이 오면 종료 코드 33으로 멈춥니다. 섞일 기회가 없습니다. 이때 받던 것을 버리고 다시 시작하면 됩니다.

```sh title="fetch-update.sh"
#!/bin/sh
# usage: fetch-update.sh URL SHA256 SIZE DIR      exit 0: DIR/update.bin is complete and checked
set -u
url=$1 want=$2 size=$3 dir=$4
part=$dir/update.part etag=$dir/update.etag out=$dir/update.bin
RESERVE_KB=${RESERVE_KB:-20480}         # always leave this much for the product
TRIES=${TRIES:-8} BASE=${BASE:-2} CAP=${CAP:-300}

say() { echo "fetch: $*"; }
drop() { rm -f "$part" "$etag"; }
part_size() { [ -f "$part" ] && echo $(( $(wc -c < "$part") )) || echo 0; }

rm -f "$out"
# A partial file belongs to one release. Another checksum means another file.
[ "$(cat "$dir/update.want" 2>/dev/null)" = "$want" ] || { drop; echo "$want" > "$dir/update.want"; }

have=$(part_size)
free_kb=$(df -Pk "$dir" | awk 'NR==2 {print $4}')
need_kb=$(( (size - have + 1023) / 1024 + RESERVE_KB ))
[ "$free_kb" -ge "$need_kb" ] || { say "no space: $free_kb KB free, $need_kb KB needed"; exit 2; }

try=0
while [ "$(part_size)" -ne "$size" ]; do
    have=$(part_size)
    if [ "$have" -gt 0 ] && [ -s "$etag" ]; then
        set -- -C "$have" -H "If-Range: $(cat "$etag")"
    else
        drop; have=0
        set -- --etag-save "$etag"
    fi
    curl -sS -f --connect-timeout 10 --speed-limit 1000 --speed-time 30 \
         --max-filesize "$size" "$@" -o "$part" "$url"
    rc=$?
    now=$(part_size)
    say "curl exit $rc, $now of $size bytes"
    case $rc in
    0)  [ "$now" -eq "$size" ] || { say "wrong size"; drop; exit 3; } ;;
    33) say "file on the server changed, starting over"; drop ;;
    63) say "server sends more than expected"; drop; exit 3 ;;
    esac
    [ "$(part_size)" -eq "$size" ] && break

    # Progress resets the counter: a slow line is not a dead line.
    [ "$now" -gt "$have" ] && try=0 || try=$((try + 1))
    [ "$try" -lt "$TRIES" ] || { say "giving up for now, partial file kept"; exit 1; }
    max=$((BASE << try)); [ "$max" -le "$CAP" ] || max=$CAP
    wait=$(( $(od -An -N2 -tu2 /dev/urandom) % max + 1 ))
    say "waiting $wait s (1..$max)"
    sleep "$wait"
done

echo "$want  $part" | sha256sum -c --status || { say "checksum mismatch, deleted"; drop; exit 3; }
sync "$part" && mv "$part" "$out" && sync "$dir"
rm -f "$etag" "$dir/update.want"
say "ok $out"
```

체크섬과 크기는 인자로 받습니다. 이 값은 파일과 따로, 서버의 TLS 인증서를 확인하고 받은 업데이트 정보에서 와야 합니다. 체크섬은 전송이 온전한지를 볼 뿐이고, 누가 만들었는지는 설치기의 서명 검사가 봅니다.

그대로인 파일부터 받습니다.

```text
$ BASE=2 sh fetch-update.sh http://127.0.0.1:8000/update.bin $SHA 10000000 /data
  server: no Range -> 200
curl: (18) end of response with 6000000 bytes missing
fetch: curl exit 18, 4000000 of 10000000 bytes
fetch: waiting 2 s (1..2)
  server: bytes=4000000- -> 206
curl: (18) end of response with 2000000 bytes missing
fetch: curl exit 18, 8000000 of 10000000 bytes
fetch: waiting 2 s (1..2)
  server: bytes=8000000- -> 206
fetch: curl exit 0, 10000000 of 10000000 bytes
fetch: ok /data/update.bin
```

받는 도중에 새 버전으로 바꾸면 이렇게 됩니다. 뒤의 이어받기 줄은 줄였습니다.

```text
  -- new release published --
  server: bytes=4000000- -> 200
curl: (33) HTTP server does not seem to support byte ranges. Cannot resume.
fetch: curl exit 33, 4000000 of 10000000 bytes
fetch: file on the server changed, starting over
...
fetch: curl exit 0, 10000000 of 10000000 bytes
fetch: checksum mismatch, deleted
```

파일은 섞이지 않았습니다. 마지막에 거절된 것도 맞습니다. 장치가 받으려던 것은 옛 버전의 체크섬이고, 서버에는 이제 새 버전만 있습니다. 종료 코드 3을 받은 쪽은 업데이트 정보부터 다시 읽습니다.

curl의 33번 메시지는 "서버가 이어받기를 못한다"고 말하지만, 여기서는 서버가 일부러 새 파일을 준 것입니다. 정말로 `Range`를 모르는 서버라면 매번 33이 나오고 매번 처음부터 받습니다. 출하 전에 확인합니다.

```bash
curl -sI https://updates.example.com/fw-1.4.2.raucb | grep -iE 'etag|accept-ranges'
```

`ETag`가 나오지 않는 서버에서는 이 스크립트도 이어받지 못합니다. `W/`로 시작하는 약한 `ETag`는 `If-Range`에 쓸 수 없으므로 마찬가지입니다.

가장 간단한 예방은 **파일 이름에 버전을 넣고 한 번 올린 이름은 덮어쓰지 않는 것**입니다. 그래도 `If-Range`는 둡니다. 같은 내용을 다시 복사하기만 해도 `ETag`가 바뀌는 서버가 있습니다. 실험에서도 그랬고, 이때는 처음부터 다시 받아 정상으로 끝났습니다.

## 나머지 네 가지 약속

**공간을 먼저 봅니다.** 다운로드가 데이터 파티션을 다 채우면 제품의 설정이나 기록이 저장되지 않습니다. 스크립트는 남은 다운로드 크기에 `RESERVE_KB`를 더한 만큼 비어 있지 않으면 시작하지 않습니다. 예약을 50,000 KB로 올리자 이렇게 거절했습니다.

```text
fetch: no space: 51404 KB free, 59766 KB needed
```

`--max-filesize`는 서버가 약속보다 큰 파일을 보내는 경우를 막습니다. 다운로드하는 동안 다른 프로그램이 공간을 쓰는 것까지 막지는 못하므로 예약을 넉넉히 둡니다.

**실패할수록 오래 기다립니다.** 서버를 끄고 `TRIES=5`로 돌리자 기다리는 범위가 두 배씩 늘었습니다.

```text
fetch: waiting 3 s (1..4)
fetch: waiting 4 s (1..8)
fetch: waiting 15 s (1..16)
fetch: waiting 19 s (1..32)
fetch: giving up for now, partial file kept
```

범위 안에서 시간을 무작위로 고르는 것을 지터(jitter)라고 합니다. 서버가 한 번 멎었을 때 장치 만 대가 정확히 2초 뒤, 4초 뒤에 함께 몰려오는 일을 막습니다. `CAP`은 이 범위의 상한입니다. 한 바이트라도 더 받았으면 횟수를 0으로 되돌립니다. 느린 망과 죽은 망을 구분하려는 것입니다.

**멈춘 연결을 끊습니다.** 연결은 살아 있는데 데이터가 오지 않으면 curl은 기본값에서 계속 기다립니다. `--speed-limit 1000 --speed-time 30`은 30초 동안 초당 1,000바이트에 못 미치면 포기하라는 뜻입니다. 이 경우는 실험하지 않았습니다. 정상 상태에서도 그만큼 느린 망이라면 값을 낮춥니다.

**검사한 뒤에 이름을 바꿉니다.** 받는 동안의 이름은 `update.part`이고, 체크섬이 맞아야 `update.bin`이 됩니다. 설치기는 `update.bin`만 봅니다. 도중에 전원이 꺼져도 반쪽 파일이 설치기에 넘어가지 않습니다. 다음 실행은 `update.want`에 적힌 체크섬이 같으면 이어받고, 다르면 버립니다. 전원 차단은 실제로 시험하지 않았습니다.

## 장치에 넣을 때

Buildroot에서는 `BR2_PACKAGE_LIBCURL=y`와 `BR2_PACKAGE_LIBCURL_CURL=y`로 curl 명령을 넣습니다. `https`를 쓰려면 libcurl의 TLS 라이브러리와 `BR2_PACKAGE_CA_CERTIFICATES=y`도 필요합니다. 스크립트는 [6장의 외부 트리](/blog/embedded/buildroot/chapter06-br2-external)나 오버레이로 넣습니다. Buildroot의 기본 BusyBox에는 파일 하나만 디스크에 내리는 `sync 파일` 기능이 꺼져 있습니다(`CONFIG_FEATURE_SYNC_FANCY`). 이때는 경고를 내고 전체를 내리므로 결과는 같고 조금 느립니다. 이 글의 실행은 GNU 도구로 한 것이므로 장치에서 한 번 확인합니다.

실행은 systemd 타이머나 cron이 맡고, 종료 코드로 다음 일을 정합니다.

| 종료 코드 | 뜻 | 다음 일 |
|---|---|---|
| 0 | `update.bin`이 온전함 | `rauc install /data/update.bin` 뒤에 파일 삭제 |
| 1 | 망이나 서버가 안 됨. 받은 만큼 남음 | 다음 주기에 같은 인자로 다시 |
| 2 | 공간 부족 | 옛 파일을 정리하거나 서버에 알림 |
| 3 | 크기나 체크섬이 다름 | 업데이트 정보를 다시 읽음 |

`/data`에 번들을 둘 자리가 없는 장치라면 파일로 받지 않고 설치기가 네트워크에서 바로 읽는 방법도 있습니다. RAUC의 [HTTP 스트리밍](https://rauc.readthedocs.io/en/v1.15.2/advanced.html#http-streaming)이 그렇습니다. 이 글에서는 돌려 보지 않았습니다.

## 정리

- `Range`만으로 이어받으면 서버의 파일이 바뀌었을 때 두 버전이 한 파일에 섞이고, curl은 성공이라고 합니다.
- `ETag`를 저장했다가 `If-Range`로 보내면 같은 파일일 때만 이어집니다. 서버가 `ETag`를 주는지 출하 전에 봅니다.
- 시작 전에는 공간을, 끝난 뒤에는 체크섬을 확인하고, 그다음에야 설치기가 보는 이름으로 바꿉니다.
- 재시도 간격은 늘리고 무작위로 흩습니다.

## 관련 항목

- [16장 OTA 업데이트](/blog/embedded/buildroot/chapter16-ota)는 받은 번들을 반대편 슬롯에 설치하고 되돌리는 과정을 다룹니다.
- [부트로더에서 본 RAUC와 SWUpdate](/blog/embedded/bootloader/chapter20-rauc-swupdate)는 번들의 서명을 언제 검사하는지 보여 줍니다.
- [OTA Update 보안](/blog/embedded/embedded-security/chapter06-ota-update)은 서명이 맞는 옛 버전을 거절하는 방법을 다룹니다.
