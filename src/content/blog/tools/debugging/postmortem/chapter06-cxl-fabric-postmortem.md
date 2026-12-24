---
title: "CXL Fabric Postmortem — 분산 디바이스·Multi-Host Pool 장애 추적"
slug: "tools/debugging/postmortem/chapter06-cxl-fabric-postmortem"
date: 2026-06-18T09:08:00
description: "같은 CXL 메모리 장치를 쓰던 두 host가 40초 차이로 멈췄습니다. 주소와 시계를 한 축으로 옮겨 장치 불량·링크 단절·넘겨주기 순서 가운데 원인을 가려냅니다."
series: "Postmortem Debugging"
seriesOrder: 6
tags: [cxl, fabric, postmortem, multi-host, pooling, fabric-manager]
draft: false
topics: ["tools", "tools/debugging"]
---

## 두 host가 40초 차이로 멈췄습니다

CXL(Compute Express Link)은 CPU가 PCIe(Peripheral Component Interconnect Express) 슬롯에 꽂힌 장치의 메모리를 자기 메모리처럼 읽고 쓰게 하는 연결입니다. 가운데에 스위치를 두면 서버 여러 대가 메모리 장치를 나누어 쓸 수 있습니다. 이렇게 이어진 전체를 fabric이라고 합니다.

서버 두 대가 CXL 스위치 뒤의 메모리 장치 두 개를 함께 쓰고 있었습니다. 운영자는 host A가 쓰던 16 MB짜리 메모리 묶음 두 개를 host B로 넘겼습니다. 곧 host A가 멈췄고, 약 40초 뒤에는 host B도 멈췄습니다. 메모리에서 읽은 레코드가 자기 것이 아니어서, 프로그램이 일부러 커널을 세운 것입니다.

가장 먼저 떠오르는 의심은 셋입니다.

- 두 host가 함께 쓰는 **메모리 장치가 불량**이다.
- host와 장치 사이의 **링크가 끊겼다**.
- 메모리를 **넘겨주는 순서가 틀렸다**.

[Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)처럼 한 host의 메모리 덤프(vmcore)를 열어도 셋을 가리기 어렵습니다. 덤프에는 그 host의 커널이 본 것만 있습니다. 다른 host가 무엇을 썼는지, 누가 언제 메모리를 넘겼는지는 덤프 밖에 있습니다. 교차로 사고에서 차 한 대의 블랙박스만 보는 것과 같습니다. 상대 차의 블랙박스와 신호등 기록까지 모으고, 서로 다른 시계를 맞춰야 누가 먼저 움직였는지 알 수 있습니다.

이 글에서는 네 곳의 기록을 모아 주소를 맞추고, 시계를 맞춘 다음, 세 의심을 하나씩 기록에 대어 봅니다.

## 네 곳의 기록

