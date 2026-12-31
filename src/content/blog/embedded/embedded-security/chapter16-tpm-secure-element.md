---
title: "TPM과 Secure Element — 필요한지 정하고 공장에서 키 넣기"
slug: "embedded/embedded-security/chapter16-tpm-secure-element"
date: 2026-12-31T18:40:00
description: "제품에 TPM이나 secure element가 필요한지 정합니다. 소프트웨어 TPM에 디스크 키를 넣고 바뀐 커널로 부팅해, 조건 없이 봉인한 키는 그대로 나오고 PCR에 묶은 키는 거절되는 것을 봅니다. 공장에서 키를 넣는 순서와 사고도 다룹니다."
series: "Embedded Security"
seriesOrder: 16
tags: [embedded, security, tpm, secure-element, provisioning]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **"칩을 다는 것이 아니라, 언제 키를 내줄지 정하는 것이 보안입니다."** TPM에 넣은 키도 조건을 걸지 않으면 바뀐 커널에 그대로 나갑니다. 부팅 상태를 조건으로 걸어야 하면 TPM, 장치의 신원만 증명하면 되면 secure element, SoC에 이미 있는 기능으로 충분하면 둘 다 필요 없습니다.

현장에 나가는 Linux 제품이 있습니다. 데이터 파티션은 암호화했고 서버에는 장치마다 다른 키로 접속합니다. 그런데 디스크를 여는 키와 서버에 쓰는 키가 모두 플래시의 파일입니다. 플래시를 떼어 읽은 사람은 둘 다 얻습니다.

회의에서 이런 말이 나옵니다. "TPM을 달면 되지 않나?" **정말 필요할까요? 필요하다면 무엇을 달고, 그 안의 키는 공장에서 어떻게 넣을까요?**

이 글의 부팅 시험은 PC에서 소프트웨어 TPM인 swtpm 0.10.2(libtpms 0.10.3)로 실행했습니다. TPM의 명령과 판단은 볼 수 있지만, 칩을 뜯거나 버스를 엿보는 공격을 견디는지는 보여 주지 않습니다. secure element와 공장 절차는 실행하지 않고 공개 문서로 정리했습니다.

## 플래시의 파일과 무엇이 다른가

**TPM**(Trusted Platform Module)은 키를 보관하고 정해진 명령만 받는 부품입니다. 규격은 TCG(Trusted Computing Group)가 정합니다. 플래시의 파일이 못 하는 일은 셋입니다.

- **꺼내지 않고 씁니다.** 서명용 개인키를 안에서 만들면 밖으로는 서명만 나옵니다.
- **이 칩에서만 풀립니다.** 비밀을 칩의 키로 감싼 덩어리(blob)는 플래시에 두어도 됩니다. 다른 칩에서는 풀리지 않습니다.
- **조건이 맞을 때만 내줍니다.** 부팅한 소프트웨어가 정해 둔 것일 때만 비밀을 풀 수 있습니다.

셋째가 PCR(Platform Configuration Register)과 봉인(sealing)입니다. 부트로더는 다음에 실행할 이미지를 해시해 PCR에 넣습니다. PCR에는 값을 덮어쓸 수 없고 이전 값에 이어 해시하는 extend만 할 수 있습니다. [Ch 2](/blog/embedded/embedded-security/chapter02-secure-boot)에서 본 기록하는 부팅입니다. 봉인은 "PCR이 이 값일 때만 풀라"는 조건을 비밀에 붙이는 일입니다.

## 조건 없이 넣으면 생기는 일

프로그램 `seal.py`는 swtpm을 켜서 명령을 직접 보냅니다. 한 번의 `boot()`가 전원을 켜고 이미지를 재는 과정입니다. 이미지의 해시를 PCR 4에 넣습니다. 상태 폴더는 전원을 꺼도 남는 칩의 내부이고, 폴더가 다르면 다른 칩입니다.

순서는 이렇습니다.

1. 정상 커널로 부팅한 상태에서 디스크 키를 봉인합니다. 한 번은 조건 없이, 한 번은 지금의 PCR 4를 조건으로 합니다.
2. 전원을 껐다 켜며 정상 커널과 뒷문이 든 커널로 부팅해 키를 달라고 합니다.
3. 봉인한 덩어리를 다른 TPM에 가져가 봅니다.

