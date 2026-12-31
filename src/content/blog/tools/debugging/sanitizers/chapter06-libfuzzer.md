---
title: "테스트를 다 통과한 파서를 깨뜨리는 입력 찾기 — libFuzzer와 ASan·UBSan"
slug: "tools/debugging/sanitizers/chapter06-libfuzzer"
date: 2026-12-31T12:30:00
description: "테스트를 모두 통과하는 작은 패킷 파서에서 libFuzzer로 버그 세 개를 찾습니다. 천만 번을 돌고도 아무것도 못 찾는 까닭을 커버리지로 확인하고, 깨지는 입력을 7바이트로 줄여 회귀 테스트로 남깁니다."
tags: [Sanitizer, libFuzzer, Fuzzing, ASan, UBSan]
series: "Sanitizers"
seriesOrder: 6
draft: true
topics: ["tools", "tools/debugging"]
---

## 이 장의 목표

[Ch 5](/blog/tools/debugging/sanitizers/chapter05-cmake-ci)까지는 있는 테스트를 sanitizer와 함께 돌렸습니다. Sanitizer는 **실행된 코드의 잘못만** 잡습니다. 테스트가 이상한 길이의 패킷을 넣지 않으면, 그 길이에서 깨지는 파서도 조용히 통과합니다.

그런 입력을 사람이 다 떠올리기는 어렵습니다. 퍼저(fuzzer)는 입력을 조금씩 바꿔 가며 프로그램을 수없이 돌리고, 처음 지나는 코드가 나오면 그 입력을 남겨 다음 변형의 재료로 씁니다. 버그인지 판정하는 일은 sanitizer가 맡습니다.

이 장은 작은 패킷 파서 하나로 다음을 차례로 합니다.

1. 퍼저를 붙이고, 천만 번을 돌아도 아무것도 못 찾는 까닭을 봅니다.
2. 막힌 곳을 열어 버그 세 개를 찾고 고칩니다.
3. 깨지는 입력을 줄여 회귀 테스트로 남깁니다.

## 테스트를 통과하는 파서

패킷은 `'P' 'K'`, 본문 길이, 본문, CRC-16(Cyclic Redundancy Check)입니다. 본문에는 태그, 길이, 데이터가 되풀이됩니다. 센서 이름은 태그 1, 값은 태그 2, 배율은 태그 3입니다.

```c title="packet.c"
#include "packet.h"
#include <string.h>

enum { TAG_NAME = 1, TAG_VALUE = 2, TAG_SCALE = 3 };

uint16_t crc16(const uint8_t *p, size_t n) {
    uint16_t crc = 0xFFFF;
    while (n--) {
        crc ^= (uint16_t)(*p++ << 8);
        for (int i = 0; i < 8; i++)
            crc = (uint16_t)((crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1);
    }
    return crc;
}

static int crc_ok(const uint8_t *p, size_t n) {
#ifdef FUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION
    (void)p; (void)n;
    return 1;                           /* fuzz builds only: see fuzz.c */
#endif
    return crc16(p, n - 2) == (p[n - 2] << 8 | p[n - 1]);
}

int packet_parse(const uint8_t *p, size_t n, struct reading *out) {
    if (n < 5 || p[0] != 'P' || p[1] != 'K' || p[2] != n - 5) return -1;
    if (!crc_ok(p, n)) return -1;

    const uint8_t *q = p + 3, *end = p + n - 2;
    memset(out, 0, sizeof *out);
    while (end - q >= 2) {
        uint8_t tag = q[0], len = q[1];
        q += 2;
        if (tag == TAG_NAME) {
            if (len >= sizeof out->name) return -1;
            memcpy(out->name, q, len);              /* is len inside the packet? */
        } else if (tag == TAG_VALUE && len == 4) {
            out->value = q[0] << 24 | q[1] << 16 | q[2] << 8 | q[3];
        } else if (tag == TAG_SCALE && len == 1) {
            out->scale = 1u << q[0];                /* any q[0]? */
        }
        q += len;
    }
    return 0;
}
```

`FUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION` 부분은 뒤에서 설명합니다. 보통 빌드에는 없는 코드라고 보면 됩니다.

테스트는 정상 패킷, 한 바이트가 깨진 패킷, 끝이 잘린 패킷을 넣습니다. ASan과 UBSan을 켜고도 모두 통과합니다.

```text
all tests passed
```

## 퍼저 붙이기

