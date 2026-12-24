---
title: "Ch 8: Data Link Layer — DLLP·ACK/NAK·Flow Control·FLIT Mode"
slug: "embedded/hardware/pcie/chapter08-dllp"
date: 2026-05-19T09:08:00
description: "dmesg에 BadTLP와 Replay Timer Timeout이 쌓일 때 데이터가 깨졌는지, 느려지는지, 어느 방향 배선을 볼지 ACK/NAK 시뮬레이터와 AER 카운터로 가려냅니다."
series: "PCIe Deep Dive"
seriesOrder: 8
tags: [pcie, dllp, ack-nak, flow-control, flit-mode]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"Data Link Layer는 깨진 패킷을 버리고 다시 받아 오며, 그 흔적을 오류를 알아챈 쪽의 오류 기록 레지스터(AER, Advanced Error Reporting)에 남깁니다."** 그래서 `BadTLP`는 데이터가 망가졌다는 신호가 아니라 망가진 것을 걸러 냈다는 기록입니다. 링크 양쪽의 비트를 나란히 놓으면 어느 방향의 신호가 나쁜지도 알 수 있습니다.

보드를 며칠 돌렸더니 `dmesg`에 `BadTLP`와 `Timeout`이 하루에 수백 번씩 찍혀 있습니다. 장치는 멀쩡히 동작하고 파일도 깨지지 않은 것 같습니다. 그래도 세 가지가 궁금합니다. **데이터는 정말 괜찮은가, 느려지고 있는가, 어느 쪽 배선을 봐야 하는가?**

이 장은 이 세 질문을 따라갑니다. 먼저 패킷 하나가 링크를 건너는 동안 양쪽이 무엇을 주고받는지 보고, 작은 시뮬레이터에 오류를 넣어 어느 쪽에 어떤 비트가 켜지는지 확인합니다. 그 결과로 실제 카운터를 읽어 방향을 가리는 스크립트를 만들고, 느려지는 정도를 계산합니다. 뒤에서는 오류가 없어도 전송을 멈추게 하는 흐름 제어, 이 계층이 준비됐는지 알려 주는 `DLActive`, Flit Mode에서 달라지는 점을 봅니다.

### 이 장의 실행 환경

VM 출력은 Ch 1의 시리즈 VM과 같은 장치 구성을 QEMU 11.2.0(virt, HVF), Debian 13, 커널 6.12.122, pciutils 3.13.0으로 띄워 얻었습니다. QEMU 11.2.0에서 실행 명령의 어느 이름을 고쳐야 하는지는 [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)의 실행 환경에 적었습니다.

**QEMU는 패킷을 비트로 바꿔 선에 싣지 않으므로 패킷이 깨지지도, 재전송되지도 않습니다.** 그래서 역할을 나눕니다. ACK와 재전송의 동작은 Python 시뮬레이터로 보고, VM에서는 AER 비트를 주입해 Linux가 그 비트를 어떻게 기록하는지를 봅니다.

## 패킷 하나가 링크를 건너는 동안

[Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)의 TLP(Transaction Layer Packet)는 메모리 읽기·쓰기 같은 요청과 데이터를 담습니다. 그런데 초당 수십억 비트를 보내는 배선에서는 가끔 비트 하나가 뒤집힙니다. 그때마다 드라이버가 알아채고 다시 요청해야 한다면 쓰기 힘들 것입니다. 이 문제를 링크 안에서 해결하는 층이 Data Link Layer입니다.

등기 우편과 비슷합니다. 보내는 사람은 번호를 붙이고 사본을 보관합니다. 받는 사람이 "5번까지 잘 받았다"고 알려 오면 그때 사본을 버리고, 문제가 있으면 사본을 다시 보냅니다. PCIe에서는 다음 네 가지가 이 일을 합니다.