```bash
brew install swtpm        # or: sudo apt install swtpm
python3 seal.py
```

```text
sealed blob: 224 bytes, secret visible in it: False
no policy, good image        PCR4=54b81931  got disk key 0123456
no policy, changed image     PCR4=633bbf47  got disk key 0123456
PCR policy, good image       PCR4=54b81931  got disk key 0123456
PCR policy, changed image    PCR4=633bbf47  refused, TPM error 0x99d
PCR policy, other TPM        PCR4=54b81931  refused, TPM error 0x1df
PCR policy, kernel update    PCR4=ddd1a7e6  refused, TPM error 0x99d
sealed ahead, kernel update  PCR4=ddd1a7e6  got disk key 0123456
```

첫 줄은 봉인한 덩어리에서 비밀이 보이지 않는다는 뜻입니다. 여기까지만 보면 안전해 보입니다.

**문제는 셋째 줄입니다.** 뒷문이 든 커널에도 디스크 키가 그대로 나갔습니다. TPM은 고장 나지 않았습니다. 누구에게 내줄지 정해 주지 않았으니 묻는 사람에게 내준 것입니다. 이렇게 쓰는 TPM은 플래시만 떼어 간 공격은 막지만, 장치째 가져가 다른 커널로 부팅하는 공격은 막지 못합니다.

