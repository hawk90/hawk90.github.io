---
title: "PROFINET IO 모델 — Controller·Device·Supervisor 역할 추적"
slug: "embedded/protocols/industrial-ethernet/chapter07-profinet-io"
date: 2026-05-13T09:07:00
updated: 2026-12-07T09:00:00+09:00
description: "프레임은 계속 오는데 PROFINET 연결이 끊기는 이유를 찾습니다. 장치를 찾아 AR을 맺는 단계부터 APDU status와 data hold까지 따라가고, 캡처에서 무시된 프레임과 그 이유를 찾는 스크립트를 만듭니다."
series: "Industrial Ethernet 심화"
seriesOrder: 7
tags: [profinet, profinet-io, dcp, rpc, mrp]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **PROFINET 연결을 지키는 것은 도착한 프레임이 아니라 받는 쪽이 인정한 프레임입니다.** 정한 시간 동안 인정한 프레임이 없으면, 캡처에 프레임이 가득해도 연결은 끊깁니다.

## 어떤 문제를 푸는가

PLC(Programmable Logic Controller)가 하루에 몇 번 IO 장치를 잃었다가 곧 다시 붙습니다. 케이블을 바꿔도 같습니다. 캡처를 보면 끊기기 직전까지 1 ms마다 프레임이 지나갑니다. 프레임이 왔는데 왜 연결이 끊겼을까요?

[앞 장](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet)에서는 이 프레임이 제시간에 도착하는 조건을 봤습니다. 이 장은 받는 쪽으로 넘어갑니다. 연결이 만들어지는 순서를 짧게 본 뒤, 받는 쪽이 프레임을 버리는 이유와 연결을 끊는 순간을 따라갑니다. 끝에는 캡처 파일에서 그 순간과 이유를 찾는 스크립트가 남습니다.

