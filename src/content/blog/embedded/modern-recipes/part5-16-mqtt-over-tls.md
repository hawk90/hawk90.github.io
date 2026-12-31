---
title: "내 장치가 진짜 서버에 보냈고, 값은 도착했나 — MQTT와 TLS"
slug: "embedded/modern-recipes/part5-16-mqtt-over-tls"
date: 2026-12-31T16:00:00
description: "센서값을 네트워크로 보내는 장치가 가짜 서버를 알아보는지, 값이 도착했는지 PC에서 확인합니다. 인증서 검사를 끄면 생기는 일, 시계 없는 장치의 날짜 문제, QoS별 유실과 중복, 재접속이 한꺼번에 몰리는 문제를 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 169
tags: [recipes, network, mqtt, tls, security]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **암호화만으로는 누구에게 보냈는지 모르고, `publish()`가 성공했다고 도착한 것도 아닙니다.** 상대는 인증서의 발급자와 이름으로 확인하고, 도착은 QoS 1의 답으로 확인합니다. 대신 같은 값이 두 번 올 수 있으니 값마다 번호를 붙입니다.

## 어떤 상황에서 쓰나

온도 센서 보드가 1분마다 값을 서버에 보냅니다. MQTT(Message Queuing Telemetry Transport)는 이런 일에 많이 쓰는 프로토콜입니다. 장치는 `lab/temp` 같은 주제(topic)에 값을 보내고, 브로커(broker)라는 서버가 그 주제를 구독하는 프로그램에 나눠 줍니다. TLS(Transport Layer Security)는 그 아래에서 내용을 암호화하고 상대를 확인합니다.

책상 위에서는 잘 됐습니다. 제품으로 내보내기 전에 두 가지를 묻습니다.

- 누가 공유기의 DNS를 바꿔 다른 서버로 보내면 장치가 알아챌까요?
- 보낸 값이 서버에 없을 때, 장치는 그것을 알까요?

보드 대신 PC에서 확인했습니다. Python 3.15.3과 OpenSSL 4.1.1로 작은 서버와 장치를 만들고 실제 TLS로 연결했습니다. 서버는 이 글에 필요한 패킷만 아는 시험용이라 브로커로 쓸 수 없습니다. 보드의 MQTT 라이브러리는 실행하지 않고, ESP-IDF 5.4.2의 코드를 읽어 다른 점을 적었습니다. 케이블이나 IP부터 안 된다면 [5-12](/blog/embedded/modern-recipes/part5-12-ethernet-mac-phy)와 [ESP32-C3 Wi-Fi](/blog/embedded/riscv/esp32-c3-mastering/chapter07-wifi-stack)가 먼저입니다.

## 진짜 서버인가

시험용 인증서를 세 장 만들었습니다. 장치는 `ca.crt` 하나만 갖고 있고, `broker.test`에 접속하려 합니다.

| 서버 | 인증서의 이름 | 서명한 CA |
|---|---|---|
| `broker` | `broker.test` | 장치가 믿는 CA |
| `other` | `other.test` | 장치가 믿는 CA |
| `fake` | `broker.test` | 모르는 CA |

CA(Certificate Authority)는 인증서에 서명하는 곳입니다. 이름은 누구나 적을 수 있으므로 `fake`도 자기가 `broker.test`라고 주장합니다. 검사를 끈 장치와 켠 장치로 접속했습니다.

```text
no check, fake       connected
check, fake          refused: unable to get local issuer certificate
check, other host    refused: Hostname mismatch, certificate is not valid for 'broker.test'.
check, right one     connected
```

첫 줄이 문제입니다. **검사를 끄면 가짜 서버와도 암호화된 연결이 잘 맺어집니다.** 아무 경고가 없고, 비밀번호와 측정값이 그대로 넘어갑니다. 개발 중에 인증서 오류를 피하려고 검사를 끈 설정이 제품에 남으면 이 상태입니다.

셋째 줄은 이름 검사가 따로 필요한 이유입니다. 같은 CA가 서명한 다른 서버의 인증서도 발급자 검사는 통과합니다. 공개 CA를 믿는 장치라면 누구나 자기 도메인의 인증서를 받을 수 있으므로, 이름을 보지 않으면 발급자 검사는 거의 쓸모가 없습니다.