PCR을 조건으로 건 다섯째 줄에서는 거절됩니다. `0x99d`는 첫 번째 세션의 정책이 맞지 않는다는 `TPM_RC_POLICY_FAIL`입니다. 여섯째 줄의 `0x1df`는 다릅니다. 첫 번째 인자의 무결성 검사가 실패했다는 `TPM_RC_INTEGRITY`이고, 덩어리가 이 칩의 것이 아니라서 풀 수 없다는 뜻입니다. 값의 정의는 [libtpms의 `TpmTypes.h`](https://github.com/stefanberger/libtpms/blob/v0.10.3/src/tpm2/TpmTypes.h#L376-L477)에 있습니다.

### 업데이트하면 내 커널도 거절된다

일곱째 줄은 공격이 아닙니다. 우리가 만든 새 커널입니다. TPM은 둘을 구분하지 않고 "정해 둔 값이 아님"으로만 봅니다. 이대로 현장에 업데이트를 보내면 **모든 제품이 데이터 파티션을 열지 못합니다.**

마지막 줄이 해결 방법입니다. 옛 커널이 돌고 있어 키를 풀 수 있을 때, 새 커널이 만들 PCR 값을 미리 계산해 그 값으로 한 번 더 봉인해 둡니다. A/B 업데이트라면 되돌아올 경우를 위해 옛 덩어리도 남깁니다. 실제 부팅에서는 펌웨어와 설정까지 여러 PCR에 들어가므로 계산이 이보다 복잡합니다. Linux의 trusted key도 [앞으로의 PCR 값으로 다시 봉인](https://github.com/torvalds/linux/blob/v6.12/Documentation/security/keys/trusted-encrypted.rst)하는 길을 둡니다.

계산이 틀릴 때를 대비한 **복구 키**도 필요합니다. 디스크에 키를 하나 더 등록해 서버의 금고에 두지 않으면, 업데이트 실수 한 번으로 데이터를 잃습니다.

<details>
<summary>seal.py 전체</summary>

```python title="seal.py"
"""seal.py: seal a secret in a software TPM, then "boot" good and bad images.

Talks raw TPM 2.0 commands to swtpm, so nothing but Python and swtpm is needed.
"""
import hashlib, shutil, socket, struct, subprocess, tempfile

SHA256, AES, CFB, NULL = 0x000B, 0x0006, 0x0043, 0x0010
OWNER, PW = 0x40000001, 0x40000009
PCR = 4
SECRET = b"disk key 0123456"


def u16(x): return struct.pack(">H", x)
def u32(x): return struct.pack(">I", x)
def buf(b): return u16(len(b)) + b                 # TPM2B: size, then bytes
def pcrsel(): return u32(1) + u16(SHA256) + b"\x03" + (1 << PCR).to_bytes(3, "little")


class TpmError(Exception):
    pass


class Tpm:
    """One power cycle of a TPM whose permanent state lives in a directory."""

    def __init__(self, state):
        self.sock, theirs = socket.socketpair()
        self.sock.settimeout(20)
        self.proc = subprocess.Popen(
            ["swtpm", "socket", "--tpm2", "--tpmstate", f"dir={state}",
             "--fd", str(theirs.fileno()),
             "--flags", "not-need-init,startup-clear"],
            pass_fds=[theirs.fileno()], stderr=subprocess.DEVNULL)
        theirs.close()

    def off(self):
        self.cmd(0x145, u16(0))                     # Shutdown(CLEAR)
        self.sock.close()
        self.proc.terminate()
        self.proc.wait()

    def cmd(self, code, body, handles=b"", session=None):
        """Send one command. session: handle that authorizes it."""
        auth = b""
        if session is not None:
            one = u32(session) + buf(b"") + b"\x01" + buf(b"")
            auth = u32(len(one)) + one
        tag = 0x8001 if session is None else 0x8002
        msg = handles + auth + body
        self.sock.sendall(u16(tag) + u32(10 + len(msg)) + u32(code) + msg)
        head = self._read(10)
        size, rc = struct.unpack(">II", head[2:])
        rest = self._read(size - 10)
        if rc:
            raise TpmError(f"0x{rc:03x}")
        return rest

    def _read(self, n):
        out = b""
        while len(out) < n:
            part = self.sock.recv(n - len(out))
            if not part:
                raise SystemExit("swtpm closed the connection")
            out += part
        return out

    # --- the few commands this example needs ---
    def extend(self, digest):
        self.cmd(0x182, u32(1) + u16(SHA256) + digest, u32(PCR), PW)

    def pcr(self):
        return self.cmd(0x17E, pcrsel())[-32:]

    def primary(self):
        """Storage key. Same TPM, same template: the same key every time."""
        attrs = 0x00030472   # fixedTPM fixedParent sensitiveDataOrigin userWithAuth noDA restricted decrypt
        pub = (u16(0x0023) + u16(SHA256) + u32(attrs) + buf(b"") +
               u16(AES) + u16(128) + u16(CFB) + u16(NULL) + u16(0x0003) + u16(NULL) +
               buf(b"") + buf(b""))
        r = self.cmd(0x131, buf(buf(b"") + buf(b"")) + buf(pub) + buf(b"") + u32(0),
                     u32(OWNER), PW)
        return r[:4]

    def policy(self, trial, expect=b""):
        """Session bound to PCR 4: its value right now, or an expected digest."""
        r = self.cmd(0x176, buf(bytes(16)) + buf(b"") + bytes([3 if trial else 1]) +
                     u16(NULL) + u16(SHA256), u32(0x40000007) * 2)
        session = r[:4]
        self.cmd(0x17F, buf(expect) + pcrsel(), session)         # PolicyPCR
        return session

    def seal(self, parent, bind_to_pcr, expect=b""):
        digest = b""
        if bind_to_pcr:
            s = self.policy(True, expect)
            digest = self.cmd(0x189, b"", s)[2:]                 # PolicyGetDigest
            self.cmd(0x165, s)                                   # FlushContext
        attrs = 0x00000412 | (0 if bind_to_pcr else 0x40)        # userWithAuth only if not bound
        pub = (u16(0x0008) + u16(SHA256) + u32(attrs) + buf(digest) +
               u16(NULL) + buf(b""))
        r = self.cmd(0x153, buf(buf(b"") + buf(SECRET)) + buf(pub) + buf(b"") + u32(0),
                     parent, PW)[4:]
        n = struct.unpack(">H", r[:2])[0] + 2                    # private part
        m = struct.unpack(">H", r[n:n + 2])[0] + 2               # public part
        return r[:n + m]                                         # the blob to keep in flash

    def unseal(self, blob, bound):
        parent = self.primary()
        obj = self.cmd(0x157, blob, parent, PW)[:4]
        session = struct.unpack(">I", self.policy(False))[0] if bound else PW
        r = self.cmd(0x15E, b"", obj, session)[4:]
        return r[2:2 + struct.unpack(">H", r[:2])[0]]


def boot(state, image):
    """Power on and measure the image, as a boot loader would."""
    t = Tpm(state)
    t.extend(hashlib.sha256(image).digest())
    return t


def attempt(name, state, image, blob, bound):
    t = boot(state, image)
    try:
        result = "got " + t.unseal(blob, bound).decode()
    except TpmError as e:
        result = f"refused, TPM error {e}"
    print(f"{name:28s} PCR4={t.pcr().hex()[:8]}  {result}")
    t.off()


GOOD, EVIL, UPDATE = b"kernel v1", b"kernel v1 + backdoor", b"kernel v2"
ours, other = tempfile.mkdtemp(), tempfile.mkdtemp()
try:
    t = boot(ours, GOOD)                            # in the factory
    loose = t.seal(t.primary(), bind_to_pcr=False)
    t.off()
    t = boot(ours, GOOD)
    bound = t.seal(t.primary(), bind_to_pcr=True)
    t.off()
    print("sealed blob:", len(bound), "bytes, secret visible in it:", SECRET in bound)

    attempt("no policy, good image", ours, GOOD, loose, False)
    attempt("no policy, changed image", ours, EVIL, loose, False)
    attempt("PCR policy, good image", ours, GOOD, bound, True)
    attempt("PCR policy, changed image", ours, EVIL, bound, True)
    attempt("PCR policy, other TPM", other, GOOD, bound, True)
    attempt("PCR policy, kernel update", ours, UPDATE, bound, True)

    # Before installing the update: unseal in the old system, seal for the new.
    t = boot(ours, GOOD)
    pcr4 = hashlib.sha256(bytes(32) + hashlib.sha256(UPDATE).digest()).digest()
    renewed = t.seal(t.primary(), True, hashlib.sha256(pcr4).digest())
    t.off()
    attempt("sealed ahead, kernel update", ours, UPDATE, renewed, True)
finally:
    shutil.rmtree(ours)
    shutil.rmtree(other)
```

</details>

## 봉인으로도 남는 구멍

- **부팅 기록이 정직해야 합니다.** PCR에 해시를 넣는 것은 부트로더입니다. 공격자가 부트로더를 바꾸면 정상 커널의 해시를 넣고 다른 커널을 띄울 수 있습니다. 그래서 첫 단계는 [secure boot](/blog/embedded/embedded-security/chapter02-secure-boot)이 지켜야 합니다. TPM은 secure boot을 대신하지 않습니다.
- **칩 사이의 선이 드러나 있습니다.** 따로 단 TPM은 SPI나 I2C로 이어지고, 풀린 비밀이 그 선을 지나갑니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/security/tpm/tpm-security.rst)도 이 엿보기와, TPM만 리셋한 뒤 정상 값을 다시 넣는 공격을 설명합니다. v6.12에는 이 선을 암호화하는 `CONFIG_TCG_TPM2_HMAC`이 있지만 [기본값은 x86-64에서만 켜집니다](https://github.com/torvalds/linux/blob/v6.12/drivers/char/tpm/Kconfig#L30-L42). Arm 보드라면 직접 켜고, 부트로더나 사용자 프로그램이 TPM과 말하는 구간은 따로 확인합니다. `seal.py`도 암호화 없이 말합니다.
- **풀린 뒤에는 TPM의 손을 떠납니다.** 디스크 키는 메모리에 있습니다. 실행 중인 커널이 뚫리면 키도 읽힙니다. 키를 푼 뒤 PCR을 한 번 더 extend하면, 같은 부팅에서 나중에 온 프로그램이 다시 푸는 것은 막을 수 있습니다.

## 무엇을 고를까

| 고르는 것 | 잘하는 일 | 부족한 점 |
|---|---|---|
| SoC의 기능만 (TrustZone, 퓨즈의 고유 키) | 부품이 늘지 않음. 선이 밖으로 드러나지 않음 | 보호 수준이 SoC와 그 위의 secure 소프트웨어에 달림 |
| Secure element | 장치의 개인키 보관과 서명. 작은 MCU에서도 I2C로 씀 | 부팅 상태를 재는 표준 방법은 제품마다 다름 |
| TPM | PCR 봉인, 원격 증명, 표준 명령과 Linux 도구 | 부팅 단계마다 재는 코드가 필요함. 업데이트 때 다시 봉인해야 함 |

**Secure element**는 키 보관과 서명에 집중한 작은 칩입니다. 예를 들어 Microchip의 [ATECC608B](https://ww1.microchip.com/downloads/aemDocuments/documents/SCBU/ProductDocuments/DataSheets/ATECC608B-CryptoAuthentication-Device-Summary-Data-Sheet-DS40002239B.pdf)는 개인키를 안에서 만들어 밖에서는 알 수 없게 하고, I2C로 연결합니다.

TPM과 SoC의 중간도 있습니다. TPM을 TrustZone 안의 소프트웨어로 만든 [fTPM](https://github.com/torvalds/linux/blob/v6.12/Documentation/security/tpm/tpm_ftpm_tee.rst)입니다. 드러난 선이 없고 명령은 TPM과 같지만, 안전은 그 아래의 [OP-TEE](/blog/embedded/embedded-security/chapter05-tee)와 저장소 설정만큼입니다.

물음은 이 순서로 합니다.

1. **secure boot이 켜져 있고 디버그 포트가 닫혀 있나?** 아니면 칩을 고르기 전에 이것부터 합니다. 부트로더까지 바꿀 수 있는 제품에서는 PCR에 넣는 해시도 속일 수 있습니다.
2. **지킬 것이 장치의 신원 하나인가?** 서버에 "나는 이 장치다"라고 증명하는 것이 전부라면 secure element나 SoC의 보안 저장소로 충분합니다. Cortex-M33이라면 [TF-M](/blog/embedded/modern-recipes/part12-12-tfm-trustzone)이 같은 일을 합니다.
3. **부팅한 소프트웨어에 따라 키를 내줄지 정해야 하나? 또는 서버가 장치의 상태를 확인해야 하나?** 그러면 TPM이나 fTPM입니다.
4. **공격자가 장치를 손에 넣고 시간을 들일 수 있나? 한 대에서 얻은 키로 다른 장치까지 뚫리나?** 키가 장치마다 다르고 한 대의 피해가 작다면 SoC의 기능에서 멈춰도 됩니다. 그렇지 않으면 물리 공격을 견디게 만든 따로 단 칩과 그 인증서를 검토합니다.

칩은 부품값 외에도 드라이버, 공장 공정, 고장 처리를 데려옵니다. 2번에서 끝나는 제품에 TPM을 달면 관리할 것만 늘어날 수 있습니다.

## 공장에서 키를 넣는 순서

원칙은 하나입니다. **개인키는 넣지 말고 안에서 만들게 합니다.** 공장 PC에서 만들어 넣으면 PC와 네트워크, 로그가 모두 키를 본 곳이 됩니다.

1. **칩이 진짜인지 봅니다.** TPM에는 EK(Endorsement Key)와 그 인증서가 있습니다. [TCG의 EK 인증서 규격](https://trustedcomputinggroup.org/wp-content/uploads/TCG-EK-Credential-Profile-for-TPM-Family-2.0-Level-0-Version-2.6-Revision-23_16July24.pdf)이 형식을 정합니다. 제조사 CA까지 체인을 확인하고, 그 EK의 개인키가 정말 이 칩에 있는지도 묻습니다. 인증서는 공개된 것이라 복사할 수 있기 때문입니다.
2. **보드를 최종 상태로 만듭니다.** secure boot의 키 해시와 출하용 펌웨어를 먼저 씁니다. PCR에 묶을 비밀은 출하용 펌웨어로 부팅한 뒤에 봉인해야 값이 맞습니다.
3. **칩 안에서 키를 만들고 공개키만 꺼냅니다.** 시리얼 번호와 공개키를 담은 인증서 요청(CSR)을 만듭니다.
4. **공장의 서명 장비가 장치 인증서를 발급합니다.** 서명 키는 [HSM](/blog/embedded/bsp/chapter20-production) 안에 두고, 생산 수량만큼만 발급하도록 제한합니다.
5. **확인합니다.** 난수를 보내 서명을 받고, 방금 발급한 인증서의 공개키로 검증합니다. 전원을 껐다 켠 뒤에 다시 합니다.
6. **기록하고, 마지막에 잠급니다.** 시리얼, 공개키, 칩의 번호를 서버에 적은 다음 설정과 디버그 포트를 잠급니다.

> ⚠️ 퓨즈를 쓰고 설정을 잠그는 단계는 **되돌릴 수 없습니다.** 틀린 값으로 잠근 보드는 버려야 합니다. 이 글에는 그 명령을 싣지 않았습니다. 버릴 보드 몇 장으로 전체 순서를 끝까지 해 본 뒤 생산 라인에 넣습니다.

키를 미리 넣어 파는 칩도 있습니다. Microchip의 [ATECC608B-TNGTLS](https://onlinedocs.microchip.com/oxy/GUID-59F7F830-64CA-4EE1-A21D-C5745DEC9509-en-US-2/GUID-FED15817-0399-4A58-AE2A-37A7BE3FDADC.html)는 설정이 잠긴 채로 오며 고객이 바꿀 수 없습니다. 공장 공정은 짧아지지만 내 제품에 맞는 설정인지 먼저 봐야 하고, 3번 대신 칩에 든 공개키를 읽어 등록합니다.

### 공장에서 생기는 사고

| 사고 | 결과 | 막는 방법 |
|---|---|---|
| 첫 보드의 플래시를 통째로 복사해 양산 | 파일에 있던 키가 모든 제품에서 같음 | 이미지에는 키를 넣지 않음. 첫 부팅이나 공정에서 만들고, 서버가 이미 등록된 공개키를 거절 |
| 개발용 설정으로 출하 | 공개된 시험용 키가 들어감 | 출하 검사에서 시험용 키의 공개키와 비교. TF-M은 `TFM_DUMMY_PROVISIONING`이 [기본으로 켜져 있고](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.3.1/docs/integration_guide/platform_provisioning.rst) 제품에 쓰면 안 된다고 적혀 있음 |
| 키를 만든 뒤 기록하기 전에 전원이 끊김 | 서버가 모르는 장치, 또는 한 장치에 인증서 두 개 | 단계마다 상태를 적고, 다시 시작하면 칩의 공개키부터 읽어 기록과 비교 |
| 확인하기 전에 잠금 | 틀린 보드를 고칠 수 없음 | 5번을 통과한 보드만 6번으로 보냄 |
| 시험용 펌웨어에서 PCR에 봉인 | 출하용 펌웨어로 바꾸면 키가 나오지 않음 | 봉인은 출하용 펌웨어로 부팅한 뒤에 |
| 발급 장비를 라인 밖에서도 쓸 수 있음 | 정식이 아닌 장치가 정식 인증서를 가짐 | 수량 제한, 발급 기록과 생산 수량을 매일 대조 |

첫 줄은 만들어 놓고 찾기도 쉽습니다. 생산한 장치의 공개키를 모아 **같은 값이 두 번 나오는지** 세면 됩니다. 한 번이라도 나오면 그 묶음은 출하하지 않습니다.

수리도 미리 정합니다. TPM에 묶은 디스크 키는 보드를 바꾸면 풀리지 않습니다. 데이터를 살려야 하는 제품이라면 앞에서 만든 복구 키가 유일한 길입니다. 폐기하거나 도난당한 장치의 인증서를 서버에서 막는 방법도 출하 전에 있어야 합니다.

## 정리

- TPM에 넣었다는 사실만으로는 바뀐 커널을 막지 못합니다. PCR 조건을 걸어야 거절합니다.
- 조건을 걸면 정상 업데이트도 거절되므로, 새 값으로 미리 봉인하고 복구 키를 따로 둡니다.
- 신원 증명만 필요하면 secure element나 SoC의 기능으로 충분합니다. 부팅 상태에 따라 판단해야 할 때 TPM을 씁니다.
- 키는 칩 안에서 만들고 공개키만 꺼냅니다. 잠그는 단계는 확인과 기록이 끝난 뒤 마지막에 둡니다.

## 관련 항목

- [Ch 2: Secure Boot](/blog/embedded/embedded-security/chapter02-secure-boot) — 막는 부팅과 기록하는 부팅의 차이, tpm2-tools로 PCR 읽기
- [Ch 5: OP-TEE](/blog/embedded/embedded-security/chapter05-tee) — 따로 단 칩 없이 SoC의 고유 키로 저장소를 지킬 때
- [Ch 12: SPDM과 CMA](/blog/embedded/embedded-security/chapter12-spdm-cma) — 인증서가 비밀이 아닌 이유와 난수로 확인하는 방법
- [12-12: TF-M과 TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) — Cortex-M33에서 키를 꺼내지 않고 쓰기
- [BSP Ch 20: 양산 환경 구축](/blog/embedded/bsp/chapter20-production) — 서명 키를 HSM에 두고 보드마다 기록하는 라인