받는 쪽의 판단은 공개된 IO-Device 스택 [p-net v1.0.4](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/README.md)의 소스에서, 개념은 PI(PROFIBUS & PROFINET International)의 [PROFINET System Description 2018](https://www.profibus.de/fileadmin/media/downloadsection/technical_description_%26_books/PROFINET_System_Description_engl_2018_Update.pdf)에서 가져왔습니다. 캡처는 파이썬으로 만든 합성 프레임입니다. 실제 PLC와 연결해 시험하지는 않았습니다.

## 연결이 만들어지기까지

### DCP: 이름으로 장치를 찾는다

새 장치에는 이름도 IP도 없습니다. 그래서 IP 없이 이더넷 프레임만으로 찾습니다. 이 일을 하는 프로토콜이 DCP(Discovery and basic Configuration Protocol)입니다.

![DCP의 순서. 모든 장치에 Identify를 보내면 장치가 MAC 주소와 이름으로 답한다. 이어서 이름을 정하고 IP를 정하며, 장치는 각각 ACK로 답한다](/images/blog/industrial-ethernet/diagrams/ch07-dcp-discovery-seq.svg)

DCP와 주기 데이터는 EtherType이 `0x8892`로 같고 FrameID로 구별합니다.

| 메시지 | FrameID |
|---|---|
| Hello | `0xFEFC` |
| Get·Set | `0xFEFD` |
| Identify 요청 | `0xFEFE` |
| Identify 응답 | `0xFEFF` |

값은 p-net의 [`pf_dcp.c:65-68`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_dcp.c#L65-L68)에 있습니다. 한 이름에 두 장치가 답하면 이름이 겹친 것입니다. 연결을 보기 전에 이것부터 고칩니다.

### AR과 CR: 무엇을 얼마나 자주 보낼지 정한다

PROFINET에는 세 역할이 있습니다. IO-Controller는 보통 PLC이고, IO-Device는 센서와 액추에이터가 달린 장치이며, IO-Supervisor는 시운전과 진단에 쓰는 PC나 HMI입니다. 출력은 Controller가, 입력은 Device가 보내므로 두 방향은 따로 끊길 수 있습니다.

PLC는 찾은 장치와 AR(Application Relation)이라는 연결을 맺습니다. 그 안에 성격이 다른 통신 관계 CR(Communication Relation)이 들어갑니다. AR이 계약서라면 CR은 조항입니다.

| 관계 | 나르는 것 | 끊기면 |
|---|---|---|
| IO data CR(IOCR) | 주기 입력과 출력. 확인 응답 없음 | AR이 끊김. 이 글의 주제 |
| Record data CR | 파라미터와 식별 정보. UDP 위의 RPC로 읽고 씀. p-net은 34964번 포트에서 받음 | 그 요청이 실패함 |
| Alarm CR | 진단 사건과 확인 응답 | 사건을 전하지 못함 |

![AR을 맺는 순서. Controller가 1번 Connect로 IOCR과 예상 모듈을 보내고 2번 응답을 받는다. 3번에서 서브모듈마다 파라미터를 쓰고 4번 DControl로 끝을 알리면, Device가 5번 CControl로 준비를 알린다](/images/blog/industrial-ethernet/diagrams/ch07-ar-connect-seq.svg)

한 장치를 여러 Controller가 쓰기도 합니다. **Shared device**는 Controller마다 *다른* 모듈을 맡는 방식이고, **Shared input**은 여러 Controller가 *같은 입력*을 함께 읽는 방식입니다. 둘 다 선택 기능이라, 제조사가 장치의 기능을 적어 주는 GSD(General Station Description) 파일에서 지원 여부를 확인합니다. AR은 Controller마다 따로 있으니, 캡처에서도 어느 Controller와의 연결인지부터 가립니다.

연결이 아예 만들어지지 않는다면 그림의 몇 번에서 멈췄는지 봅니다. 2번의 응답이 오류면 IOCR의 값이나 블록 형식이 거부된 것입니다. 꽂힌 모듈이 설정과 다르면 p-net은 연결을 받아들이되 응답의 ModuleDiffBlock에 차이를 적습니다. 5번 CControl은 장치가 준비됐다는 뜻이라 Application Ready라고도 부릅니다. 이것이 없으면 3번 쓰기의 응답과 장치 프로그램의 준비 단계를 봅니다.

연결된 **뒤에** 끊긴다면 1번의 IOCR에 적힌 숫자가 필요합니다. Wireshark에서 `pn_io.data_hold_factor`로 거르면 Connect 요청이 나옵니다. `IOCRBlockReq`를 펼쳐 방향마다 다음 값을 적습니다.

| 필드 | 뜻 |
|---|---|
| `FrameID` | 이 방향의 주기 프레임 번호. 요청의 출력 쪽이 `0xffff`면 장치가 정하므로 응답에서 읽음 |
| `SendClockFactor`, `ReductionRatio` | 둘을 곱한 값에 31.25 μs를 곱하면 갱신 주기 |
| `DataHoldFactor` | 갱신 주기 몇 번까지 기다릴지 |
| `DataLength` | IO 데이터 길이 |

캡처가 연결된 뒤에 시작했다면 Connect가 없습니다. 엔지니어링 도구의 설정에서 갱신 주기와 감시 시간을 찾습니다.

## IOCR: 주기와 APDU status 읽기

주기 프레임에서 IO 데이터 뒤에는 4바이트의 상태가 붙습니다. APDU(Application Protocol Data Unit) status라고 부릅니다.

| 바이트 | 이름 | 정상 값 |
|---|---|---|
| 0~1 | CycleCounter | 프레임마다 일정하게 늘어남 |
| 2 | DataStatus | `0x35` |
| 3 | TransferStatus | `0x00` |

### DataStatus는 비트마다 뜻이 다르다

`0x35`에서 비트가 하나씩 꺼졌을 때 p-net이 하는 일입니다. 비트의 뜻은 [`pnet_api.h:473-493`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/include/pnet_api.h#L473-L493)에 있습니다.

| 값 | 꺼진 비트 | 연결 | 데이터 |
|---|---|---|---|
| `0x31` | bit 2 DataValid | 이 프레임은 연결을 지키지 못함 | 버림 |
| `0x25` | bit 4 ProviderState | 유지 | 보내는 쪽이 정지 상태. 프로그램이 판단해야 함 |
| `0x15` | bit 5 StationProblemIndicator | 유지 | 진단할 문제가 있음. alarm을 확인 |

비트 0과 1은 이중화 상태, 비트 7은 이 바이트를 평가하지 말라는 표시입니다. StationProblemIndicator는 이름과 반대로 1이 정상입니다. `0x25`와 `0x15`에서는 연결이 끊기지 않으므로, 연결됐다는 표시만 보고 입력을 써도 된다고 판단하면 안 됩니다. IO 데이터 안에는 서브모듈마다 상태 바이트가 또 있습니다. p-net에서 좋음은 `0x80`입니다.

### CycleCounter는 프레임 번호가 아니다

CycleCounter는 31.25 μs마다 1씩 느는 시계입니다. 갱신 주기가 1 ms면 프레임마다 32씩 늘고, 65535를 넘으면 0으로 돌아갑니다. 돌아가는 것은 정상입니다.

받는 쪽은 새 값에서 이전 값을 16비트로 뺀 차이가 1~61440이면 새 프레임으로 인정합니다([`pf_cpm.c:181-193`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_cpm.c#L181-L193)). 0이면 같은 프레임이 다시 온 것이고, 61440보다 크면 과거의 프레임으로 봅니다.

그래서 보내는 쪽 프로그램이 카운터를 다시 초기화해 값이 조금 뒤로 가면 멀쩡한 데이터가 버려집니다. 카운터가 이전 값을 따라잡을 때까지 계속됩니다.

## Data hold: 끊는 순간은 언제인가

받는 쪽은 갱신 주기마다 카운터를 하나 올리고, 프레임을 인정할 때마다 0으로 되돌립니다. 카운터가 `DataHoldFactor`에 이른 뒤 타이머가 한 번 더 돌면 AR을 끊습니다. p-net이 남기는 이유는 `CONSUMER_DHT_EXPIRED`입니다([`pf_cpm_driver_sw.c:62-83`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_cpm_driver_sw.c#L62-L83)).

![갱신 주기 1 ms, DataHoldFactor 3의 예. 유효 프레임은 카운터를 0으로 되돌린다. 무효 프레임이 이어지면 카운터가 1, 2, 3으로 늘고 다음 타이머에서 연결을 끊는다. 마지막 유효 프레임에서 3~4 ms 뒤다](/images/blog/industrial-ethernet/diagrams/ch07-data-hold.svg)

그림의 무효 프레임은 모두 제때 도착했습니다. 그래도 카운터를 되돌리지 못합니다. p-net이 프레임을 인정하지 않는 조건은 이렇습니다([`pf_cpm_driver_sw.c:330-382`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_cpm_driver_sw.c#L330-L382)).

| 버리는 이유 | 먼저 의심할 곳 |
|---|---|
| DataValid가 0 | 보내는 쪽 프로그램이 데이터를 준비하지 못함 |
| CycleCounter가 새 값이 아님 | 보내는 쪽이 카운터를 초기화함, 같은 버퍼를 반복해서 보냄 |
| 길이가 설정과 다름 | 양쪽의 IO 설정이 다름 |
| TransferStatus가 0이 아님 | 프레임에 오류 표시가 붙음 |

보낸 장치의 MAC 주소도 연결할 때의 상대와 같아야 합니다.

## 캡처에서 끊긴 이유 찾기

프레임 수백만 개에서 이 순간을 눈으로 찾기는 어렵습니다. 의심하는 이유가 하나라면 Wireshark 필터 `pn_rt.ds_valid == 0`이나 `pn_rt.transfer_status != 0`이 가장 빠릅니다. 여러 이유와 시간을 함께 보려면 `rtwatch.py`를 씁니다. 위의 조건으로 인정한 프레임 사이의 간격을 재고, 처음으로 한도를 넘은 곳에서 멈춥니다.

<details>
<summary>rtwatch.py</summary>

```python title="rtwatch.py"
#!/usr/bin/env python3
"""Find why a PROFINET consumer drops a connection although frames arrive.

Usage: python3 rtwatch.py CAPTURE SRC_MAC FRAME_ID SCF RR HOLD_FACTOR DATA_LENGTH
The last four come from IOCRBlockReq in the Connect request.
"""
import collections
import struct
import sys


def packets(path):
    with open(path, "rb") as f:
        raw = f.read()
    formats = {b"\xd4\xc3\xb2\xa1": ("<", 1000), b"\xa1\xb2\xc3\xd4": (">", 1000),
               b"\x4d\x3c\xb2\xa1": ("<", 1), b"\xa1\xb2\x3c\x4d": (">", 1)}
    if raw[:4] not in formats:
        sys.exit("not a pcap file: save the capture as pcap, not pcapng")
    end, unit = formats[raw[:4]]
    if struct.unpack_from(end + "I", raw, 20)[0] & 0xFFFF != 1:
        sys.exit("not an Ethernet capture")
    pos = 24
    while pos + 16 <= len(raw):
        sec, frac, size, _ = struct.unpack_from(end + "IIII", raw, pos)
        yield sec * 10**9 + frac * unit, raw[pos + 16:pos + 16 + size]
        pos += 16 + size


def refused(body, length, previous):
    """Reason why the consumer ignores this frame, or None"""
    if len(body) != length + 4:
        return "wrong length"
    counter, status, transfer = struct.unpack(">HBB", body[-4:])
    if transfer:
        return "TransferStatus not 0"
    if not status & 0x04:
        return "DataValid=0"
    if previous is not None and not 1 <= (counter - previous) & 0xFFFF <= 61440:
        return "CycleCounter not newer"
    return None


def main():
    path, mac, frame_id = sys.argv[1], bytes.fromhex(sys.argv[2].replace(":", "")), int(sys.argv[3], 0)
    scf, rr, factor, length = map(int, sys.argv[4:8])
    period = 31250 * scf * rr                               # ns
    good = counter = first = None
    end = seen = 0
    since = collections.Counter()                           # ignored since the last good frame

    def expired(now):
        if good is None or now - good <= factor * period:
            return
        sure = now - good >= (factor + 1) * period
        print(f"{'EXPIRES' if sure else 'MAY EXPIRE'}: no usable frame for {(now - good) / 1e6:.3f} ms"
              f" after t={(good - first) / 1e6:.3f} ms")
        print(f"  frames that arrived but were ignored: {dict(since) or 'none'}")
        sys.exit(1)

    for end, raw in packets(path):
        first = end if first is None else first
        at = 12
        while raw[at:at + 2] == b"\x81\x00":                # VLAN tag
            at += 4
        if raw[6:12] != mac or raw[at:at + 4] != struct.pack(">HH", 0x8892, frame_id):
            continue
        seen += 1
        why = refused(raw[at + 4:], length, counter)
        if why:
            since[why] += 1
            continue
        expired(end)
        good, counter = end, int.from_bytes(raw[-4:-2], "big")
        since.clear()
    if good is None:
        sys.exit(f"no usable frame: {seen} matched, ignored: {dict(since)}")
    expired(end)
    print(f"holds: {seen} frames, limit {factor * period / 1e6:g} ms, last usable frame"
          f" {(end - good) / 1e6:.3f} ms before the end of the capture")


main()
```

</details>

연습할 캡처는 `mkcap.py`로 만듭니다. 1 ms 간격의 프레임 300개에서 100번부터 한 가지씩 바꾼 파일 일곱 개입니다.

<details>
<summary>mkcap.py</summary>

```python title="mkcap.py"
#!/usr/bin/env python3
"""Write synthetic PROFINET RT captures. Usage: python3 mkcap.py DIR"""
import os
import struct
import sys

SRC = bytes.fromhex("020000000001")
DST = bytes.fromhex("020000000002")
STEP = 32                                       # send clock factor 32 x reduction ratio 1


def frame(counter, status=0x35, transfer=0, data=40):
    body = bytes(data) + struct.pack(">HBB", counter & 0xFFFF, status, transfer)
    return DST + SRC + struct.pack(">HH", 0x8892, 0xC000) + body


def write(path, frames):
    with open(path, "wb") as f:
        f.write(struct.pack("<IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 65535, 1))
        for us, raw in frames:
            f.write(struct.pack("<IIII", us // 1000000, us % 1000000, len(raw), len(raw)) + raw)


def case(name, change):
    """300 frames, one per 1 ms; change(i) edits frame i or drops it with None"""
    frames = []
    for i in range(300):
        args = change(i)
        if args is not None:
            frames.append((i * 1000, frame(**{"counter": 65000 + i * STEP, **args})))
    write(f"{out}/{name}.pcap", frames)


out = sys.argv[1]
os.makedirs(out, exist_ok=True)
case("good", lambda i: {})
case("lost2", lambda i: None if i in (100, 101) else {})
case("lost3", lambda i: None if i in (100, 101, 102) else {})
case("ring", lambda i: None if 100 <= i < 250 else {})
case("invalid", lambda i: {"status": 0x31} if 100 <= i < 110 else {})
case("frozen", lambda i: {"counter": 65000 + 99 * STEP} if i >= 100 else {})
case("restart", lambda i: {"counter": 65000 + (i - 60) * STEP} if i >= 100 else {})
```

</details>

```bash
python3 mkcap.py cap
for c in good lost2 lost3 ring invalid frozen restart; do
  echo "== $c"
  python3 rtwatch.py cap/$c.pcap 02:00:00:00:00:01 0xc000 32 1 3 40
done
```

```text
== good
holds: 300 frames, limit 3 ms, last usable frame 0.000 ms before the end of the capture
== lost2
holds: 298 frames, limit 3 ms, last usable frame 0.000 ms before the end of the capture
== lost3
EXPIRES: no usable frame for 4.000 ms after t=99.000 ms
  frames that arrived but were ignored: none
== ring
EXPIRES: no usable frame for 151.000 ms after t=99.000 ms
  frames that arrived but were ignored: none
== invalid
EXPIRES: no usable frame for 11.000 ms after t=99.000 ms
  frames that arrived but were ignored: {'DataValid=0': 10}
== frozen
EXPIRES: no usable frame for 200.000 ms after t=99.000 ms
  frames that arrived but were ignored: {'CycleCounter not newer': 200}
== restart
EXPIRES: no usable frame for 61.000 ms after t=99.000 ms
  frames that arrived but were ignored: {'CycleCounter not newer': 60}
```

인자 `32 1 3 40`은 SendClockFactor, ReductionRatio, DataHoldFactor, DataLength입니다.

- `lost2`와 `lost3`을 비교하면 factor 3의 뜻이 보입니다. 연속으로 두 개를 잃어도 버티고, 세 개를 잃으면 끊깁니다.
- `lost3`과 `ring`은 무시한 프레임이 `none`입니다. 인자로 준 MAC 주소와 FrameID를 가진 프레임이 이 지점까지 오지 않았다는 뜻입니다. 둘 중 하나라도 다르면 세지 않으므로 인자부터 다시 확인합니다. 중간에서 잃었을 수도, 보내는 장치가 멈췄을 수도, 연결이 먼저 끝나 더 보내지 않았을 수도 있습니다. 같은 캡처 파일에서 두 방향의 `after t=`를 비교해 **먼저 멈춘 쪽**부터 봅니다. 한쪽이 연결을 끊으면 반대 방향의 프레임도 곧 멈추기 때문입니다. 그다음 보내는 쪽 가까이에서도 캡처합니다. 거기에 프레임이 있으면 케이블과 스위치를, 없으면 보내는 장치를 봅니다.
- `invalid`, `frozen`, `restart`는 프레임이 도착했는데도 끊깁니다. 앞의 문제와 같은 모양입니다. 케이블을 바꿔도 나아지지 않고, **보내는 장치의 프로그램**을 봐야 합니다.
- 무시한 수가 끊긴 동안 와야 할 프레임 수와 비슷한지도 봅니다. 4 ms가 비었는데 `CycleCounter not newer`가 1뿐이라면, 스위치의 미러 포트가 같은 프레임을 두 번 넘긴 것일 수 있습니다. 이때 원인은 잃은 프레임입니다.

같은 캡처를 p-net 소스에서 떼어 낸 타이머 함수와 수신 함수에 넣어 비교했습니다. 그 함수들이 부르는 주변 기능은 빈 함수로 대신했습니다. 일곱 파일 모두 판정이 같았고, 끊긴 다섯 파일에서는 마지막 유효 프레임에서 3~4 ms 뒤에 연결을 끊었습니다.

### 실제 캡처에 쓸 때

`rtwatch.py`는 pcap만 읽습니다. Wireshark의 기본 형식인 pcapng는 먼저 바꿉니다.

```bash
editcap -F pcap field.pcapng field.pcap
```

- **두 방향을 따로 돌립니다.** 장치가 보내는 입력과 PLC가 보내는 출력은 FrameID와 MAC 주소가 다르고, 각각 끊길 수 있습니다.
- **받는 쪽 가까이에서 캡처합니다.** 보내는 쪽에서 잡으면 중간에 잃은 프레임이 있는 것처럼 보입니다.
- **모두 `wrong length`면** DataLength를 확인합니다. 캡처 장비가 이더넷 FCS 4바이트까지 저장했을 때도 이렇게 나옵니다.
- **`MAY EXPIRE`는** 간격이 한도와 한 주기 더 긴 시간 사이라는 뜻입니다. 타이머가 도는 시점에 따라 끊길 수도, 버틸 수도 있습니다.
- **`holds`인데 끊겼다면** 이 방향의 data hold가 원인이 아닙니다. 반대 방향을 보고, 그다음 PLC 진단에 남은 끊김 이유를 봅니다.

이 판정은 p-net의 규칙입니다. PLC처럼 다른 스택이 받는 방향에서는 한 주기 정도 차이가 날 수 있으므로, 경계에 걸린 결과는 그 장비의 진단과 함께 봅니다.

## Record와 alarm으로 더 알아내기

장치가 스스로 아는 정보는 주기 데이터 밖에 있습니다. Record는 필요할 때 읽습니다. 그중 I&M(Identification & Maintenance)은 장치를 식별하는 기록입니다. 모든 장치가 지원하는 IM0(index `0xAFF0`)에서 하드웨어와 펌웨어 버전을 읽어, 문제가 특정 버전에서만 나는지 비교합니다. IM4(`0xAFF4`)는 안전 통신 PROFIsafe의 서명에 씁니다.

Alarm은 장치가 먼저 알립니다. 우선순위가 높은 것은 FrameID `0xFC01`, 낮은 것은 `0xFE01`입니다([`pf_alarm.c:75-76`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_alarm.c#L75-L76)). `0x15`처럼 StationProblemIndicator가 0이 된 시각 근처의 alarm을 찾으면 문제가 난 모듈을 좁힐 수 있습니다.

## MRP와 MRPD: 복구 시간을 해석하기

`ring` 파일은 링에서 케이블이 끊긴 상황을 흉내 냈습니다. 망을 고리로 이으면 한 곳이 끊겨도 반대쪽으로 돌아갈 수 있지만, 길을 바꾸는 동안 프레임이 멈춥니다. System Description 6.7절은 두 방식을 설명합니다.

| 방식 | 동작 | 멈추는 시간 |
|---|---|---|
| MRP(Media Redundancy Protocol) | 관리자 하나가 링을 감시하다 길을 바꿈 | 보통 200 ms 미만 |
| MRPD(Media Redundancy for Planned Duplication) | IRT 데이터를 양방향으로 미리 보냄 | 길을 바꾸며 기다리지 않음 |

150 ms를 멈춘 `ring`은 factor 3에서 끊겼습니다. 주기는 그대로 두고 DataHoldFactor만 200으로 늘려 봅니다.

```bash
python3 rtwatch.py cap/ring.pcap 02:00:00:00:00:01 0xc000 32 1 200 40
```

```text
holds: 150 frames, limit 200 ms, last usable frame 0.000 ms before the end of the capture
```

이제 버팁니다. 대신 장치가 정말 고장 났을 때도 200 ms 동안 모릅니다. 그래서 두 질문으로 정합니다.

1. **그 시간 동안 마지막 값으로 움직여도 됩니까?** 안 된다면 늘리지 않습니다. 링이 끊기면 멈추는 것이 맞고, 멈출 수 없는 축에는 IRT와 MRPD를 씁니다.
2. **실제 재구성 시간을 쟀습니까?** 200 ms는 상한이 아니라 보통의 값입니다. 설치한 링에서 케이블을 뽑아 재고 여유를 더합니다.

늘릴 수 있는 폭에도 끝이 있습니다. p-net은 갱신 주기와 factor를 곱한 값이 1.92초를 넘으면 Connect를 거부합니다([`pf_cmdev.c:3238-3251`](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/device/pf_cmdev.c#L3238-L3251)). 또 p-net v1.0.4는 MRP를 지원하지 않으므로, 링에 넣을 장치라면 스택과 스위치의 지원부터 확인합니다.

> ⚠️ 링 시험은 설비를 멈출 수 있습니다. 축과 액추에이터를 안전한 상태로 둔 뒤 케이블을 뽑습니다. data hold는 통신이 끊긴 것을 알아채는 감시이지 안전 기능이 아닙니다. 연결이 끊긴 뒤 출력이 어떤 값이 되는지 장치 설명서에서 확인하고, 케이블을 뽑았을 때 그대로인지 봅니다.

## 정리

- 연결이 만들어지지 않으면 DCP의 이름, Connect 응답, ModuleDiffBlock, Application Ready 순서로 봅니다.
- 연결된 뒤 끊기면 IOCR의 갱신 주기와 DataHoldFactor를 먼저 적습니다. p-net은 마지막으로 인정한 프레임에서 factor번과 factor+1번 주기 사이에 끊습니다.
- 두 방향 가운데 먼저 멈춘 쪽을 봅니다. 프레임이 왔는데 거의 모두 무시됐으면 보내는 장치를 봅니다. 오지 않았으면 전달 경로와, 보내는 장치가 멈췄는지를 확인합니다.
- DataStatus가 `0x25`나 `0x15`면 연결은 유지되지만 데이터를 그대로 믿으면 안 됩니다.
- factor를 늘리면 링 복구를 버티는 대신 고장을 늦게 압니다. 마지막 값으로 움직여도 되는 시간이 기준입니다.

다음 [Ch 8: TSN](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn)에서는 이런 주기 통신을 IEEE 802.1 표준 기능으로 만드는 방법을 봅니다.

## 관련 항목

- [Ch 6: PROFINET](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet) — 프레임이 늦거나 사라지는 이유를 전송 쪽에서 찾을 때
- [Ch 5: EtherCAT Master](/blog/embedded/protocols/industrial-ethernet/chapter05-ethercat-master) — 한 프레임이 모든 장치를 도는 방식에서는 끊김을 어떻게 아는지
- [Ch 12: 프로토콜 비교](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) — 링 복구와 감시 방식을 다른 프로토콜과 견줄 때