ESP-IDF 5.4.2에서는 이렇게 됩니다.

- `cert_pem`이나 인증서 묶음처럼 확인할 수단을 하나도 주지 않으면 [오류를 내고 연결하지 않습니다](https://github.com/espressif/esp-idf/blob/v5.4.2/components/esp-tls/esp_tls_mbedtls.c#L795-L802). `CONFIG_ESP_TLS_SKIP_SERVER_CERT_VERIFY`를 켜면 검사 없이 연결합니다.
- `skip_cert_common_name_check`를 켜면 [이름 검사가 빠집니다](https://github.com/espressif/esp-mqtt/blob/cac1552e62b0474c162547b7cce345d7cd1aecfe/mqtt_client.c#L194-L197).

제품 설정에서 이 두 이름을 찾아보고, 가짜 인증서를 낸 서버에 **접속이 거절되는지** 시험합니다. 진짜 서버에 접속되는 시험만으로는 검사가 켜졌는지 알 수 없습니다.

## 시계가 없는 장치의 날짜

인증서에는 유효한 기간이 있습니다. 배터리로 가는 시계가 없는 보드는 켜질 때 1970년에서 시작하는 일이 흔합니다. 같은 인증서를 1970년 1월 1일로 검사해 봤습니다.

```text
$ openssl verify -CAfile ca.crt -attime 0 broker.crt
CN=Test CA
error 9 at 1 depth lookup: certificate is not yet valid or the system clock is incorrect
error broker.crt: verification failed
$ openssl verify -CAfile ca.crt broker.crt
broker.crt: OK
```

그래서 시계를 먼저 맞추고 TLS를 시작합니다. 보통 SNTP(Simple Network Time Protocol)로 시각을 받은 뒤 접속합니다. 다만 기본 SNTP는 답이 진짜인지 확인하지 않습니다. 네트워크를 쥔 공격자가 시각을 되돌리면 이미 만료된 인증서가 다시 유효해집니다. 펌웨어를 빌드한 날짜보다 이른 시각은 받아들이지 않는 것이 간단한 방어입니다. 전원이 꺼져도 시각을 지켜야 한다면 [RTC와 백업 전지](/blog/embedded/modern-recipes/part5-14-rtc-utilization)를 씁니다.

ESP-IDF에서는 이 오류를 못 볼 수 있습니다. 유효 기간 검사인 `CONFIG_MBEDTLS_HAVE_TIME_DATE`가 [기본으로 꺼져 있고](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/Kconfig#L665-L679), 그때는 날짜를 무시합니다. 1970년에도 접속되지만 만료된 인증서도 통과합니다. 켜기로 했다면 시각을 받기 전에 접속하지 않게 순서를 함께 바꿉니다.

## 도착했나: QoS

이제 연결은 맞습니다. MQTT에서는 메시지마다 QoS(Quality of Service)를 고릅니다. 일부러 한 번씩 고장을 냈습니다. `message`는 값이 서버에 닿기 전에 연결이 끊긴 것이고, `ack`는 서버가 값을 저장한 뒤 답을 보내기 전에 끊긴 것입니다. 장치는 다시 접속해 한 번 더 보냅니다.

```text
QoS 0, lost message  device: sent          server: []
QoS 1, lost message  device: acknowledged  server: ['#41 23.5']
QoS 1, lost ack      device: acknowledged  server: ['#41 23.5', '#41 23.5']
QoS 2, lost ack      device: acknowledged  server: ['#41 23.5']
```

**QoS 0은 잃어도 모릅니다.** 답이 없는 방식이라 장치에는 `sent`만 남습니다. TCP가 재전송을 해 주지만 연결이 끊기면 그 안에 남아 있던 데이터는 사라집니다.

**QoS 1은 도착을 확인하지만 두 번 저장될 수 있습니다.** 셋째 줄에서 장치는 값이 사라졌는지 답이 사라졌는지 구별하지 못하므로 다시 보내는 것이 맞습니다. 재전송에는 DUP 표시가 붙지만 서버는 그것으로 거르지 않습니다. PUBACK을 보낸 뒤 같은 식별자가 오면 DUP과 상관없이 [새 메시지로 보라는 것이 규격](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html#_Toc398718101)입니다.

**QoS 2는 식별자를 기억해서 거릅니다.** 서버가 PUBREC으로 받았다고 하고, 장치가 PUBREL로 "이제 잊어도 된다"고 해야 끝납니다. 패킷이 두 개에서 네 개로 늘고, 양쪽이 끊긴 뒤에도 상태를 기억해야 합니다. 장치가 재부팅하며 식별자를 잃으면 이 보장도 끝납니다. 또 이 보장은 장치와 브로커 사이의 것이라, 브로커에서 데이터베이스까지는 따로 봐야 합니다.

그래서 센서값에는 보통 **QoS 1에 번호를 붙이는 편**이 단순합니다. 위의 `#41`이 그 번호입니다. 서버는 장치 이름과 번호가 같은 값을 하나로 합칩니다. 재부팅하면 번호가 다시 0부터 시작하므로, 부팅 횟수나 측정 시각을 함께 넣습니다. "10칸 움직여라" 같은 명령에서 중복을 거르는 코드는 4-15에 있습니다.

| 보내는 것 | 고를 것 |
|---|---|
| 곧 다음 값이 오고 하나쯤 빠져도 되는 값 | QoS 0 |
| 빠지면 안 되는 기록 | QoS 1 + 번호 |
| 중복되면 안 되는데 번호로 거를 수 없는 것 | QoS 2 (서비스가 지원하는지 확인) |

장치가 재접속한 뒤 이어 보내려면 접속할 때 clean session을 0으로 둡니다. 규격이 재전송을 요구하는 것은 [이 경우뿐](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html#_Toc398718103)입니다. ESP-IDF의 클라이언트는 clean session을 켠 채로 시작하며, 바꾸려면 `disable_clean_session`을 씁니다. 보내지 못한 값은 기본적으로 RAM에 있으므로 전원이 나가면 사라집니다.

## 연결이 죽은 것을 아는 법

공유기 전원이 뽑히면 장치도 서버도 끊겼다는 통지를 받지 못합니다. **keep-alive**는 이때를 위한 약속입니다. 장치는 약속한 시간 안에 무엇이든 보내고, 보낼 것이 없으면 PINGREQ를 보냅니다. 서버는 그 시간의 1.5배 동안 아무것도 못 받으면 연결을 끊습니다([3.1.2.10절](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html#_Toc398718030)). 60초로 두면 서버는 길게는 90초 뒤에 압니다.

**유언(last will)**은 접속할 때 미리 맡겨 두는 메시지입니다. 장치가 DISCONNECT 없이 사라지면 서버가 대신 보냅니다. `dev7/status`에 `offline`을 맡기고, 접속한 뒤 직접 `online`을 보내면 화면에서 죽은 장치를 가려낼 수 있습니다. 두 메시지 모두 retain으로 보내야 나중에 접속한 화면도 마지막 상태를 봅니다. 정상 종료로 DISCONNECT를 보내면 유언은 나가지 않으니, 그 전에 `offline`을 직접 보냅니다. 이 절의 동작은 규격에서 가져왔고 실행하지 않았습니다.

## 다시 접속할 때 몰리지 않게

서버가 30초 멈췄다가 돌아왔다고 합시다. 장치 1,000대가 같은 순간에 끊겼고, 서버는 1초에 TLS 접속을 50개까지 처리합니다. 이 수는 비교를 위해 정한 값입니다. 기다리는 방법 셋을 계산했습니다.

```text
fixed 10 s           peak 1000/s  tries  12500  all back at   220 s
doubling, no random  peak 1000/s  tries  14500  all back at  1143 s
doubling + random    peak   55/s  tries   6523  all back at    88 s
```

`peak`는 서버가 돌아온 뒤 1초에 몰린 접속의 최댓값입니다. 10초마다 다시 시도하면 1,000대가 계속 같은 순간에 옵니다. 기다리는 시간을 두 배씩 늘리기만 하면 더 나쁩니다. 여전히 함께 움직이면서 간격만 벌어지기 때문입니다. **효과를 낸 것은 무작위**입니다.

```c
/* n: failed tries so far. rand_below() returns 0 .. limit-1 */
uint32_t reconnect_wait_ms(unsigned n) {
    uint32_t limit = n < 6 ? 1000u << n : 60000u;   /* 1, 2, 4 ... 32, 60 s */
    return rand_below(limit);
}
```

모든 보드가 같은 씨앗으로 난수를 만들면 다시 같은 순간에 모입니다. 하드웨어 난수나 장치 번호로 씨앗을 줍니다. 이 C 함수는 위 계산의 식을 옮긴 것이고 따로 실행하지 않았습니다. 접속에 성공하자마자 `n`을 0으로 돌리면 붙었다 끊기는 장치가 쉬지 않고 두드리므로, 연결이 얼마간 유지된 뒤에 돌립니다.

ESP-IDF의 클라이언트는 기본으로 [10초를 기다렸다가](https://github.com/espressif/esp-mqtt/blob/cac1552e62b0474c162547b7cce345d7cd1aecfe/lib/include/mqtt_config.h#L19) 다시 접속하고 간격은 늘 같습니다. 대수가 많다면 `disable_auto_reconnect`를 켜고 직접 시간을 정합니다.

## 증상에서 원인으로

| 증상 | 먼저 볼 곳 |
|---|---|
| 전원을 켠 직후에만 인증서 오류 | 시각을 받기 전에 접속하는지 |
| 잘 되던 장치가 어느 날 모두 인증서 오류 | 서버 인증서나 CA의 만료·교체 |
| IP 주소로 접속할 때만 이름 오류 | 인증서에는 도메인 이름만 있음. 이름으로 접속 |
| 장치는 보냈다는데 서버에 없음 | QoS 0인지, 장치가 PUBACK을 기다리는지 |
| 같은 값이 두 번 있음 | QoS 1의 정상 동작. 번호로 거르는지 |
| 두 장치가 번갈아 끊김 | client ID가 같은지. 같은 ID가 접속하면 서버는 [먼저 있던 쪽을 끊습니다](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html#_Toc398718032) |

둘째 줄은 미리 막아야 합니다. 장치에 넣은 CA가 만료되면 업데이트 서버에도 접속하지 못할 수 있습니다. CA를 두 개 넣어 두거나 바꿀 길을 마련해 둡니다.

## 직접 돌려 보기

세 파일을 빈 디렉터리에 두고 실행합니다. 만들어지는 키는 시험용입니다.

```bash
bash certs.sh
python3 mini.py who
python3 mini.py qos
python3 storm.py
```

<details>
<summary>certs.sh — CA와 서버 인증서</summary>

```bash title="certs.sh"
#!/bin/bash
# certs.sh: throw-away CAs and three servers. Never use these keys in a product.
set -e
new_ca() {      # file, name
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 \
        -keyout "$1.key" -out "$1.crt" -subj "/CN=$2" \
        -addext "keyUsage=critical,keyCertSign,cRLSign"
}
server() {      # file, host name, signing CA
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
        -keyout "$1.key" -out "$1.csr" -subj "/CN=$2"
    printf 'subjectAltName=DNS:%s\nauthorityKeyIdentifier=keyid\n' "$2" > "$1.ext"
    openssl x509 -req -in "$1.csr" -CA "$3.crt" -CAkey "$3.key" -days 30 \
        -extfile "$1.ext" -out "$1.crt"
}
new_ca ca    "Test CA"
new_ca badca "Other CA"
server broker broker.test ca            # the right server
server other  other.test  ca            # our CA, but another host
server fake   broker.test badca         # says broker.test, signed by someone else
```

</details>

<details>
<summary>mini.py — 서버와 장치</summary>

```python title="mini.py"
#!/usr/bin/env python3
"""mini.py who | qos: MQTT 3.1.1 over TLS on one PC. A tiny server that can
lose one message or one acknowledgement, and a device that retries once."""
import socket, ssl, struct, sys, threading, time

CONNECT, CONNACK, PUBLISH, PUBACK, PUBREC, PUBREL, PUBCOMP = 1, 2, 3, 4, 5, 6, 7

def packet(kind, body, flags=0):
    assert len(body) < 128                  # one length byte is enough here
    return bytes([kind << 4 | flags, len(body)]) + body

def text(s):
    return struct.pack("!H", len(s)) + s.encode()

def exactly(sock, n):
    data = b""
    while len(data) < n:
        part = sock.recv(n - len(data))
        if not part:
            raise ConnectionError("closed")
        data += part
    return data

def receive(sock):
    first, length = exactly(sock, 2)
    return first >> 4, first & 15, exactly(sock, length)

# ---- server: keeps every accepted reading in `stored` ----
def talk(c, lose, stored, waiting):
    """One connection. Returns when the 'network' eats something."""
    receive(c)                                              # CONNECT
    c.sendall(packet(CONNACK, bytes([bool(waiting), 0])))
    while True:
        kind, flags, body = receive(c)
        if kind == PUBREL:
            waiting.discard(body[:2])
            c.sendall(packet(PUBCOMP, body[:2]))
            continue
        if lose.pop("message", None):
            return                                          # we never saw it
        qos, n = flags >> 1 & 3, 2 + struct.unpack("!H", body[:2])[0]
        if qos == 0:
            stored.append(body[n:].decode())
            continue
        pid, data = body[n:n + 2], body[n + 2:].decode()
        if qos == 1 or pid not in waiting:
            stored.append(data)
        if qos == 2:
            waiting.add(pid)
        if lose.pop("ack", None):
            return                                          # stored, no answer
        c.sendall(packet(PUBACK if qos == 1 else PUBREC, pid))

def serve(listener, tls, lose, stored):
    waiting = set()                 # QoS 2 ids, kept across connections
    while True:
        try:
            raw, _ = listener.accept()
        except OSError:
            return
        try:
            with tls.wrap_socket(raw, server_side=True) as c:
                talk(c, lose, stored, waiting)
        except (ConnectionError, ssl.SSLError):
            pass

def start(cert, lose=()):
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert + ".crt", cert + ".key")
    listener = socket.create_server(("127.0.0.1", 0))
    stored = []
    threading.Thread(target=serve, args=(listener, tls, dict(lose), stored),
                     daemon=True).start()
    return listener.getsockname()[1], stored

# ---- device ----
def connect(port, tls, name):
    s = tls.wrap_socket(socket.create_connection(("127.0.0.1", port), 3),
                        server_hostname=name)
    # clean session = 0: both sides keep unfinished messages; keep-alive 60 s
    s.sendall(packet(CONNECT, text("MQTT") + bytes([4, 0, 0, 60]) + text("dev7")))
    kind, _, body = receive(s)
    assert kind == CONNACK and body[1] == 0
    return s

def send_reading(port, tls, qos, data):
    pid = struct.pack("!H", 1)
    for dup in (0, 1):                      # second try: same id, DUP set
        s = connect(port, tls, "broker.test")
        try:
            s.sendall(packet(PUBLISH, text("lab/temp") + (pid if qos else b"")
                             + data.encode(), dup << 3 | qos << 1))
            if qos == 0:
                return "sent"
            kind, _, _ = receive(s)
            if qos == 2:
                assert kind == PUBREC
                s.sendall(packet(PUBREL, pid, 2))
                assert receive(s)[0] == PUBCOMP
            return "acknowledged"
        except ConnectionError:
            pass                            # a real device waits here first
        finally:
            s.close()
    return "failed"

def try_server(label, cert, tls):
    port, _ = start(cert)
    try:
        connect(port, tls, "broker.test").close()
        print(f"{label:<20} connected")
    except ssl.SSLCertVerificationError as e:
        print(f"{label:<20} refused: {e.verify_message}")

checked = ssl.create_default_context(cafile="ca.crt")   # chain, dates and name

if sys.argv[1:] == ["who"]:
    blind = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    blind.check_hostname = False
    blind.verify_mode = ssl.CERT_NONE
    try_server("no check, fake", "fake", blind)
    try_server("check, fake", "fake", checked)
    try_server("check, other host", "other", checked)
    try_server("check, right one", "broker", checked)
elif sys.argv[1:] == ["qos"]:
    for lose, qos in (("message", 0), ("message", 1), ("ack", 1), ("ack", 2)):
        port, stored = start("broker", {lose: True})
        result = send_reading(port, checked, qos, "#41 23.5")
        time.sleep(0.2)                     # let the server finish
        print(f"QoS {qos}, lost {lose:<8} device: {result:<13} server: {stored}")
else:
    sys.exit(__doc__)
```

</details>

<details>
<summary>storm.py — 재접속 계산</summary>

```python title="storm.py"
#!/usr/bin/env python3
"""storm.py: 1000 devices lose the server at t=0; it is back at t=30 s and
can finish 50 TLS handshakes per second. Everybody above that must retry."""
import random

def run(wait):
    random.seed(1)
    queue = [(wait(0), 0) for _ in range(1000)]     # (time of try, tries so far)
    per_second, done, last = {}, {}, 0
    while queue:
        queue.sort()
        t, n = queue.pop(0)
        sec = int(t)
        per_second[sec] = per_second.get(sec, 0) + 1
        if t >= 30 and done.get(sec, 0) < 50:
            done[sec] = done.get(sec, 0) + 1
            last = t
        else:
            queue.append((t + wait(n + 1), n + 1))
    peak = max(v for s, v in per_second.items() if s >= 30)
    return peak, sum(per_second.values()), last

for name, wait in (
    ("fixed 10 s", lambda n: 10.0),
    ("doubling, no random", lambda n: min(60.0, 2.0 ** n)),
    ("doubling + random", lambda n: random.uniform(0, min(60.0, 2.0 ** n)))):
    peak, tries, last = run(wait)
    print(f"{name:<20} peak {peak:4d}/s  tries {tries:6d}  all back at {last:5.0f} s")
```

</details>

이 실험이 보여 주지 않는 것도 있습니다. MCU에서 TLS가 쓰는 RAM과 접속 시간, 실제 브로커의 동작, 서버가 장치를 확인하는 방법(장치 인증서나 비밀번호)은 다루지 않았습니다.

## 정리

- 암호화된 연결과 확인된 연결은 다릅니다. 가짜 인증서가 거절되는지 시험합니다.
- 날짜 검사를 켰다면 시각을 먼저 맞춥니다. 꺼져 있다면 만료된 인증서도 통과합니다.
- 기록은 QoS 1로 보내고, 번호로 중복을 거릅니다.
- 재접속 간격에는 반드시 무작위를 섞습니다.

## 참고 자료

- [MQTT 3.1.1, OASIS Standard](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html) — 3.1.2절 keep-alive와 유언, 4.3절 QoS, 4.4절 재전송
- [esp-mqtt `mqtt_client.c`](https://github.com/espressif/esp-mqtt/blob/cac1552e62b0474c162547b7cce345d7cd1aecfe/mqtt_client.c) — ESP-IDF 5.4.2에 들어 있는 판
- [ESP-IDF 5.4.2 mbedtls `Kconfig`](https://github.com/espressif/esp-idf/blob/v5.4.2/components/mbedtls/Kconfig) — 유효 기간 검사의 기본값

## 관련 항목

- [5-12: Ethernet MAC과 PHY](/blog/embedded/modern-recipes/part5-12-ethernet-mac-phy) — 그 아래의 링크와 IP가 안 될 때
- [5-14: RTC 활용](/blog/embedded/modern-recipes/part5-14-rtc-utilization) — 전원이 꺼져도 시각을 지키는 법
- [Embedded Security Ch 3: MCU 암호 엔진](/blog/embedded/embedded-security/chapter03-mcu-crypto) — TLS가 쓰는 AES-GCM을 엔진에 맡길 때
- 4-15: COBS 프레이밍과 재전송 — 중복된 명령을 순서 번호로 거르는 코드