libFuzzer에는 함수 하나만 써 주면 됩니다. 라이브러리가 `main`을 갖고 있고, 바꾼 입력마다 이 함수를 부릅니다.

```c title="fuzz.c"
#include "packet.h"

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size);
int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    struct reading r;
    packet_parse(data, size, &r);
    return 0;
}
```

**macOS의 Apple clang에는 libFuzzer가 없습니다.** Apple clang 21로 링크하면 `libclang_rt.fuzzer_osx.a`를 찾을 수 없다는 오류가 납니다. 이 장은 Homebrew의 LLVM 23.1.8을 씁니다. 이미 설치돼 있다면 경로만 지정하면 됩니다.

```bash
FUZZCC=/opt/homebrew/opt/llvm/bin/clang     # on Linux: clang
$FUZZCC -g -O1 -fsanitize=fuzzer,address,undefined \
    -fno-sanitize-recover=undefined packet.c fuzz.c -o fuzz_crc
mkdir -p corpus_crc
./fuzz_crc -seed=1 -max_len=64 -max_total_time=20 corpus_crc
```

`-fno-sanitize-recover=undefined`가 필요합니다. UBSan은 기본으로 메시지만 찍고 계속 돌기 때문에, 이 옵션이 없으면 퍼저가 그 입력을 실패로 저장하지 않습니다.

`corpus_crc`는 말뭉치(corpus), 곧 새로운 코드를 지나게 한 입력을 모으는 디렉터리입니다. 다음 실행은 여기서 이어집니다.

## 천만 번을 돌고도 아무것도 못 찾았습니다

20초를 돌린 마지막 두 줄입니다. `cov`는 지나간 코드 자리의 수입니다.

```text
#15949689	DONE   cov: 17 ft: 48 corp: 27/967b lim: 64 exec/s: 759509 rss: 480Mb
Done 15949689 runs in 21 second(s)
```

1,600만 번 가까이 돌았고 오류가 없습니다. 이 숫자만 보고 파서가 튼튼하다고 적으면 틀립니다. **횟수가 아니라 어디까지 들어갔는지를 봐야 합니다.** 같은 코드를 커버리지용으로 빌드하고, 모인 입력을 한 번씩만 다시 돌립니다. `-runs=0`은 입력을 바꾸지 않고 있는 것만 실행하라는 뜻입니다.

```bash
B=/opt/homebrew/opt/llvm/bin
$B/clang -g -O0 -fprofile-instr-generate -fcoverage-mapping -fsanitize=fuzzer \
    packet.c fuzz.c -o fuzz_cov
LLVM_PROFILE_FILE=a.profraw ./fuzz_cov -runs=0 corpus_crc
$B/llvm-profdata merge a.profraw -o a.prof
$B/llvm-cov show ./fuzz_cov -instr-profile=a.prof packet.c
```

가운데 숫자가 그 줄이 실행된 횟수입니다.

```text
   26|     23|    if (!crc_ok(p, n)) return -1;
   27|       |
   28|      5|    const uint8_t *q = p + 3, *end = p + n - 2;
   ...
   36|      9|        } else if (tag == TAG_VALUE && len == 4) {
   37|      0|            out->value = q[0] << 24 | q[1] << 16 | q[2] << 8 | q[3];
   38|      9|        } else if (tag == TAG_SCALE && len == 1) {
   39|      0|            out->scale = 1u << q[0];                /* any q[0]? */
```

값과 배율을 읽는 두 줄은 한 번도 실행되지 않았습니다. 막는 것은 CRC입니다. 본문을 한 바이트만 바꿔도 CRC가 맞지 않아 26번째 줄에서 돌아갑니다. 비교문의 값을 엿보는 libFuzzer가 CRC 몇 개를 맞히기는 했지만, 다음 변형에서 다시 막힙니다.

정상 패킷 하나를 씨앗으로 줘도 해결되지 않았습니다. 두 줄에 들어가기는 하지만 1,287만 번을 돌고도 오류를 찾지 못했습니다. 값을 바꾸는 순간 CRC가 틀리기 때문입니다.

## 막힌 곳을 엽니다

