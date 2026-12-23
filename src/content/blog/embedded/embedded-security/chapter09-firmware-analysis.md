---
title: "펌웨어 분석과 리버싱 — Binwalk·Ghidra·radare2 활용"
slug: "embedded/embedded-security/chapter09-firmware-analysis"
date: 2026-05-21T09:09:00
description: "직접 만든 Cortex-M 펌웨어의 .bin 하나만 들고 적재 주소·문자열·판정 분기를 되짚고, QEMU로 가설을 확인합니다. 무엇을 없애고 무엇은 알려져도 되게 설계할지, 출고 전 검사 스크립트까지 만듭니다."
tags: [Firmware, reverse-engineering, Ghidra, binwalk, JTAG]
series: "Embedded Security"
seriesOrder: 9
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **소스 없이 우리 펌웨어 파일 하나만 받은 사람은 어디까지 알아낼까요?** 그 가운데 무엇을 숨기거나 없애야 하고, 무엇은 알려져도 괜찮게 설계해야 할까요. 이 글은 답을 아는 작은 Cortex-M 이미지를 직접 만들어, 심볼을 뺀 `.bin` 하나만 들고 적재 주소와 비밀번호 판정 분기까지 되짚은 다음, 고친 빌드와 비교합니다.

[Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)에서는 우리가 만든 이미지를 우리가 열어 증거를 모았습니다. 이번에는 입장을 바꿉니다. 공장 라벨도 소스도 없이 출고된 `.bin` 하나만 가진 사람이 그 안에서 무엇을 읽어 내는지 따라가 봅니다. 분석하는 쪽과 방어하는 쪽은 같은 도구를 씁니다. 공격자는 약점을 찾으려고, 우리는 출고 전에 우리 이미지가 무엇을 흘리는지 확인하려고 씁니다.

분석해도 되는 대상은 **우리 회사 제품이나 허락받은 이미지**뿐입니다. 남의 제품 펌웨어를 받아 뜯거나 남의 장치의 읽기 보호를 푸는 절차는 이 글에 없습니다. 아래 이미지에 넣는 비밀번호·키·버전은 모두 시험용으로 지은 값입니다.

작업은 여섯 단계로 이어집니다. 그림은 `.bin` 하나로 되짚는 앞의 다섯 단계를 네 줄로 묶었습니다. 셋째 줄이 3·4단계이고, 첫 줄의 `strings`는 본문에서 3단계를 시작할 때 돌립니다. 고친 빌드를 다시 보는 6단계는 뺐습니다.

![심볼 없는 fw.bin에서 시작하는 분석 흐름. binwalk·strings는 구조가 없는 bare-metal 이미지와 평문 문자열을 보여 주고, 벡터 테이블과 문자열 포인터로 적재 주소 0x08000000을 정하고, 문자열에서 radare2·Ghidra로 0x08000024 함수와 판정 분기까지 거슬러 가고, QEMU로 맞는 입력과 틀린 입력의 결과를 확인한다](/images/blog/embedded-security/diagrams/ch09-analysis-pipeline.svg)

왼쪽이 입력 파일이고, 가운데가 쓰는 도구, 오른쪽이 그 단계에서 되찾는 사실입니다. 마지막 줄만 색이 다른데, QEMU 실행이 앞 단계의 가설을 실제 동작으로 확인하는 자리이기 때문입니다.

## 펌웨어를 어떻게 손에 넣나 — 어떤 설정이면 읽히나

분석의 출발은 이미지를 손에 넣는 일입니다. 방어자에게 중요한 질문은 "어떤 설정이면 플래시가 읽히고, 어떤 설정이면 안 읽히나"입니다. 경로마다 읽히는 조건이 다릅니다.

| 경로 | 읽히는 조건 | 막는 설정 |
|------|------|------|
| UART 콘솔 | 부트로더가 메모리 덤프 명령을 열어 둠 | 양산 빌드에서 콘솔 명령 제거 |
| JTAG / SWD | 디버그 포트가 열려 있고 읽기 보호가 꺼짐 | STM32라면 RDP, 칩마다 다른 디버그 잠금 |
| SPI 플래시 | 칩을 떼어 외부 리더로 직접 읽음 | 플래시 암호화(암호문만 읽힘) |
| eMMC | 테스트 포인트로 버스에 붙어 읽음 | 저장 암호화, 디버그 접점 봉인 |

STM32L5 계열은 디버그와 플래시 읽기 보호를 옵션 바이트의 RDP(Read-out Protection) 값으로 정합니다. RDP 레벨과 Level 2가 되돌릴 수 없다는 점은 [Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)과 [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)에서 다뤘습니다. 읽히는지는 말로 정하지 않고 출고할 보드에서 직접 확인합니다. RDP 값과 디버거의 플래시 읽기 거절을 보고, 레벨마다 디버그 접근이 어디까지 막히는지는 쓰는 칩의 참조 매뉴얼(STM32L5는 RM0438)에서 확인합니다. 이 확인에는 읽기 명령만 씁니다. 보호를 풀거나 플래시를 지우는 명령은 같은 세션에 섞지 않습니다. UART에 붙을 때는 핀 배치와 I/O 전압, 접지를 먼저 맞춥니다. 읽어 낸 플래시는 두 번 이상 읽어 해시가 같은지 보고, 원본과 분석용 사본을 나눠 둡니다.

SPI 플래시를 떼어 읽어도, 플래시 암호화가 켜져 있으면 앱은 암호문으로만 읽힙니다. 다만 전부는 아닙니다. [ESP-IDF v5.4.2의 ESP32-C3 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4.2/esp32c3/security/flash-encryption.html)에 따르면 부트로더, 파티션 테이블, 앱 파티션은 기본으로 암호화되지만, 다른 데이터 파티션은 `encrypted` 표시를 해야 하고 `nvs` 파티션은 이 방식으로 암호화할 수 없습니다. 그래서 NVS에 넣은 비밀은 NVS 암호화를 따로 켜야 합니다. 암호화를 처음 켤 때 부트로더는 기본값으로 JTAG을 끄는 eFuse도 함께 굽습니다. 개발 모드도 같습니다. 그래도 개발 모드로 출고하면 안 됩니다. 이 모드에서는 새 평문 펌웨어를 써 넣으면 부트로더가 칩 안의 키로 암호화해 주므로, 문서는 플래시의 평문을 간접적으로 읽어 낼 수 있다고 경고합니다. Release 모드에서는 키를 모르면 평문 펌웨어를 직접 써 넣을 수 없고, 새 평문 이미지는 OTA로만 받습니다. 이 구성의 세부는 [ESP32-C3 보안 편](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security)에서 실제 부팅 로그와 함께 다룹니다.

## 분석할 이미지를 직접 만든다

남의 제품 대신, 답을 아는 이미지를 직접 만듭니다. 안에 무엇을 넣었는지 아니까, 분석이 맞았는지 채점할 수 있습니다. Cortex-M4용 작은 진단 펌웨어를 Arm GNU 툴체인(14.2.Rel1, `arm-none-eabi-gcc` 14.2.1)으로 빌드합니다. 배너의 `TH-1`은 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 온도계에서 이름만 빌렸고, 그 Linux 이미지와는 다른 시험용 이미지입니다. 진단 명령은 고정된 시험용 비밀번호와 비교해 통과 여부를 정하고, 통과하면 시험용 키를 함께 뱉습니다. 공구 토크 문구는 뒤에서 오탐을 보려고 넣었습니다. 모두 일부러 심은 약점입니다.

판정의 핵심은 이 함수입니다. 입력을 하드코딩한 비밀번호와 한 바이트씩 견주어, 맞으면 `1`을 돌려줍니다.

```c title="diag.c (판정 부분)"
/* every value here is a TEST-ONLY placeholder, not a real secret */
static const char diag_key[] = "test-key-0123456789AB";      /* test key, 21 characters */

static int pw_equal(const char *a, const char *b){
    while (*a && (*a == *b)) { a++; b++; }
    return (*a == 0) && (*b == 0);
}

/* the decision: 1 only when the input matches the stored password */
static int check_password(const char *input){
    const char stored[] = "unlockme-2024";                   /* TEST-ONLY */
    return pw_equal(input, stored);
}

/* an unkeyed integrity checksum, kept across builds */
uint32_t verify_tag(const uint8_t *msg, uint32_t len, uint32_t tag){
    uint32_t h = 0x811c9dc5u;                                /* FNV-1a */
    for (uint32_t i = 0; i < len; i++){ h ^= msg[i]; h *= 0x01000193u; }
    return (h == tag) ? 1u : 0u;
}

static void handle_cmd(const char *arg){
    if (check_password(arg)) { semi_puts(grant); semi_puts(diag_key); semi_puts("\n"); }
    else                     { semi_puts(deny); }
}
```