메모리를 나누어 주는 일은 FM(Fabric Manager)이 합니다. CXL 컨소시엄은 FM을 [시스템을 구성하고 자원을 나누어 주는 로직](https://computeexpresslink.org/blog/cxl-fabric-management-1089/)으로 설명합니다. host에서 도는 프로그램일 수도 있고, 서버 관리용 BMC(Baseboard Management Controller)나 스위치의 펌웨어일 수도 있습니다. FM이 그 위의 관리 시스템과 어떻게 주고받는지는 [CXL이 정하는 범위 밖](https://computeexpresslink.org/blog/questions-from-the-introduction-to-the-compute-express-link-cxl-fabric-manager-webinar-1152/)입니다. 그래서 FM 로그가 어디에 어떤 모양으로 남는지는 **쓰는 제품의 문서에서 찾아야 합니다.**

장치 하나를 여러 host에 나눌 때 host마다 보이는 몫을 LD(Logical Device)라고 부릅니다. 이 사건에서 host A는 LD0, host B는 LD1입니다.

| 기록 | 답해 주는 질문 | 이 글의 자료 |
| --- | --- | --- |
| host A의 커널 로그 | A는 언제, 어느 주소에서 무엇을 보고 멈췄나 | 실제 출력 |
| host B의 커널 로그 | B는 언제, 어느 주소에서 무엇을 보고 멈췄나 | 실제 출력 |
| 장치의 이벤트 레코드 | 장치가 스스로 오류를 보고했나 | 실제 출력. 오류는 QEMU로 주입 |
| FM 로그 | 메모리를 누구에게서 떼어 누구에게 붙였나 | **합성**. 시각은 실험 스크립트가 그 단계에서 잰 값 |

장애는 QEMU 11.2.0에서 재현했습니다. x86-64 가상 머신 두 대(Debian 13, Linux 6.12)가 같은 파일 두 개를 CXL 메모리로 씁니다. 그래서 한 host가 쓴 바이트가 다른 host에 실제로 보입니다. Ch 5의 arm64 커널에서는 사용자 공간에서 만든 region을 commit할 수 없어서 이번에는 x86-64를 씁니다.

FM이 메모리를 붙이고 떼는 부분은 실행하지 못했습니다. QEMU 11.2.0에는 host 하나에 용량을 붙이고 떼는 [시험용 명령](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L533)이 있지만, 장치 모델은 [연결된 host를 하나로 고정해](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L3987) 두었고 [구간을 직접 지정하는 방식만](https://github.com/qemu/qemu/blob/v11.2.0/hw/mem/cxl_type3.c#L2450-L2470) 받습니다. Linux 6.12의 CXL 드라이버에도 이렇게 붙는 용량을 처리하는 코드가 없습니다. 그래서 FM 로그의 줄은 QEMU 소스에 있는 명령 번호와 필드로 만들었습니다. 실제 제품의 로그가 아니며, 결론이 이 줄에 기댈 때는 그 자리에서 밝히겠습니다.

<details>
<summary>두 host가 메모리를 함께 쓰게 한 QEMU 옵션</summary>

먼저 파일 두 개를 만듭니다. host B가 128 MB 뒤부터 256 MB를 쓰므로 384 MB가 필요합니다.

```bash
truncate -s 384M dev0.raw dev1.raw
```

아래는 host A의 CXL 부분이고, host B는 `offset=134217728`(128 MB)만 다릅니다. 장치가 자기 메모리에 매긴 주소로 말하면 B의 `0x2000000`과 A의 `0xa000000`이 파일의 같은 자리가 됩니다.

```bash
qemu-system-x86_64 -M q35,cxl=on -m 2g,maxmem=8g,slots=4 -smp 2 \
  -accel tcg,thread=multi -cpu max,-hypervisor \
  -object memory-backend-file,id=v0,share=on,mem-path=dev0.raw,size=256M,offset=0 \
  -object memory-backend-file,id=v1,share=on,mem-path=dev1.raw,size=256M,offset=0 \
  -device pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1 \
  -device cxl-rp,port=0,bus=cxl.1,id=rp0,chassis=0,slot=2 \
  -device cxl-upstream,bus=rp0,id=us0 \
  -device cxl-downstream,port=0,bus=us0,id=dp0,chassis=0,slot=4 \
  -device cxl-downstream,port=1,bus=us0,id=dp1,chassis=0,slot=5 \
  -device cxl-type3,bus=dp0,volatile-memdev=v0,id=dev0,sn=0x10 \
  -device cxl-type3,bus=dp1,volatile-memdev=v1,id=dev1,sn=0x11 \
  -M cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G
```

부팅 디스크와 콘솔 옵션은 뺐습니다. 게스트에서는 `cxl create-region -m -d decoder0.0 -t ram -w 2 -g 256 mem0 mem1`로 region을 만듭니다. 장치 순서는 일련번호를 보고 정합니다.

`-hypervisor`는 커널이 가상 머신임을 모르게 합니다. Linux 6.12의 x86 코드는 가상 머신이라고 판단하면 [CPU 캐시를 한꺼번에 비우는 기능을 쓸 수 없다고 답하고](https://github.com/torvalds/linux/blob/v6.12/arch/x86/mm/pat/set_memory.c#L353-L356), 그러면 CXL region을 켜지 못합니다.

</details>

### host 로그

host마다 `kvd`라는 작은 저장 프로그램이 돕니다. 256바이트 레코드 64개를 CXL 메모리에 두고, 레코드마다 주인 이름, 일련번호(`seq`), CRC(Cyclic Redundancy Check, 오류 검사값)를 적습니다. 64개를 다 채우면 `start` 줄을 남깁니다. 그리고 가끔 전부 읽어 봅니다. CRC가 틀리거나 주인이 자기가 아니면 앞의 세 개와 전체 개수를 로그에 남기고 커널을 세웁니다. A는 계속 쓰면서 2초마다 검사하고, B는 처음에 64개를 채운 뒤 40초마다 검사만 합니다.

`hpa=`는 그 host가 쓰는 메모리 주소이고, `clockmark` 줄은 나중에 시계를 맞추려고 남긴 표시입니다. 아래는 콘솔 출력에서 필요한 줄만 고른 것입니다. A가 멈추기 전까지 2초마다 남긴 `kvd: scan ok`와 커널의 호출 스택은 뺐습니다.

```text title="handover/a.log"
[   63.407649] clockmark 1 date=1797959731.804117000
[   63.573132] kvd: start owner=A hpa=0x3a4000000 slots=64
[   75.457261] clockmark 2 date=1797959743.854761000
[   77.635120] kvd: bad record hpa=0x3a4000000 owner=B seq=1 crc=ok
[   77.636080] kvd: bad record hpa=0x3a4000100 owner=B seq=0 crc=ok
[   77.636604] kvd: bad record hpa=0x3a4000200 owner=B seq=3 crc=ok
[   77.637317] kvd: 58 of 64 records are not mine, stopping
[   77.840479] Kernel panic - not syncing: sysrq triggered crash
```

```text title="handover/b.log"
[   63.442091] clockmark 1 date=1797959700.723423000
[   75.486123] clockmark 2 date=1797959712.769432000
[   77.287565] kvd: start owner=B hpa=0x394000000 slots=64
[   89.931854] clockmark 3 date=1797959727.212305000
[  117.322572] kvd: bad record hpa=0x394000a00 owner=A seq=331 crc=ok
[  117.323557] kvd: bad record hpa=0x394000c00 owner=A seq=333 crc=ok
[  117.324018] kvd: bad record hpa=0x394000d00 owner=A seq=332 crc=ok
[  117.324440] kvd: 6 of 64 records are not mine, stopping
[  117.529352] Kernel panic - not syncing: sysrq triggered crash
```

두 로그의 `bad record`를 봅니다. A의 메모리에서는 B의 레코드가, B의 메모리에서는 A의 레코드가 나왔습니다. 게다가 `crc=ok`입니다. 깨진 데이터가 아니라 **온전한 남의 데이터**입니다.

개수도 맞아떨어집니다. B가 64개를 모두 덮어썼는데, A가 본 남의 레코드는 58개이고 B가 본 남의 레코드는 6개입니다. B가 덮어쓴 뒤에도 A가 6개를 더 썼다는 뜻입니다.

### FM 로그

실행 중에 용량을 붙이고 떼는 장치를 DCD(Dynamic Capacity Device)라고 합니다. FM은 이런 장치에 번호가 붙은 명령을 보냅니다.

처음에는 순서만 보면 됩니다. FM은 A에게서 떼라고 요청하고(`5605h`), 곧바로 B에게 붙이라고 했으며(`5604h`), B가 받았다고 답했습니다(`event 04h`). 그 뒤 장치에 목록을 물었습니다(`5603h`). 장치 `0x10`의 줄만 고르면 이렇습니다.

```text
time,what,who,device,tag,detail
1797959746.578456,cmd 5605h,0,0x10,T1,Success
1797959746.578488,db,1,0x10,T1,owner
1797959746.578495,cmd 5604h,1,0x10,T1,policy=3h
1797959746.582503,event 04h,1,0x10,T1,
1797959746.637555,list 5603h,0,0x10,T1,dpa=0xa000000 len=0x1000000
1797959746.637555,list 5603h,1,0x10,T1,dpa=0x2000000 len=0x1000000
```

형식은 이 글에서 정한 CSV(Comma-Separated Values)입니다. `who`는 LD 번호이고, `device`는 장치의 일련번호입니다. `T1`은 넘겨준 메모리 묶음에 붙인 이름표(tag)입니다.

| `what` | 뜻 | 근거 |
| --- | --- | --- |
| `cmd 5605h` | host에서 메모리를 떼는 절차를 시작한다 | [QEMU의 `5605h` 처리](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L4367-L4443) |
| `db` | FM이 자기 데이터베이스에 새 주인을 적었다 | 이 글에서 만든 줄 |
| `cmd 5604h` | host에 메모리를 붙이는 절차를 시작한다. `policy=3h`는 이미 다른 host에 할당된 tag를 이 host도 쓰게 한다 | [QEMU의 `enable-shared-access` 설명](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L476-L496) |
| `event 04h` | host가 메모리를 받겠다고 응답했다 | [QEMU의 이벤트 번호](https://github.com/qemu/qemu/blob/v11.2.0/include/hw/cxl/cxl_events.h#L213-L220) |
| `list 5603h` | 장치에 물어본, 그 LD에 지금 붙어 있는 구간 | [QEMU의 `5603h` 처리](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L4191-L4262) |
| `mark`, `log open`, `log close` | 시계 표시를 보낸 때와 받은 때, 로그의 시작과 끝 | 이 글에서 만든 줄 |

<details>
<summary>handover/fm.csv — FM 로그 전체</summary>

```text title="handover/fm.csv"
time,what,who,device,tag,detail
1797959732.882035,log open,,,,
1797959732.882095,mark,A,,,1
1797959732.904143,mark,A,,,1
1797959732.904169,mark,B,,,1
1797959732.929825,mark,B,,,1
1797959744.934794,mark,A,,,2
1797959744.953643,mark,A,,,2
1797959744.953683,mark,B,,,2
1797959744.971978,mark,B,,,2
1797959746.578456,cmd 5605h,0,0x10,T1,Success
1797959746.578456,cmd 5605h,0,0x11,T1,Success
1797959746.578488,db,1,0x10,T1,owner
1797959746.578488,db,1,0x11,T1,owner
1797959746.578495,cmd 5604h,1,0x10,T1,policy=3h
1797959746.578495,cmd 5604h,1,0x11,T1,policy=3h
1797959746.582503,event 04h,1,0x10,T1,
1797959746.582503,event 04h,1,0x11,T1,
1797959746.637555,list 5603h,0,0x10,T1,dpa=0xa000000 len=0x1000000
1797959746.637555,list 5603h,0,0x11,T1,dpa=0xa000000 len=0x1000000
1797959746.637555,list 5603h,1,0x10,T1,dpa=0x2000000 len=0x1000000
1797959746.637555,list 5603h,1,0x11,T1,dpa=0x2000000 len=0x1000000
1797959759.377483,mark,B,,,3
1797959759.418320,mark,B,,,3
1797959787.034788,log close,,,,
```

</details>

## 같은 숫자가 같은 메모리는 아닙니다

A는 `0x3a4000000`에서, B는 `0x394000a00`에서 문제를 봤습니다. 숫자가 다르니 서로 다른 곳일까요? 이 숫자만으로는 알 수 없습니다. 이 주소는 HPA(Host Physical Address)이고, host마다 따로 매긴 번호입니다. 같은 창고를 두고 두 회사가 저마다 다른 선반 번호표를 붙인 셈입니다.

비교하려면 장치 쪽 주소인 DPA(Device Physical Address)로 바꿔야 합니다. 두 host 모두 장치 두 개를 256바이트씩 번갈아 쓰도록 묶었습니다. 이것을 2-way interleave라고 합니다. 계산은 [CXL Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)과 같습니다.

1. HPA에서 region의 시작 주소를 빼서 offset을 얻습니다. region은 여러 장치를 묶어 host에 하나로 보여 주는 메모리 구간입니다.
2. offset을 256으로 나눈 몫이 stripe 번호입니다.
3. stripe를 장치 수로 나눈 나머지가 몇 번째 장치인지를, 몫이 그 장치 안의 몇 번째 조각인지를 알려 줍니다.

B의 첫 불량 레코드 `0x394000a00`을 손으로 풀어 봅니다. 시작 주소 `0x390000000`을 빼면 `0x4000a00`이고, 256(`0x100`)으로 나누면 stripe는 `0x4000a`입니다. 짝수라서 B의 첫째 장치인 `0x11`입니다. 2로 나눈 몫 `0x20005`에 `0x100`을 곱한 `0x2000500`이 DPA입니다.

A에서 같은 바이트를 가리키는 주소는 `0x3a4000b00`입니다. 시작 주소를 빼면 `0x14000b00`, stripe는 홀수인 `0x14000b`이므로 둘째 장치인 `0x11`이고, DPA는 `0xa000500`입니다. 코드로 옮기면 다음과 같습니다.

```python title="addr.py"
# addr.py - host physical address to device address
def to_device(region, hpa):
    """Undo the interleave: HPA to (device serial, DPA)."""
    ways, gran = len(region["targets"]), region["granularity"]
    if ways not in (1, 2, 4, 8, 16):
        raise ValueError(f"{ways}-way interleave is not handled")
    offset = hpa - int(region["base"], 16)
    if not 0 <= offset < int(region["size"], 16):
        return None, hpa                         # not CXL memory of this region
    stripe = offset // gran
    serial, dpa_base = region["targets"][stripe % ways]
    return serial, int(dpa_base, 16) + stripe // ways * gran + offset % gran
```

이 계산은 순서대로 번갈아 놓는 방식에만 맞습니다. 주소 비트를 XOR(배타적 논리합)로 섞어 장치를 고르는 구성도 있고, Linux는 [그 계산을 따로 합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c#L26). 그런 장비에는 `addr.py`를 쓸 수 없습니다.

region의 시작 주소와 장치 순서는 host마다 적어 둡니다. A는 `0x10`, `0x11` 순서로, B는 `0x11`, `0x10` 순서로 묶었습니다.

```json title="handover/map.json"
{
  "A": {"ld": 0,
        "region": {"base": "0x390000000", "size": "0x20000000", "granularity": 256,
                   "targets": [["0x10", "0x0"], ["0x11", "0x0"]]}},
  "B": {"ld": 1,
        "region": {"base": "0x390000000", "size": "0x20000000", "granularity": 256,
                   "targets": [["0x11", "0x0"], ["0x10", "0x0"]]}}
}
```

순서가 반대라는 흔적은 로그에도 있습니다. B는 0번 자리에 `seq=0`, 1번 자리에 `seq=1`을 썼습니다. 그런데 A의 첫 자리에서는 `seq=1`이, 둘째 자리에서는 `seq=0`이 나왔습니다. 이웃한 두 조각이 서로 바뀐 것입니다.

장치를 `mem0`, `mem1`이 아니라 일련번호로 적은 데는 이유가 있습니다. 실험에서 일련번호 `0x11`인 장치가 어떤 부팅에서는 `mem0`이고 다른 부팅에서는 `mem1`이었습니다.

```python title="where.py"
# where.py - the same number on two hosts, and two numbers for the same bytes
import json
from addr import to_device

hosts = json.load(open("handover/map.json"))
for host, hpa in ("A", 0x3a4000b00), ("B", 0x394000a00), ("B", 0x3a4000b00):
    serial, dpa = to_device(hosts[host]["region"], hpa)
    print(f"{host} {hpa:#x} -> {serial} dpa {dpa:#x}")
```

```text
$ python3 where.py
A 0x3a4000b00 -> 0x11 dpa 0xa000500
B 0x394000a00 -> 0x11 dpa 0x2000500
B 0x3a4000b00 -> 0x10 dpa 0xa000500
```

첫 줄과 셋째 줄은 숫자가 같은데 장치가 다릅니다. 첫 줄과 둘째 줄은 장치는 같지만 DPA가 다릅니다. 메모리를 공유할 때도 장치는 구간 목록을 host마다 따로 두고, 같은 용량을 [host마다 다른 DPA로 보여 줄 수 있기](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L481-L483) 때문입니다. 따라서 DPA까지 바꿔도 아직 비교할 수 없습니다.

마지막 열쇠가 tag입니다. `policy=3h`는 같은 tag가 붙은 용량을 다른 host에도 내주는 방식이므로, 두 host의 T1은 같은 용량입니다. 구간이 하나라면 T1의 시작에서 같은 거리만큼 떨어진 곳이 같은 데이터입니다. `list 5603h`를 보면 장치 `0x11`의 T1은 A에게 `0xa000000`부터, B에게 `0x2000000`부터입니다. 빼면 둘 다 `0x500`입니다. 두 host가 부르는 이름은 달라도 **장치 `0x11`의 T1+0x500**, 같은 바이트입니다. T1이 장치마다 한 구간이라서 뺄셈으로 충분합니다. tag 하나가 여러 구간으로 나뉜 장비에서는 장치가 구간마다 매긴 [순서 번호](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L483-L485)(`shared_seq`)대로 이어 붙인 다음 거리를 세야 합니다.

그림에서 주황 화살표 둘은 숫자가 다른데 같은 칸에서 만나고, 회색 점선은 숫자가 같은데 다른 장치로 갑니다.

![host A의 HPA 0x3a4000b00과 host B의 HPA 0x394000a00이 서로 다른 DPA를 거쳐 장치 0x11의 T1+0x500에서 만나고, host B의 HPA 0x3a4000b00은 장치 0x10의 관계없는 데이터로 가는 그림](/images/blog/postmortem/diagrams/ch06-shared-block.svg)

이 계산은 두 가지로 확인했습니다. host에서 HPA에 무늬를 쓰고 QEMU의 장치 파일에서 그 무늬를 찾았더니, 계산한 자리에 있었습니다. 또 장치 오류를 주입했을 때 커널이 직접 계산해 적은 `hpa=` 값과도 같았습니다.

## 시계 네 개를 하나로

이제 순서를 볼 차례입니다. 로그 앞의 `[   77.635120]`은 부팅한 뒤 흐른 초입니다. 두 host는 부팅한 때가 다르므로 그대로 비교할 수 없습니다.

가장 쉬운 방법은 각 host의 벽시계(wall clock)로 바꾸는 것입니다. 벽시계는 `date`가 보여 주는 날짜와 시각이고, 사람이나 동기화 프로그램이 고칠 수 있습니다. 로그 앞의 초는 그런 수정을 따라가지 않습니다. `clockmark` 줄에 `date`의 값이 있으니, 부팅한 시각을 거꾸로 구할 수 있습니다.

```python title="naive.py"
# naive.py - what the incident looks like if each host's wall clock is trusted
import datetime, re, sys
from clock import ns

def show(t, text):
    utc = datetime.datetime.fromtimestamp(t // 10**9, datetime.UTC)
    print(f"{utc:%H:%M:%S}.{t % 10**9 // 10**6:03d}  {text}")

for host in "ab":
    for line in open(f"{sys.argv[1]}/{host}.log"):
        at, text = re.match(r"\[\s*(\d+\.\d+)\] (.*)", line).groups()
        if mark := re.search(r"date=(\S+)", text):
            boot = ns(mark[1]) - ns(at)          # wall clock at boot, as this host sees it
        elif "start" in text or "seq=1 " in text or "seq=331 " in text:
            show(boot + ns(at), f"{host.upper()} {text[:48]}")
for line in open(f"{sys.argv[1]}/fm.csv"):
    if ",event 04h,1,0x10" in line:
        show(ns(line.split(",")[0]), "FM " + line.split(",", 1)[1].strip())
```

```text
$ python3 naive.py handover
17:15:31.969  A kvd: start owner=A hpa=0x3a4000000 slots=64
17:15:46.032  A kvd: bad record hpa=0x3a4000000 owner=B seq=1 cr
17:15:14.570  B kvd: start owner=B hpa=0x394000000 slots=64
17:15:54.603  B kvd: bad record hpa=0x394000a00 owner=A seq=331 
17:15:46.582  FM event 04h,1,0x10,T1,
```

이 결과를 믿으면 엉뚱한 곳을 의심하게 됩니다. A는 B가 메모리를 받기 0.55초 **전에** 이미 실패했으니, 넘겨주기와 무관해 보입니다. B는 받기 32초 전에 이미 그 메모리를 다 채운 것처럼 보입니다. 실제로는 B의 시계가 약 32초, A의 시계가 약 1초 늦었을 뿐입니다. B의 시계는 이 문제를 보려고 가상 머신을 띄울 때 일부러 31초 늦췄습니다.

### 표시를 남겨 시계의 차이를 잽니다

필요한 것은 정확한 시계가 아니라, 두 시계의 차이와 **그 차이를 얼마나 모르는지**입니다. 방법은 간단합니다. FM 쪽에서 시각을 적고, host에 "지금 로그에 한 줄 남겨라"라고 시킨 다음, 답이 오면 다시 시각을 적습니다. host의 그 줄은 두 시각 사이 어딘가에서 찍혔습니다.

A의 두 번째 표시가 그렇습니다. host 시계로 75.457261초인 줄이, FM 시계로 `…744.934794`와 `…744.953643` 사이에 찍혔습니다. 그래서 두 시계의 차이는 폭 18.8 ms인 구간으로만 알 수 있습니다. 이 구간을 사건에도 그대로 붙입니다. 사건의 시각은 점이 아니라 `(lo, hi)` 구간이 됩니다.

```python title="clock.py"
# clock.py - put times on the FM clock and compare them
DRIFT_PPM = 100        # allowed clock error per second away from a mark (a chosen limit)

def ns(text):
    """Decimal seconds to integer nanoseconds. A float would lose the last digits."""
    sec, _, frac = text.partition(".")
    return int(sec) * 10**9 + int(frac.ljust(9, "0")[:9])

def order(a, b):
    """Compare two (lo, hi) intervals. None means the time is unknown."""
    if a is None or b is None:
        return "undetermined"
    if a[0] > a[1] or b[0] > b[1]:
        raise ValueError("an interval ends before it starts")
    if a[1] < b[0]:
        return "before"
    if b[1] < a[0]:
        return "after"
    return "undetermined"

def to_fm(at, marks):
    """Host time to FM time as (lo, hi). Each mark is (host time, FM sent, FM received)."""
    if not marks:
        return None
    spans = []
    for mark, sent, received in marks:
        slack = abs(at - mark) * DRIFT_PPM // 10**6 + 1000          # printk prints microseconds
        spans.append((sent - mark - slack, received - mark + slack))
    lo, hi = max(s[0] for s in spans), min(s[1] for s in spans)
    if lo > hi:                                  # marks disagree: keep the widest range
        lo, hi = min(s[0] for s in spans), max(s[1] for s in spans)
    return at + lo, at + hi
```

두 구간이 조금이라도 겹치면 `order()`는 `undetermined`라고 답합니다. 두 시계가 가는 빠르기도 조금씩 다르므로, 표시에서 멀어질수록 구간을 넓힙니다. 1초에 100 µs라는 값은 이 글에서 고른 한도입니다. 실제 장비에서는 표시를 여러 번 남겨 그 장비의 값을 잽니다. 절전에 들어갔다 나온 host에는 표시를 다시 남깁니다. 로그의 초가 절전한 시간을 세지 않을 수 있어서, 앞의 표시로 뒤의 사건을 옮기면 어긋납니다.

시각은 정수 나노초로 다룹니다. 1970년부터 센 나노초는 2^53을 넘어서, 소수(`float`)로 바꾸면 끝자리가 사라집니다.

아래 그림은 같은 네 사건을 두 시계로 늘어놓은 것입니다. B가 받은 때를 0초로 놓았고, 간격은 실제 비율이 아니므로 순서만 봅니다. 위에서 할당보다 앞에 있던 두 사건이 아래에서는 뒤로 옮겨 갑니다.

![각 host의 벽시계로는 B 쓰기 완료, A 실패, B에 할당, B 실패 순서로 보이지만, FM 시계로 옮기면 B에 할당, B 쓰기 완료, A 실패, B 실패 순서가 되는 두 시간축. 눈금은 실제 비율이 아님](/images/blog/postmortem/diagrams/ch06-clock-alignment.svg)

### 믿기 쉬운 시계 셋

- **`dmesg -T`와 `--time-format iso`**: 부팅 뒤 흐른 초에, 명령을 실행하는 지금 계산한 부팅 시각을 더합니다. 사건 뒤에 누가 시계를 고치면 옛 줄의 시각도 함께 바뀝니다. 실험에서 host B의 시계를 31초 더하자, 이미 찍힌 줄의 시각에도 약 31초가 더해졌습니다. 도움말도 절전 뒤에는 이 시각이 틀릴 수 있다고 [경고합니다](https://github.com/util-linux/util-linux/blob/v2.41/sys-utils/dmesg.1.adoc). 원본의 초를 함께 저장합니다.
- **trace의 시각**: `cxl_general_media` 같은 trace 줄도 부팅 뒤 흐른 초처럼 보이지만 커널 로그와 시계가 다릅니다. 기본값인 `local`은 [`sched_clock()`을 그대로 읽고](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace_clock.c#L30-L45), 커널 로그는 [보정값을 더한 `local_clock()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/clock.c#L296-L309)을 씁니다. 실험에서 trace에 먼저, 커널 로그에 나중에 한 줄씩 썼는데 trace의 시각이 15 ms 더 늦었습니다. trace 시계를 `perf`로 바꾸면 커널 로그와 같은 `local_clock()`을 씁니다. 바꾸는 순간 [그때까지의 trace가 지워지므로](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace.c#L7246-L7250) 사건이 나기 전에 정해 둡니다. 기본값으로 이미 남은 trace라면, 커널 로그와의 짧은 앞뒤는 가리지 않습니다.

```bash
echo perf > /sys/kernel/tracing/trace_clock
```

- **장치 이벤트의 `time=`**: 장치의 시계는 host가 맞춰 준 값에서 출발합니다. Linux는 장치를 찾을 때 [자기 벽시계를 넣습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L1311-L1336). 그래서 32초 늦은 host B가 맞춘 장치는 이벤트 시각도 약 32초 늦었습니다. 그 뒤 host의 시계를 고쳐도 장치의 시계는 따라오지 않았습니다. 시각을 넣는 명령은 선택 사항이라, 이 명령이 없는 장치는 [시각을 0으로 남길 수도 있습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L1326-L1330).

시계를 PTP(Precision Time Protocol)로 맞춘 장비라면 [`ptp4l`](https://www.linuxptp.org/documentation/ptp4l/)이 하드웨어 타임스탬프를 썼는지 소프트웨어 타임스탬프를 썼는지도 남깁니다. 오차 구간의 폭이 달라지기 때문입니다.

## 세 의심을 기록에 대어 봅니다

주소와 시각을 맞췄으니 의심마다 물어볼 것을 정합니다. 맞는 기록만 찾으면 무엇이든 그럴듯해 보입니다. 그래서 **무엇이 나오면 이 의심을 버릴지**도 함께 정합니다.

| 의심 | 맞는다면 있어야 할 기록 | 있으면 버리는 기록 |
| --- | --- | --- |
| `handover` 넘겨주는 순서 | 새 host가 받은 뒤에도 옛 host의 목록에 같은 tag가 남아 있고, 바로 그 두 host의 데이터가 섞였다 | 새 host가 받기 전에 옛 host가 비워졌다 |
| `media` 장치 불량 | 실패하기 전에 장치가 같은 64바이트의 오류를 보고했다 | 읽은 데이터가 온전하고 남의 서명이 있다 |
| `link` 링크 단절 | 실패하기 전에 그 장치의 링크가 끊겼고 다시 이어지지 않았다는 포트 이벤트가 있다 | 데이터가 온전하게 도착했다. 또는 한 host가 실패한 뒤에도 다른 host는 같은 장치를 잘 읽었다 |

`records.py`는 로그를 읽어 사건마다 장치, tag, 시각 구간을 붙입니다.

<details>
<summary>records.py — 기록 읽기 전체 코드</summary>

```python title="records.py"
# records.py - read one incident folder into facts with an address and a time
import csv, json, re
from pathlib import Path
from addr import to_device
from clock import ns, to_fm

UNMAPPED = 2**64 - 1                             # the kernel prints this without a region
FM_WORDS = {"mark", "log open", "log close", "db", "cmd 5604h", "cmd 5605h",
            "event 04h", "event 05h", "list 5603h", "port event"}
PRINTK = re.compile(r"^\s*\[\s*(\d+\.\d+)\]\s+(.*)")
TRACE = re.compile(r"\s(\d+\.\d+): (cxl_\w+: .*)")
MARK = re.compile(r"clockmark (\S+)")
KVD_BAD = re.compile(r"kvd: bad record hpa=(0x\w+) owner=(\S+) seq=\d+ crc=(ok|bad)$")

def classify(text, me):
    """Return the facts one log line states, or None when it is not evidence.
    A line that looks like evidence but does not parse stops the run."""
    if m := KVD_BAD.match(text):
        foreign = m[3] == "ok" and m[2] != me
        return {"kind": "foreign" if foreign else "corrupt", "hpa": int(m[1], 16), "owner": m[2]}
    if m := re.match(r"mce: \[Hardware Error\]:.* ADDR (\w+)", text):
        return {"kind": "mce", "hpa": int(m[1], 16)}
    if text.startswith("Kernel panic"):
        return {"kind": "panic"}
    if m := re.match(r"kvd: (start|scan ok) ", text):
        return {"kind": m[1]}
    if m := re.match(r"(cxl_\w+): .*serial=(\d+)", text):
        event, device = m[1], hex(int(m[2]))
        if event == "cxl_aer_uncorrectable_error":
            return {"kind": "aer", "device": device}
        if event in ("cxl_general_media", "cxl_dram") and "UNCORRECTABLE_EVENT" in text:
            if not (dpa := re.search(r" dpa=(\w+)", text)):
                raise ValueError(f"no dpa: {text}")
            hpa = re.search(r" hpa=(\w+)", text)    # what the kernel computed, if anything
            return {"kind": "media", "device": device, "dpa": int(dpa[1], 16),
                    "kernel_hpa": int(hpa[1], 16) if hpa else UNMAPPED}
    elif re.match(r"cxl_(general_media|dram|aer_uncorrectable_error):", text) \
            or text.startswith("kvd: ") and not re.match(r"kvd: \d+ of \d+ records", text):
        raise ValueError(f"unknown format: {text}")
    return None

class Case:
    def __init__(self, folder):
        folder = Path(folder)
        with open(folder / "fm.csv", newline="") as f:
            self.fm = [{**row, "t": (ns(row["time"]),) * 2, "src": f"fm.csv:{number}"}
                       for number, row in enumerate(csv.DictReader(f), 2)]
        for row in self.fm:
            if None in row.values() or None in row or row["what"] not in FM_WORDS:
                raise ValueError(f"{row['src']}: unknown format")
        self.extents = {}                        # (LD, device) -> [(tag, first DPA, length)]
        for row in self.rows("list 5603h"):
            if m := re.match(r"dpa=(\w+) len=(\w+)", row["detail"]):
                held = self.extents.setdefault((row["who"], row["device"]), [])
                extent = (row["tag"], int(m[1], 16), int(m[2], 16))
                if any(x[0] == extent[0] and x != extent for x in held):
                    raise ValueError(f"{row['src']}: a tag with several extents is not handled")
                held.append(extent)
            elif row["tag"] != "-":
                raise ValueError(f"{row['src']}: unknown format")
        self.hosts = json.loads((folder / "map.json").read_text())
        self.events, self.untimed = [], {}
        for name, host in self.hosts.items():
            self.read_host(name, host, folder / f"{name.lower()}.log")
        self.events.sort(key=lambda e: (e["host"], e["at"]))
        self.failures = {}                       # host -> events that say what broke
        for e in self.events:
            if e["kind"] in ("foreign", "corrupt", "mce", "aer"):
                self.failures.setdefault(e["host"], []).append(e)

    def rows(self, what, **match):
        return [r for r in self.fm
                if r["what"] == what and all(r[k] == v for k, v in match.items())]

    def read_host(self, name, host, path):
        marks, found = [], []
        for number, line in enumerate(path.read_text().splitlines(), 1):
            hit = TRACE.search(line) or PRINTK.match(line)
            if not hit:
                self.untimed[name] = self.untimed.get(name, 0) + bool(line.strip())
                continue
            at, text = ns(hit[1]), hit[2]
            if text.startswith("Linux version") and (marks or found):
                raise ValueError(f"{path.name}:{number}: second boot; split the log per boot")
            if m := MARK.match(text):
                pair = sorted(r["t"][0] for r in self.rows("mark", who=name, detail=m[1]))
                if len(set(pair)) != 2:
                    raise ValueError(f"{path.name}:{number}: mark needs two FM rows")
                marks.append((at, *pair))
            elif facts := classify(text, name):
                found.append({"host": name, "at": at, "text": text,
                              "src": f"{path.name}:{number}", **facts})
        for e in found:
            e["t"] = to_fm(e["at"], marks)
            if "hpa" in e:
                e["device"], e["dpa"] = to_device(host["region"], e["hpa"])
            elif e.get("kernel_hpa", UNMAPPED) != UNMAPPED:         # check map.json
                if to_device(host["region"], e["kernel_hpa"]) != (e["device"], e["dpa"]):
                    raise ValueError(f"{e['src']}: map.json disagrees with the kernel")
            held = self.extents.get((str(host["ld"]), e.get("device")), [])
            if "dpa" in e:                       # (device, tag, offset) is the same on every host
                held = [x for x in held if x[1] <= e["dpa"] < x[1] + x[2]]
                e["offset"] = e["dpa"] - held[0][1] if held else None
            e["tags"] = sorted({tag for tag, _, _ in held})
        self.events += found
```

</details>

`fabric_pm.py`는 위의 표를 그대로 옮긴 것입니다. 판정은 `verdict()`가 합니다. 이 글의 trace 줄은 모두 `perf` 시계로 기록했으므로, 도구는 trace의 시각을 커널 로그와 같은 시계로 읽습니다.

- 멈춘 host를 **모두** 설명하는 원인이 하나일 때만 이름을 댑니다.
- 나머지 의심을 버릴 기록이 없으면 `NOT excluded`로 남깁니다.
- 둘 이상이 맞거나, 하나도 맞지 않거나, 기록끼리 어긋나면 `UNDETERMINED`입니다. 커널은 멈췄는데 이유를 적은 줄이 없는 host가 있어도 마찬가지입니다.
- 증거처럼 생겼는데 형식이 다른 줄을 만나면 건너뛰지 않고 오류로 멈춥니다.

<details>
<summary>fabric_pm.py — 세 원인 판정 전체 코드</summary>

```python title="fabric_pm.py"
# fabric_pm.py - test three causes of a fabric incident against the records
import sys
from clock import order
from records import Case

def fm_complete(case):
    """True when the FM log spans every host event, so a missing row means something."""
    opened, closed = case.rows("log open"), case.rows("log close")
    return bool(opened and closed) and all(
        order(opened[0]["t"], e["t"]) == "before" == order(e["t"], closed[-1]["t"])
        for e in case.events)

def all_foreign(case):
    """Bad records that are intact but signed by someone else; empty if any is not."""
    bad = [e for events in case.failures.values() for e in events]
    return bad if all(e["kind"] == "foreign" for e in bad) else []

def handover(case):
    who, plus, minus = set(), [], []
    hit = {}                                     # (device, tag) -> failures there
    for bad in case.failures.values():
        for e in bad:
            for tag in e["tags"]:
                hit.setdefault((e["device"], tag), []).append(e)
    for (device, tag), bad in sorted(hit.items()):
        here = {"device": device, "tag": tag}
        accepted = case.rows("event 04h", **here)
        for new in accepted:
            for old in {str(h["ld"]) for h in case.hosts.values()} - {new["who"]}:
                gave = case.rows("event 05h", who=old, **here)
                held = case.rows("list 5603h", who=old, **here)
                gone = case.rows("list 5603h", who=old, device=device, tag="-")
                back = [r for r in case.rows("event 04h", who=old, **here)
                        if order(new["t"], r["t"]) != "after"]       # it may get the tag back
                late = [r for r in gave + held if order(new["t"], r["t"]) == "before"
                        and all(order(r["t"], b["t"]) == "before" for b in back)]
                done = [r for r in gave + gone if order(r["t"], new["t"]) == "before"]
                pair = {name for name, h in case.hosts.items() if str(h["ld"]) in (old, new["who"])}
                hurt = {e["host"] for e in bad if e["kind"] == "foreign"
                        and {e["host"], e["owner"]} == pair      # only these two mixed their data
                        and order(new["t"], e["t"]) == "before"}
                if late and hurt:
                    who |= hurt
                    plus.append(f"{device} {tag}: LD{new['who']} accepted it ({new['src']}) "
                                f"while LD{old} still had it ({late[0]['src']})")
                elif done and not late:
                    minus.append(f"{device} {tag}: LD{old} was out ({done[-1]['src']}) "
                                 f"before LD{new['who']} accepted it ({new['src']})")
        if not accepted and fm_complete(case):
            minus.append(f"{device} {tag}: never changed hands in a complete FM log")
    return who, plus, [] if plus else minus      # one late device is enough

def media(case):
    who, plus, minus = set(), [], []
    records = [e for e in case.events if e["kind"] == "media"]
    for host, bad in case.failures.items():
        for e in [e for e in bad if "dpa" in e]:
            for rec in records:
                if rec["host"] == host and rec["at"] <= e["at"] and rec["device"] == e["device"] \
                        and rec["dpa"] // 64 == e["dpa"] // 64:
                    who.add(host)
                    plus.append(f"{host}: device reported this 64 B ({rec['src']}) "
                                f"before the failure ({e['src']})")
    if bad := all_foreign(case):
        minus.append(f"bad records are intact and signed by another host "
                     f"({bad[0]['src']}, {bad[-1]['src']})")
    return who, plus, minus

def link(case):
    who, plus, minus = set(), [], []
    firsts = [bad[0] for bad in case.failures.values()]
    ports = case.rows("port event")
    downs = [r for r in ports if "link=down" in r["detail"]]
    for e in firsts:
        for down in downs:
            healed = [r for r in ports if "link=up" in r["detail"] and r["device"] == e["device"]
                      and order(down["t"], r["t"]) == "before" and order(r["t"], e["t"]) != "after"]
            if down["device"] == e["device"] and not healed \
                    and order(down["t"], e["t"]) == "before":
                who.add(e["host"])
                plus.append(f"{e['host']}: link to {e['device']} went down ({down['src']}) "
                            f"before the failure ({e['src']})")
    if bad := all_foreign(case):
        minus.append(f"the data came through intact ({bad[0]['src']}, {bad[-1]['src']})")
    elif not downs and fm_complete(case):
        for e in firsts:
            good = [x for x in case.events if x["kind"] == "scan ok" and x["host"] != e["host"]
                    and e["device"] in dict(case.hosts[x["host"]]["region"]["targets"])
                    and order(e["t"], x["t"]) == "before"]
            if good:
                minus.append(f"{good[0]['host']} read the same devices ({good[0]['src']}) after "
                             f"{e['host']} failed ({e['src']}), and no port event was logged")
    return who, plus, minus

def verdict(case, results):
    failed = set(case.failures)
    if silent := {e["host"] for e in case.events if e["kind"] == "panic"} - failed:
        return f"UNDETERMINED: no record says why {', '.join(sorted(silent))} stopped"
    if not failed:
        return "no failure in these logs"
    if any(plus and minus for _, plus, minus in results.values()):
        return "UNDETERMINED: records contradict each other"
    fits = [name for name, (who, _, _) in results.items() if who == failed]
    if len(fits) != 1:
        return "UNDETERMINED: " + (f"{' and '.join(fits)} both fit" if fits
                                   else "no cause explains every failed host")
    left = [name for name, (_, _, minus) in results.items() if not minus and name not in fits]
    rest = f"NOT excluded: {', '.join(left)}" if left else "the others are contradicted"
    return f"{fits[0]} explains every failed host; {rest}"

def label(row):
    who = f"LD{row['who']}" if row["who"].isdigit() else row["who"]
    return " ".join(filter(None, (row["what"], who, row["device"], row["tag"], row["detail"])))

def report(case):
    print("== where")
    for bad in case.failures.values():
        for e in bad:
            hpa = f"{e['hpa']:#x}" if "hpa" in e else "no address"
            dpa = f"dpa {e['dpa']:#x}" if e["device"] and "dpa" in e else ""
            block = f"{e['tags'][0]}+{e['offset']:#x}" if e.get("offset") is not None else "no block"
            device = e["device"] or "not CXL"
            print(f"{e['host']} {e['kind']:<7} {hpa:<11} -> {device} {dpa:<13} -> {block}")

    print("== when (seconds since the first FM row)")
    firsts = [bad[0] for bad in case.failures.values()]
    lines = [e for e in case.events if e["kind"] in ("start", "media") or e in firsts]
    merged = {}                                  # one line for rows that differ only by device
    for r in case.fm:
        if r["what"] not in ("mark", "log open", "log close"):
            key = (r["t"], r["what"], r["who"], r["tag"], r["detail"])
            both = merged.setdefault(key, {**r, "host": "FM", "device": []})
            both["device"].append(r["device"])
    lines += [{**r, "text": label({**r, "device": ",".join(r["device"])})} for r in merged.values()]
    zero = min(r["t"][0] for r in case.fm)
    for e in sorted(lines, key=lambda e: e["t"] or (0, 0)):
        lo, hi = [f"{(x - zero) / 1e9:.3f}" for x in e["t"] or ()] or ["no clock", "no clock"]
        when = lo if lo == hi else f"{lo}..{hi}"
        print(f"{when:>14}  {e['host']:<2} {e['text'][:58]:<58} {e['src']}")
    if len(firsts) == 2:
        a, b = firsts
        print(f"{a['host']} vs {b['host']}: {order(a['t'], b['t'])}")

    print("== which")
    results = {"handover": handover(case), "media": media(case), "link": link(case)}
    for name, (_, plus, minus) in results.items():
        print(name if plus or minus else f"{name}: no evidence either way")
        for line in dict.fromkeys([f"  + {p}" for p in plus] + [f"  - {m}" for m in minus]):
            print(line)
    print("==", verdict(case, results))
    for host, count in case.untimed.items():
        if count:
            print(f"note: {count} line(s) without a time in the log of {host} were not used")

if __name__ == "__main__":
    report(Case(sys.argv[1]))
```

</details>

`a.log`, `b.log`, `fm.csv`, `map.json`을 `handover` 폴더에 넣고 실행합니다.

```text
$ python3 fabric_pm.py handover
== where
A foreign 0x3a4000000 -> 0x10 dpa 0xa000000 -> T1+0x0
A foreign 0x3a4000100 -> 0x11 dpa 0xa000000 -> T1+0x0
A foreign 0x3a4000200 -> 0x10 dpa 0xa000100 -> T1+0x100
B foreign 0x394000a00 -> 0x11 dpa 0x2000500 -> T1+0x500
B foreign 0x394000c00 -> 0x11 dpa 0x2000600 -> T1+0x600
B foreign 0x394000d00 -> 0x10 dpa 0x2000600 -> T1+0x600
== when (seconds since the first FM row)
  0.167..0.188  A  kvd: start owner=A hpa=0x3a4000000 slots=64                a.log:2
        13.696  FM cmd 5605h LD0 0x10,0x11 T1 Success                         fm.csv:11
        13.696  FM db LD1 0x10,0x11 T1 owner                                  fm.csv:13
        13.696  FM cmd 5604h LD1 0x10,0x11 T1 policy=3h                       fm.csv:15
        13.700  FM event 04h LD1 0x10,0x11 T1                                 fm.csv:17
        13.756  FM list 5603h LD0 0x10,0x11 T1 dpa=0xa000000 len=0x1000000    fm.csv:19
        13.756  FM list 5603h LD1 0x10,0x11 T1 dpa=0x2000000 len=0x1000000    fm.csv:21
13.873..13.892  B  kvd: start owner=B hpa=0x394000000 slots=64                b.log:3
14.230..14.250  A  kvd: bad record hpa=0x3a4000000 owner=B seq=1 crc=ok       a.log:4
53.904..53.930  B  kvd: bad record hpa=0x394000a00 owner=A seq=331 crc=ok     b.log:5
A vs B: before
== which
handover
  + 0x10 T1: LD1 accepted it (fm.csv:17) while LD0 still had it (fm.csv:19)
  + 0x11 T1: LD1 accepted it (fm.csv:18) while LD0 still had it (fm.csv:20)
media
  - bad records are intact and signed by another host (a.log:4, b.log:7)
link
  - the data came through intact (a.log:4, b.log:7)
== handover explains every failed host; the others are contradicted
```

위에서부터 읽어 보겠습니다. `+`는 의심에 맞는 기록, `-`는 어긋나는 기록이고, 괄호 안은 파일 이름과 줄 번호입니다.

**어디서.** 두 host의 실패가 모두 T1 안에 있습니다. 장치는 `0x10`과 `0x11` 둘 다입니다. 장치 하나가 불량이었다면 두 장치에서 똑같이 나타날 까닭이 없습니다.

**언제.** B가 T1을 받은 것이 13.700초, B가 64개를 다 쓰고 `start`를 남긴 것이 13.873~13.892초, A가 실패한 것이 14.230~14.250초입니다. 벽시계로 볼 때와 순서가 뒤바뀌었습니다. A는 B가 덮어쓴 **뒤에** 실패했습니다.

**무엇이.** 가장 중요한 줄은 FM 로그 19번째 줄입니다. B가 이미 받은 뒤인 13.756초에도 A의 목록에 T1이 남아 있습니다. **이 줄은 합성한 기록**이므로, 실제 장비라면 장치에 직접 물어 얻어야 합니다. 실험에서 실제로 확인한 것은 그 결과입니다. B가 64개를 다 쓴 뒤에도 A가 6개를 더 썼으니, 두 host는 같은 메모리에 동시에 쓰고 있었습니다.

**나머지 둘은 왜 버리나.** 장치의 메모리가 깨졌다면 CRC가 틀려야 하는데, 읽은 레코드는 CRC가 맞고 상대의 이름까지 온전합니다. 링크가 끊겼다면 데이터가 오지 않아야 하는데 끝까지 읽혔습니다. 도구 없이도 `crc=ok`와 `owner=` 두 칸으로 같은 결론에 이릅니다.

왜 이렇게 됐을까요? FM은 `5605h`가 `Success`로 끝나자 A에게서 메모리를 뗐다고 여겼습니다. 하지만 이 명령은 떼는 절차를 **시작할** 뿐입니다. QEMU의 구현을 보면 장치는 host에 떼어 달라는 이벤트를 보내고 [바로 `Success`로 답합니다](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L4427-L4435). 목록에서 구간이 빠지는 것은 host가 [반납 명령(`4803h`)](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c#L3899-L3960)을 보낸 뒤입니다. 이사 요청을 접수했다는 문자를 받고, 앞사람이 방을 비웠다고 여긴 셈입니다. A는 아직 그 방에 살고 있었습니다.

다음 명령이 실패했다면 여기서 멈췄을 것입니다. 그러나 `policy=3h`는 이미 다른 host에 할당된 용량을 한 host에 더 내주는 기능이라, 다른 host가 쓰는 중이라는 것이 거절할 이유가 되지 않습니다.

약 40초의 간격에도 뜻이 있습니다. B의 메모리는 A가 실패하기 전에 이미 섞여 있었고, B는 40초마다 하는 검사에서야 알아챘습니다. **멈춘 시각은 망가진 시각이 아니라 알아챈 시각입니다.**

## 다른 사고를 넣으면 결론이 바뀌는지 봅니다

늘 같은 답을 내는 도구는 쓸모가 없습니다. 원인이 다른 사고를 두 가지 더 만들었습니다. host 로그는 이번에도 실제 출력이고 FM 로그는 합성입니다. 오류는 QEMU로 주입했으므로, 이 예들은 판정 규칙을 시험할 뿐 실제 고장이 꼭 이런 기록을 남긴다는 증거는 아닙니다.

### 장치가 불량일 때

장치 `0x11`의 같은 자리를 두 host가 차례로 읽게 했습니다. QEMU로 장치의 오류 이벤트와 CPU의 MCE(Machine Check Exception, 하드웨어 오류 예외)를 주입했고, 두 host 모두 커널이 실제로 멈췄습니다. FM 로그에는 A에게서 메모리를 강제로 떼고, 목록이 빈 것을 확인한 뒤 B에 붙인 것으로 적었습니다. 함께 쓰는 것이 아니므로 이번에는 붙일 구간을 FM이 [직접 지정하는 방식](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L472-L474)인 `policy=2h`입니다.

```text
$ python3 fabric_pm.py media | sed -n '/^== which/,$p'
== which
handover
  - 0x11 T1: LD0 was out (fm.csv:12) before LD1 accepted it (fm.csv:18)
media
  + A: device reported this 64 B (a.log:6) before the failure (a.log:7)
  + B: device reported this 64 B (b.log:7) before the failure (b.log:8)
link
  - B read the same devices (b.log:3) after A failed (a.log:7), and no port event was logged
== media explains every failed host; the others are contradicted
```

주인이 바뀐 것은 앞 사건과 같습니다. 그러나 A의 목록이 먼저 비었으므로 `handover`는 버립니다. 링크도 버립니다. A가 실패한 뒤에 B가 같은 장치들을 잘 읽었기 때문입니다. 같은 경로를 쓰고도 멀쩡했던 host가 공통 경로를 의심할 때 가장 강한 반증입니다.

### 링크가 끊겼을 때

두 host가 서로 다른 메모리(T1, T2)를 쓰는데, 장치 `0x11`에서 거의 동시에 오류가 났습니다. QEMU로 두 host에 주입한 오류입니다. 커널은 멈추지 않았지만 CXL region이 사라졌고, `kvd`는 `Bus error`로 죽었습니다. 커널은 이 오류를 PCIe의 오류 보고 기능인 AER(Advanced Error Reporting)로 받았습니다.

**링크를 실제로 끊지는 않았습니다.** 링크가 끊겼다는 포트 이벤트(`port event`)는 만들어 넣은 줄이고, 그 시각은 오류를 주입하기 약 0.1초 전에 잰 값입니다.

```text
$ python3 fabric_pm.py link | sed -n '/^== which/,$p'
== which
handover
  - 0x11 T1: never changed hands in a complete FM log
  - 0x11 T2: never changed hands in a complete FM log
media: no evidence either way
link
  + A: link to 0x11 went down (fm.csv:15) before the failure (a.log:5)
  + B: link to 0x11 went down (fm.csv:15) before the failure (b.log:5)
== link explains every failed host; NOT excluded: media
```

이번에는 `media`가 버려지지 않고 남았습니다. 로그에 `Memory Data ECC Error`라는 상태가 있지만 주소가 없어서, 장치 안의 메모리가 잘못됐는지 링크가 끊기면서 생긴 오류인지 가를 수 없습니다. 도구는 링크를 가장 앞에 두되 조사가 끝나지 않았다고 알려 줍니다.

링크가 먼저 끊겼다는 순서도 원인을 보증하지 않습니다. PCIe에는 오류를 받은 포트가 [스스로 링크를 내리는 기능](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pcie/dpc.c#L156)인 DPC(Downstream Port Containment)가 있습니다. 그런 장비에서는 장치의 오류 때문에 링크가 내려갔는데, host의 로그가 그보다 늦게 찍힐 수 있습니다. 포트의 DPC 기록까지 확인해야 합니다. 이 실험의 로그에 있는 `Downstream Port link has been reset`도 원인이 아니라, 커널이 오류를 받은 뒤 복구하면서 남긴 줄입니다.

<details>
<summary>kvd.py와 오류 주입 명령</summary>

게스트에서 `python3 kvd.py A 0x14000000 2 rw`처럼 실행합니다. 첫 사건의 B는 `B 0x4000000 40 ro`, 불량 사고의 B는 `B 0x4000000 10 ro`, 링크 사고의 B는 `B 0x6000000 2 rw`입니다. **검사에 실패하면 커널을 일부러 멈추므로 버려도 되는 가상 머신에서만 씁니다.**

```python title="kvd.py"
# kvd.py - tiny record store on a dax device; stops the host when a record is not its own
# usage: kvd.py OWNER OFFSET SCAN_PERIOD rw|ro   (ro: load the table once, then only read)
import mmap, os, struct, sys, time, zlib
owner, offset, scan_period, slots = sys.argv[1], int(sys.argv[2], 0), float(sys.argv[3]), 64
base = int(open("/sys/bus/cxl/devices/region0/resource").read(), 0)
fd = os.open("/dev/dax0.0", os.O_RDWR)
mem = mmap.mmap(fd, 2 << 20, offset=offset)
BODY = struct.Struct("<4scII239s")                       # 252 bytes + crc32 = one 256 B stripe

def log(text):
    with open("/dev/kmsg", "w") as f:
        f.write("<3>kvd: " + text + "\n")

def put(slot, seq):
    body = BODY.pack(b"KVD1", owner.encode(), slot, seq, bytes([seq & 255]) * 239)
    mem[slot * 256:slot * 256 + 256] = body + struct.pack("<I", zlib.crc32(body))

def scan():
    bad = []
    for slot in range(slots):
        raw = mem[slot * 256:slot * 256 + 256]
        magic, who, s, seq, _ = BODY.unpack(raw[:252])
        crc = "ok" if zlib.crc32(raw[:252]) == struct.unpack("<I", raw[252:])[0] else "bad"
        if crc == "bad" or who != owner.encode():
            who = who.decode() if crc == "ok" else "?"
            bad.append(f"bad record hpa={base + offset + slot * 256:#x} owner={who} seq={seq} crc={crc}")
    return bad

for slot in range(slots):
    put(slot, slot)
log(f"start owner={owner} hpa={base + offset:#x} slots={slots}")
seq, last = slots, time.monotonic()
while True:
    if sys.argv[4] == "rw":
        put(seq % slots, seq); seq += 1
    time.sleep(0.05)
    if time.monotonic() - last >= scan_period:
        last = time.monotonic()
        bad = scan()
        if bad:
            for line in bad[:3]:
                log(line)
            log(f"{len(bad)} of {slots} records are not mine, stopping")
            time.sleep(0.2)
            open("/proc/sysrq-trigger", "w").write("c")
            time.sleep(9)
        log(f"scan ok slots={slots}")
```

불량 사고에서는 host A의 QMP(QEMU Machine Protocol) 소켓과 모니터에 다음을 차례로 보냈습니다. JSON은 QMP에, `mce`로 시작하는 줄은 모니터에 보냅니다. host B에서는 `dpa`를 `0x2000500`(33555712), 주소를 `0x394000a00`으로 바꿉니다.

```json
{"execute": "cxl-inject-general-media-event", "arguments": {"path": "/machine/peripheral/dev1", "log": "failure", "flags": 0, "dpa": 167773440, "descriptor": 1, "type": 0, "transaction-type": 1, "sub-type": 0, "channel": 3, "rank": 1}}
```

```text
mce 0 9 0xbe00000000100134 0x4 0x3a4000b00 0x86
```

링크 사고에서는 게스트에서 막혀 있던 오류 비트를 연 다음, 두 host에 같은 명령을 보냈습니다. `header`는 0을 32개 넣은 목록입니다.

```bash
setpci -s 10:00.0 ECAP_AER+8.L=0:400000
setpci -s 0f:00.0 ECAP_AER+8.L=0:400000
```

```json
{"execute": "cxl-inject-uncorrectable-errors", "arguments": {"path": "/machine/peripheral/dev1", "errors": [{"type": "mem-data-ecc", "header": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]}]}}
```

</details>

<details>
<summary>media, link 폴더의 기록 파일</summary>

`map.json`은 `handover`의 것을 복사합니다. 긴 trace 줄은 도구가 쓰지 않는 필드를 `...`로 줄였습니다.

```text title="media/a.log"
[   63.482310] clockmark 1 date=1797961308.734590000
[   63.690347] kvd: start owner=A hpa=0x3a4000000 slots=64
[   65.722649] kvd: scan ok slots=64
[   67.732994] kvd: scan ok slots=64
[   69.749553] kvd: scan ok slots=64
 irq/35-0000:10:-384     [001] .....    70.532301: cxl_general_media: memdev=mem0 host=0000:10:00.0 serial=17 log=Failure ... dpa=a000500 dpa_flags='' descriptor='UNCORRECTABLE_EVENT' ... hpa=3a4000b00
[   71.542501] mce: [Hardware Error]: TSC 1451d47118 ADDR 3a4000b00 MISC 86
[   71.544248] Kernel panic - not syncing: Fatal local machine check
```

```text title="media/b.log"
[   63.513552] clockmark 1 date=1797961277.650205000
[   73.360574] kvd: start owner=B hpa=0x394000000 slots=64
[   83.396967] kvd: scan ok slots=64
[   93.420822] kvd: scan ok slots=64
[   95.153563] clockmark 2 date=1797961309.293229000
[  103.429406] kvd: scan ok slots=64
           <...>-398     [001] .....   110.165330: cxl_general_media: memdev=mem1 host=0000:10:00.0 serial=17 log=Failure ... dpa=2000500 dpa_flags='' descriptor='UNCORRECTABLE_EVENT' ... hpa=394000a00
[  111.170293] mce: [Hardware Error]: TSC 1d8c582ee8 ADDR 394000a00 MISC 86
[  111.171207] Kernel panic - not syncing: Fatal local machine check
```

```text title="media/fm.csv"
time,what,who,device,tag,detail
1797961309.401698,log open,,,,
1797961309.401861,list 5603h,0,0x10,T1,dpa=0xa000000 len=0x1000000
1797961309.401861,list 5603h,0,0x11,T1,dpa=0xa000000 len=0x1000000
1797961309.401894,mark,A,,,1
1797961309.435191,mark,A,,,1
1797961309.435258,mark,B,,,1
1797961309.476347,mark,B,,,1
1797961318.013176,cmd 5605h,0,0x10,T1,forced Success
1797961318.013176,cmd 5605h,0,0x11,T1,forced Success
1797961319.014140,list 5603h,0,0x10,-,empty
1797961319.014140,list 5603h,0,0x11,-,empty
1797961319.018791,db,1,0x10,T1,owner
1797961319.018791,db,1,0x11,T1,owner
1797961319.018863,cmd 5604h,1,0x10,T1,policy=2h
1797961319.018863,cmd 5604h,1,0x11,T1,policy=2h
1797961319.025993,event 04h,1,0x10,T1,
1797961319.025993,event 04h,1,0x11,T1,
1797961319.077325,list 5603h,1,0x10,T1,dpa=0x2000000 len=0x1000000
1797961319.077325,list 5603h,1,0x11,T1,dpa=0x2000000 len=0x1000000
1797961341.081005,mark,B,,,2
1797961341.114958,mark,B,,,2
1797961357.138843,log close,,,,
```

```text title="link/a.log"
[   58.741537] clockmark 1 date=1797961819.626879000
[   58.931619] kvd: start owner=A hpa=0x3a4000000 slots=64
[   65.788417] clockmark 2 date=1797961826.674561000
[   74.260661] cxl_pci 0000:10:00.0: mem1: frozen state error detected, disable CXL.mem
   irq/24-aerdrv-65      [000] .....    74.260042: cxl_aer_uncorrectable_error: memdev=mem1 host=0000:10:00.0 serial=17: status: 'Memory Data ECC Error' ...
[   74.326877] pcieport 0000:0e:01.0: AER: Downstream Port link has been reset (0)
```

```text title="link/b.log"
[   59.118857] clockmark 1 date=1797961788.804489638
[   59.260571] kvd: start owner=B hpa=0x396000000 slots=64
[   66.164162] clockmark 2 date=1797961795.851297640
[   74.618652] cxl_pci 0000:10:00.0: mem1: frozen state error detected, disable CXL.mem
   irq/24-aerdrv-65      [000] .....    74.617848: cxl_aer_uncorrectable_error: memdev=mem1 host=0000:10:00.0 serial=17: status: 'Memory Data ECC Error' ...
[   74.697607] pcieport 0000:0e:01.0: AER: Downstream Port link has been reset (0)
```

```text title="link/fm.csv"
time,what,who,device,tag,detail
1797961820.515885,log open,,,,
1797961820.515973,list 5603h,0,0x10,T1,dpa=0xa000000 len=0x1000000
1797961820.515973,list 5603h,0,0x11,T1,dpa=0xa000000 len=0x1000000
1797961820.516036,list 5603h,1,0x10,T2,dpa=0x3000000 len=0x1000000
1797961820.516036,list 5603h,1,0x11,T2,dpa=0x3000000 len=0x1000000
1797961820.516108,mark,A,,,1
1797961820.541161,mark,A,,,1
1797961820.541211,mark,B,,,1
1797961820.563595,mark,B,,,1
1797961827.568743,mark,A,,,2
1797961827.590892,mark,A,,,2
1797961827.590984,mark,B,,,2
1797961827.609467,mark,B,,,2
1797961835.952023,port event,,0x11,,port=5 link=down
1797961844.753362,log close,,,,
```

</details>

### 기록이 모자랄 때

첫 사건에서 `list 5603h` 줄만 지워 봅니다. 장치에 목록을 물어보지 않고 FM의 데이터베이스만 믿은 경우입니다.

```bash
cp -r handover missing
grep -v "list 5603h" handover/fm.csv > missing/fm.csv
```

```text
$ python3 fabric_pm.py missing | sed -n '/^== which/,$p'
== which
handover: no evidence either way
media
  - bad records are intact and signed by another host (a.log:4, b.log:7)
link
  - the data came through intact (a.log:4, b.log:7)
== UNDETERMINED: no cause explains every failed host
```

두 의심은 버릴 수 있습니다. 남은 `handover`에는 도구가 요구하는 증거, 곧 B가 받은 뒤에도 A의 목록에 T1이 있었다는 기록이 없습니다. 58개와 6개라는 개수는 두 host가 동시에 썼다고 알려 주지만, 할당이 왜 겹쳤는지는 말해 주지 않습니다. 하나가 남았다고 그것이 답은 아닙니다. 후보 목록에 없는 원인일 수도 있기 때문입니다.

그 밖에도 기록을 조금씩 망가뜨려 보았습니다.

| 바꾼 것 | 결과 |
| --- | --- |
| 로그 줄의 순서를 섞음 | 세 사고 모두 결론이 같음 |
| B의 시계 표시를 모두 지움 | `UNDETERMINED` |
| 첫 사건의 주인을 제3의 host로 바꿈 | `UNDETERMINED` |
| T1이 A, B, A 순서로 제대로 넘어간 기록으로 바꿈 | `UNDETERMINED` |
| 포트 이벤트를 A가 실패한 시각의 오차 안이나 그 뒤로 옮김 | `UNDETERMINED` |
| 링크가 끊겼다가 오래전에 다시 이어진 기록만 있음 | `UNDETERMINED` |
| 불량 사고에 링크 끊김 이벤트를 더함 | `UNDETERMINED: media and link both fit` |
| 불량 사고에서 A가 멈춘 이유를 적은 줄을 지움 | `UNDETERMINED: no record says why A stopped` |
| 불량 사고에서 FM 로그의 시작 표시를 지움 | `media`, 다만 `NOT excluded: link` |
| 불량 레코드 줄의 형식을 바꿈 | 모르는 형식이라는 오류로 멈춤 |
| 한 파일에 두 번의 부팅이 섞임 | 부팅별로 나누라는 오류로 멈춤 |
| tag 하나를 두 구간으로 나눔 | 다룰 수 없다는 오류로 멈춤 |
| `map.json`의 장치 순서를 거꾸로 적음(불량 사고) | 커널이 적은 `hpa=`와 다르다는 오류로 멈춤 |

그래도 도구가 알아채지 못하는 것이 있습니다.

- **틀린 `map.json`**: 마지막 검사는 커널이 `hpa=`를 적어 준 기록이 있을 때만 됩니다. 첫 사건에서는 B의 장치 순서를 거꾸로 적어도 도구가 같은 결론을 내고, 장치 번호만 틀리게 나옵니다. region의 시작 주소와 장치 순서는 사람이 옮겨 적지 말고, host에서 `cxl list -vvv`의 출력을 바로 저장합니다.
- **중간에 빠진 FM 줄**: `log open`과 `log close`는 로그가 그 시간을 덮는다고 알려 줄 뿐입니다. 그 사이에서 한 줄이 사라진 것은 찾지 못합니다. FM이 줄마다 번호를 매긴다면 번호가 이어지는지 봅니다.

이 도구가 아는 원인은 셋뿐입니다. 스위치가 엉뚱한 LD로 연결했거나, 프로그램이 자기 범위 밖에 썼거나, 캐시에 남은 옛 데이터를 읽은 경우는 따로 확인해야 합니다.

## 넘겨주는 순서를 고칩니다

떼는 요청을 보낸 뒤 **옛 host의 반납을 기다리고**, 그것을 확인한 다음에 새 host에 붙여야 합니다. 이 사건의 순서를 그렇게 고치면 다음과 같습니다.

1. A의 프로그램을 멈추고, 캐시에 남은 데이터를 내보낸 뒤 메모리를 내려놓습니다.
2. FM이 떼는 요청을 보냅니다(`5605h`). 내용까지 넘기려면 [`sanitize-on-release`](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L587-L593)를 켜지 않습니다. 이것은 떼어 낸 용량을 장치가 지우게 하는 옵션입니다. 옵션을 껐을 때 내용이 그대로 남는지는 쓰는 제품의 문서에서 확인합니다.
3. **메모리가 반납됐다는 이벤트(`event 05h`)를 기다리고, A의 목록이 비었는지 `5603h`로 확인합니다.** `Success`가 아니라 이 둘이 다음으로 넘어가는 신호입니다. 목록 확인은 이 글에서 더한 단계입니다.
4. B에 붙입니다(`5604h`). 응답(`event 04h`)이 온 뒤에 B의 프로그램을 시작합니다.

두 host를 다시 띄워 이 순서대로 진행했습니다. 실제로 실행한 것은 A의 `kvd`를 먼저 멈추고 그 뒤에 B를 시작한 부분이고, FM의 명령과 응답은 이번에도 자리만 지켰습니다. 첫 사건에서 B가 멈췄던 40초 검사가 이번에는 이렇게 끝났습니다.

```text
[   75.110202] kvd: start owner=B hpa=0x394000000 slots=64
[  115.148326] kvd: scan ok slots=64
```

QEMU는 CPU 캐시를 흉내 내지 않으므로 이 실험은 1번의 캐시 처리를 검증하지 못합니다. Linux는 region을 없애기 전에 [캐시에 남은 데이터를 내보내고 비웁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L250-L255). 실제 장비에서 빠뜨리면, A의 캐시에 남아 있던 옛 데이터가 나중에 내려와 B의 데이터를 덮을 수 있습니다.

A가 응답하지 않아 기다릴 수 없다면 강제로 떼는 방법이 있습니다. 장치는 [host의 반납 명령을 기다리지 않습니다](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json#L581-L585). 그 순간 A는 메모리에 접근하지 못하게 되므로, A의 프로그램이 죽을 수 있다는 것을 알고 써야 합니다.

## 실제 장비에서 모을 것

살아 있는 프로그램도 증거를 지웁니다. 첫 사건에서 B가 검사만 하지 않고 계속 쓰게 해서 다시 돌려 보았습니다. A는 똑같이 멈췄지만, B의 40초 검사는 `scan ok`로 끝났습니다. 그사이 B가 64개를 모두 다시 써서 A의 흔적이 사라진 것입니다. 재부팅과 재할당도 증거를 지웁니다. **복구하기 전에 먼저 저장합니다.**

저장하자마자 `sha256sum`으로 원본의 해시를 남기고, 누가 언제 어느 장비에서 어떤 명령으로 모았는지 함께 적습니다. 분석은 사본으로 합니다. 그래야 나중에 줄을 고르거나 형식을 바꾼 파일이 원본과 어떻게 다른지 가려낼 수 있습니다.

| 모을 것 | 함께 적을 것 | 없으면 답할 수 없는 것 |
| --- | --- | --- |
| host의 vmcore와 커널 로그 | host 이름, boot ID, 커널 빌드 | 그 host가 언제 무엇을 보고 멈췄는지 |
| `cxl list -vvv` 출력 | region 시작 주소, interleave, 장치 일련번호와 순서, 이 구성이 유효했던 기간 | 두 host의 주소가 같은 메모리인지 |
| FM 로그와 데이터베이스 | 요청과 응답, LD 번호, tag | 누가 주인이었는지 |
| 장치에 직접 물은 목록(`5603h`) | 물어본 시각 | FM의 생각과 장치의 실제가 같은지 |
| 스위치와 장치의 이벤트 레코드 | 포트, LD 번호, 읽은 시각, 펌웨어 판, 마지막 reset 시각 | 링크와 장치가 먼저 고장 났는지 |
| 모든 시계의 표시 | 보낸 시각과 받은 시각 | 사건의 순서 |

`cxl list`를 저장하지 못한 채 멈췄다면, Ch 5처럼 drgn으로 vmcore를 열어 region의 시작 주소와 장치 순서를 읽습니다.

### host에는 오지 않는 오류

LD 여러 개로 나뉘는 장치를 MLD(Multi-Logical Device)라고 하고, 여기에는 FM 전용 LD가 하나 있습니다. 이 LD에는 FM만 접근할 수 있고, 이 LD가 만든 오류 메시지는 [FM으로 갑니다](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)(29쪽). 스위치의 이벤트 레코드도 [관리 명령으로 따로 읽습니다](https://computeexpresslink.org/wp-content/uploads/2023/12/20220322_CXL_FM_Webinar_Final.pdf)(18~19쪽). 관리 라이브러리 [libcxlmi](https://github.com/computexpresslink/libcxlmi/blob/main/src/cxlmi/uuid.c)는 이런 레코드에 Physical Switch Event Record, Virtual Switch Event Record, MLD Port Event Record라는 이름을 씁니다. FM 로그를 찾을 때 이 이름으로 묻습니다. host 로그가 조용하다고 장치가 조용했던 것은 아닙니다.

host 쪽 설정이 오류를 가리고 있는 경우도 있습니다. 실험한 가상 머신에서는 CXL 오류가 타고 오는 AER의 내부 오류 비트가 처음부터 막혀 있어서, 이 비트를 열기 전에는 주입한 오류가 로그에 나타나지 않았습니다. 오류가 host까지 오는 길은 [CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)에서 다룹니다.

### 커널이 남기는 CXL 이벤트

Linux 6.12의 [`trace.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/trace.h)에 있는 CXL 이벤트 여덟 가지 가운데 이 조사에서 먼저 볼 것은 셋입니다. 장치가 보고한 메모리 오류(`cxl_general_media`, `cxl_dram`), 프로토콜 오류(`cxl_aer_uncorrectable_error`), 장치의 로그가 넘쳐 이벤트를 잃었다는 표시(`cxl_overflow`)입니다. 전체 목록은 [CXL Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance#event-log)에 있습니다.

읽기와 쓰기 자체를 남기는 이벤트는 없습니다. CPU의 메모리 접근은 드라이버를 거치지 않기 때문입니다. 이 사건에서 누가 썼는지 알 수 있었던 것은 레코드에 주인 이름이 있었기 때문입니다. 여러 host가 쓰는 데이터에는 주인과 일련번호, CRC를 함께 넣어 두면 좋습니다.

### 공유가 정상인지부터 확인합니다

두 host가 같은 메모리를 썼다고 늘 사고는 아닙니다. 영역마다 host 하나가 쓰면 pooled 메모리이고, 여러 host가 동시에 쓰도록 구성하면 [Shared FAM(Fabric Attached Memory)](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)입니다(27쪽). 이 사건이 사고인 이유는 `kvd`가 혼자 쓴다고 가정했기 때문입니다.

Shared FAM에서 옛 데이터가 보이거나 가끔 느려진다면, FM이 [소프트웨어와 하드웨어 가운데 어느 쪽에 일관성을 맡겼는지](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)(28쪽) 먼저 확인합니다. 하드웨어가 맡으려면 공유 영역이 HDM-DB라는 종류의 HDM(Host-managed Device Memory)이어야 하고, 장치가 BISnp(Back-Invalidate Snoop)로 host의 캐시를 거둡니다. 소프트웨어가 맡았다면 BISnp보다 프로그램이 캐시를 제때 비웠는지를 먼저 봅니다.

하드웨어가 맡는 영역이라면 BISnp가 늘었는지 셉니다. host의 덤프에는 횟수가 없으므로 장치의 성능 카운터를 읽고, 같은 작업을 돌렸을 때의 지연 시간 분포와 나란히 비교합니다. 종류의 차이와 카운터의 이름은 [CXL Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model#여기까지는-볼-수-없습니다)에 있습니다.

### FM이 멈췄다면 다시 실행하기 전에 비교합니다

FM이 명령을 보내다 멈추면 데이터베이스와 실제가 어긋날 수 있습니다. 다시 띄우면 남은 요청을 또 보낼 수 있으므로, 그 전에 셋을 저장합니다. FM의 데이터베이스, 스위치가 답하는 LD 연결 상태([`5200h`](https://github.com/computexpresslink/libcxlmi/blob/main/src/cxlmi/private.h)), 장치가 답하는 목록(`5603h`)입니다. 데이터베이스에는 할당됐다고 적혀 있는데 스위치에 연결이 없다면, 그 요청은 완료되지 않았습니다.

## 자주 하는 실수

### "먼저 멈춘 host가 원인이다"

먼저 멈춘 A는 피해자이면서 B의 데이터도 망가뜨렸습니다. 멈춘 순서는 검사 주기가 정했습니다. 순서가 확실해도 그것만으로 원인을 말할 수는 없고, tag나 요청 번호처럼 두 기록을 직접 잇는 값이 있어야 합니다.

### "로그에 없으니 일어나지 않았다"

전송되지 않은 로그, 덤프에서 빠진 페이지, 두 번의 조회 사이에 바뀐 상태는 남지 않습니다. 기록이 그 시간 전체를 덮는다는 것을 보인 뒤에만 없다는 사실을 증거로 씁니다. 도구가 `log open`과 `log close`를 확인하는 이유이고, 그것만으로는 중간에 빠진 줄까지 알 수 없습니다.

## 정리

- 여러 host의 장애에서는 host 로그, 장치 이벤트, FM 로그를 함께 모읍니다. 한 host의 덤프에는 다른 host의 동작이 없습니다.
- HPA와 DPA는 host마다 다를 수 있습니다. 장치 일련번호, tag, tag 안의 offset까지 바꿔야 같은 메모리인지 알 수 있습니다.
- 벽시계는 순서를 뒤집을 수 있습니다. 표시를 남겨 차이를 재고, 사건을 구간으로 다루며, 겹치면 순서를 말하지 않습니다.
- 의심마다 버릴 조건을 먼저 정합니다. 모든 실패를 설명하는 원인이 하나일 때만 이름을 대고, 버리지 못한 것은 남겨 적습니다.
- `5605h`의 `Success`는 떼기 시작했다는 뜻입니다. 반납 이벤트를 받고 옛 host의 목록이 빈 것을 확인한 뒤에 다음 host에 붙입니다.

보고서에도 확인한 사실, 남은 후보, 확인하지 못한 범위를 나누어 적습니다.

## 시리즈를 마치며

여섯 편은 프로그램 하나의 죽음에서 시작해 여러 서버의 사고까지 범위를 넓혀 왔습니다.

- [Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation): 프로그램이 죽을 때 core 파일이 남는 조건
- [Ch 2](/blog/tools/debugging/postmortem/chapter02-elf-core-format): core 파일 안에 무엇이 들어 있는지
- [Ch 3](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis): GDB로 core에서 원인을 좁히는 방법
- [Ch 4](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation): 심벌 찾기와 분석의 자동화
- [Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem): 커널 덤프에서 CXL 장치의 상태 읽기
- Ch 6: 덤프 하나로 답할 수 없을 때 여러 기록을 잇는 방법

범위가 넓어져도 하는 일은 같았습니다. 사라지기 전에 증거를 남기고, 숫자를 뜻이 있는 이름으로 바꾸고, 의심을 버릴 수 있는 증거를 찾습니다.

다음에 읽을 글은 관심에 따라 고르면 됩니다. 살아 있는 커널에서 같은 문제를 쫓고 싶다면 [Kernel Debugging Ch 8: CXL 커널 드라이버 디버깅](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)이, 메모리를 나누어 쓰는 구조가 궁금하다면 [CXL Ch 4: Pooling·GFAM·Fabric](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)이 좋습니다.

## 관련 항목

- [CXL Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — 이 글의 주소 계산을 장치의 decoder(주소를 나누는 회로)가 하는 과정
- [CXL Ch 13: Switching·Fabric Manager](/blog/embedded/hardware/cxl/chapter13-switching-fabric) — FM이 스위치와 장치에 명령을 보내는 경로와 용량을 붙이는 절차
- [CXL Ch 15: RAS와 성능](/blog/embedded/hardware/cxl/chapter15-ras-performance) — 장치 이벤트 로그와 poison 목록을 읽는 방법
- [Kernel Debugging Ch 6: crash와 drgn 분석](/blog/tools/debugging/kernel/chapter06-crash-drgn) — vmcore에서 커널 로그와 객체를 꺼내는 방법
- [HBM·GDDR 심화 Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — 메모리를 여러 host가 나누어 쓰는 이유와 비용

## 참고 자료

- CXL 컨소시엄 공개 자료 — [CXL Fabric Management](https://computeexpresslink.org/blog/cxl-fabric-management-1089/)와 [Fabric Manager 웨비나 Q&A](https://computeexpresslink.org/blog/questions-from-the-introduction-to-the-compute-express-link-cxl-fabric-manager-webinar-1152/)(FM의 역할과 위치), [Fabric Manager 웨비나 발표 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/20220322_CXL_FM_Webinar_Final.pdf)(이벤트를 읽는 명령), [Flash Memory Summit 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 27~29쪽(Shared FAM, 일관성 방식, FM 전용 LD)
- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 4.2절(FM이 LD를 붙이고 떼는 방법), 5.2~5.3절(HDM-DB와 여러 host의 하드웨어 일관성)
- Linux v7.4 문서 [CXL Devices](https://github.com/torvalds/linux/blob/v7.4/Documentation/driver-api/cxl/devices/device-types.rst)(MLD와 DCD), [DAX Devices](https://github.com/torvalds/linux/blob/v7.4/Documentation/driver-api/cxl/allocation/dax.rst)(여러 host가 공유하는 메모리의 캐시 비우기)
- [libcxlmi](https://github.com/computexpresslink/libcxlmi) — FM이 쓰는 명령 번호와 이벤트 레코드 이름
- Linux v6.12 — [`trace_clocks` 표](https://github.com/torvalds/linux/blob/v6.12/kernel/trace/trace.c#L1701)(trace 시계의 이름), [`core/trace.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/trace.h)(이벤트의 필드), [`core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2866)의 `cxl_dpa_to_hpa()`(주소 계산을 대조한 함수)
- [QEMU v11.2.0 `cxl-mailbox-utils.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-mailbox-utils.c)(`5603h`~`5605h`와 `4803h` 처리), [CXL 문서](https://github.com/qemu/qemu/blob/v11.2.0/docs/system/devices/cxl.rst), [`qapi/cxl.json`](https://github.com/qemu/qemu/blob/v11.2.0/qapi/cxl.json) — 장치 구성, 오류 주입, 용량을 붙이고 떼는 명령
- [util-linux v2.41 `dmesg.c`](https://github.com/util-linux/util-linux/blob/v2.41/sys-utils/dmesg.c#L966) — 부팅 시각을 더해 벽시계로 바꾸는 부분