퍼저 빌드에서만 CRC 검사를 건너뛰게 합니다. LLVM 문서는 이런 용도의 매크로 이름으로 [`FUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION`](https://releases.llvm.org/23.1.0/docs/LibFuzzer.html#fuzzer-friendly-build-mode)을 제안합니다. 이름 그대로 제품 빌드에 들어가면 안 됩니다.

**이 매크로는 `-fsanitize=fuzzer`가 알아서 정의해 주지 않습니다.** 처음에 `-D`를 빠뜨렸더니 코드에 `#ifdef`를 넣었는데도 CRC 검사가 그대로 돌았고, 경고도 없었습니다. 커버리지 숫자가 이전과 똑같은 것을 보고 알았습니다.

```bash
./test seeds/temp            # writes one valid packet
$FUZZCC -DFUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION -g -O1 \
    -fsanitize=fuzzer,address,undefined -fno-sanitize-recover=undefined \
    packet.c fuzz.c -o fuzz
./fuzz -seed=1 -max_len=64 -max_total_time=20 -artifact_prefix=crashes/ corpus seeds
```

이번에는 곧바로 멈췄습니다. 고치고 다시 돌리기를 세 번 했습니다. 각 실행에서 핵심 줄만 옮깁니다.

```text
packet.c:37:31: runtime error: left shift of 145 by 24 places cannot be represented in type 'int'
```

```text
==19741==ERROR: AddressSanitizer: heap-buffer-overflow on address 0x603000007bb4 ...
READ of size 1 at 0x603000007bb4 thread T0
    #0 0x0001004f9290 in packet_parse packet.c:38
0x603000007bb4 is located 0 bytes after 20-byte region [0x603000007ba0,0x603000007bb4)
```

```text
packet.c:41:29: runtime error: shift exponent 255 is too large for 32-bit type 'unsigned int'
```

둘째와 셋째의 줄 번호는 앞의 것을 고친 뒤의 파일 기준입니다.

| 순서 | 잡은 도구 | 잘못 | 고친 것 |
|---|---|---|---|
| 1 | UBSan | 128 이상의 바이트를 `int`로 24칸 밂 | `uint32_t`로 바꾼 뒤 밂 |
| 2 | ASan | 항목의 길이가 남은 패킷보다 큼 | 길이를 먼저 비교 |
| 3 | UBSan | 32 이상으로 시프트 | 31보다 크면 거절 |

둘째가 가장 위험합니다. 상대가 보낸 길이를 믿고 패킷 밖의 메모리를 읽습니다. 셋을 한꺼번에 고친 차이는 이렇습니다.

```diff
@@ -30,13 +30,16 @@
     while (end - q >= 2) {
         uint8_t tag = q[0], len = q[1];
         q += 2;
+        if (len > end - q) return -1;
         if (tag == TAG_NAME) {
             if (len >= sizeof out->name) return -1;
-            memcpy(out->name, q, len);              /* is len inside the packet? */
+            memcpy(out->name, q, len);
         } else if (tag == TAG_VALUE && len == 4) {
-            out->value = q[0] << 24 | q[1] << 16 | q[2] << 8 | q[3];
+            out->value = (int32_t)((uint32_t)q[0] << 24 | (uint32_t)q[1] << 16 |
+                                   (uint32_t)q[2] << 8 | q[3]);
         } else if (tag == TAG_SCALE && len == 1) {
-            out->scale = 1u << q[0];                /* any q[0]? */
+            if (q[0] > 31) return -1;
+            out->scale = 1u << q[0];
         }
         q += len;
     }
```

고친 뒤에는 30초 동안 약 2,465만 번을 돌고 오류가 없었습니다. **버그가 없다는 증명은 아닙니다.** 이 말뭉치로 닿은 코드에서 ASan과 UBSan이 아는 잘못이 나오지 않았다는 뜻입니다. 값을 틀리게 읽는 버그는 메모리를 어기지 않으므로 이대로는 못 찾습니다. 그런 것은 `fuzz.c`에 "다시 만들면 같은 패킷이 나온다" 같은 검사를 직접 넣어야 잡힙니다.

## 깨지는 입력 줄이기

저장된 입력에는 상관없는 바이트가 섞여 있습니다. `-minimize_crash=1`은 여전히 깨지는 동안 입력을 줄입니다.

```bash
./fuzz -minimize_crash=1 -max_total_time=10 \
    -exact_artifact_path=crashes/bug2-min crashes/crash-98d9874b...
xxd crashes/bug2-min
```

이 명령은 2번 버그가 아직 있는 빌드로 실행해야 합니다. 20바이트가 7바이트가 됐습니다.

```text
00000000: 504b 0201 04ff 4a                        PK....J
```

본문은 `01 04`, 곧 "이름이 4바이트다"라고 해 놓고 이름이 없습니다. 이제 원인이 바로 보입니다.

줄이는 동안 **다른 자리에서 깨지는 입력으로 바뀔 수 있습니다.** 여기서도 처음에는 값을 읽는 38번째 줄이었는데 줄인 뒤에는 이름을 복사하는 35번째 줄입니다. 원인은 같은 길이 검사였지만 늘 그렇지는 않으므로, 줄인 입력으로 보고서를 다시 뽑아 비교합니다.

## 회귀 테스트로 남기기

찾은 입력을 그대로 보통 테스트에 넣으면 CRC가 맞지 않아 파서가 입구에서 거절합니다. 고치지 않은 파서도 통과하는 헛된 테스트가 됩니다. 그래서 본문만 옮기고 CRC를 새로 계산합니다. 버퍼는 패킷과 같은 크기로 `malloc`합니다. 넉넉한 배열에 담으면 한 바이트를 넘어 읽어도 ASan이 모릅니다.

```c title="regress.c"
/* regress.c: the inputs the fuzzer found, sealed with a correct CRC */
#include "packet.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct test_case { const char *name; uint8_t body[8]; uint8_t n; int want; int32_t value; };
static const struct test_case cases[] = {
    { "name without data", { 1, 4 }, 2, -1, 0 },
    { "scale too large",   { 3, 1, 255 }, 3, -1, 0 },
    { "negative value",    { 2, 4, 0x91, 0x5d, 1, 0 }, 6, 0, -1856175872 },
};

int main(void) {
    int failed = 0;
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        const struct test_case *c = &cases[i];
        size_t n = c->n + 5u;
        uint8_t *p = malloc(n);         /* exact size, so ASan sees one byte too far */
        if (!p) return 1;
        p[0] = 'P'; p[1] = 'K'; p[2] = c->n;
        memcpy(p + 3, c->body, c->n);
        uint16_t crc = crc16(p, n - 2);
        p[n - 2] = (uint8_t)(crc >> 8);
        p[n - 1] = (uint8_t)crc;
        struct reading r = { 0 };
        int got = packet_parse(p, n, &r);
        int ok = got == c->want && (got != 0 || r.value == c->value);
        printf("%-4s %s\n", ok ? "ok" : "FAIL", c->name);
        failed += !ok;
        free(p);
    }
    return failed != 0;
}
```

고치기 전의 파서는 첫 입력에서 ASan이 멈춥니다. Sanitizer 없이 `-O2`로 빌드하면 이렇게 나옵니다.

```text
FAIL name without data
FAIL scale too large
ok   negative value
```

셋째는 sanitizer 없이는 우연히 맞는 값이 나와 통과합니다. 회귀 테스트도 sanitizer 빌드로 돌려야 하는 이유입니다. 고친 파서는 두 빌드에서 모두 통과했습니다.

```text
ok   name without data
ok   scale too large
ok   negative value
```

## CI에는 둘로 나눠 넣습니다

퍼저는 끝이 없고 결과가 매번 다릅니다. PR을 막는 검사로 쓰기에는 맞지 않아서, 아는 입력을 다시 도는 일과 새 입력을 찾는 일을 나눕니다.

| 언제 | 무엇을 | 까닭 |
|---|---|---|
| PR마다 | `regress`와 `./fuzz -runs=0 corpus seeds crashes` | 이미 아는 입력만 돌아 금방 끝나고 결과가 늘 같음 |
| 밤마다 | `./fuzz -max_total_time=...`, 말뭉치를 저장해 이어 감 | 새 입력을 찾음. 언제 찾을지 모름 |

이 예의 입력 77개를 다시 도는 데는 1초가 걸리지 않았습니다. CI 설정은 여기서 돌려 보지 않았습니다. 밤 작업에는 **커버리지도 함께 남깁니다.** 몇 주째 `cov`가 그대로이고 처리 코드에 0이 남아 있다면, 버그가 없는 것이 아니라 막혀 있는 것입니다.

막히는 까닭은 CRC 말고도 있습니다.

- **함수가 바로 돌아갑니다.** 초기화를 빠뜨려 첫 검사에서 끝나는 경우입니다.
- **`-max_len`이 너무 짧습니다.** 이보다 긴 입력은 시도하지 않습니다.
- **상태가 남습니다.** 앞 입력이 바꾼 전역 변수 때문에 결과가 달라지면, 저장된 입력을 혼자 돌릴 때 재현되지 않습니다. 부를 때마다 초기화합니다.

펌웨어 전체를 퍼저에 넣을 수는 없지만, 파서처럼 바이트를 받아 구조체를 채우는 함수는 레지스터를 만지지 않으므로 PC에서 이렇게 시험하기 좋습니다. 다만 64비트 PC에서 돈 결과라 `int`와 포인터의 크기나 정렬에 기대는 버그는 다를 수 있습니다.

## 직접 돌려 보기

위의 `packet.c`, `fuzz.c`, `regress.c`에 아래 두 파일을 더합니다. 시간으로 끊는 실행이라 횟수는 컴퓨터마다 다릅니다.

```bash
mkdir -p seeds corpus crashes
clang -g -O1 -fsanitize=address,undefined -fno-sanitize-recover=undefined packet.c test.c -o test
clang -g -O1 -fsanitize=address,undefined -fno-sanitize-recover=undefined packet.c regress.c -o regress
./test seeds/temp
./regress
```

<details>
<summary>packet.h와 test.c 전체</summary>

```c title="packet.h"
#pragma once
#include <stddef.h>
#include <stdint.h>

struct reading {
    char     name[8];       /* NUL terminated */
    int32_t  value;
    uint32_t scale;
};

/* Packet: 'P' 'K', body length, body, CRC-16 (big endian).
 * Body: tag, length, data, repeated.  Returns 0 or -1. */
int packet_parse(const uint8_t *p, size_t n, struct reading *out);
uint16_t crc16(const uint8_t *p, size_t n);
```

```c title="test.c"
/* test.c: the tests the parser already passes */
#include "packet.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static size_t seal(uint8_t *p, const uint8_t *body, uint8_t n) {
    p[0] = 'P'; p[1] = 'K'; p[2] = n;
    memcpy(p + 3, body, n);
    uint16_t crc = crc16(p, n + 3u);
    p[n + 3] = (uint8_t)(crc >> 8);
    p[n + 4] = (uint8_t)crc;
    return n + 5u;
}

int main(int argc, char **argv) {
    static const uint8_t body[] = { 1, 4, 't', 'e', 'm', 'p', 2, 4, 0, 0, 1, 0, 3, 1, 4 };
    uint8_t p[64];
    struct reading r;
    size_t n = seal(p, body, sizeof body);

    assert(packet_parse(p, n, &r) == 0);
    assert(strcmp(r.name, "temp") == 0 && r.value == 256 && r.scale == 16);
    p[5] ^= 1;
    assert(packet_parse(p, n, &r) == -1);           /* damaged */
    p[5] ^= 1;
    assert(packet_parse(p, n - 1, &r) == -1);       /* cut short */
    puts("all tests passed");

    if (argc > 1) {                                 /* write a seed for the fuzzer */
        FILE *f = fopen(argv[1], "wb");
        if (!f || fwrite(p, 1, n, f) != n || fclose(f)) return 1;
    }
    return 0;
}
```

</details>

## 정리

- Sanitizer는 실행된 코드만 봅니다. 퍼저가 그 코드로 들어갈 입력을 만듭니다.
- 실행 횟수는 근거가 아닙니다. 말뭉치를 커버리지 빌드로 다시 돌려 0이 남은 줄을 봅니다.
- CRC나 서명은 퍼저 빌드에서만 끄고, 매크로는 `-D`로 직접 줍니다.
- 찾은 입력은 줄여서 원인을 읽고, CRC를 다시 맞춰 회귀 테스트로 남깁니다.

## 다음 장 예고

퍼저는 코드를 돌려야 합니다. 다음 장은 코드를 돌리지 않고 읽어서 잘못을 찾는 정적 분석 도구를 비교하고, 쏟아지는 경고를 CI에서 다루는 법을 봅니다.

## 참고 자료

- [LLVM 23.1.0: libFuzzer](https://releases.llvm.org/23.1.0/docs/LibFuzzer.html) — 옵션, 말뭉치, 퍼저용 빌드 매크로
- [LLVM 23.1.0: Source-based Code Coverage](https://releases.llvm.org/23.1.0/tools/clang/docs/SourceBasedCodeCoverage.html) — `llvm-profdata`와 `llvm-cov`

## 관련 항목

- [Ch 2: ASan + UBSan 실전 설정](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan) — 보고서 읽는 법과 복구·종료 옵션
- [Ch 5: Sanitizer를 CMake와 CI에 통합](/blog/tools/debugging/sanitizers/chapter05-cmake-ci) — 회귀 테스트를 올릴 sanitizer job