전체 소스와 링커 스크립트, 빌드 스크립트는 [글 끝](#전체-코드)에 있습니다. `build.sh`는 뒤에서 쓸 빌드를 모두 만드는데, 첫 빌드가 심볼을 뺀 554바이트짜리 `fw.bin`입니다. 이것이 분석 대상입니다. 먼저 QEMU로 돌려 정답을 확인해 둡니다.

```text
$ TC=<툴체인>/bin bash build.sh
built: 554 449 141 bytes
$ qemu-system-arm -M netduinoplus2 -nographic -semihosting -kernel fw.elf
TH-1 diag v1.0.3-test (monkey-wrench torque 12 Nm)
try correct:
diag: ACCESS GRANTED
test-key-0123456789AB
try wrong:
diag: ACCESS DENIED
```

맞는 비밀번호를 넣으면 "ACCESS GRANTED"와 함께 키가 나오고, 틀리면 "ACCESS DENIED"입니다. 이제 이 정답을 잊은 척하고, `fw.bin` 하나만 들고 되짚어 갑니다.

## 1단계 — 형식과 구역 찾기

제일 먼저 [binwalk](https://github.com/ReFirmLabs/binwalk)로 파일 안에 알려진 서명이 있는지 봅니다. 아래는 Rust로 다시 쓴 v3.1.0입니다.

```text
$ binwalk fw.bin
Analyzed 1 file for 85 file signatures (187 magic patterns) in 2.0 milliseconds
```

아무것도 찾지 못했습니다. 당연합니다. binwalk는 압축 파일이나 파일 시스템, 부트 이미지의 서명을 찾는 도구인데, bare-metal MCU 이미지에는 그런 구조가 없습니다. 플래시에 코드가 그대로 얹혀 있을 뿐입니다. binwalk가 조용하다는 것은 "아는 서명을 찾지 못했다"는 뜻입니다. 암호화된 파일 시스템이 들어 있어도 조용할 수 있으니, "없다"거나 "분석할 게 없다"는 뜻으로 읽지 않습니다. Linux 쪽 이미지라면 이야기가 달라지는데, 그건 뒤에서 봅니다.

## 2단계 — 헤더 없는 .bin에서 적재 주소 정하기

`fw.bin`에는 헤더가 없어서 "이 바이트들이 메모리 어느 주소에 올라가는지"를 파일이 알려 주지 않습니다. 디스어셈블러에 주소를 잘못 주면 코드 안에 적힌 절대 주소가 엉뚱한 곳을 가리킵니다. `b`나 `bl` 분기는 현재 위치에서의 거리로 뛰므로 베이스가 틀려도 그럴듯하게 이어지지만, 문자열 주소는 맞는 자리를 찾지 못해 어느 코드가 어떤 문자열을 쓰는지 보이지 않습니다. 그래서 적재 주소(디스어셈블러 옵션에서는 베이스 주소라고 부릅니다)를 제대로 정해야 합니다.

Cortex-M은 실마리를 하나 줍니다. 이미지 맨 앞이 벡터 테이블이고, 그 첫 두 워드가 초기 스택 포인터와 리셋 핸들러 주소입니다.

```python title="vectors.py"
import struct, sys
b = open(sys.argv[1], "rb").read()
sp, reset = struct.unpack_from("<II", b, 0)
print(f"word0 (initial SP)   = 0x{sp:08x}")
print(f"word1 (reset vector) = 0x{reset:08x}  thumb_bit={reset & 1}")
print(f"=> first guess       = 0x{reset & 0xFFFF0000:08x}")
```

```text
$ python3 vectors.py fw.bin
word0 (initial SP)   = 0x20020000
word1 (reset vector) = 0x08000013  thumb_bit=1
=> first guess       = 0x08000000
```

첫 워드 `0x20020000`은 RAM 시작 `0x20000000`에 128 KB를 더한 값, 곧 RAM의 끝입니다. 스택은 높은 주소에서 아래로 자라므로 그럴듯한 초기값입니다. 둘째 워드인 리셋 벡터는 `0x08000013`입니다. bit 0이 1인 것은 Thumb 상태 표시이고, [Cortex-M4 TRM](https://developer.arm.com/documentation/100166/latest)이 정한 규칙입니다. 실제 진입 주소는 bit 0을 지운 `0x08000012`입니다. 적재 주소의 첫 후보는 `0x08000000`이고, STM32F4 계열의 내부 플래시 시작 주소와도 맞습니다.

다만 `vectors.py`는 아래 16비트를 지울 뿐입니다. 부트로더 뒤 `0x0800C000`에 링크한 앱이라면 리셋 벡터가 `0x0800c013`이어도 이 스크립트는 `0x08000000`이라고 틀리게 답합니다. 그래서 문자열로 한 번 더 확인합니다. 이 이미지처럼 컴파일러가 문자열의 절대 주소를 코드 옆 리터럴 풀에 두었다면, 포인터 값에서 문자열의 파일 오프셋을 뺀 값이 여러 문자열에서 같아집니다. 그 값이 베이스입니다. 후보는 벡터 테이블 정렬 조건인 128의 배수여야 하고, 리셋 벡터가 이미지 안을 가리켜야 합니다. 주소를 `movw`·`movt` 두 명령으로 만드는 코드나 위치 독립 코드에는 리터럴이 없어 이 방법이 듣지 않고, 그럴 때는 답을 내지 않습니다.

```python title="load_base.py"
import re, struct, sys, collections
data = open(sys.argv[1], "rb").read()
if len(data) < 8: sys.exit("too short for a vector table")
sp, reset = struct.unpack_from("<II", data)
if not (reset & 1 and 0x20000000 <= sp < 0x40000000 and sp % 4 == 0):
    sys.exit("no vector table at offset 0: header, packed, or not Cortex-M?")
strs = {m.start() for m in re.finditer(rb"[\x20-\x7e]{5,}[\r\n]?\x00", data)}
ptrs = {w for w, in struct.iter_unpack("<I", data[8:len(data) & ~3])}   # aligned literals
votes = collections.Counter()
for w in ptrs:
    for s in strs:
        base = w - s
        # VTOR ignores bits [6:0]; the reset handler must fall inside the image
        if base >= 0 and base % 0x80 == 0 and base <= reset - 1 < base + len(data):
            votes[base] += 1
best = votes.most_common(2)
if not best or best[0][1] < 2:
    sys.exit("no base agreed on by two strings: check movw/movt code or packed data")
if len(best) == 2 and best[0][1] == best[1][1]:
    sys.exit("tie: " + ", ".join(f"0x{b:08x} ({n})" for b, n in best))
print(f"load base = 0x{best[0][0]:08x}  ({best[0][1]} string pointers agree)")
```

같은 소스를 플래시 맨 앞과 `0x0800C000` 뒤에 각각 링크해 확인하면, 벡터만 보는 방법은 둘 다 `0x08000000`이라고 하지만 문자열 포인터 방법은 각 이미지의 참 베이스를 찾습니다. 128바이트 정렬의 근거는 Armv7-M 아키텍처 참조 매뉴얼의 VTOR 레지스터 `TBLOFF` 필드가 bits[31:7]이라는 점입니다.

```text
$ python3 load_base.py fw.bin
load base = 0x08000000  (8 string pointers agree)
$ python3 load_base.py fw-app.bin          # same source linked after a bootloader
load base = 0x0800c000  (8 string pointers agree)
```

이 이미지는 `0x08000000`이 맞습니다. 디스어셈블러에는 이 주소를 베이스로 줍니다. 문자열이 하나뿐인 v1.2.0처럼 두 문자열이 합의하지 못하면 이 스크립트는 답을 내지 않습니다.

## 3단계 — 문자열에서 그 문자열을 쓰는 코드로

다음은 사람이 읽을 수 있는 문자열입니다. 툴체인의 `strings`로 뽑습니다.

```text
$ arm-none-eabi-strings -a -n 6 fw.bin
unlockme-2024
try correct:
try wrong:
6?.7?34Z/465917?whjhnZmonkey-wrench torque 12 Nm
diag: ACCESS DENIED
diag: ACCESS GRANTED
test-key-0123456789AB
TH-1 diag v1.0.3-test
```

`unlockme-2024`, `test-key-0123456789AB`, `TH-1 diag v1.0.3-test`가 그대로 보입니다. `-n 6`은 여섯 글자 이상만 뽑으라는 뜻이고, 더 짧게 잡으면 의미 없는 조각까지 섞여 나옵니다. 비밀번호처럼 생긴 문자열과 키처럼 생긴 문자열을 찾았지만, 이것만으로는 그게 정말 인증에 쓰이는지, 장식인지 알 수 없습니다. 중간의 `6?.7?34Z...`는 뒤에서 다룹니다.

문자열을 "쓰는 코드"로 거슬러 가야 판정이 보입니다. 베이스 `0x08000000`에 Thumb로 올립니다. `strings`에 `-t x`를 붙이면 `unlockme-2024`가 파일의 `0x174`에 있다고 나오므로, 메모리 주소는 `0x08000174`입니다.

```text
$ arm-none-eabi-strings -a -n 6 -t x fw.bin | grep unlockme
    174 unlockme-2024
```

[radare2](https://rada.re/n/) 6.2.6의 `axt`는 이 주소를 참조하는 자리를 찾습니다. 세 줄이 나옵니다. `0x08000024`에서 시작하는 함수의 `0x08000026`이 문자열의 *주소*를 올리고, `0x08000034`가 그 주소에서 내용을 읽습니다. 셋째 줄은 주소 값이 놓인 리터럴 자리입니다. 그 함수를 디스어셈블합니다.

```bash title="r2-trace.sh"
# -m sets the map base, -b 16 selects Thumb (16-bit); -c runs commands after fw.bin is loaded
radare2 -q -N -a arm -b 16 -m 0x08000000 \
  -c 'aaa; axt 0x08000174; pdf @ 0x08000024' fw.bin   # axt: who uses this address?
```

```text
fcn.08000024 0x8000026 [DATA:r--] ldr r3, aav.0x08000174
fcn.08000024 0x8000034 [DATA:r--] ldr r0, [r3]
(nofunc) 0x8000084 [NULL:r--] lsls r4, r6, 5
```

이어서 `pdf`가 `0x08000024` 함수를 디스어셈블합니다. 아래 목록은 바이트 열과 화살표를 빼고, 문자열 주석과 `one input byte` 같은 영어 설명을 읽기 쉽게 정리한 것입니다. 명령과 주소는 r2 출력 그대로입니다.

```text
0x08000024      push {r4, r5, r6, r7, lr}
0x08000026      ldr r3, aav.0x08000174       ; the address of "unlockme-2024", not its content
0x08000034      ldr r0, [r3]                 ; now read the stored password
...                                           ; copy the stored password to the stack
0x08000050      ldrb r2, [r0, 1]!            ; r2 = one input byte (r0 = the argument)
0x08000054      mov r1, r3                   ; r3 walks the stored password
0x08000056      cbz r2, 0x8000066            ; input ended: check the stored string too
0x08000058      ldrb r1, [r1]                ; r1 = one stored byte
0x0800005a      cmp r1, r2                   ; compare stored byte vs input byte
0x08000060      beq 0x8000050                ; equal: keep looping
0x08000062      ldr r0, aav.0x080001d3       ; "diag: ACCESS DENIED\n"
0x08000066      ldrb r3, [r3]                ; did the stored password also end here?
0x08000068      cmp r3, 0
0x0800006a      bne 0x8000062                ; no: a prefix like "unlock" is rejected
0x0800006c      ldr r0, aav.0x080001e8       ; "diag: ACCESS GRANTED\n"
0x08000072      ldr r0, aav.0x080001fe       ; "test-key-0123456789AB"
```

`unlockme-2024`를 참조하는 함수는 `0x08000024`에 있습니다. 소스에서는 `handle_cmd`였지만 이름은 지워졌습니다. `aav.0x08000174` 같은 이름은 r2가 리터럴에 붙인 것이라, 코드만 보고도 어떤 문자열이 어디서 쓰이는지 알 수 있습니다. 가운데 `...`로 줄인 구간은 저장된 비밀번호를 스택으로 복사하는 부분입니다.

## 4단계 — 판정하는 분기 찾기

위 디스어셈블리에서 판정은 두 곳입니다. `0x0800005a`의 `cmp r1, r2`는 입력 한 바이트(`r2`)와 저장된 한 바이트(`r1`)를 견주고, 같으면 루프를 돕니다(`beq`). 입력이 끝나면 `0x08000066`으로 가서 저장된 비밀번호도 함께 끝났는지 봅니다. 이 검사가 없으면 `unlock`처럼 앞부분만 맞는 입력도 통과합니다. 둘 다 끝났으면 "ACCESS GRANTED"를 출력합니다. 그다음 두 줄이 더 중요합니다. 통과하면 `0x080001fe`의 `test-key-0123456789AB`까지 이어서 출력합니다. **진단 통과가 키 노출로 이어지는 경로가 코드에 그대로 박혀 있습니다.**

같은 결론을 [Ghidra](https://ghidra-sre.org/) 12.2의 디컴파일 결과로도 확인합니다. Ghidra는 기계어를 C 비슷한 형태로 되돌려 주는데, 함수 이름·타입·변수를 사람이 복원하기 전이라 이름이 기계적입니다. 아래는 헤드리스 모드로 같은 `.bin`을 분석해 `0x08000024` 함수를 되돌린 결과의 꼬리 부분이고, 문자열 주석은 어느 `DAT_...`이 어떤 문자열인지 확인해 덧붙인 것입니다.

```text
  pcVar3 = (char *)(param_1 + -1);
  do {
    pcVar3 = pcVar3 + 1;
    if (*pcVar3 == '\0') {
      if (*pcVar7 == '\0') {              /* both strings ended together */
        FUN_0800001a(DAT_0800008c);       /* "diag: ACCESS GRANTED" */
        FUN_0800001a(DAT_08000090);       /* "test-key-0123456789AB" */
        uVar4 = DAT_08000094;
        goto LAB_0800007a;
      }
      break;
    }
    cVar1 = *pcVar7;
    pcVar7 = pcVar7 + 1;
  } while (cVar1 == *pcVar3);              /* byte-by-byte password compare */
  uVar4 = DAT_08000088;                   /* "diag: ACCESS DENIED" */
```

`while (cVar1 == *pcVar3)`가 비밀번호 비교 루프이고, 두 문자열이 함께 끝나면(`both strings ended together`) GRANTED 경로로 들어가 키까지 출력합니다. r2의 분기 해석과 같은 그림입니다. Ghidra의 C 출력은 원본 소스가 아니라 추정이라 변수 이름이 어색하지만, 분기 구조와 판정은 정확히 드러납니다.

## 5단계 — QEMU에서 가설 확인

"맞는 비밀번호는 `unlockme-2024`이고, 통과하면 키가 샌다"는 가설을 세웠습니다. 답을 아는 이미지이므로 바로 채점할 수 있습니다. 이번에는 `fw.elf`가 아니라 심볼 없는 `fw.bin`을 `-kernel fw.bin`으로 넣어 돌립니다. 이미지를 만들 때 본 것과 같은 출력이 나옵니다.

```text
$ qemu-system-arm -M netduinoplus2 -nographic -semihosting -kernel fw.bin
TH-1 diag v1.0.3-test (monkey-wrench torque 12 Nm)
try correct:
diag: ACCESS GRANTED
test-key-0123456789AB
try wrong:
diag: ACCESS DENIED
```

`try correct:` 다음 줄이 `ACCESS GRANTED`와 `test-key-0123456789AB`입니다. 다만 안에 든 입력만 돌려서는 비밀번호가 무엇인지까지는 확인되지 않습니다. 시험 입력은 `0x1aa`부터 `0x5a`로 XOR된 채 들어 있으므로, 우리 이미지의 그 자리를 바꿔 넣고 돌려 봅니다.

```python title="try_input.py"
import sys                              # usage: try_input.py WORD OUT.bin
b = bytearray(open("fw.bin", "rb").read())
word = sys.argv[1].encode() + b"\0"
assert len(word) <= 14, "the harness buffer holds 13 characters"
b[0x1aa:0x1b8] = bytes(c ^ 0x5A for c in word.ljust(14, b"\0"))   # the "try correct" input
open(sys.argv[2], "wb").write(b)
```

| `try correct:` 자리에 넣은 입력 | QEMU 결과 |
|------|------|
| `unlockme-2024` | GRANTED + 키 |
| `unlock` | DENIED |
| `unlockme-2025` | DENIED |

`unlockme-2024`만 GRANTED이고 한 글자만 달라도 DENIED입니다. 이제 가설이 맞았습니다.

입력을 실제 보안 결정까지 밀어 넣으려면 하네스가 필요합니다. QEMU 사용자 모드로 함수 하나만 돌릴 때도, Linux 펌웨어를 통째로 띄워 [Firmadyne](https://github.com/firmadyne/firmadyne)로 웹 UI까지 올릴 때도, 실제 보드의 시큐어 부트나 키 저장소는 그 환경에 없습니다. 같은 하네스가 [AFL++](https://aflplus.plus/) 퍼징에도 필요하고, 죽은 입력 하나는 취약점 판정이 아니라 조사의 출발점입니다. 퍼징을 개발 단계 어디에 둘지는 [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)의 검증 표에 있습니다.

## 6단계 — 고친 빌드를 다시 분석한다

이제 약점을 고쳤다고 하는 v1.1.0을 빌드합니다. 하드코딩한 평문 비밀번호 대신, 비밀번호의 FNV-1a 지문 32비트만 저장하고 입력의 지문과 견줍니다. 시험용 키와 그 키를 출력하는 줄은 지웁니다. 실제 제품에서 키가 필요하면 퓨즈나 보안 요소에 두고 코드에는 넣지 않습니다.

```c title="diag-v11.c (바뀐 부분)"
static int check_password(const char *input){
    const uint32_t STORED_FP = 0xa996404au;      /* a fingerprint, not the word */
    return fp(input) == STORED_FP;               /* fp(): FNV-1a over the input */
}
```

같은 `strings`를 돌리면 `unlockme-2024`도 `test-key-0123456789AB`도 사라졌습니다. 판정 코드도 바뀝니다. `arm-none-eabi-objdump`로 보면 문자열을 스택에 복사해 비교하던 루프가 사라지고, 입력의 해시를 상수와 견주는 몇 줄만 남습니다.

```text
$ arm-none-eabi-objdump -D -b binary -marm -Mforce-thumb --adjust-vma=0x08000000 fw-v11.bin
 8000030:  4a06  ldr   r2, [pc, #24]  @ (0x800004c)   ; stored fingerprint 0xa996404a
 8000032:  4293  cmp   r3, r2                         ; input hash vs fingerprint
 8000034:  bf0c  ite   eq
 8000036:  4806  ldreq r0, [pc, #24]  @ (0x8000050)   ; equal -> "diag: ACCESS GRANTED"
 8000038:  4806  ldrne r0, [pc, #24]  @ (0x8000054)   ; not equal -> "diag: ACCESS DENIED"
```

여기서는 objdump를 썼습니다. `ite`(If-Then-Else)는 바로 뒤 두 명령에 조건을 거는 Thumb 명령이고, objdump대로 `ldreq`가 같을 때, `ldrne`가 다를 때입니다. 즉 지문이 맞아야 GRANTED입니다. 그런데 radare2 6.2.6의 `pd`와 `pdf`는 같은 두 줄을 `ldrne`, `ldr`로 찍습니다. 첫 줄은 조건이 반대이고 둘째 줄은 조건이 아예 사라져, 글자대로 읽으면 늘 DENIED입니다. 같은 버전의 `pi`와 `rasm2 -d`는 `ldreq`, `ldrne`로 바르게 찍으므로, 기계어가 아니라 화면 표시의 문제입니다. 판정 분기를 배우는 자리에서 가장 위험한 오류라, 한 도구의 출력은 다른 도구로 맞춰 봐야 합니다.

평문이 사라졌으니 안전해졌을까요? 아닙니다. 저장된 지문은 32비트뿐이라, 원래 비밀번호를 몰라도 같은 지문을 내는 **아무 문자열**이면 통과합니다. 정해진 지문에 맞는 입력을 찾는 일을 엄밀히는 역상(preimage) 찾기라고 하고, 여기서는 넓은 뜻으로 충돌이라고 부릅니다. 값이 32비트뿐이고 FNV-1a는 한 바이트씩 "XOR 후 곱셈"이라 곱수가 홀수인 단계를 거꾸로 되돌릴 수 있어, 이런 문자열은 노트북에서 1초 안에 찾습니다. `unlockme-2024`와, 그렇게 찾은 `6kcaxx4`는 지문이 똑같습니다.

```python title="fpcheck.py"
def fp(s, h=0x811C9DC5):
    for c in s.encode(): h = (h ^ c) * 0x01000193 & 0xFFFFFFFF
    return h
for s in ("unlockme-2024", "6kcaxx4"): print(f"{s:14} 0x{fp(s):08x}")
```

```text
$ python3 fpcheck.py
unlockme-2024  0xa996404a
6kcaxx4        0xa996404a
```

`6kcaxx4`는 비밀번호가 아니지만 지문이 같습니다. v1.1.0의 `check_password`에 그대로 넣어 QEMU로 돌리면 GRANTED가 나옵니다.

```text
$ qemu-system-arm -M netduinoplus2 -nographic -semihosting -kernel collide.bin
feeding v1.1.0 check the string: 6kcaxx4
diag: ACCESS GRANTED
```

그러니 비밀번호 지문은 겉보기와 달리 없애야 할 쪽입니다. 출력이 긴 느린 KDF(Key Derivation Function, 일부러 계산을 느리게 만든 함수)로 바꾸면 이런 충돌은 찾기 어려워지고 추측도 비싸지며, 기기마다 다른 솔트는 미리 만든 표를 여러 기기에 되쓰지 못하게 합니다. 그래도 [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)에서 본 것처럼 이미지에 넣은 값은 강해도 모든 기기에 공통이라, 한 대에서 뚫으면 전 제품이 열립니다.

그래서 진짜 고친 v1.2.0은 양산 빌드에서 진단 명령 자체를 뺍니다. 비밀번호도 키도 없으니 공통 비밀이 애초에 이미지에 없습니다. 현장 진단이 꼭 필요하면 기기마다 다른 자격 증명을 쓰거나, 기기가 매번 새 난수(챌린지)를 내면 서버가 그 난수와 기기 식별자에 서명해 돌려주고 기기가 공개 키로 검증하게 합니다. 난수가 매번 달라 예전 서명을 다시 쓸 수 없습니다. 기기에는 공개 키만 들어가고, 공개 키로는 서명을 만들 수 없으니 알려져도 됩니다. 서명 알고리즘은 직접 만들지 않고 검증된 라이브러리를 씁니다.

```c title="diag-v12.c (양산 빌드)"
int main(void){
    semi_puts(banner); semi_puts("\n");            /* no diagnostic command */
    volatile uint32_t rc = verify_tag((const uint8_t*)banner, 14, 0u);
    (void)rc;
    semi_exit();
    return 0;
}
```

v1.2.0을 다시 분석하면 남는 것이 확 줄어듭니다. `strings`에는 버전 문자열 하나뿐이고, 판정 분기도 비밀번호 비교도 없습니다.

```text
$ arm-none-eabi-strings -a -n 6 fw-v12.bin
TH-1 fw v1.2.0
```

세 빌드를 나란히 두면 답이 분명해집니다.

| 빌드 | `strings`에 보이는 비밀 | 통과하는 입력 | 남은 공통 비밀 | `fwcheck.py` |
|------|------|------|------|------|
| v1.0.3-test | 비밀번호, 키 | `unlockme-2024` | 비밀번호, 키 | 3건 |
| v1.1.0 | 없음 | `unlockme-2024`, `6kcaxx4` | 비밀번호 지문 | 0건 |
| v1.2.0 | 버전 문자열뿐 | 진단 명령 없음 | 없음 | 0건 |

v1.1.0은 평문을 숨겼지만 지문 충돌로 뚫리고 공통 비밀은 그대로라, `fwcheck.py`의 0건이 안전을 뜻하지 않습니다. v1.2.0만 되찾을 공통 비밀이 없습니다. **모든 기기에 공통인 비밀은 숨기지 말고 이미지에서 뺍니다. 꼭 필요한 비밀은 기기마다 다르게 둡니다.** 반대로 `verify_tag`의 FNV 상수 `0x811c9dc5`·`0x01000193`나 서명 검증에 쓰는 공개 키는 비밀이 아니므로 보여도 무방합니다.

## 도구가 놓치는 것과 오탐

분석 도구는 못 보는 것이 있고, 엉뚱한 것을 집기도 합니다. 같은 이미지로 둘 다 보입니다.

**런타임에 만든 문자열은 놓칩니다.** 위 `strings` 출력의 `6?.7?34Z/465917?whjhnZ`는 사람이 읽을 수 없습니다. `strings`는 파일에 놓인 바이트만 봅니다. 앞의 `6?.7?34Z`는 틀린 시험 입력이고, 뒤의 `/465917?whjhnZ`가 `unlockme-2024`를 가린 바이트입니다. 하네스가 `0x5a`로 XOR해 둔 것을 실행 중에 풀어 씁니다. 앞에서 평문으로 보인 `unlockme-2024`는 비교용으로 저장된 비밀번호이고, 같은 값인 시험 입력은 이렇게 깨진 글자로만 나타납니다. 고친 v1.1.0에서 `strings`에 `unlockme-2024`가 안 나오는데도 시험 입력으로는 여전히 들어 있는 까닭입니다. 실제 펌웨어에서 문자열을 런타임에 조립하거나 간단히 난독화하면, 문자열 검색만으로는 빠집니다. 이럴 때는 그 바이트를 푸는 코드까지 디스어셈블로 따라가야 합니다.

**압축·암호화 구간은 겉으로 구분되지 않습니다.** 엔트로피는 "무질서한 정도"를 재는데, 난수도 압축도 암호문도 모두 8에 가깝습니다. binwalk의 `-E`는 결과를 숫자가 아니라 PNG 그래프로 저장하므로, 숫자로 보려면 섀넌 엔트로피를 직접 잽니다.

```python title="entropy.py"
import collections, math, sys
d = open(sys.argv[1], "rb").read()
print(round(-sum(c/len(d) * math.log2(c/len(d)) for c in collections.Counter(d).values()), 2))
```

뒤에서 만들 Linux 블롭을 앞 4096바이트(난수 헤더)와 gzip 부분으로 나눠 재고, MCU 코드와 함께 바이트당 비트로 보면 이렇습니다.

```text
$ python3 entropy.py fw.bin        # MCU code
6.52
$ python3 entropy.py blob-hdr.bin  # blob's first 4 KB (random)
7.96
$ python3 entropy.py rootfs.tar.gz # gzip'd rootfs
7.57
```

높은 엔트로피 구간이 나와도 그게 암호문인지 압축인지 난수인지는 이 숫자로 가릴 수 없습니다. 압축이면 풀어서 내용을 봐야 하고, 암호문이면 키가 없는 한 거기서 멈춥니다. 작은 조각일수록 값이 낮게 나오는 점도 주의합니다. 코드의 6.52는 8이 아니라, 같은 554바이트 난수가 내는 7.6과 견줘야 합니다.

**오탐도 냅니다.** `strings`에 보였던 `monkey-wrench torque 12 Nm`에는 `key`라는 글자가 들어 있어 키처럼 보이지만 공구 설명일 뿐입니다. `token`이나 `pass`가 들어간 안내 문구도 같은 식으로 걸립니다. 매치는 조사 후보이지 판정이 아닙니다.

## Linux 쪽 이미지라면

bare-metal과 달리, 루트 파일 시스템이 붙은 Linux 펌웨어에서는 binwalk가 제 몫을 합니다. 시험용 비밀 몇 개를 심은 작은 루트 파일 시스템을 gzip으로 묶고, 앞 4 KB는 부트로더 흉내를 낸 난수로 채운 블롭을 만들어 봅니다.

```bash
# build a test blob: a rootfs with planted secrets, then random "bootloader" + gzip'd rootfs
mkdir -p rfs/etc/ssl
echo 'root:$6$abcd$TESTHASH:19000:0:99999:7:::' > rfs/etc/shadow          # fake hash
printf 'ssid=test\nwpa_passphrase=hunter2-default\n' > rfs/etc/wpa.conf
printf -- '-----BEGIN %s-----\nTEST-ONLY\n-----END %s-----\n' 'PRIVATE KEY' 'PRIVATE KEY' > rfs/etc/ssl/device.key
tar -C rfs -cf rootfs.tar etc
gzip -n -9 < rootfs.tar > rootfs.tar.gz
head -c 4096 /dev/urandom > blob.bin
cat rootfs.tar.gz >> blob.bin
```

```text
$ binwalk blob.bin
DECIMAL     HEXADECIMAL     DESCRIPTION
--------------------------------------------------------------------------
4096        0x1000          gzip compressed data, ... total size: 706 bytes
```

binwalk가 `0x1000`에서 gzip을 찾았습니다. 크기는 심은 파일과 `tar` 종류, 파일의 소유자 이름과 시각에 따라 조금씩 달라집니다. 신뢰할 수 없는 이미지의 추출은 서드파티 유틸리티를 여럿 부르므로, root가 아닌 사용자로 격리된 폴더에서 합니다. 풀고 나면 규칙 기반 검색기가 비밀이 들기 쉬운 경로와 문자열을 훑는 단계입니다. 추출한 내용을 심은 원본 위에 덮어쓰지 않도록 빈 폴더에 풀고 거기서 훑습니다.

```text
$ binwalk -e -q --directory out blob.bin
$ mkdir rootfs && tar -C rootfs -xf out/blob.bin.extracted/1000/decompressed.bin
$ sh walk.sh rootfs
## key files
rootfs/etc/ssl/device.key
rootfs/etc/shadow
## private keys
rootfs/etc/ssl/device.key
## password-like
rootfs/etc/wpa.conf:2:wpa_passphrase=hunter2-default
## hashes
rootfs/etc/shadow:1:root:$6$abcd$TESTHASH:19000:0:99999:7:::
```

디바이스 키의 PEM 파일, `/etc/shadow`의 비밀번호 해시, 공장 기본 Wi-Fi 비밀번호가 나왔습니다. 여기서도 매치는 후보입니다. 그 키가 장치마다 다른지 모든 장치에 같은지는 더 봐야 합니다. 해시는 `$6$` 뒤의 `abcd`가 솔트인데, 솔트가 있어도 이미지에 든 이상 모든 기기에 같은 비밀번호입니다. [Ch 5](/blog/embedded/embedded-security/chapter05-tee)에서 본 OP-TEE의 `keys/default_ta.pem`처럼 소스 트리에 공개된 기본 키가 제품에 그대로 들어간 경우가 가장 위험합니다.

파일만 보고 끝내지 않고 들어올 길도 함께 봅니다. `/etc/passwd`와 `/etc/shadow`의 계정이 시리얼 콘솔이나 SSH 서버 설정으로 실제 로그인되는지, 부팅 스크립트가 어떤 네트워크 서비스를 켜는지 확인하고 제품의 허용 목록과 견줍니다. 이미지가 여럿이라 손으로 되풀이하기 어렵다면 [FACT](https://github.com/fkie-cad/FACT_core)가 압축 풀기와 여러 분석을 자동으로 돌리고, 두 버전의 이미지를 비교해 줍니다.

추출한 프로그램을 돌려 볼 때 `chroot`를 보안 장치로 믿으면 안 됩니다. 파일 경로의 루트만 바꿀 뿐 격리해 주지 않습니다. Linux 쪽 바이너리(웹 서버, BusyBox 등)는 ELF라 헤더가 있으니, Ghidra와 radare2가 ELF 헤더에서 배치 정보를 읽어 바로 함수와 참조를 보여 줍니다. 다만 PIE나 공유 라이브러리는 실제 적재 주소가 파일에 없어 로더가 정합니다.

## 공통 코드는 여러 제품에 퍼집니다

한 이미지에서 찾은 약점은 그 제품 하나로 끝나지 않습니다. [Tenable TRA-2021-13](https://www.tenable.com/security/research/tra-2021-13) 권고문은 Arcadyan 기반 공유 펌웨어의 웹 인터페이스 경로 조작 결함(CVE-2021-20090)이 같은 코드를 쓴 여러 벤더의 라우터로 번졌다고 적습니다. 공급업체가 다르면 제품도 다르다고 믿기 쉽지만, 안에 든 바이너리가 같으면 약점도 같이 복제됩니다. [Ch 8](/blog/embedded/embedded-security/chapter08-iot-standards)의 온도계 이미지에 든 BusyBox처럼 여러 제품이 함께 쓰는 바이너리도 같습니다. 그래서 자기 제품을 점검할 때, 가져다 쓴 공통 바이너리의 버전과 알려진 결함도 함께 봐야 합니다.

## 찾은 것을 어떻게 처분하나

분석이 끝나면 발견마다 "뜻"과 "고치는 방법"을 붙여 처분을 정합니다.

| 발견 | 뜻 | 고치는 방법 |
|------|------|------|
| 평문 비밀번호나 그 지문 | 이미지를 읽은 사람이 같은 비밀번호로 모든 기기의 진단을 통과 | 이미지에서 빼고 기기마다 다른 값을 공장에서 넣음. 기기에는 솔트 + 느린 KDF 결과만 저장 |
| 이미지 속 키 | 전 제품 공통 비밀이 노출 | 장치별 프로비저닝, 소프트웨어가 읽지 못하게 막은 퓨즈나 보안 요소에 저장 |
| 진단 통과 → 키 출력 | 한 번 뚫리면 키까지 | 키 원문을 출력하는 기능은 없애고, 진단 명령도 양산에서 뺌 |
| `-test`·`debug` 버전 문자열 | 시험 빌드가 출고됨 | 양산 빌드 분리, 출고 전 검사 |
| 열린 UART·JTAG | 콘솔·디버그로 덤프·제어 | 양산 설정에서 봉인(Ch 1·Ch 2) |

같은 발견이라도, 이미지에 남아도 되는 것과 안 되는 것이 갈립니다. 판단 기준은 두 가지입니다. 한 대에서 읽어 낸 값이 다른 기기에도 통하면 뺍니다. 시험 빌드에만 있어야 할 기능이나 표시도 뺍니다.

| 이미지에 있어도 되는 것 | 이미지에 있으면 안 되는 것 |
|------|------|
| 서명 검증 로직, 공개 검증 키(바꿔치기는 막아야 함) | 평문 비밀번호, 개인 키, 대칭 키 |
| 체크섬·해시 알고리즘 상수(FNV 등) | 전 제품 공통 비밀번호의 지문(짐작하기 어려워도) |
| 버전 문자열(양산용), 모델 이름 | `-test`·`debug` 빌드 표시, 디버그 명령 |
| 기기별 값을 읽어 오는 코드(값 자체는 없음) | 전 제품 공통 비밀, 공장 기본 비밀번호 |

이 글의 이미지는 554바이트라 문자열이 여덟 줄이고 함수도 몇 개뿐입니다. 실제 제품은 다릅니다. 업데이트 파일에는 벡터 테이블 앞에 헤더나 서명이 붙거나 본문이 압축·암호화되어 있을 수 있으니, 받은 파일이 플래시 덤프와 같다고 가정하지 말고 첫 두 워드부터 확인합니다. 문자열은 훨씬 많아 눈으로 훑을 수 없으므로 제품에 맞춘 규칙이 필요합니다.

표의 앞 네 줄 가운데 문자열로 보이는 것은 [글 끝](#전체-코드)의 `fwcheck.py`가 찾습니다. 빌드 폴더의 ELF가 아니라 고객에게 나갈 바로 그 `.bin`에 돌립니다. 종료 코드가 0이 아니면 출고를 멈추고, 걸린 줄마다 위 처분 표에서 고치는 방법을 찾아 다시 빌드합니다. 0이면 그 파일의 SHA-256을 검사 결과와 함께 적어 두고, 출고 직전에 값이 같은지 봅니다. `policy.json`에는 이 글의 `unlockme` 대신 우리 제품의 시험 비밀번호, 시험 키, 개발 서버 주소를 적습니다. 적지 않은 것은 찾지 못하고, 키가 문자열이 아닌 바이트(DER)로 들어 있거나 base64·압축·암호화된 것도 못 봅니다. 아래는 일부러 틀린 v1.0.3-test와 고친 v1.2.0에 돌린 결과입니다.

```text
$ python3 fwcheck.py policy.json fw.bin
  0x000174  test-password    'unlockme-2024'
  0x0001fe  test-key-blob    'test-key-0123456789AB'
  0x000214  test-version     'TH-1 diag v1.0.3-test'
3 finding(s) from 5 rules; encoded, split, compressed, encrypted or raw-byte data is not covered.
$ echo $?
2
$ python3 fwcheck.py policy.json fw-v12.bin
0 finding(s) from 5 rules; encoded, split, compressed, encrypted or raw-byte data is not covered.
$ echo $?
0
```

`0 finding(s)`는 "이 방법으로 못 찾았다"일 뿐 "없다"가 아닙니다. 런타임 조립·암호화·압축은 문자열 검색을 빠져나가고, 지문 하나는 충돌로 뚫립니다. 검사 스크립트는 흔한 실수를 거르는 1차 그물이지, 적합 판정이 아닙니다. 그래서 `fwcheck.py`는 못 보는 것을 출력 끝에 함께 적습니다. v1.1.0이 이 검사를 통과하고도 충돌로 뚫린 것이 그 예입니다. HEX·S-record·ELF처럼 raw 이미지가 아닌 입력에는 아예 종료 코드 1로 "검사 안 함"을 냅니다.

## 자주 하는 실수

- **리셋 벡터만 보고 적재 주소를 정합니다.** 부트로더 뒤에 놓인 앱에서는 틀립니다. 문자열 포인터로 한 번 더 확인합니다.
- **`-g0`이나 strip이 문자열을 지운다고 믿습니다.** 심볼 정보는 지워도, 코드가 쓰는 `const char[]` 문자열은 그대로 남습니다. 이 글의 `fw.bin`도 심볼이 없는데 비밀번호가 보였습니다.
- **`NDEBUG`가 로그를 지운다고 믿습니다.** `NDEBUG`는 표준 `assert`만 끕니다. 일반 `printf`나 진단 문자열은 손대지 않습니다.
- **엔트로피가 높으면 암호화라고 단정합니다.** 압축도 난수도 똑같이 높습니다. 풀어 보거나 키를 확인하기 전에는 모릅니다.
- **스캐너가 조용하면 안전하다고 적습니다.** 검색이 못 본 것과 없는 것은 다릅니다.

## 정리

- 심볼 없는 `.bin` 하나로도 적재 주소·문자열·판정 분기까지 되짚을 수 있습니다. 답을 아는 이미지를 만들면 분석이 맞았는지 채점됩니다.
- 적재 주소는 벡터만 보면 틀릴 수 있어, 문자열 포인터가 맞아떨어지는 값으로 확인합니다. 문자열에서 그걸 쓰는 코드로 거슬러 가면 판정이 보이고, QEMU 실행이 가설을 확인합니다.
- 없애야 할 것은 이미지에 든 비밀번호와 그 지문, 그리고 키입니다. 모든 기기에 같은 값이 들어가므로 한 대에서 알아내면 전부 열립니다. 숨기는 것으로는 부족하니 이미지에서 빼고 기기마다 다르게 넣습니다. 알려져도 괜찮은 것은 검증 로직과 공개 키입니다.
- 한 도구의 출력도 틀릴 수 있습니다. radare2의 `pdf`가 `ite` 뒤의 조건을 잘못 찍은 것을 objdump와 QEMU 실행으로 바로잡았습니다.
- 출고 전 검사 스크립트는 흔한 실수를 거르는 그물이지 적합 판정이 아닙니다. 통과해도 충돌·인코딩·압축은 그대로 지나갑니다.

## 다음 편 예고

다음은 [Ch 10: 보안 SDLC와 SBOM](/blog/embedded/embedded-security/chapter10-sdlc)입니다. 이 글의 자체 점검은 그 가운데 검증 단계에 들어갑니다. 요구 사항부터 SBOM, 취약점 대응까지 일곱 단계에서 무엇을 남겨야 하는지 봅니다.

## 전체 코드

버려도 되는 작업 폴더에 아래 파일을 두고 `TC=<툴체인>/bin bash build.sh`를 돌리면 비교할 세 빌드와 충돌 시험용 `collide.bin`, 적재 주소 확인용 `fw-app.bin`까지 다섯 이미지가 만들어집니다. 비밀번호·키·버전은 모두 시험용으로 지은 값입니다. macOS에서는 `brew install radare2 binwalk ghidra qemu`로 도구를 받습니다. radare2는 [6.2.6 릴리스](https://github.com/radareorg/radare2/releases/tag/6.2.6)에 배포 파일이 있고, binwalk v3는 README가 Docker 이미지나 소스 빌드를 안내합니다. Arm GNU 툴체인(14.2.Rel1)과 QEMU 11.2.0, objdump, radare2 6.2.6, Ghidra 12.2(JDK 25)로 확인했습니다.

<details>
<summary>startup.c, semi.h, link.ld, build.sh, diag.c / diag-v11.c / diag-v12.c / collide.c, fwcheck.py, policy.json, walk.sh</summary>

```c title="startup.c"
#include <stdint.h>
extern int main(void);
extern uint32_t _estack;
void Reset_Handler(void){ main(); for(;;); }
void Default_Handler(void){ for(;;); }
/* Minimal vector table: initial SP + reset, rest trap. */
__attribute__((section(".isr_vector"), used))
void (* const g_vectors[])(void) = {
    (void(*)(void))&_estack,  /* 0x00: initial stack pointer */
    Reset_Handler,            /* 0x04: reset handler (thumb) */
    Default_Handler,          /* 0x08: NMI       */
    Default_Handler,          /* 0x0C: HardFault */
};
```

```c title="semi.h"
#ifndef SEMI_H
#define SEMI_H
/* ARM semihosting SYS_WRITE0 (0x04): print a NUL-terminated string in QEMU */
static inline void semi_puts(const char *s){
    register long r0 __asm__("r0") = 0x04;
    register const char *r1 __asm__("r1") = s;
    __asm__ volatile("bkpt 0xAB" : "+r"(r0) : "r"(r1) : "memory");
}
static inline void semi_exit(void){
    register long r0 __asm__("r0") = 0x18;      /* SYS_EXIT */
    register long r1 __asm__("r1") = 0x20026;   /* ADP_Stopped_ApplicationExit */
    __asm__ volatile("bkpt 0xAB" : : "r"(r0), "r"(r1) : "memory");
}
#endif
```

```text title="link.ld"
MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
  RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
ENTRY(Reset_Handler)
SECTIONS {
  .isr_vector 0x08000000 : { KEEP(*(.isr_vector)) } > FLASH
  .text : { *(.text*) *(.rodata*) } > FLASH
  .data : { *(.data*) } > RAM AT > FLASH
  .bss  : { *(.bss*) *(COMMON) } > RAM
  _estack = ORIGIN(RAM) + LENGTH(RAM);
}
```

`build.sh`는 부트로더 뒤에 링크한 앱을 흉내 내려고, `link.ld`의 플래시 시작 주소만 `0x0800C000`으로 바꾼 `link-app.ld`를 만들어 함께 씁니다. 2단계의 적재 주소 확인에 쓰입니다.

```bash title="build.sh"
#!/bin/bash
set -euo pipefail
TC=${TC:-/path/to/arm-gnu-toolchain-14.2.rel1/bin}   # set TC to your toolchain bin directory
F="-mcpu=cortex-m4 -mthumb -Os -g0 -ffreestanding -fno-builtin -nostdlib \
   -ffunction-sections -fdata-sections -Wl,--gc-sections"
build(){ $TC/arm-none-eabi-gcc $F -T "$2" startup.c "$1" -o "$3.elf"
         $TC/arm-none-eabi-objcopy -O binary "$3.elf" "$3.bin"; }
sed 's/0x08000000/0x0800C000/' link.ld > link-app.ld    # app placed after a bootloader
build diag.c      link.ld      fw          # v1.0.3-test (the analysis target)
build diag-v11.c  link.ld      fw-v11      # v1.1.0 (fingerprint)
build diag-v12.c  link.ld      fw-v12      # v1.2.0 (production, diagnostic removed)
build collide.c   link.ld      collide     # feeds v1.1.0's check a collision string
build diag.c      link-app.ld  fw-app      # same source linked after a bootloader
echo "built:" $(wc -c < fw.bin) $(wc -c < fw-v11.bin) $(wc -c < fw-v12.bin) "bytes"
```

```c title="diag.c"
#include <stdint.h>
#include "semi.h"

/* every value here is a TEST-ONLY placeholder, not a real secret */
static const char banner[]   = "TH-1 diag v1.0.3-test";
static const char diag_key[] = "test-key-0123456789AB";      /* test key, 21 characters */
static const char grant[]    = "diag: ACCESS GRANTED\n";
static const char deny[]     = "diag: ACCESS DENIED\n";
static const char hint[]     = "monkey-wrench torque 12 Nm"; /* benign decoy */

static int pw_equal(const char *a, const char *b){
    while (*a && (*a == *b)) { a++; b++; }
    return (*a == 0) && (*b == 0);
}

static int check_password(const char *input){
    const char stored[] = "unlockme-2024";                   /* TEST-ONLY */
    return pw_equal(input, stored);
}

uint32_t verify_tag(const uint8_t *msg, uint32_t len, uint32_t tag){
    uint32_t h = 0x811c9dc5u;                                /* FNV-1a */
    for (uint32_t i = 0; i < len; i++){ h ^= msg[i]; h *= 0x01000193u; }
    return (h == tag) ? 1u : 0u;
}

static void handle_cmd(const char *arg){
    if (check_password(arg)) { semi_puts(grant); semi_puts(diag_key); semi_puts("\n"); }
    else                     { semi_puts(deny); }
}

int main(void){
    char cmd[8];                     /* "unlock" assembled at runtime via XOR */
    cmd[0]='u'; cmd[1]='n'^0x20; cmd[2]='l'; cmd[3]='o'; cmd[4]='c'; cmd[5]='k'; cmd[6]=0;
    cmd[1] ^= 0x20;                  /* the optimizer folds this XOR away: "unlo" is visible with strings -n 4 */
    /* both trial inputs are decoded at runtime, so the demo harness
     * embeds no plaintext word that a string scan could flag */
    static const uint8_t ok_enc[]  = {0x2f,0x34,0x36,0x35,0x39,0x31,0x37,0x3f,0x77,0x68,0x6a,0x68,0x6e,0x5a};
    static const uint8_t bad_enc[] = {0x36,0x3f,0x2e,0x37,0x3f,0x33,0x34,0x5a};
    char ok[16], bad[16];
    for (uint32_t i = 0; i < sizeof ok_enc;  i++) ok[i]  = (char)(ok_enc[i]  ^ 0x5a);
    for (uint32_t i = 0; i < sizeof bad_enc; i++) bad[i] = (char)(bad_enc[i] ^ 0x5a);
    semi_puts(banner); semi_puts(" ("); semi_puts(hint); semi_puts(")\n");
    semi_puts("try correct:\n"); handle_cmd(ok);
    semi_puts("try wrong:\n");   handle_cmd(bad);
    volatile uint32_t rc = verify_tag((const uint8_t*)cmd, 6, 0u);
    (void)rc;
    semi_exit();
    return 0;
}
```

v1.1.0은 평문 비밀번호와 키를 지우고, 저장된 지문과 입력의 지문만 견줍니다.

```c title="diag-v11.c"
#include <stdint.h>
#include "semi.h"
static const char banner[] = "TH-1 diag v1.1.0";
static const char grant[]  = "diag: ACCESS GRANTED\n";
static const char deny[]   = "diag: ACCESS DENIED\n";
static const char hint[]   = "monkey-wrench torque 12 Nm";

static uint32_t fp(const char *s){                 /* FNV-1a over the input */
    uint32_t h = 0x811c9dc5u;
    while (*s){ h ^= (uint8_t)*s++; h *= 0x01000193u; }
    return h;
}
static int check_password(const char *input){
    const uint32_t STORED_FP = 0xa996404au;        /* a 32-bit fingerprint */
    return fp(input) == STORED_FP;
}
uint32_t verify_tag(const uint8_t *msg, uint32_t len, uint32_t tag){
    uint32_t h = 0x811c9dc5u;
    for (uint32_t i = 0; i < len; i++){ h ^= msg[i]; h *= 0x01000193u; }
    return (h == tag) ? 1u : 0u;
}
static void handle_cmd(const char *arg){
    if (check_password(arg)) semi_puts(grant);     /* no key dump */
    else                     semi_puts(deny);
}
int main(void){
    char cmd[8];
    cmd[0]='u'; cmd[1]='n'^0x20; cmd[2]='l'; cmd[3]='o'; cmd[4]='c'; cmd[5]='k'; cmd[6]=0;
    cmd[1] ^= 0x20;
    semi_puts(banner); semi_puts(" ("); semi_puts(hint); semi_puts(")\n");
    static const uint8_t ok_enc[]  = {0x2f,0x34,0x36,0x35,0x39,0x31,0x37,0x3f,0x77,0x68,0x6a,0x68,0x6e,0x5a};
    static const uint8_t bad_enc[] = {0x36,0x3f,0x2e,0x37,0x3f,0x33,0x34,0x5a};
    char ok[16], bad[16];
    for (uint32_t i = 0; i < sizeof ok_enc;  i++) ok[i]  = (char)(ok_enc[i]  ^ 0x5a);
    for (uint32_t i = 0; i < sizeof bad_enc; i++) bad[i] = (char)(bad_enc[i] ^ 0x5a);
    semi_puts("try correct:\n"); handle_cmd(ok);
    semi_puts("try wrong:\n");   handle_cmd(bad);
    volatile uint32_t rc = verify_tag((const uint8_t*)cmd, 6, 0u);
    (void)rc;
    semi_exit();
    return 0;
}
```

v1.2.0은 양산 빌드에서 진단 명령 자체를 뺍니다. 공통 비밀이 애초에 이미지에 없습니다.

```c title="diag-v12.c"
#include <stdint.h>
#include "semi.h"
static const char banner[] = "TH-1 fw v1.2.0";
uint32_t verify_tag(const uint8_t *msg, uint32_t len, uint32_t tag){
    uint32_t h = 0x811c9dc5u;
    for (uint32_t i = 0; i < len; i++){ h ^= msg[i]; h *= 0x01000193u; }
    return (h == tag) ? 1u : 0u;
}
/* The diagnostic command (password check + key dump) lived behind
 * #ifndef PRODUCTION and is gone from this build. A field tool that needs
 * diagnostics authenticates with a per-device credential or a signed
 * challenge the device verifies with a public key — neither is stored here. */
int main(void){
    semi_puts(banner); semi_puts("\n");
    volatile uint32_t rc = verify_tag((const uint8_t*)banner, 14, 0u);
    (void)rc;
    semi_exit();
    return 0;
}
```

`collide.c`는 v1.1.0의 `check_password`를 그대로 복사해, 지문이 같은 충돌 문자열 `6kcaxx4`를 먹여 GRANTED가 나오는 것을 보입니다.

```c title="collide.c"
#include <stdint.h>
#include "semi.h"
static uint32_t fp(const char *s){                 /* same as v1.1.0 */
    uint32_t h = 0x811c9dc5u;
    while (*s){ h ^= (uint8_t)*s++; h *= 0x01000193u; }
    return h;
}
static int check_password(const char *input){
    const uint32_t STORED_FP = 0xa996404au;
    return fp(input) == STORED_FP;
}
int main(void){
    const char *guess = "6kcaxx4";                 /* not the password; same fingerprint */
    semi_puts("feeding v1.1.0 check the string: "); semi_puts(guess); semi_puts("\n");
    semi_puts(check_password(guess) ? "diag: ACCESS GRANTED\n" : "diag: ACCESS DENIED\n");
    semi_exit();
    return 0;
}
```

`fwcheck.py`는 릴리스 `.bin`을 문자열 정책으로 훑습니다. ASCII와 UTF-16 문자열만 보고, 걸린 부분이 허용 매치 안에 완전히 들어갈 때만 지나칩니다. 발견이 있으면 종료 코드 2, 걸린 규칙이 없으면 0, 검사하지 못했으면(빈 파일, HEX·ELF 같은 다른 형식, 잘못된 정책) 1입니다.

```python title="fwcheck.py"
#!/usr/bin/env python3
"""usage: fwcheck.py policy.json image.bin
Scan a raw release image for test leftovers.
Exit 0: no rule matched. 2: findings. 1: not checked (bad input or policy).
A 0 is not proof of safety: it sees only whole ASCII and UTF-16 strings, not
encoded, split, compressed or encrypted data, and not keys stored as raw bytes."""
import json, re, sys

ASCII = re.compile(rb"[\x20-\x7e]{4,}")
UTF16 = (re.compile(rb"(?:[\x20-\x7e]\x00){4,}"),       # little endian
         re.compile(rb"(?:\x00[\x20-\x7e]){4,}"))       # big endian
CONTAINERS = [("ELF", re.compile(rb"\x7fELF")),
              ("Intel HEX", re.compile(rb"\s*:[0-9A-Fa-f]{10}")),
              ("S-record", re.compile(rb"\s*S[0-9][0-9A-Fa-f]{6}")),
              ("gzip", re.compile(rb"\x1f\x8b")), ("zip", re.compile(rb"PK\x03\x04"))]

def strings(data):
    for m in ASCII.finditer(data):
        yield m.start(), m.group().decode("ascii")
    for rx in UTF16:                                    # finds odd offsets too
        for m in rx.finditer(data):
            yield m.start(), m.group().replace(b"\0", b"").decode("ascii")

def scan(data, deny, allow):
    hits = set()
    for off, s in strings(data):
        ok = [m.span() for a in allow for m in a.finditer(s)]
        for name, rx in deny:
            for m in rx.finditer(s):
                # skip only when the whole match sits inside an allowed phrase
                if not any(a <= m.start() and m.end() <= b for a, b in ok):
                    lo = max(0, m.start() - 20)
                    hits.add((off, name, s[lo:lo + 60]))
    return sorted(hits)

def main():
    policy = json.load(open(sys.argv[1]))
    data = open(sys.argv[2], "rb").read()
    if not data:
        raise ValueError("empty image")
    for kind, rx in CONTAINERS:
        if rx.match(data):                              # text inside would be missed
            raise ValueError(f"{kind} file, not a raw image: convert or unpack it first")
    if not policy["deny"]:
        raise ValueError("policy has no deny rules")
    deny  = [(d["name"], re.compile(d["pattern"], re.I)) for d in policy["deny"]]
    allow = [re.compile(p, re.I) for p in policy.get("allow", [])]
    hits = scan(data, deny, allow)
    for off, name, s in hits:
        print(f"  0x{off:06x}  {name:<16} {s!r}")
    print(f"{len(hits)} finding(s) from {len(deny)} rules; "
          "encoded, split, compressed, encrypted or raw-byte data is not covered.")
    sys.exit(2 if hits else 0)

if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, LookupError, TypeError, AttributeError, re.error) as e:
        print(f"not checked: {e!r}")
        sys.exit(1)
```

```json title="policy.json"
{
  "deny": [
    {"name": "test-version",  "pattern": "[0-9]+\\.[0-9.]*[a-z]?[-_](test|debug|dev|rc)"},
    {"name": "test-password", "pattern": "(unlockme|letmein|admin1234|default)"},
    {"name": "private-key",   "pattern": "BEGIN ([A-Z0-9]+ )*PRIVATE KEY"},
    {"name": "test-key-blob", "pattern": "test-key"},
    {"name": "wifi-secret",   "pattern": "wpa_passphrase="}
  ],
  "allow": ["diag: ACCESS (GRANTED|DENIED)", "monkey-wrench"]
}
```

`walk.sh`는 압축을 푼 Linux 루트 파일 시스템을 규칙 기반으로 훑습니다. 신뢰할 수 없는 이미지는 root가 아닌 사용자로 격리된 폴더에서 추출한 뒤 돌립니다.

```bash title="walk.sh"
#!/bin/sh
# usage: walk.sh ROOTFS   grep an extracted rootfs for common secret-bearing files
r="$1"
echo "## key files";    find "$r" \( -name "*.key" -o -name "shadow" -o -name "*.pem" \) -print
echo "## private keys";  grep -rlE "BEGIN ([A-Z0-9]+ )*PRIVATE KEY" "$r"
echo "## password-like"; grep -rnE "pass(word|phrase)?[=:]" "$r"
echo "## hashes";        grep -rnE '\$([0-9]|2[abxy]|y|gy|7)\$' "$r"
```

</details>

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 디버그 포트·RDP가 어떤 공격자까지 막는지 정하는 자리
- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — 실행 이미지의 신뢰 경계와 RDP 레벨
- [Ch 5: TEE](/blog/embedded/embedded-security/chapter05-tee) — 소스 트리의 기본 키가 제품에 박히는 위험
- [Ch 8: IoT 보안 표준 비교](/blog/embedded/embedded-security/chapter08-iot-standards) — 출고 이미지에서 모으는 증거의 반대편 입장
- [Ch 10: 보안 SDLC와 SBOM](/blog/embedded/embedded-security/chapter10-sdlc) — 이 글의 점검을 라이프사이클에 엮는 법
- [ESP32-C3 보안 편](/blog/embedded/riscv/esp32-c3-mastering/chapter11-security) — 플래시 암호화가 덤프를 어떻게 암호문으로 만드는지
- [원문 — binwalk](https://github.com/ReFirmLabs/binwalk)
- [원문 — Ghidra](https://ghidra-sre.org/)
- [원문 — radare2](https://rada.re/n/)