- **번호(sequence number).** TLP마다 1씩 커지는 12비트 번호를 붙입니다. 4095 다음은 0입니다.
- **검사값(LCRC, Link CRC).** TLP 끝에 붙이는 32비트 CRC입니다. 받는 쪽이 다시 계산해 다르면 오는 길에 깨진 것입니다.
- **사본(replay buffer).** 보낸 TLP를 확인받을 때까지 보관합니다. Microchip PolarFire FPGA의 PCIe 블록은 8 KB를 두어, 256바이트짜리 TLP는 16개까지, 작은 TLP라도 32개까지만 확인 없이 보낼 수 있습니다([PolarFire PCIe User Guide 1.2.4](https://onlinedocs.microchip.com/oxy/GUID-E54C85EF-C33B-4E1E-A006-276B04B0FF9B-en-US-12/GUID-288E0E11-8640-42F9-9944-D9C51D9E8128.html)).
- **답장(ACK와 NAK).** 받는 쪽이 보내는 짧은 패킷입니다. ACK(acknowledgement)는 "이 번호까지 받았다", NAK(negative acknowledgement)는 "이 번호까지만 받았으니 그다음부터 다시 보내라"는 뜻입니다.

답장처럼 링크 양쪽의 Data Link Layer끼리만 주고받는 패킷을 DLLP(Data Link Layer Packet)라고 부릅니다. TLP는 switch를 지나 목적지까지 가지만, DLLP는 링크 하나를 건너면 역할이 끝납니다. 내용 4바이트에 16비트 CRC를 붙인 6바이트이고, 종류는 많지 않습니다.

| DLLP | 하는 일 |
|------|------|
| ACK, NAK | TLP를 받았는지 알림 |
| InitFC1, InitFC2, UpdateFC | 받는 쪽 버퍼에 남은 자리를 알림(뒤의 흐름 제어) |
| PM_Enter_L1 등 | 절전 상태로 들어가자고 요청하고 답함([Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)) |

![ACK와 NAK의 순서. 왼쪽은 TLP 2가 깨진 경우로, B가 BadTLP를 기록하고 NAK를 보내면 A가 TLP 2부터 다시 보낸다. 오른쪽은 ACK가 깨진 경우로, A가 BadDLLP를 기록하고 기다리다 Timeout을 기록한 뒤 TLP 5를 다시 보내고 B는 중복이라 버린다](/images/blog/hardware/pcie/diagrams/ch08-ack-nak.svg)

그림의 왼쪽에서 눈여겨볼 것은 멀쩡한 TLP 3도 버려진다는 점입니다. 받는 쪽은 순서대로만 받으므로, 2번이 빠진 채로 3번을 올려보내지 않습니다. 보내는 쪽은 2번부터 전부 다시 보냅니다.

오른쪽은 데이터가 아니라 답장이 깨진 경우입니다. 보내는 쪽은 TLP가 도착했는지 알 길이 없습니다. 그래서 일정 시간 답이 없으면 다시 보내는데, 이 시간을 재는 것이 **replay timer**입니다. 받는 쪽은 이미 받은 번호를 보고 두 번째 것을 버립니다. 번호가 없었다면 같은 쓰기가 두 번 실행됐을 것입니다.

같은 자리에서 재전송이 되풀이되면 어떨까요? 보내는 쪽은 진전 없는 재전송을 `REPLAY_NUM`이라는 카운터로 셉니다. 네 번째에는 카운터가 한 바퀴 돌고(rollover), 링크를 재훈련합니다. 답장이 끝내 안 오는 것은 패킷 하나의 불운이 아니라 링크의 문제일 가능성이 크기 때문입니다.

번호, 중복 처리, NAK를 보내는 조건은 공개 시뮬레이션 모델인 [cocotbext-pcie의 구현](https://github.com/alexforencich/cocotbext-pcie/blob/4befa5eb60f12bc7e1050509defbb9afc33a15a9/cocotbext/pcie/core/port.py#L547-L599)으로, 재전송과 타이머는 [Wikipedia의 Data link layer 설명](https://en.wikipedia.org/wiki/PCI_Express#Data_link_layer)으로 확인했습니다. NAK와 타이머 만료를 함께 세어 네 번째에 재훈련한다는 설명은 [ACK/NAK 회로를 설계한 IJRASET 논문](https://www.ijraset.com/fileserve.php?FID=5888)의 D절을 따랐습니다. [US7734859B2](https://patents.google.com/patent/US7734859B2/en)도 타이머 만료 네 번을 같은 기준으로 듭니다.

## 오류를 넣어 보면 누구에게 무엇이 남는가

이제 오류를 한 군데씩 넣고 양쪽에 남는 기록을 비교합니다. 아래 시뮬레이터에서는 A가 TLP 여섯 개를 보내고 B가 답합니다. 번호, CRC, 사본, 타이머, 재전송 횟수가 모두 들어 있고, 패킷을 고르면 비트를 뒤집거나(`flip`) 통째로 잃어버립니다(`lost`).

<details>
<summary>dll_sim.py — ACK/NAK와 재전송 시뮬레이터 전체 코드</summary>

```python title="dll_sim.py"
#!/usr/bin/env python3
"""Toy PCIe data link: port A sends TLPs, port B answers with ACK or NAK."""
import binascii
import sys
import zlib

MOD = 4096          # 12-bit sequence number
FLIGHT = 3          # ticks from one port to the other
TIMEOUT = 12        # ticks A waits without progress before it replays
BUFFER = 8          # TLPs the replay buffer can hold
MAX_REPLAYS = 4     # the 4th replay without progress rolls REPLAY_NUM over


def seal(body, crc):
    return body + crc(body)


def lcrc(body): return zlib.crc32(body).to_bytes(4, "little")
def crc16(body): return binascii.crc_hqx(body, 0xffff).to_bytes(2, "little")


def intact(packet, crc, size):
    return crc(packet[:-size]) == packet[-size:]


class Sim:
    def __init__(self, tlp_fault, dllp_fault, slow_ack=0):
        self.fault = {"tlp": tlp_fault, "dllp": dllp_fault}
        self.sent = {"tlp": 0, "dllp": 0}
        self.slow_ack = slow_ack
        self.wire, self.log = [], []
        self.aer = {"A": set(), "B": set()}
        # Port A, the transmitter
        self.next_seq, self.buffer, self.cursor = 0, [], 0
        self.deadline, self.replay_num, self.retrained = None, 0, 0
        # Port B, the receiver
        self.expected, self.nak_pending, self.delivered = 0, False, []

    def note(self, now, port, text, bit=None):
        if bit:
            self.aer[port].add(bit)
            text += f"  [AER {bit}]"
        self.log.append(f"{now:3}  {port}  {text}")

    def send(self, now, kind, packet, delay=0):
        """Put a packet on the wire, unless this one is chosen to be hurt."""
        self.sent[kind] += 1
        fault = self.fault[kind](self.sent[kind])
        if fault == "lost":
            return
        if fault == "flip":
            packet = bytes([packet[0], packet[1], packet[2] ^ 0x10]) + packet[3:]
        self.wire.append((now + FLIGHT + delay, kind, packet))

    # ---- Port B ----
    def receive_tlp(self, now, packet):
        seq = int.from_bytes(packet[:2], "big")
        if not intact(packet, lcrc, 4):
            self.note(now, "B", "TLP fails LCRC, dropped", "BadTLP")
        elif seq == self.expected:
            self.delivered.append(packet[2:-4])
            self.expected = (seq + 1) % MOD
            self.nak_pending = False
            self.note(now, "B", f"TLP {seq} accepted")
            return self.reply(now, "ACK")
        elif (self.expected - seq) % MOD <= MOD // 2:
            self.note(now, "B", f"TLP {seq} is a duplicate, dropped")
            return self.reply(now, "ACK")
        elif not self.nak_pending:
            self.note(now, "B", f"TLP {seq} but expected {self.expected}, dropped", "BadTLP")
        if not self.nak_pending:        # ask once, then wait for the replay
            self.nak_pending = True
            self.reply(now, "NAK")

    def reply(self, now, kind):
        last_good = (self.expected - 1) % MOD
        body = bytes([kind == "NAK"]) + last_good.to_bytes(3, "big")
        self.send(now, "dllp", seal(body, crc16), self.slow_ack)

    # ---- Port A ----
    def receive_dllp(self, now, packet):
        if not intact(packet, crc16, 2):
            return self.note(now, "A", "DLLP fails CRC, dropped", "BadDLLP")
        last_good = int.from_bytes(packet[1:4], "big")
        done = [s for s, _ in self.buffer if (last_good - s) % MOD < MOD // 2]
        if done:                        # one ACK covers everything before it
            self.buffer = self.buffer[len(done):]
            self.cursor = max(0, self.cursor - len(done))
            self.replay_num = 0
            self.deadline = now + TIMEOUT if self.buffer else None
        if packet[0] and self.buffer:   # a NAK can also confirm everything
            self.replay(now, f"NAK, last good {last_good}")

    def replay(self, now, why, bit=None):
        self.note(now, "A", f"{why}: replay from TLP {self.buffer[0][0]}", bit)
        self.replay_num += 1
        if self.replay_num == MAX_REPLAYS:
            self.note(now, "A", "4th replay without progress, retrain link", "Rollover")
            self.replay_num, self.retrained = 0, self.retrained + 1
        self.cursor = 0
        self.deadline = now + TIMEOUT

    def transmit(self, now, todo):
        if self.cursor == len(self.buffer):
            if not todo or len(self.buffer) == BUFFER:
                return
            seq, self.next_seq = self.next_seq, (self.next_seq + 1) % MOD
            tlp = seal(seq.to_bytes(2, "big") + todo.pop(0), lcrc)
            self.buffer.append((seq, tlp))      # keep a copy until it is ACKed
        self.send(now, "tlp", self.buffer[self.cursor][1])
        self.cursor += 1
        if self.deadline is None:
            self.deadline = now + TIMEOUT

    def run(self, payloads, limit=400):
        todo, now = list(payloads), 0
        while (todo or self.buffer) and self.retrained < 2 and now < limit:
            arrived = [w for w in self.wire if w[0] == now]
            self.wire = [w for w in self.wire if w[0] > now]
            for _, kind, packet in arrived:
                (self.receive_tlp if kind == "tlp" else self.receive_dllp)(now, packet)
            if self.deadline is not None and now >= self.deadline:
                self.replay(now, "no ACK in time", "Timeout")
            self.transmit(now, todo)
            now += 1
        return now


def on(fault, *numbers): return lambda n: fault if n in numbers else None
def never(n): return None
def always(n): return "flip"


CASES = {
    "clean":           (never, never),
    "tlp-flip":        (on("flip", 3), never),
    "tlp-lost-middle": (on("lost", 3), never),
    "tlp-lost-last":   (on("lost", 6), never),
    "ack-flip-middle": (never, on("flip", 3)),
    "ack-flip-last":   (never, on("flip", 6)),
    "nak-flip":        (on("flip", 3), on("flip", 3)),
    "slow-ack":        (never, never, 10),
    "tlp-wire-broken": (always, never),
    "ack-wire-broken": (never, always),
}


def main():
    payloads = [f"write {n}".encode() for n in range(6)]
    names = sys.argv[1:]
    if names:
        sim = Sim(*CASES[names[0]])
        sim.run(payloads)
        return print("\n".join(sim.log))
    print(f"{'case':<16} {'ticks':>5} {'TLPs':>4}  {'data':<9} {'A logs':<26} B logs")
    for name, case in CASES.items():
        sim = Sim(*case)
        ticks = sim.run(payloads)
        data = "in order" if sim.delivered == payloads else f"{len(sim.delivered)} of 6"
        a, b = (" ".join(sorted(sim.aer[p])) or "-" for p in "AB")
        print(f"{name:<16} {ticks:>5} {sim.sent['tlp']:>4}  {data:<9} {a:<26} {b}")


if __name__ == "__main__":
    main()
```

</details>

코드에서 볼 곳은 두 군데입니다. `receive_tlp()`가 B의 판단이고, `receive_dllp()`와 `replay()`가 A의 판단입니다. 인자 없이 실행하면 모든 경우를 표로 보여 줍니다.

```bash
python3 dll_sim.py
```

```text
case             ticks TLPs  data      A logs                     B logs
clean               12    6  in order  -                          -
tlp-flip            18   10  in order  -                          BadTLP
tlp-lost-middle     19   10  in order  -                          BadTLP
tlp-lost-last       29    7  in order  Timeout                    -
ack-flip-middle     12    6  in order  BadDLLP                    -
ack-flip-last       29    7  in order  BadDLLP Timeout            -
nak-flip            29   10  in order  BadDLLP Timeout            BadTLP
slow-ack            22   12  in order  Timeout                    -
tlp-wire-broken     91   49  0 of 6    Rollover Timeout           BadTLP
ack-wire-broken     97   49  in order  BadDLLP Rollover Timeout   -
```

`ticks`는 끝날 때까지 걸린 시간, `TLPs`는 재전송까지 합쳐 보낸 개수입니다. `data`는 B가 여섯 개를 순서대로, 빠짐이나 중복 없이 받았는지를 뜻합니다. 여기서 세 질문의 답이 거의 다 나옵니다.

**데이터는 무사합니다.** TLP가 하나도 통과하지 못하는 `tlp-wire-broken`을 빼면 모두 `in order`입니다. 재전송은 순서와 내용을 지킨 채로 시간만 더 씁니다.

**기록은 알아챈 쪽에 남습니다.** `tlp-flip`에서 깨진 TLP를 본 것은 B이므로 `BadTLP`도 B에 있습니다. 보낸 A의 기록은 깨끗합니다. `ack-flip-last`는 반대로 B가 깨끗하고 A에 `BadDLLP`와 `Timeout`이 남습니다. 오류가 찍힌 장치가 오류를 만든 장치라고 생각하면 정반대를 의심하게 됩니다.

**`Timeout`만으로는 방향을 알 수 없습니다.** A에 `Timeout`이 켜지는 길은 여럿입니다. 마지막 TLP가 사라져도, NAK가 깨져도, ACK가 늦게 와도 켜집니다. 그래서 `Timeout`은 함께 켜진 다른 비트와 같이 읽습니다.

경우 하나를 이름으로 고르면 과정이 보입니다. NAK가 깨진 경우입니다.

```bash
python3 dll_sim.py nak-flip
```

```text
  3  B  TLP 0 accepted
  4  B  TLP 1 accepted
  5  B  TLP fails LCRC, dropped  [AER BadTLP]
  8  A  DLLP fails CRC, dropped  [AER BadDLLP]
 19  A  no ACK in time: replay from TLP 2  [AER Timeout]
 22  B  TLP 2 accepted
 23  B  TLP 3 accepted
 24  B  TLP 4 accepted
 25  B  TLP 5 accepted
```

깨진 TLP 때문에 B에 `BadTLP`가, 깨진 NAK 때문에 A에 `BadDLLP`가 남습니다. NAK를 못 읽은 A는 다시 보낼 이유를 모르다가, 타이머가 끝난 뒤에야 재전송합니다. NAK가 제대로 도착한 `tlp-flip`은 18 tick에 끝났는데 이 경우는 29 tick이 걸렸습니다. **재전송 자체보다 타이머를 기다리는 시간이 비쌉니다.**

`ack-flip-middle`에는 `Timeout`도 재전송도 없습니다. ACK는 "이 번호까지 전부"라는 뜻이라, 하나가 깨져도 뒤따라온 ACK가 대신하기 때문입니다. 그래서 바쁜 링크에서는 답장이 깨져도 `BadDLLP`만 쌓일 수 있습니다.

### 시뮬레이터가 단순하게 만든 것

- 번호 12비트, LCRC 32비트, DLLP CRC 16비트는 실제 폭입니다. 다만 CRC 계산에는 Python 표준 라이브러리의 다항식을 썼습니다.
- 전송 3 tick, 타이머 12 tick, 버퍼 8개는 임의로 고른 값입니다. 실제 한계 시간은 컨트롤러마다 다릅니다. TI KeyStone SoC는 `PL_ACKTIMER` 레지스터에 `RPLY_LIMT` 필드로 둡니다([SPRUGS6D](https://www.ti.com/lit/pdf/sprugs6) 3.9.2절).
- B는 TLP를 받을 때마다 답하지만, 실제 장치는 여러 개를 모아 한 번에 답할 수 있습니다.
- 실제 링크에서는 양쪽이 동시에 보내는 쪽이자 받는 쪽입니다. 시뮬레이터는 한 방향의 TLP만 보여 줍니다.
- 순서가 어긋난 TLP도 `BadTLP`로 기록했습니다. NAK로 시작한 재전송과 타이머로 시작한 재전송은 모두 `replay_num`에 셉니다.
- 재훈련은 기록만 하고 걸리는 시간을 넣지 않았으므로, `wire-broken` 두 경우의 `ticks`는 실제보다 짧습니다. 두 번째 rollover에서 멈추는 것도 이 코드가 정한 규칙입니다.
- DLLP는 ACK와 NAK만 있습니다. 실제 링크에서는 `UpdateFC`가 깨져도 `BadDLLP`가 남습니다.

## 어느 쪽 배선을 봐야 하나

시뮬레이터의 결과를 실제 AER 비트에 옮깁니다. Linux v6.12의 [`aer.c:424-428`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aer.c#L424-L428)은 아래 다섯 비트를 Data Link Layer 오류로 분류합니다. 비트 정의는 `pci_regs.h:756-781`에 있습니다.

| 비트 | Linux 표기 | 알아챈 상황 | 의심할 방향 |
|------|------|------|------|
| `PCI_ERR_COR_BAD_TLP` 0x40 | `BadTLP` | 받은 TLP의 LCRC가 틀림 | 이 장치로 **들어오는** 쪽 |
| `PCI_ERR_COR_BAD_DLLP` 0x80 | `BadDLLP` | 받은 DLLP의 CRC가 틀림 | 이 장치로 **들어오는** 쪽 |
| `PCI_ERR_COR_REP_TIMER` 0x1000 | `Timeout` | 보낸 TLP의 답이 제때 안 옴 | 혼자로는 알 수 없음 |
| `PCI_ERR_COR_REP_ROLL` 0x100 | `Rollover` | 진전 없는 재전송이 되풀이됨 | 혼자로는 알 수 없음 |
| `PCI_ERR_UNC_DLP` 0x10 | `DLP` | 이 층의 규칙이 어긋남(Data Link Protocol) | 혼자로는 알 수 없음 |

앞의 네 개는 하드웨어가 스스로 넘긴 Correctable 오류이고, `DLP`만 하드웨어가 되돌리지 못한 Uncorrectable 오류입니다. 시리즈 VM의 root port에서 `DLP`의 기본 등급은 Fatal입니다([Ch 7](/blog/embedded/hardware/pcie/chapter07-error-handling)). 물리 계층의 `RxErr`(Receiver Error)도 받은 신호에서 찾은 오류이므로 `BadTLP`와 같은 방향으로 읽습니다.

오류가 난 장치 대신 링크 상대에 카운터가 오를 수 있다는 점은 [커널의 AER 통계 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci-devices-aer_stats)도 첫머리에서 경고합니다. 문제를 일으킨 endpoint는 아무것도 보지 못해 0으로 남고, 상대인 root port의 값만 늘 수 있습니다.

시뮬레이터에서는 A만 TLP를 보냈지만 실제 링크에서는 양쪽이 TLP와 DLLP를 모두 보냅니다. 그래서 root port → 장치 방향의 신호가 나쁘면 그 길로 온 TLP와 DLLP가 함께 깨지고, `BadTLP`와 `BadDLLP`가 모두 장치에 쌓입니다. 그림에서 빨간 길이 나쁠 때 비트가 남는 자리를 봅니다.

![root port에서 장치로 가는 길이 나쁜 경우. 그 길의 끝인 장치에 BadTLP, BadDLLP, RxErr가 남고, 답을 기다리던 root port에는 Timeout과 Rollover가 남을 수 있다. 장치에서 root port로 가는 길은 정상이다](/images/blog/hardware/pcie/diagrams/ch08-error-direction.svg)

장치에도 `Timeout`이 함께 남을 수 있습니다. 장치가 기다리던 ACK 역시 이 길로 오다가 깨지기 때문입니다. 이것을 표로 옮기면 다음과 같습니다. root port와 그 아래 장치를 예로 듭니다.

| root port | 장치 | 뜻 |
|------|------|------|
| `Timeout` 또는 깨끗함 | `BadTLP`, `BadDLLP` | root port → 장치 방향이 나쁨 |
| `BadTLP`, `BadDLLP` | `Timeout` 또는 깨끗함 | 장치 → root port 방향이 나쁨 |
| `BadTLP`, `BadDLLP` | `BadTLP`, `BadDLLP` | 두 값이 비슷하게 크면 커넥터, 기준 클럭, 전원처럼 두 방향이 함께 쓰는 것부터 의심. 한쪽이 훨씬 크면 그 방향부터 |
| `Timeout`만 | 깨끗함 | 장치의 답이 늦었거나, 패킷이 알아볼 수 없게 사라짐 |

정상 링크도 오래 지켜보면 양쪽에 오류가 조금씩 쌓입니다. 그래서 오류가 있는지보다 두 값의 차이와, [뒤에서 계산할 기준](#하루-수백-번은-많은가)을 넘는지를 봅니다.

"방향"에는 보내는 쪽 송신기, 배선과 커넥터, 받는 쪽 수신기가 모두 들어 있습니다. PCIe는 lane마다 두 방향의 차동쌍이 따로 있으므로, 한 방향만 나쁘다면 그 방향의 배선과 커플링 커패시터부터 봅니다. 배선이 멀쩡하면 받는 장치의 전원과 클럭도 봅니다. 그 장치의 수신기만 흔들려도 결과는 한 방향으로 나오기 때문입니다. 어느 lane인지는 [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)의 Lane Error Status로 더 좁힙니다.

판단을 흐리는 경우가 둘 있습니다. 하나는 한쪽으로 몰린 트래픽입니다. 오류 수는 그 방향으로 지나간 패킷 수를 따라가므로, 읽기만 하는 부하였다면 쓰기 부하로도 한 번 더 재서 비교합니다. 다른 하나는 신호를 되살려 주는 중계 칩인 retimer입니다. 중간에 retimer가 있으면 여기서 말한 한 방향은 retimer 앞뒤 구간을 모두 뜻합니다. `lspci -vv`의 `LnkSta2`에 `Retimer+`나 `2Retimers+`가 보이면 구간이 나뉜 링크입니다.

### Linux에 남는 모습

switch의 downstream port(05:01.0)와 그 아래 virtio-net(07:00.0) 사이에서 위쪽 포트가 보낸 TLP가 깨진 상황을 만듭니다. 시뮬레이터의 `tlp-wire-broken`이 네 번째 재전송에 이르기 전처럼, 장치에 `BadTLP`, 포트에 `Timeout`이 남습니다. QEMU monitor에서 두 비트를 주입하고 `dmesg`를 봅니다. 줄 앞의 시간은 뺐습니다.

```text
(qemu) pcie_aer_inject_error vn1 BAD_TLP
(qemu) pcie_aer_inject_error dp2 REP_TIMER
```

```text
pcieport 0000:00:06.0: AER: Correctable error message received from 0000:07:00.0
virtio-pci 0000:07:00.0: PCIe Bus Error: severity=Correctable, type=Data Link Layer, (Receiver ID)
virtio-pci 0000:07:00.0:   device [1af4:1041] error status/mask=00000040/0000e000
virtio-pci 0000:07:00.0:    [ 6] BadTLP
pcieport 0000:00:06.0: AER: Correctable error message received from 0000:05:01.0
pcieport 0000:05:01.0: PCIe Bus Error: severity=Correctable, type=Data Link Layer, (Transmitter ID)
pcieport 0000:05:01.0:   device [104c:8233] error status/mask=00001000/0000e000
pcieport 0000:05:01.0:    [12] Timeout
```

각 묶음의 첫 줄에 나오는 00:06.0은 보고를 받은 root port일 뿐입니다. 오류를 알아챈 장치는 `received from` 뒤와 둘째 줄에 있습니다. 괄호 안의 `Receiver ID`와 `Transmitter ID`는 그 장치가 받는 역할에서 알아챘는지, 보내는 역할에서 알아챘는지를 뜻합니다. Linux는 Correctable 오류 가운데 `Rollover`와 `Timeout`만 보내는 쪽으로 분류합니다(`aer.c:409-410`). 답을 기다리는 것은 보낸 쪽의 일이기 때문입니다. 두 종류가 한꺼번에 보고되면 `Transmitter ID`로만 찍히므로, 방향은 이 괄호가 아니라 비트 이름으로 읽습니다.

로그를 본 뒤에 root 권한으로 `lspci`를 실행하면 뜻밖의 결과가 나옵니다.

```bash
lspci -vv -s 07:00.0 | grep CESta
grep -v " 0$" /sys/bus/pci/devices/0000:07:00.0/aer_dev_correctable
```

```text
		CESta:	RxErr- BadTLP- BadDLLP- Rollover- Timeout- AdvNonFatalErr- CorrIntErr- HeaderOF-
BadTLP 1
TOTAL_ERR_COR 1
```

`lspci`의 `CESta`(Correctable Error Status)는 전부 `-`입니다. 커널이 기록을 마치고 상태 비트를 지웠기 때문입니다. **지난 일은 `lspci`가 아니라 sysfs의 누적 카운터에서 찾습니다.** 이 카운터는 커널이 받은 보고를 셉니다. 보고 하나가 처리되기 전에 같은 오류가 또 나면 비트는 이미 켜져 있으므로, 실제 오류는 카운터보다 많을 수 있습니다.

`dmesg`의 줄 수도 믿을 수 없습니다. Linux 6.16부터는 장치마다 5초에 10번까지만 Correctable 오류를 로그에 남기는 것이 기본값이며, 카운터는 로그를 줄일 때도 계속 셉니다([`aer.c:847-852`](https://github.com/torvalds/linux/blob/v6.16/drivers/pci/pcie/aer.c#L847-L852)). 7.3부터는 로그 문구의 모양도 바뀌었으므로, 로그를 검색할 때는 `BadTLP` 같은 비트 이름을 씁니다.

### 양쪽 카운터를 비교하는 스크립트

링크마다 양쪽 파일을 번갈아 읽기는 번거롭습니다. 아래 스크립트는 정해진 시간 동안 늘어난 만큼을 링크 양쪽에서 세어 방향을 판정합니다. 장치의 설정은 바꾸지 않습니다. 다만 config space를 읽는 순간 절전 중이던 장치가 깨어날 수 있습니다.

```python title="aer_direction.py"
#!/usr/bin/env python3
"""Watch AER correctable errors at both ends of every PCIe link. Read-only, needs root."""
import sys
import time
from pathlib import Path

ROOT = Path("/sys/bus/pci/devices")
INCOMING = ("RxErr", "BadTLP", "BadDLLP")   # found in packets that came in
BITS = {"RxErr": 0, "BadTLP": 6, "BadDLLP": 7, "Rollover": 8, "Timeout": 12}


class Device:
    def __init__(self, path):
        self.path, self.name = path, path.name
        with open(path / "config", "rb") as f:
            cfg = f.read(256)
        if len(cfg) < 256:
            sys.exit("run as root to read config space")
        self.pcie = self.find_pcie(cfg)
        # Port type 4 is a root port, 6 is a switch downstream port.
        self.link_top = bool(self.pcie) and cfg[self.pcie + 2] >> 4 in (4, 6)
        self.child = ROOT / f"{self.name[:-7]}{cfg[0x19]:02x}:00.0"
        self.has_aer = (path / "aer_dev_correctable").exists()
        self.reports = bool(self.pcie) and bool(cfg[self.pcie + 8] & 1)
        self.start = self.counters()

    @staticmethod
    def find_pcie(cfg):
        # A device that does not answer reads as all ones.
        off = cfg[0x34] & 0xfc if cfg[6] & 0x10 and cfg[:4] != b"\xff" * 4 else 0
        for _ in range(48):             # a broken list must not trap us
            if not off or cfg[off] == 0x10:
                return off
            off = cfg[off + 1] & 0xfc
        return 0

    def counters(self):
        if not self.has_aer:
            return {}
        lines = (self.path / "aer_dev_correctable").read_text().splitlines()
        return {k: int(v) for k, v in (line.rsplit(" ", 1) for line in lines)}

    def leftover(self):
        """Status bits still set: errors the kernel never counted."""
        with open(self.path / "config", "rb", buffering=0) as f:
            if f.read(4) == b"\xff" * 4:
                raise OSError("no answer")
            off = 0x100
            for _ in range(96):
                f.seek(off)
                block = f.read(20)      # read only the headers we need
                if len(block) < 20:
                    return []
                head = int.from_bytes(block[:4], "little")
                if head & 0xffff == 1:  # AER capability
                    status = int.from_bytes(block[16:], "little")
                    return [k for k, bit in BITS.items() if status >> bit & 1]
                off = head >> 20
                if off < 0x100:
                    return []
        return []

    def finish(self):
        self.new, self.blind = {}, True
        if not self.has_aer:
            self.text = "no AER"
            return
        try:
            end, left = self.counters(), self.leftover()
        except OSError:
            self.text = "no answer"
            return
        if any(end[k] < self.start[k] for k in BITS):
            self.text = "counters restarted"
            return
        self.new = {k: end[k] - self.start[k] for k in BITS if end[k] > self.start[k]}
        self.text = " ".join(f"{k}+{v}" for k, v in self.new.items()) or "-"
        if not self.reports:
            self.text += ", reporting off"
        if left:
            self.text += ", not counted: " + " ".join(left)
        self.blind = not self.reports or bool(left)


def judge(port, dev):
    into_port = sum(port.new.get(k, 0) for k in INCOMING)
    into_dev = sum(dev.new.get(k, 0) for k in INCOMING)
    if into_port and into_dev:
        verdict = f"damaged packets: port -> device {into_dev}, device -> port {into_port}"
    elif into_dev:
        verdict = "damaged packets: port -> device"
    elif into_port:
        verdict = "damaged packets: device -> port"
    elif port.new or dev.new:
        who = " and ".join(n for n, d in (("port", port), ("device", dev)) if d.new)
        verdict = f"{who} had to replay, no damaged packet reported"
    else:
        verdict = "quiet"
    blind = [n for n, d in (("port", port), ("device", dev)) if d.blind]
    return verdict + (f" ({' and '.join(blind)} may hide errors)" if blind else "")


def main():
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 60
    devices = [Device(p) for p in sorted(ROOT.iterdir())]
    by_path = {d.path: d for d in devices}
    pairs = [(d, by_path[d.child]) for d in devices if d.link_top and d.child in by_path]
    time.sleep(seconds)
    for d in devices:
        d.finish()
    for port, dev in pairs:
        print(f"{port.name} [{port.text}]  {dev.name} [{dev.text}]")
        print(f"    {judge(port, dev)}")


if __name__ == "__main__":
    main()
```

`judge()`가 앞의 표를 옮긴 부분입니다. 양쪽 모두 늘었으면 방향마다 개수를 보여 주고, 비슷한지 한쪽이 큰지는 읽는 사람이 판단합니다. `reports`는 Device Control의 Correctable 보고 비트입니다. 이 비트가 꺼진 장치는 오류를 알아채도 알리지 않으므로 0을 믿을 수 없습니다.

`leftover()`는 커널이 세지 않아 그대로 남은 상태 비트를 찾습니다. 보고가 꺼졌거나, mask로 가려졌거나, 커널이 AER을 맡지 않은 경우에 남습니다. 언제 생긴 것인지는 알 수 없으므로 방향 판정에는 넣지 않고 `not counted`로 보여 줍니다. 이렇게 0을 그대로 믿을 수 없는 쪽에는 `may hide errors`를 붙입니다. 여러 기능을 가진 장치는 function 0만 봅니다.

지켜보는 시간은 오류가 여러 번 날 만큼 길게 잡습니다. 하루 500번이면 1분에 평균 0.35번이라, 기본값 60초로는 대개 아무것도 보지 못합니다. 이런 링크는 `python3 aer_direction.py 86400`처럼 하루를 지켜보거나, 부팅 뒤 쌓인 값을 양쪽의 `aer_dev_correctable`에서 바로 비교합니다.

시리즈 VM에서는 기다릴 필요가 없습니다. root로 10초 동안 지켜보면서 여러 링크에 오류를 주입했습니다.

```bash
python3 aer_direction.py 10
```

```text
0000:00:03.0 [Timeout+1]  0000:01:00.0 [no AER]
    port had to replay, no damaged packet reported (device may hide errors)
0000:00:04.0 [BadDLLP+1 Timeout+1]  0000:02:00.0 [-, reporting off]
    damaged packets: device -> port (device may hide errors)
0000:00:05.0 [-]  0000:03:00.0 [-, reporting off, not counted: BadTLP]
    quiet (device may hide errors)
0000:00:06.0 [Timeout+1]  0000:04:00.0 [-]
    port had to replay, no damaged packet reported
0000:05:00.0 [-]  0000:06:00.0 [no AER]
    quiet (device may hide errors)
0000:05:01.0 [-]  0000:07:00.0 [BadTLP+2]
    damaged packets: port -> device
```

| 주입한 비트 | 흉내 낸 상황 | 판정 |
|------|------|------|
| 07:00.0에 `BadTLP` 두 번 | 포트가 보낸 TLP가 깨짐 | `port -> device` |
| 00:04.0에 `BadDLLP`, `Timeout` | 장치가 보낸 ACK가 깨짐 | `device -> port` |
| 00:06.0에 `Timeout` | 답이 늦음 | 재전송만 있고 깨진 패킷 없음 |
| 00:03.0에 `Timeout` | 답이 늦음. 장치에는 AER이 없음 | 장치 쪽을 알 수 없음 |
| 03:00.0에 `BadTLP` | 보고가 꺼진 장치에서 난 오류 | `quiet`이지만 `not counted: BadTLP` |

마지막 두 행의 상황이 실제로 가장 헷갈립니다. 한쪽이 말할 수 없는 링크에서 "조용하다"는 이상이 없다는 뜻이 아닙니다.

서버에서는 침묵의 이유가 하나 더 있습니다. 펌웨어가 AER을 맡으면 커널의 카운터가 늘지 않을 수 있습니다. `dmesg`의 `_OSC: OS now controls` 줄에 `AER`이 있는지 확인합니다.

### 배선이 멀쩡한데 Timeout이 쌓이는 경우

`Timeout`만 늘고 깨진 패킷이 없으면 시뮬레이터의 `slow-ack`를 떠올립니다. Linux에 실제 사례가 있습니다. Genesys GL975x SD 카드 컨트롤러는 하드웨어 결함 때문에, 절전 기능인 ASPM(Active State Power Management)이 켜진 상태에서 설정 공간을 읽고 쓰면 위쪽 포트에 Replay Timer Timeout이 자주 생깁니다. 오류는 포트에 찍히지만 원인은 장치입니다.

커널은 이 장치 위의 포트에서 `Timeout` 보고를 가립니다([`quirks.c:6283-6299`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/quirks.c#L6283-L6299)). 로그가 귀찮아서만은 아닙니다. 시스템이 절전에 들어가는 도중에 AER 인터럽트가 걸리면 절전이 취소될 수 있었습니다([커밋 eeee3b5e6d0b](https://github.com/torvalds/linux/commit/eeee3b5e6d0bf331befa57b4dcb079f827bcd829)). 비슷한 증상을 만나면 납땜을 의심하기 전에 [Ch 6](/blog/embedded/hardware/pcie/chapter06-power-management)의 방법으로 ASPM을 끄고 `Timeout`이 멈추는지 비교합니다.

## 데이터는 괜찮은가, 얼마나 느려지는가

[커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/pcieaer-howto.rst)는 Correctable 오류를 소프트웨어의 개입도, 데이터 손실도 없이 하드웨어가 회복한 오류로 설명합니다. 앞의 시뮬레이터가 보여 준 그대로입니다. 그래서 첫 번째 질문의 답은 "**이 비트들만 있다면 이 링크에서 데이터는 무사하다**"입니다.

"이 링크에서"라는 조건에는 이유가 있습니다. LCRC는 링크마다 보내는 쪽이 새로 붙이므로 링크 구간만 지킵니다. switch 안의 버퍼에서 값이 바뀌면 switch는 바뀐 값으로 올바른 LCRC를 만들어 보냅니다. 출발지에서 목적지까지 한 번에 지키는 것은 TLP에 따로 붙이는 ECRC(End-to-End CRC)입니다.

| | LCRC | ECRC |
|------|------|------|
| 지키는 구간 | 링크 하나 | 출발지부터 목적지까지 |
| 틀리면 | 버리고 재전송 | 재전송 없음 |
| AER 비트 | `BadTLP` (Correctable) | `ECRC` (Uncorrectable) |
| 켜는 방법 | 항상 켜져 있음 | 선택 기능([Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)) |

### 하루 수백 번은 많은가

두 번째 질문은 계산으로 답합니다. 아래 스크립트는 오류가 얼마나 나올 만한지, 재전송이 시간을 얼마나 쓰는지, 그리고 뒤에서 볼 credit이 속도를 얼마로 묶는지를 차례로 계산합니다.

```python title="link_cost.py"
#!/usr/bin/env python3
"""What replays and credits cost on one link direction. 1 data credit = 16 bytes."""
LINE = 16e9 * 128 / 130 * 4 / 8     # 16 GT/s x4, bytes per second
OVERHEAD = 24                       # bytes around each payload: framing, DLL, header
STALL = 100e-6                      # assumed: wait for the timer, then replay
DAY = 86400


def link(payload): return LINE * payload / (payload + OVERHEAD)


print("flipped bits per day at an error rate of 1e-12, one direction")
for rate, lanes in ((2.5e9, 1), (8e9, 4), (16e9, 4), (32e9, 16)):
    print(f"  {rate / 1e9:>4} GT/s x{lanes:<2} {rate * lanes * DAY * 1e-12:>7.0f}")

print(f"\ntime lost if every replay stalls the link for {STALL * 1e6:.0f} us")
for label, per_day in (("500 per day", 500), ("1 per second", DAY), ("100 per second", 100 * DAY)):
    print(f"  {label:<15} {per_day * STALL:>8.2f} s/day  {per_day * STALL / DAY:.5%}")

print("\nGB/s allowed by credits, by round trip of a credit")
print(f"  {'payload':>7} {'header':>6} {'data':>5} " + "".join(f"{t:>9} ns" for t in (250, 500, 1000, 2000)))
for payload, header, data in ((256, 64, 256), (256, 64, 1024), (64, 32, 1024)):
    window = min(header * payload, data * 16)       # bytes in flight before A must stop
    cells = [min(link(payload), window / (t * 1e-9)) / 1e9 for t in (250, 500, 1000, 2000)]
    print(f"  {payload:>5} B {header:>6} {data:>5} " + "".join(f"{c:>12.2f}" for c in cells))
print(f"  link limit: {link(256) / 1e9:.2f} GB/s at 256 B, {link(64) / 1e9:.2f} GB/s at 64 B")
```

```bash
python3 link_cost.py
```

```text
flipped bits per day at an error rate of 1e-12, one direction
   2.5 GT/s x1      216
   8.0 GT/s x4     2765
  16.0 GT/s x4     5530
  32.0 GT/s x16   44237

time lost if every replay stalls the link for 100 us
  500 per day         0.05 s/day  0.00006%
  1 per second        8.64 s/day  0.01000%
  100 per second    864.00 s/day  1.00000%

GB/s allowed by credits, by round trip of a credit
  payload header  data       250 ns      500 ns     1000 ns     2000 ns
    256 B     64   256         7.20        7.20        4.10        2.05
    256 B     64  1024         7.20        7.20        7.20        7.20
     64 B     32  1024         5.73        4.10        2.05        1.02
  link limit: 7.20 GB/s at 256 B, 5.73 GB/s at 64 B
```

첫 표의 기준인 1e-12는 비트 1조 개에 하나꼴로 틀린다는 뜻입니다. TI는 8 GT/s부터 쓰는 신호 보정(equalization, [Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer))을 마친 PCIe 링크의 오류율이 이보다 낮아야 한다고 적습니다([SNLA415](https://www.ti.com/lit/pdf/snla415) 6.2절). 낮아 보이는 비율이지만 16 GT/s x4는 하루에 5530조 비트를 보내므로, 기준을 딱 맞춘 링크에서도 한 방향에 5530비트가 뒤집힙니다. 그중 TLP나 DLLP에 걸린 것만 AER에 남습니다. 이 표는 32 GT/s까지의 링크에만 씁니다. 64 GT/s부터는 오류가 훨씬 잦아 받는 쪽이 FEC(Forward Error Correction)로 먼저 고칩니다.

그러니 16 GT/s x4의 한 방향에서 하루 500번이면 **기준을 벗어났다고 단정할 수 없습니다.** 반면 같은 비율을 2.5 GT/s x1에 대면 한 방향에 216비트입니다. 한쪽 장치의 `BadTLP`와 `BadDLLP`만 더해 하루 500번이면 기준보다 나쁜 링크로 볼 만합니다. `dmesg`의 줄 수에는 양쪽의 기록과 `Timeout`이 섞여 있으므로 이 값과 바로 비교하지 않습니다. 횟수보다 쓸모 있는 것은 비교입니다. 같은 보드 열 장 중 한 장만 많거나, 어제까지 0이던 값이 오늘부터 늘거나, 온도가 오를 때 함께 늘면 배선이나 커넥터를 볼 이유가 됩니다.

둘째 표는 재전송이 일어날 때마다 링크가 100 µs씩 멈춘다고 가정했습니다. 임의로 넉넉하게 고른 값이고, 모든 재전송이 타이머까지 기다린 나쁜 경우로 놓았습니다. 하루 500번이면 잃는 시간은 0.05초라서 처리량 그래프에는 보이지 않습니다. 같은 가정에서 1%를 잃으려면 1초에 100번은 나야 합니다.

**평균은 멀쩡해도 지연은 튈 수 있습니다.** NAK가 도착하면 바로 다시 보내지만, NAK가 깨지거나 마지막 TLP나 ACK가 사라지면 그 요청은 타이머가 끝날 때까지 기다립니다. 실시간 제어나 오디오처럼 가장 늦은 한 번이 중요한 시스템에서는 평균 처리량 대신 최대 지연을 재야 합니다. `Rollover`까지 보인다면 링크가 재훈련하면서 더 길게 멈췄다는 뜻이므로, 횟수가 적어도 원인을 찾습니다.

## 오류가 없는데 멈출 때: 흐름 제어

카운터가 모두 0인데 속도가 나오지 않는다면 이 층의 다른 일을 볼 차례입니다. 받는 쪽 버퍼가 가득 찼는데 계속 보내면 패킷을 버려야 합니다. PCIe는 버리는 대신, **자리가 있다고 들은 만큼만 보냅니다.** 이 자리를 세는 단위가 credit입니다.

식당의 빈자리 안내와 비슷합니다. 문을 열 때 "4인석 넷, 2인석 여섯"이라고 알려 주고, 손님이 나가면 빈자리를 다시 알립니다. 자리가 없으면 손님은 문 앞에서 기다립니다. 실제 순서는 이렇습니다.

1. 링크가 올라오면 양쪽이 `InitFC1`과 `InitFC2` DLLP로 자기 버퍼의 크기를 credit으로 알립니다.
2. 보내는 쪽은 TLP를 보낼 때마다 credit을 씁니다. 부족하면 보내지 않고 기다립니다.
3. 받는 쪽은 버퍼를 비울 때마다 `UpdateFC` DLLP로 credit을 돌려줍니다.

credit은 가상 채널(VC, Virtual Channel)마다 여섯 가지로 따로 셉니다. 채널을 나누지 않았다면 기본 채널 VC0 하나만 씁니다. 답이 필요 없는 요청(Posted), 답이 필요한 요청(Non-Posted), 그 답(Completion)이 각각 header와 data로 나뉩니다. TLP 하나는 header credit 하나와, 데이터 16바이트마다 data credit 하나를 씁니다. 이 여섯 종류와 단위는 cocotbext-pcie의 [`port.py`](https://github.com/alexforencich/cocotbext-pcie/blob/4befa5eb60f12bc7e1050509defbb9afc33a15a9/cocotbext/pcie/core/port.py#L211-L233)와 [`tlp.py`](https://github.com/alexforencich/cocotbext-pcie/blob/4befa5eb60f12bc7e1050509defbb9afc33a15a9/cocotbext/pcie/core/tlp.py#L456-L458)에서 확인할 수 있습니다. 256바이트 쓰기는 Posted header 1개와 Posted data 16개를 씁니다. 받는 쪽이 자리를 무한대로 알릴 수도 있습니다. PolarFire의 Completion credit이 그렇습니다.

### credit이 속도를 정하는 때

credit을 쓴 뒤 돌려받기까지 걸리는 시간이 왕복 시간입니다. 그동안 보낼 수 있는 양은 가진 credit만큼이므로 속도의 상한이 이렇게 정해집니다.

```text
throughput <= min(header credits x payload, data credits x 16 bytes) / round trip
```

`link_cost.py`의 셋째 표가 이 식입니다. credit 수와 왕복 시간은 계산을 보여 주려고 고른 값입니다. 첫 행의 data credit 256개는 4 KB이므로, 왕복이 1 µs가 되면 7.20 GB/s 링크에서 4.10 GB/s밖에 못 냅니다. 둘째 행처럼 data credit을 1024개로 늘리면 2 µs까지 버팁니다.

셋째 행은 작은 쓰기의 함정입니다. 64바이트 쓰기는 data credit이 남아돌아도 header credit 32개에 먼저 걸립니다. TLP마다 header credit을 하나씩 쓰기 때문입니다. 작은 쓰기를 모아서 크게 보내면 빨라지는 이유가 TLP마다 붙는 24바이트의 낭비만은 아닌 셈입니다. replay buffer도 같은 식으로 속도를 묶습니다. ACK가 늦으면 사본을 지우지 못해 새 TLP를 받을 자리가 없습니다.

Linux의 표준 레지스터 정의(`pci_regs.h`)에는 남은 credit을 보여 주는 필드가 없습니다. 그래서 컨트롤러가 따로 내주는 신호를 봐야 합니다. AMD UltraScale+의 PCIe 블록은 `cfg_fc_sel`로 종류를 골라 수신·송신 credit을 읽게 합니다([PG213](https://www.amd.com/content/dam/xilinx/support/documents/ip_documentation/pcie4_uscale_plus/v1_3/pg213-pcie4-ultrascale-plus.pdf) v1.3, Table 30). FPGA를 쓰지 않는다면 payload 크기와 동시 요청 수를 바꿔 보며 간접적으로 확인합니다. 그 방법은 [Ch 17](/blog/embedded/hardware/pcie/chapter17-performance)에서 다룹니다.

흐름 제어 규칙을 어기면 `PCI_ERR_UNC_FCP`(Flow Control Protocol, 0x2000)가 켜집니다. 이름은 이 층의 것 같지만 Linux 로그에는 `Transaction Layer`로 찍힙니다. 링크가 갑자기 끊긴 `PCI_ERR_UNC_SURPDN`(Surprise Down, 0x20)도 같습니다. `aer.c`가 Uncorrectable 오류 중에서는 `DLP` 하나만 Data Link Layer로 분류하기 때문입니다. 로그의 `type=`만 보고 이 두 오류를 링크와 무관하다고 넘기면 안 됩니다.

## 이 층이 준비됐는지 보는 법: DLActive

지금까지는 링크가 이미 동작한다고 가정했습니다. 물리 링크가 올라오면 먼저 VC0의 credit을 `InitFC`로 교환하고, 이것이 끝나야 Data Link Layer가 준비된 상태인 DL_Active가 됩니다([US7698483B2](https://patents.google.com/patent/US7698483B2/en)). TLP는 그 뒤에 오갑니다. 이 상태는 Link Status의 Data Link Layer Link Active 비트(`PCI_EXP_LNKSTA_DLLLA`, 0x2000)로 보입니다. `lspci`는 `DLActive`로 씁니다. 엘리베이터의 "운행 중" 표시등처럼, 안에서 무슨 일이 일어나는지는 몰라도 탈 수 있는지는 알려 줍니다.

다만 모든 포트에 이 표시등이 있지는 않습니다. Link Capabilities의 `LLActRep`(Data Link Layer Link Active Reporting Capable, `PCI_EXP_LNKCAP_DLLLARC`)가 켜진 포트만 믿을 수 있습니다. 시리즈 VM의 세 포트를 비교합니다.

```bash
for port in 00:03.0 00:07.0 04:00.0; do
  echo "== $port"
  lspci -vv -s $port | grep -E "LLActRep|DLActive"
done
```

```text
== 00:03.0
			ClockPM- Surprise- LLActRep+ BwNot+ ASPMOptComp-
			TrErr- Train- SlotClk- DLActive+ BWMgmt- ABWMgmt-
== 00:07.0
			ClockPM- Surprise- LLActRep+ BwNot+ ASPMOptComp-
			TrErr- Train- SlotClk- DLActive- BWMgmt- ABWMgmt-
== 04:00.0
			ClockPM- Surprise- LLActRep- BwNot- ASPMOptComp-
			TrErr- Train- SlotClk- DLActive- BWMgmt- ABWMgmt-
```

NVMe가 달린 00:03.0은 `DLActive+`, 비어 있는 00:07.0은 `DLActive-`입니다. switch의 upstream port인 04:00.0도 `DLActive-`지만 `LLActRep-`이므로 링크 상태와 무관합니다. 이 포트를 거쳐 07:00.0을 읽고 있으니 링크는 분명히 살아 있습니다.

`DLActive+`가 알려 주는 것은 패킷을 주고받을 수 있다는 것까지입니다. 장치가 요청에 답하는지, 드라이버가 붙었는지, 데이터가 제대로 오가는지는 그다음 문제입니다.

Linux v6.12의 PCI core는 이 비트를 다음 판단에 씁니다. 이 밖에 여러 SoC의 host controller 드라이버와 mlx5 같은 장치 드라이버도 읽습니다.

| 위치 | 언제 읽나 |
|------|------|
| `pciehp_check_link_active()` (`hotplug/pciehp_hpc.c:235-248`) | hotplug slot의 장치가 링크를 올렸는지 볼 때 |
| `pcie_wait_for_link_status()` (`pci.c:4682-4701`) | 재훈련이나 reset 뒤 링크를 기다릴 때 |
| `pci_bridge_wait_for_secondary_bus()` (`pci.c:4933`) | 5 GT/s 이하 포트에서 reset 뒤 장치가 약 1초 동안 답하지 않을 때, 더 기다릴지 정하려고 |
| `pcie_failed_link_retrain()` (`quirks.c:99`, `121`) | 링크를 못 올리는 장치를 재훈련할 때([Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)) |

장치를 붙이고 뗄 때 이 비트가 바뀌는 모습은 [Ch 14](/blog/embedded/hardware/pcie/chapter14-linux-operations)에서 봅니다.

## Flit Mode에서 달라지는 것

64 GT/s와 함께 들어온 Flit Mode는 TLP와 DLLP를 따로 보내지 않고 256바이트 고정 크기의 묶음(Flit)에 함께 싣습니다. PCIe Flit의 크기 배분은 [Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#flit-mode--64-gts-이후의-큰-변화)에 있습니다. 이 장의 관점에서 달라지는 점은 **번호와 검사값이 TLP마다가 아니라 Flit마다 붙는다**는 것입니다.

PCIe 6.0의 Flit을 조금 바꿔 쓰는 CXL.io의 Flit은 공개된 해설 논문에 배치가 나와 있어 구조를 볼 수 있습니다. [An Introduction to the CXL Interconnect](https://arxiv.org/abs/2306.11227) 5.1절의 Standard 256B Flit은 앞에서부터 header 2바이트, TLP 236바이트, DLLP 4바이트입니다. 그 뒤의 CRC 8바이트는 header와 데이터를, FEC 6바이트는 CRC까지 지킵니다.

| 하는 일 | 지금까지 본 방식 | CXL.io 256B Flit |
|------|------|------|
| 번호 | TLP마다 12비트 | Flit마다 하나, Flit header 안 |
| 재전송 제어 | ACK·NAK DLLP | Flit header 안의 확인 응답과 재전송 요청 |
| 깨진 비트 | 버리고 재전송 | FEC로 먼저 고치고, CRC가 틀리면 재전송 |
| UpdateFC 등 | 독립된 DLLP | Flit 안의 DLLP 자리 4바이트 |

CXL.cache와 CXL.mem을 담는 Flit의 배치는 [CXL Internals Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 다룹니다.

AER이 남기는 Header Log, 곧 문제가 된 TLP의 header 기록도 Flit Mode에서는 길이가 달라집니다. 지금까지는 4 DW(16바이트)였습니다. Linux 6.15부터는 Flit Mode의 기록인지를 `PCI_ERR_CAP_TLP_LOG_FLIT`로, 길이를 `PCI_ERR_CAP_TLP_LOG_SIZE`로 확인해 최대 14 DW까지 읽습니다([v7.4-rc3 `tlp.c`](https://github.com/torvalds/linux/blob/v7.4-rc3/drivers/pci/pcie/tlp.c#L19-L34), 상한은 [`aer.h`](https://github.com/torvalds/linux/blob/v7.4-rc3/include/linux/aer.h#L23-L25)). 6.12 커널에는 두 정의가 없으므로, 로그의 `TLP Header:`에 나온 4 DW가 전부라고 생각하지 않아야 합니다.

## 자주 하는 실수

### "BadTLP가 찍힌 장치가 불량이다"

그 장치는 불량을 알아챈 쪽입니다. 나쁜 것은 그 장치로 들어오는 방향이고, 거기에는 상대의 송신기와 배선, 이 장치의 수신기가 모두 들어 있습니다. 카드를 바꾸기 전에 링크 양쪽의 카운터를 같은 시간 동안 비교합니다.

### "Correctable이니 무시해도 된다"

데이터와 평균 속도만 보면 맞는 말입니다. 그러나 늘어나는 `BadTLP`는 신호의 여유가 줄고 있다는 이른 경고입니다. `Rollover`나 Uncorrectable 오류가 나타나기 전에 추세를 잡으려면 카운터를 주기적으로 저장해 둡니다.

### "`lspci`에 오류 비트가 없으니 깨끗하다"

커널은 Correctable 상태 비트를 기록한 뒤 지웁니다. 반대로 `lspci`에 `BadTLP+`가 남아 있다면 커널이 처리하지 않은 오류입니다. `DevCtl`의 `CorrErr`가 꺼져 있는지, `CEMsk`(Correctable Error Mask)에서 그 비트가 가려져 있는지 봅니다. 둘 다 정상이면 위쪽 root port의 AER을 커널이 맡고 있는지 `dmesg`의 `AER: enabled with IRQ`로 확인합니다.

### "`DLActive-`면 링크가 죽었다"

`LLActRep-`인 포트에서는 아무 뜻이 없습니다. switch의 upstream port나 endpoint 대신, 링크 위쪽의 root port나 downstream port 가운데 `LLActRep+`인 곳에서 읽습니다. 시리즈 VM의 downstream port처럼 이 기능이 없으면 아래 장치가 응답하는지로 판단합니다.

### "credit은 TLP의 우선순위다"

credit은 받는 쪽에 남은 자리입니다. 같은 종류의 자리가 있으면 급하지 않은 TLP도 가고, 없으면 급한 TLP도 기다립니다.

## 정리

처음의 세 질문에 이렇게 답할 수 있습니다.

- **데이터가 깨졌나?** `BadTLP`와 `Timeout`만 있다면 재전송으로 회복했고 순서도 지켜졌습니다. 다만 LCRC가 지키는 것은 링크 구간뿐입니다.
- **느려지나?** 하루 수백 번으로 평균 속도는 거의 변하지 않습니다. 가장 늦은 요청의 지연과 `Rollover`를 봅니다. 카운터가 0인데 느리다면 credit이나 요청 방식을 의심합니다.
- **어느 배선인가?** `BadTLP`·`BadDLLP`가 찍힌 장치로 들어오는 방향입니다. `Timeout`만 있다면 배선보다 장치의 늦은 답과 ASPM을 먼저 확인합니다.
- **무엇으로 보나?** `lspci`의 상태 비트는 지워지므로 sysfs 카운터를 양쪽에서 읽습니다. 보고가 꺼진 장치의 0은 믿지 않습니다.

## 다음 편

[Ch 9: Physical Layer — LTSSM·Equalization·SerDes](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 한 층 더 내려갑니다. 방향을 찾은 다음에는 그 신호가 왜 나빠졌는지, `Rollover` 뒤의 재훈련에서 무슨 일이 일어나는지를 알아야 하기 때문입니다.

## 관련 항목

- [Ch 2: TLP](/blog/embedded/hardware/pcie/chapter02-tlp) — 재전송되는 패킷의 내용과 ECRC, Header Log
- [Ch 7: Error Handling](/blog/embedded/hardware/pcie/chapter07-error-handling) — 오류가 보고되는 조건과 Uncorrectable 오류의 복구
- [Ch 14: Linux Operations](/blog/embedded/hardware/pcie/chapter14-linux-operations) — hotplug에서 `DLActive`가 바뀌는 순간
- [Ch 17: Performance](/blog/embedded/hardware/pcie/chapter17-performance) — payload 크기와 동시 요청 수로 처리량 계산하기
- [CXL Internals Ch 9: Flit Format](/blog/embedded/hardware/cxl/chapter09-flit-format) — CXL.cachemem Flit의 배치와 재전송

## 참고 자료

- [Wikipedia, PCI Express: Data link layer](https://en.wikipedia.org/wiki/PCI_Express#Data_link_layer) — sequence number, LCRC, ACK·NAK, credit의 개요
- [cocotbext-pcie](https://github.com/alexforencich/cocotbext-pcie/tree/4befa5eb60f12bc7e1050509defbb9afc33a15a9)의 `dllp.py`, `port.py`, `tlp.py` — DLLP 종류와 크기, 중복 TLP 처리, credit 단위(재전송은 구현하지 않음)
- [Microchip PolarFire PCIe User Guide 1.2.4](https://onlinedocs.microchip.com/oxy/GUID-E54C85EF-C33B-4E1E-A006-276B04B0FF9B-en-US-12/GUID-288E0E11-8640-42F9-9944-D9C51D9E8128.html)와 [1.2.2](https://onlinedocs.microchip.com/oxy/GUID-E54C85EF-C33B-4E1E-A006-276B04B0FF9B-en-US-12/GUID-7247A543-6BFD-4E53-8216-34A07A2ABFDC.html) — replay buffer 크기, credit 종류와 무한 credit
- [US7734859B2](https://patents.google.com/patent/US7734859B2/en) — 타이머 만료 네 번 뒤의 재훈련
- [IJRASET 4권 12호, Design and Verification of ACK/NAK Protocol](https://www.ijraset.com/fileserve.php?FID=5888) — `REPLAY_NUM`이 세는 것
- [US7698483B2](https://patents.google.com/patent/US7698483B2/en) — credit 초기화와 DL_Active의 순서
- [Neugebauer 외, Understanding PCIe performance for end host networking](https://www.cl.cam.ac.uk/research/srg/netos/projects/pcie-bench/neugebauer2018understanding.pdf) — 쓰기 TLP마다 붙는 24바이트
- Linux v6.12: [`aer.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/aer.c), [`pci_regs.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/pci_regs.h), [AER 통계 ABI](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-pci-devices-aer_stats)

## 시리즈 자료 출처 안내

이 글의 소스 인용은 따로 적지 않으면 Linux v6.12와 QEMU 11.2.0 기준입니다. PCI Express Base Specification 본문은 인용하지 않으며, 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
