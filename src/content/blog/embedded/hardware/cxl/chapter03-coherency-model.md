---
title: "Ch 3: 메모리 일관성 모델 — HDM-DB·HDM-D·Bias·BISnp"
slug: "embedded/hardware/cxl/chapter03-coherency-model"
date: 2026-05-16T09:03:00
description: "가속기가 자기 메모리를 고쳤을 때 CPU 캐시의 옛값을 누가 기억하고 어느 채널로 거두는지, HDM-H·HDM-D·HDM-DB를 실행되는 모델로 비교하고 Linux에서 확인하는 방법까지 다룹니다."
series: "CXL 4.0 Internals"
seriesOrder: 3
tags: [cxl, coherency, hdm-db, hdm-d, bias, bisnp]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **장치가 자기 메모리를 고치려면, 먼저 CPU 캐시에 남은 사본을 거둬야 합니다.** 이때 정할 것은 두 가지입니다. 사본이 나가 있는지를 장치가 어떻게 기억하는가, 그리고 어느 채널로 돌려받는가입니다. bias는 앞 질문의 답 가운데 하나이고, BISnp는 뒤 질문의 답입니다. 그러니 둘은 서로 바꿔 고르는 관계가 아닙니다.

## 어떤 문제를 푸는가

메모리가 달린 가속기 카드가 있습니다. CPU가 그 메모리의 한 자리에 10을 쓰고, 값은 CPU 캐시에 남았습니다. 이제 가속기가 같은 자리를 읽어 1을 더하려고 합니다.

아무 약속이 없으면 두 번 틀립니다. 가속기는 카드의 메모리만 보므로 10이 아니라 예전 값인 0을 읽고, 1을 써 넣습니다. CPU는 자기 캐시에 있는 10을 계속 읽습니다. 옳은 답인 11은 어디에도 없습니다. 원본 문서는 보관실에 있는데 누군가 사본을 가져가 고치고 있고, 보관실은 그 사실을 모르는 상황과 같습니다.

가장 단순한 해결은 CPU가 이 메모리를 아예 못 보게 하는 것입니다. GDDR을 단 GPU가 오래 써 온 방식이고, 이런 메모리를 PDM(Private Device Memory)이라고 합니다. 충돌은 없지만 입력을 카드로 복사하고 결과를 다시 복사해 와야 합니다. CXL은 PDM도 막지 않습니다.

CXL이 새로 주는 것은 HDM(Host-managed Device Memory)입니다. 장치 메모리를 시스템 주소 공간에 올려, CPU가 일반 메모리처럼 캐시하며 읽고 쓰게 합니다. 복사가 사라지는 대신 앞의 문제를 풀어야 합니다. 이 글은 한 질문을 따라갑니다. **장치가 값을 고치려 할 때, 누가 언제 누구에게 알려야 하는가?**

이 글에서 host는 CPU와 그 캐시를, 장치는 가속기나 메모리 카드를 뜻합니다. 캐시는 64 B짜리 캐시 라인 단위로 움직이며, 앞으로 줄여서 라인이라고 부릅니다.

## 두 질문으로 나누면 세 종류가 보입니다

장치 안에는 이 일을 맡는 회로가 있습니다. DCOH(Device Coherence engine)라고 부르며, 문서 보관실의 담당자라고 생각하면 됩니다. 담당자는 두 가지를 할 수 있어야 합니다.

1. **기억하기.** host가 사본을 갖고 있을 수 있는 라인이 어느 것인지 압니다.
2. **거두기.** 장치가 그 라인을 쓰기 전에 host에 요청해 사본을 돌려받습니다. host가 고친 값이 있으면 그 값도 받습니다.

기억하는 방법은 크게 둘입니다. 하나는 메모리 전체를 덮는 표를 두고, 칸마다 "지금은 host 차례"인지 "장치 차례"인지만 적는 것입니다. 이 표시가 bias입니다. 칸 하나가 덮는 크기는 자료마다 달라서, [CXL 컨소시엄의 Hot Chips 2022 발표](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf)(32쪽)는 라인마다 1~2비트를 두고 [CXL 프로그래밍 모델을 다룬 논문](https://arxiv.org/abs/2407.16300)(2.1절)은 페이지 단위로 설명합니다. 이 글의 모델은 4 KB 페이지마다 한 칸을 둡니다. 다른 하나는 host가 가져간 라인을 하나씩 명부에 적는 것입니다. 이 명부를 snoop filter라고 합니다. snoop은 상대의 캐시에 "이 라인을 갖고 있으면 내놓으라"고 묻는 일이고, filter는 물을 필요가 없는 경우를 걸러 준다는 뜻입니다.

거두는 길도 둘입니다. 장치가 host 메모리를 캐시할 때 쓰는 CXL.cache의 요청 채널을 빌리거나, CXL.mem 안에 따로 만든 BISnp(Back-Invalidate Snoop) 채널을 씁니다. 답은 BIRsp(Back-Invalidate Response) 채널로 옵니다.

두 질문의 답을 가로와 세로로 놓으면 HDM의 종류가 정리됩니다.

| 기억하는 방법 | CXL.cache로 거둠 | BISnp로 거둠 |
|---|---|---|
| bias 표 | HDM-D | HDM-DB |
| 라인별 snoop filter | 쓸 수 없음 | HDM-DB |

이름의 D는 Device coherent, DB는 Device coherent using Back-Invalidate의 줄임입니다. 종류를 가르는 것은 거두는 길이고, HDM-DB는 두 기억 방법을 모두 쓸 수 있습니다(같은 발표 39쪽). 왼쪽 아래 칸이 왜 비는지는 [뒤에서](#snoop-filter는-따로-낸-길이-있어야-씁니다) 봅니다.

표에 없는 종류가 하나 더 있습니다. HDM-H(Host-only coherent)는 장치가 아무것도 기억하지 않고 거두지도 않습니다. 메모리만 늘려 주는 Type 3 카드는 스스로 값을 고치지 않으므로 이것으로 충분합니다. 장치 유형 1·2·3의 구분은 [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture)에 있습니다.

| 종류 | 쓰는 장치 | 사본을 거두는 길 |
|---|---|---|
| HDM-H | Type 3 | 없음. host의 캐시끼리만 맞춤 |
| HDM-D | CXL.cache에 의존하는 기존 Type 2 | CXL.cache |
| HDM-DB | Type 2, Type 3 | CXL.mem의 BISnp·BIRsp |

## 사본을 좇는 작은 모델

말로만 따라가면 언제 메시지가 나가는지 놓치기 쉽습니다. 다음 프로그램은 host 캐시, 장치 캐시, 장치 메모리, 그리고 bias 표나 snoop filter를 두고 링크를 건너는 메시지를 모두 기록합니다. Python 3.9 이상의 표준 라이브러리만 씁니다.

출력에 나올 메시지는 네 묶음입니다. 이름을 외울 필요는 없고, 출력을 읽을 때 돌아와 보면 됩니다.

| 보내는 쪽 | 요청 | 돌아오는 답 |
|---|---|---|
| host | `MemRd`: 이 라인을 읽겠다 | `Cmp-E`: 이제 너만 가진 라인이다. `MemData`: 데이터 |
| host | `MemWr`: 고친 값을 돌려준다 | `Cmp`: 다 썼다 |
| 장치 | `RdAny`(읽으려고), `RdOwn`(쓰려고), `RdOwnNoData`(값은 필요 없이): CXL.cache로 사본을 찾는다 | `MemRdFwd`: 이제 장치가 써도 된다 |
| 장치 | `BISnpData`(읽으려고), `BISnpInv`(쓰거나 비우려고): BISnp 채널로 사본을 찾는다 | `BIRspI`: 이제 host에 없다 |

공개 자료에서 가져온 부분과 단순화한 부분도 나눕니다. 논문은 [An Introduction to the CXL Interconnect](https://arxiv.org/abs/2306.11227), 발표는 앞의 Hot Chips 2022 자료입니다.

| 부분 | 성격 |
|---|---|
| `RdOwn`·`RdOwnNoData`에 `MemRdFwd`로, `BISnpInv`에 `BIRspI`로 답하는 짝 | 공개 자료(논문 Fig 9·17, 발표 33·40쪽) |
| host가 고친 값을 먼저 쓴 뒤 `BIRspI`로 답하는 순서 | 공개 자료(논문 Fig 17A, 발표 40쪽) |
| 읽기용인 `RdAny`·`BISnpData`도 쓰기용과 같은 순서로 처리 | 단순화. 두 이름은 실제 메시지에서 가져옴([`cxl_pmu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L343-L411)) |
| HDM-D에서도 `MemWr`를 끝낸 뒤 `MemRdFwd`로 답하는 순서 | 단순화. 논문이 말하는 것은 host가 자기 캐시를 모두 I로 바꾼 뒤 답한다는 점 |
| 라인을 한쪽만 가짐 | 단순화. 실제로는 읽기만 할 때 S(Shared) 상태로 함께 가질 수 있음 |
| 라인마다 요청 하나 | 단순화. BISnp는 2라인이나 4라인을 묶을 수 있음(발표 41쪽) |
| 한 번에 한 접근만 처리 | 단순화. 실제로는 여러 요청이 겹치고 순서가 엇갈림 |
| 캐시와 filter가 가장 오래된 라인부터 비움 | 단순화. 교체 방식은 구현이 정함 |
| host가 고치지 않은 라인을 말없이 버림 | 단순화. 버렸다고 알리는 메시지도 있음(`cxl_pmu.c`의 `m2s_req_memcleanevict`) |

볼 곳은 `take_back()`과 `check()`입니다. `take_back()`은 채널만 바꿔 같은 일을 합니다. `check()`는 접근이 끝날 때마다 세 가지를 검사합니다. 옛값을 읽은 적이 없는지, 같은 라인을 양쪽이 함께 갖지 않는지, host가 가진 라인을 장치가 모두 기억하는지입니다.

```python title="hdm_model.py"
# hdm_model.py - who has to be told when host and device share device memory
from collections import Counter, OrderedDict

PAGE = 64                                      # a 4 KB page holds 64 lines of 64 B
ASK = {                                        # request the device sends to the host
    "CXL.cache": {"read": "RdAny", "write": "RdOwn", "flip": "RdOwnNoData"},
    "CXL.mem": {"read": "BISnpData", "write": "BISnpInv", "flip": "BISnpInv"},
}
DONE = {"CXL.cache": "MemRdFwd", "CXL.mem": "BIRspI"}

class System:
    """track: how the device remembers host copies. channel: how it takes them back."""

    def __init__(self, track, channel, host_lines=128, dev_lines=16,
                 filter_lines=256, trace=False):
        self.track, self.channel, self.trace = track, channel, trace
        self.host_lines, self.dev_lines = host_lines, dev_lines
        self.filter_lines = filter_lines
        self.host, self.dev = OrderedDict(), OrderedDict()   # line -> [value, dirty]
        self.mem, self.newest = Counter(), Counter()         # both start at 0
        self.device_bias = set()                             # pages; all others: host bias
        self.filter = OrderedDict()                          # lines the host may hold
        self.sent, self.stale = Counter(), 0

    def send(self, way, name, line):
        self.sent[name] += 1
        if self.trace:
            print(f"    {way}  {name:<11} line {line}")

    # --- device side: remember and take back -------------------------------
    def host_may_hold(self, line):
        if self.track == "bias":
            return line // PAGE not in self.device_bias
        return line in self.filter             # always empty when track is None

    def take_back(self, line, why):
        self.send("dev -> host", ASK[self.channel][why], line)
        value, dirty = self.host.pop(line, (None, False))
        if dirty:                              # modified data must land first
            self.send("host -> dev", "MemWr", line)
            self.send("dev -> host", "Cmp", line)
            self.mem[line] = value
        self.send("host -> dev", DONE[self.channel], line)
        self.filter.pop(line, None)

    def remember(self, line):
        if self.track == "bias":
            self.device_bias.discard(line // PAGE)
        elif self.track == "filter" and line not in self.filter:
            if len(self.filter) == self.filter_lines:
                self.take_back(next(iter(self.filter)), "write")   # filter victim
            self.filter[line] = True

    def give_page_to_device(self, page):
        if self.track == "bias" and page not in self.device_bias:
            for line in range(page * PAGE, (page + 1) * PAGE):
                self.take_back(line, "flip")
            self.device_bias.add(page)

    # --- loads and stores --------------------------------------------------
    def host_access(self, line, new=None):
        if line not in self.host:
            self.send("host -> dev", "MemRd", line)
            value, dirty = self.dev.pop(line, (None, False))
            if dirty:
                self.mem[line] = value         # inside the device, no message
            self.remember(line)
            if self.track:
                self.send("dev -> host", "Cmp-E", line)
            self.send("dev -> host", "MemData", line)
            self.host[line] = [self.mem[line], False]
            if len(self.host) > self.host_lines:
                old, (value, dirty) = self.host.popitem(last=False)
                if dirty:                      # a clean line leaves silently
                    self.send("host -> dev", "MemWr", old)
                    self.send("dev -> host", "Cmp", old)
                    self.mem[old] = value
                    self.filter.pop(old, None)
        return self.finish(self.host, line, new)

    def device_access(self, line, new=None):
        if line not in self.dev:
            if self.host_may_hold(line):
                self.take_back(line, "read" if new is None else "write")
            self.dev[line] = [self.mem[line], False]
            if len(self.dev) > self.dev_lines:
                old, (value, dirty) = self.dev.popitem(last=False)
                if dirty:
                    self.mem[old] = value
        return self.finish(self.dev, line, new)

    def finish(self, cache, line, new):
        cache.move_to_end(line)
        if new is not None:
            cache[line] = [new, True]
            self.newest[line] = new
        got = cache[line][0]
        self.stale += got != self.newest[line]
        if self.track:
            self.check()
        return got

    def check(self):
        """Nobody reads an old value, and every host copy is remembered."""
        assert self.stale == 0
        assert not self.host.keys() & self.dev.keys()
        assert all(self.host_may_hold(line) for line in self.host)
        assert len(self.filter) <= self.filter_lines

if __name__ == "__main__":
    for name, track, channel, flip in (
            ("no tracking", None, None, False),
            ("HDM-D, host bias", "bias", "CXL.cache", False),
            ("HDM-D, device bias", "bias", "CXL.cache", True),
            ("HDM-DB, snoop filter", "filter", "CXL.mem", False)):
        s = System(track, channel)
        s.host_access(0, 10)                   # the host stores 10 and keeps the line
        if flip:
            s.give_page_to_device(0)
        s.trace = True
        print(name)
        old = s.device_access(0)               # the device loads it ...
        s.device_access(0, old + 1)            # ... and stores the value plus one
        print(f"    device read {old}, host reads {s.host_access(0)}")

    print("snoop filter full")
    s = System("filter", "CXL.mem", filter_lines=1)
    s.host_access(7, 70)
    s.trace = True
    s.host_access(3)
```

```bash
python3 hdm_model.py
```

앞의 네 실험은 같은 이야기입니다. host가 0번 라인에 10을 쓰고, 장치가 읽어서 1을 더하고, host가 다시 읽습니다. 메시지는 장치가 움직이기 시작한 때부터 출력합니다.

### 아무도 기억하지 않으면

```text
no tracking
    device read 0, host reads 10
```

메시지가 하나도 나가지 않았고, 답은 둘 다 틀렸습니다. 링크가 고장 난 것도 아니고 오류도 나지 않습니다. 프로그램만 조용히 잘못된 값을 씁니다. 그래서 일관성 문제는 증상만 보고 찾기 어렵습니다.

그렇다고 기억하지 않는 방식이 잘못은 아닙니다. 장치가 스스로 값을 고치지 않으면 host 캐시와 어긋날 일이 없습니다. HDM-H는 그런 메모리 확장 장치를 위한 종류입니다. 대신 얻는 것도 있습니다. HDM-H의 읽기에는 데이터만 돌아오지만, HDM-D와 HDM-DB에서는 라인의 상태를 알리는 응답(`Cmp-S`나 `Cmp-E`)이 하나 더 옵니다(논문 Fig 8, Fig 17).

### HDM-D: 페이지마다 누구 차례인지 적습니다

회의실 예약표를 떠올리면 됩니다. 예약한 동안에는 들어갈 때마다 관리실에 묻지 않습니다. bias 표도 페이지마다 차례를 적어 두고, 장치 차례인 동안에는 묻는 일을 생략합니다. 두 상태의 뜻은 이렇습니다(발표 32쪽, 프로그래밍 모델 논문 2.1절).

- **Host Bias**: host가 사본을 갖고 있을 수 있습니다. 장치는 자기 메모리인데도 host에 물어야 합니다. 입력을 넣거나 결과를 꺼내는 동안에 맞습니다.
- **Device Bias**: host 캐시에 이 페이지의 라인이 없다고 보장됩니다. 장치는 host에 아무것도 보내지 않고 씁니다. 계산하는 동안에 맞습니다.

두 상태의 출력을 나란히 보면 차이가 드러납니다.

```text
HDM-D, host bias
    dev -> host  RdAny       line 0
    host -> dev  MemWr       line 0
    dev -> host  Cmp         line 0
    host -> dev  MemRdFwd    line 0
    host -> dev  MemRd       line 0
    dev -> host  Cmp-E       line 0
    dev -> host  MemData     line 0
    device read 10, host reads 11
HDM-D, device bias
    host -> dev  MemRd       line 0
    dev -> host  Cmp-E       line 0
    dev -> host  MemData     line 0
    device read 10, host reads 11
```

둘 다 정답인 11이 나왔습니다. Host Bias에서는 장치가 `RdAny`로 물었습니다. host는 고친 값을 `MemWr`로 돌려주고, "이제 네가 써도 된다"는 답으로 `MemRdFwd`를 보냅니다. 데이터는 장치 메모리에 있으니 이 답에는 데이터가 없습니다. 이 글의 `MemRdFwd`는 모두 host의 사본이 사라졌다는 뜻입니다. 뒤의 세 줄은 host가 결과를 다시 읽는 메시지로, 두 경우가 같습니다.

Device Bias에서는 장치의 읽기와 쓰기에 메시지가 없습니다. 공짜는 아닙니다. 차례를 바꾸는 비용을 미리 냈고, 출력은 그 뒤부터 시작했습니다. 프로그램의 `give_page_to_device()`가 그 일입니다. 페이지의 64개 라인마다 `RdOwnNoData`를 보내 사본을 거둔 다음에야 표를 바꿉니다. 순서를 바꿔 표부터 고치면 [아무도 기억하지 않는 경우](#아무도-기억하지-않으면)의 출력으로 돌아갑니다.

두 출력에서 host가 결과를 읽으려고 보내는 요청과 받는 응답은 같습니다. 달라지는 것은 장치 쪽의 일입니다. Device Bias인 페이지를 host가 건드리면 장치는 먼저 차례를 내주어야 합니다. 모델은 라인 하나만 읽어도 페이지 전체를 Host Bias로 되돌립니다.

### 차례는 언제 바꾸나

차례를 넘겨받는 시점은 두 가지입니다.

하나는 접근하는 순간입니다. 발표 33쪽의 흐름에서는 장치가 Host Bias인 라인을 `RdOwn`으로 요청하고, host가 사본을 거둔 뒤 `MemRdFwd`로 답하면 그 라인의 칸이 Device Bias로 바뀝니다. 라인마다 칸이 있으므로 물어본 라인만 바꾸면 됩니다.

다른 하나는 일을 시작하기 전입니다. `RdOwnNoData`는 데이터 없이 차례만 넘겨받는 요청이라, 쓸 영역을 미리 훑어 둘 수 있습니다. 논문은 이 요청으로 시작하는 흐름을 Bias Flip이라고 부릅니다(Fig 9).

모델은 페이지마다 칸이 하나라서 앞의 방식으로는 칸을 바꾸지 못합니다. 라인 하나만 거두고 페이지 전체를 Device Bias로 적으면 나머지 63개 라인의 사본을 놓치기 때문입니다. 그래서 미리 바꾸지 않은 페이지는 계속 Host Bias로 남고, 장치는 자기 캐시에 없는 라인을 쓸 때마다 host를 거칩니다. 값은 맞지만 느립니다. 미리 바꾸는 편이 이득인지는 [메시지 수를 세어](#메시지는-언제-줄어드나) 판단합니다.

누가 바꾸는지는 두 방식이 있습니다. 소프트웨어가 돕는 방식(software-assisted)과 하드웨어가 스스로 하는 방식(hardware autonomous)입니다. 바꾸는 단위는 4 KB 페이지이고, 어느 쪽도 고르지 않으면 Host Bias입니다([Synopsys의 CXL 해설](https://www.synopsys.com/articles/compute-express-link-standard.html)). 컨소시엄의 2021년 소개 자료는 두 bias를 드라이버가 관리하는 모드로 설명합니다. 소프트웨어 버그나 투기적 접근이 Device Bias인 메모리를 건드려도 값의 일관성은 지켜진다고 적습니다([CXL 소개 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_Overview_Presentation.pdf) 13쪽).

누가 바꾸는지는 두 방식이 있습니다. 소프트웨어가 돕는 방식(software-assisted)과 하드웨어가 스스로 하는 방식(hardware autonomous)입니다. 바꾸는 단위는 4 KB 페이지이고, 어느 쪽도 고르지 않으면 Host Bias입니다([Synopsys의 CXL 해설](https://www.synopsys.com/articles/compute-express-link-standard.html)). 컨소시엄의 2021년 소개 자료는 두 bias를 드라이버가 관리하는 모드로 설명합니다. 소프트웨어 버그나 투기적 접근이 Device Bias인 메모리를 건드려도 값의 일관성은 지켜진다고 적습니다([CXL 소개 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_Overview_Presentation.pdf) 13쪽).

### HDM-DB: 장치가 직접 돌려 달라고 합니다

HDM-DB에서는 같은 일을 BISnp로 합니다. 이번 출력은 라인마다 적어 두는 snoop filter를 쓴 경우입니다.

```text
HDM-DB, snoop filter
    dev -> host  BISnpData   line 0
    host -> dev  MemWr       line 0
    dev -> host  Cmp         line 0
    host -> dev  BIRspI      line 0
    host -> dev  MemRd       line 0
    dev -> host  Cmp-E       line 0
    dev -> host  MemData     line 0
    device read 10, host reads 11
```

앞의 Host Bias와 줄 수가 같습니다. `RdAny`가 `BISnpData`로, `MemRdFwd`가 `BIRspI`로 바뀌었을 뿐입니다. `BISnpData`는 읽으려고 사본을 찾는 요청이고, 쓰려고 할 때는 `BISnpInv`를 보냅니다. `BIRspI`의 I는 Invalid, host에 그 라인이 이제 없다는 뜻입니다.

차이는 라인이 snoop filter에 없을 때 생깁니다. host가 가져간 라인은 빠짐없이 적혀 있으므로, 없으면 물어볼 필요가 없습니다. 이 성질을 inclusive라고 합니다. 반대는 성립하지 않습니다. host가 라인을 말없이 버리면 기록은 그대로 남습니다. 그때 장치는 헛걸음을 한 번 하지만, 값이 틀리지는 않습니다.

### snoop filter는 따로 낸 길이 있어야 씁니다

HDM-D가 이 방법을 쓰지 못하는 이유는 길이 막히기 때문입니다. snoop filter의 칸은 host가 가질 수 있는 라인보다 적을 수 있습니다. 칸이 모자란 채 host의 새 읽기 요청이 오면, 장치는 다른 라인을 먼저 거둬 칸을 비워야 합니다. 그동안 새 요청은 기다립니다.

HDM-D에서 장치의 요청은 CXL.cache로 나가고, 답인 `MemRdFwd`는 host의 읽기 요청과 같은 채널로 옵니다. host에서 장치로 가는 방향을 M2S(Master to Subordinate), 반대를 S2M이라고 하며, 이 채널의 이름은 M2S Req입니다. 장치가 새 요청 때문에 그 채널을 세우면, 기다리는 답도 뒤에 갇힙니다. [Linux Plumbers 2025의 HDM-DB 발표](https://lpc.events/event/19/contributions/2062/attachments/1810/3891/lpc25-dbueso-cxl-backinvalidate.pdf)(5쪽)도 CXL.cache의 요청 채널이 M2S Req의 진행을 기다리다 막힐 수 있고, 이 제약 때문에 inclusive snoop filter를 만들 수 없다고 설명합니다.

BISnp와 BIRsp는 이 길에서 떨어져 나온 전용 채널입니다. 그래서 새 요청을 세워 둔 채로도 거두는 일을 끝낼 수 있습니다. BISnp가 CXL.cache보다 빠른 메시지라서가 아니라, **막힌 길 옆에 따로 난 길이라서** 새 채널이 필요했습니다.

## snoop filter가 가득 차면 새 요청이 기다립니다

이 상황을 모델로 만들어 봅니다. snoop filter는 한 칸뿐이고, host는 7번 라인을 고친 채 갖고 있습니다. 이때 host가 3번을 읽습니다. 프로그램의 마지막 출력입니다.

```text
snoop filter full
    host -> dev  MemRd       line 3
    dev -> host  BISnpInv    line 7
    host -> dev  MemWr       line 7
    dev -> host  Cmp         line 7
    host -> dev  BIRspI      line 7
    dev -> host  Cmp-E       line 3
    dev -> host  MemData     line 3
```

장치는 7번에 아무 볼일이 없습니다. 칸을 비우려고 거뒀을 뿐입니다. 공개 발표들은 이렇게 칸이 차서 다른 라인을 거두게 되는 일을 SF Victim이라고 부릅니다. SF는 snoop filter의 줄임입니다. 아래 그림은 같은 순서에 장치 메모리를 더한 것입니다. 파란 막대가 3번의 응답을 붙들어 둔 시간입니다.

![host가 3번 라인을 읽자 snoop filter에 빈칸이 없는 장치가 응답을 미루고 BISnpInv 7을 보내며, host가 MemWr 7로 고친 값을 돌려주고 Cmp를 받은 뒤 BIRspI 7로 답하면, 장치가 snoop filter에 3번을 적고 Cmp-E 3과 MemData 3을 보내는 순서 그림](/images/blog/cxl/diagrams/ch03-filter-victim.svg)

그림에서 세 가지를 볼 수 있습니다.

- 장치는 메모리에서 3번을 미리 읽기 시작합니다. 그래도 snoop filter에 적기 전에는 응답하지 못합니다. 적지 않고 내주면 host가 가진 사본을 모르는 상태가 됩니다.
- host의 `MemWr 7`은 막히면 안 됩니다. host는 이 쓰기가 끝나야 `BIRspI`를 보낼 수 있습니다. 그래서 데이터를 싣는 쓰기 채널(M2S RwD)은 읽기 요청이나 BISnp를 기다리지 않습니다. 논문의 채널 의존 그래프(Fig 18)에서 RwD가 기다리는 것은 응답 채널 하나뿐입니다.
- 새 요청이 기다리는 것은 고장이 아니라 설계입니다. inclusive snoop filter를 쓰는 장치는 BISnp가 끝날 때까지 M2S 요청을 막을 수 있고, 덕분에 snoop filter를 메모리 용량이 아니라 host가 캐시할 양에 맞춰 만들 수 있습니다(Hot Chips 발표 39쪽).

요청이 엇갈릴 수도 있습니다. host가 X를 읽겠다고 보낸 순간 장치도 X를 거두려는 경우입니다. 이런 충돌에 쓰는 메시지로 host의 `BIConflict`와 장치의 `BIConflictAck`가 있고, 뒤의 것은 `Cmp-E`와 같은 S2M NDR 채널로 나갑니다(`cxl_pmu.c`). HDM-DB의 충돌 흐름에서는 이 채널이 순서를 지킵니다(발표 25쪽). 모델은 요청을 하나씩 처리하므로 이 경우가 생기지 않습니다.

## 메시지는 언제 줄어드나

이제 어느 방법이 언제 유리한지 세어 봅니다. 접근 방식 셋을 100번씩 반복하고, 한 번 반복할 때마다 링크를 건너는 메시지 수의 평균을 구합니다.

- **offload**: host가 페이지 하나를 채우고, 장치가 전체를 네 번 고치고, host가 결과를 읽습니다.
- **one line**: host가 라인 하나에 쓰면 장치가 그 라인을 고칩니다. 짧은 신호를 주고받는 모양입니다.
- **host loop**: 장치는 쉬고 host만 96개 라인을 계속 읽습니다. host 캐시는 128개를 담으므로 모두 들어갑니다.

`flip`이 붙은 줄은 장치가 일하기 전에 소프트웨어가 페이지를 Device Bias로 바꾸는 경우입니다. 장치 캐시는 라인 16개라 페이지 하나를 담지 못합니다. 첫 표의 snoop filter는 256칸이라 host 캐시의 128개를 모두 적고도 남습니다. 모자란 경우는 둘째 표에서 따로 봅니다.

```python title="hdm_count.py"
# hdm_count.py - messages on the link for three access patterns
from hdm_model import PAGE, System

SETUPS = {
    "HDM-D no flip": ("bias", "CXL.cache", False),
    "HDM-D flip": ("bias", "CXL.cache", True),
    "HDM-DB filter": ("filter", "CXL.mem", False),
    "HDM-DB flip": ("bias", "CXL.mem", True),
}

def offload(s, flip, turn):
    """Host fills a page, device updates it four times, host reads it back."""
    for line in range(PAGE):
        s.host_access(line, turn)
    if flip:
        s.give_page_to_device(0)
    for _ in range(4):
        for line in range(PAGE):
            s.device_access(line, s.device_access(line) + 1)
    for line in range(PAGE):
        s.host_access(line)

def one_line(s, flip, turn):
    """Host writes one line, device answers in the same line."""
    s.host_access(0, turn)
    if flip:
        s.give_page_to_device(0)
    s.device_access(0, s.device_access(0) + 1)

def host_loop(s, flip, turn):
    """Only the host works: it keeps reading 96 lines that fit in its cache."""
    for line in range(96):
        s.host_access(line)

def per_turn(pattern, setup, turns=100, **sizes):
    track, channel, flip = SETUPS[setup]
    s = System(track, channel, **sizes)
    pattern(s, flip, 0)                        # warm up
    s.sent.clear()
    for turn in range(1, turns + 1):
        pattern(s, flip, turn * 10)
    return sum(s.sent.values()) / turns

print(f"{'messages per turn':<18}{'offload':>9}{'one line':>10}{'host loop':>11}")
for setup in SETUPS:
    row = [per_turn(p, setup) for p in (offload, one_line, host_loop)]
    print(f"{setup:<18}{row[0]:>9.0f}{row[1]:>10.0f}{row[2]:>11.0f}")

print("\nhost loop, HDM-DB filter")
for size in (64, 95, 96, 128):
    print(f"  {size:>3} entries: {per_turn(host_loop, 'HDM-DB filter', filter_lines=size):>4.0f}")
```

```bash
python3 hdm_count.py
```

```text
messages per turn   offload  one line  host loop
HDM-D no flip           832         7          0
HDM-D flip              448       133          0
HDM-DB filter           448         7          0
HDM-DB flip             448       133          0

host loop, HDM-DB filter
   64 entries:  480
   95 entries:  480
   96 entries:    0
  128 entries:    0
```

**HDM-D flip과 HDM-DB flip의 줄이 같습니다.** 모델이 라인 하나에 요청 하나를 보내므로, 채널 이름을 바꿔도 수는 그대로입니다. 이 표에서 수를 가른 것은 무엇을 기억하고 언제 거두느냐입니다. 다만 BISnp에는 여러 라인을 한꺼번에 거두는 요청이 있어, 실제로는 HDM-DB가 더 적을 수 있습니다. 이 차이는 절 끝에서 봅니다.

offload에서는 묻지 않아도 되는 구간이 길수록 이득입니다. 전환하지 않으면 네 번 훑는 동안 매번 묻느라 832개가 나갑니다. 처음 훑을 때 고친 값을 거두는 데 라인당 4개, 끝나고 host가 결과를 읽는 데 3개가 들어 64개 라인이면 448개입니다. 나머지 세 번은 훑을 때마다 라인당 요청과 답 2개씩, 모두 384개가 더해집니다. 전환하면 처음 한 번만 거두어 448개로 줍니다. 이 모델에서는 snoop filter도 448개입니다. 한 번 거둔 라인은 기록에서 지워지므로, 소프트웨어가 단계를 알려 주지 않아도 같은 결과가 됩니다. 실제 host가 읽기 전용 사본을 남긴다면 쓰기 전에 한 번 더 물어 576개로 늘지만, 매번 묻는 것보다는 여전히 적습니다.

one line에서는 전환이 손해입니다. 라인 하나를 넘기려고 나머지 63개까지 거두어 7개면 될 일에 133개가 듭니다. 페이지 단위로 적는 표에서는 라인 하나만 바꿀 수 없습니다. 같은 페이지에 신호용 라인과 계산용 데이터를 함께 두면 이 비용이 생기므로, 둘은 다른 페이지에 놓는 편이 낫습니다.

host loop에서는 snoop filter의 약점이 드러납니다. 96칸이면 추가 메시지가 없는데, 한 칸만 모자라도 480개가 됩니다. host 캐시에 자리가 있는데도, 장치가 칸을 비우려고 라인을 도로 가져가기 때문입니다. 한 칸 차이로 이렇게 갈리는 것은 가장 오래된 것부터 비우는 모델에서 순서대로 도는 접근이 최악이기 때문입니다. 같은 96개를 무작위 순서로 읽게 바꾸면 95칸에서 약 5개, 80칸에서 약 80개, 64칸에서 약 160개로 완만하게 늘어납니다. 방향은 같습니다. 칸 수를 정할 때는 메모리 용량이 아니라 host가 캐시할 양을 기준으로 삼습니다(발표 39쪽).

세 결과를 고르는 기준으로 바꾸면 이렇습니다.

| 접근 방식 | 메시지가 적은 방법 | 이유 |
|---|---|---|
| 장치가 자기 캐시보다 큰 데이터를 여러 번 훑고, 그동안 host는 읽지 않음 | bias 전환, 또는 그 페이지를 다 적을 수 있는 snoop filter | 처음 한 번만 거둠 |
| 라인 몇 개를 자주 주고받음 | snoop filter, 또는 전환하지 않기 | 필요한 라인만 거둠 |
| host가 넓은 영역을 캐시 | bias, 또는 넉넉한 snoop filter | 칸이 모자라면 host 캐시의 라인을 빼앗김 |

조건이 바뀌면 답도 바뀝니다. 같은 모델에서 offload의 조건만 바꾼 결과입니다.

| 바꾼 조건 | HDM-D no flip | flip | HDM-DB filter |
|---|---:|---:|---:|
| 그대로 | 832 | 448 | 448 |
| 장치가 한 번만 훑음 | 448 | 448 | 448 |
| 장치 캐시가 64라인 | 448 | 448 | 448 |
| snoop filter가 63칸 | 832 | 448 | 768 |
| 훑을 때마다 host가 라인 하나를 읽음 | 841 | 841 | 463 |

마지막 줄이 특히 중요합니다. host가 라인 하나만 들여다봐도 페이지가 Host Bias로 돌아가므로, 전환한 보람이 사라집니다. 진행 상황을 확인하려고 host가 결과 버퍼를 자꾸 읽는 코드가 이 경우입니다.

이 표들은 메시지 수만 비교합니다. 시간은 링크와 host가 정합니다.

HDM-DB에는 모델에 넣지 않은 이점도 있습니다. `BISnpInvBlk` 같은 묶음 요청은 라인 2개(128 B)나 4개(256 B)를 한 번에 거둡니다(발표 41쪽). 페이지 하나를 Device Bias로 바꿀 때 요청이 64개가 아니라 16개면 됩니다. 응답도 묶어서 받으면 위 표의 HDM-DB flip은 offload 352개, one line 37개로 줄어듭니다.

## BISnp가 있어야 할 수 있는 일

HDM-DB가 단지 메시지 이름을 바꾼 것이라면 새로 만들 이유가 적습니다. 전용 채널은 HDM-D로는 할 수 없던 구성을 엽니다.

- **Type 3도 자기 메모리를 고칠 수 있습니다.** Type 3에는 CXL.cache가 없어 HDM-D를 쓸 길이 없습니다. HDM-DB와 DCOH를 넣으면 메모리 안에서 계산하거나(LPC 2025 발표 2쪽), 다른 장치가 CPU를 거치지 않고 이 메모리에 접근하게 할 수 있습니다(발표 43쪽, 논문 5.3절).
- **Type 2가 큰 메모리를 올릴 수 있습니다.** HDM-D는 메모리 전체를 덮는 bias 표가 있어야 합니다. BISnp가 있으면 host가 가져간 라인만 적는 snoop filter로 충분하므로, 표의 크기가 메모리 용량을 따라 늘지 않습니다(논문 5.3절, Fig 17).
- **여러 host가 한 영역을 함께 캐시할 수 있습니다.** Shared FAM(Fabric-Attached Memory)에서 하드웨어로 일관성을 맞추려면, 장치가 host마다 사본을 기억하고 필요할 때 BISnp로 거둡니다. 이때 snoop filter 대신 모든 라인의 칸을 갖춘 full directory를 둘 수도 있습니다(논문 5.3절). 소프트웨어가 순서를 정하는 방식도 있으며, 그 차이는 [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)에서 다룹니다.

HDM-D와 HDM-DB의 경계는 세대와 겹칩니다. flit은 링크가 메시지를 담아 보내는 고정 크기의 상자입니다. CXL 2.0까지는 68B 상자만 있었고, 256B 상자와 BISnp는 CXL 3.0에서 함께 들어왔습니다. HDM-DB는 256B flit으로 동작하는 링크를 전제로 합니다. [QEMU 문서](https://github.com/qemu/qemu/blob/v11.2.0/docs/system/devices/cxl.rst)도 HDM-DB 장치에 256B flit 모드를 요구합니다. 거꾸로는 성립하지 않습니다. 메모리 확장 카드는 256B flit을 쓰면서 HDM-H로 동작할 수 있으므로, 256B flit을 쓴다는 것만으로 BISnp를 보내는 카드라고 판단하지 않습니다. 두 flit의 차이는 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에 있습니다.

### 일관성이 해 주지 않는 일

모델의 `check()`가 지키는 약속은 "각 라인을 읽으면 가장 최근 값이 나온다"까지입니다. 장치가 64개 라인 가운데 30개를 고쳤을 때 host가 결과를 읽으면, 모든 라인이 최신 값인데도 앞은 새 결과이고 뒤는 예전 결과입니다. 작업이 끝났다는 신호를 기다리는 일은 여전히 프로그램의 몫입니다. 캐시 일관성은 그 신호가 언젠가 보이게 해 줄 뿐, 언제 읽어도 되는지를 정해 주지는 않습니다.

Shared FAM을 소프트웨어 방식으로 쓸 때는 어느 host가 지금 라인의 주인인지까지 소프트웨어가 정하고, 넘길 때 캐시도 직접 비워야 합니다([Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)).

## 내 시스템에서 무엇을 볼 수 있나

장치가 어느 종류로 동작하는지 Linux에서 확인해 봅니다. 먼저 손이 가는 것은 sysfs의 `target_type`입니다. QEMU 11.2.0으로 HDM-DB를 지원하는 Type 3 하나를 만들고, 게스트(Debian 13, 커널 6.12.122)에서 읽었습니다. 게스트를 띄우는 방법은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에 있고, 그 명령에서 `cxl-upstream`, `cxl-downstream`, `cxl-type3` 줄을 모두 지우고 다음 한 줄로 바꿉니다. switch 없이 root port에 바로 꽂으므로 장치 주소는 `0000:0d:00.0`이 됩니다.

```bash
  -device cxl-type3,bus=rp0,volatile-memdev=vmem0,id=cxl-vmem0,sn=0x10,x-256b-flit=on,hdm-db=on \
```

게스트 안에서는 이렇게 읽습니다.

```bash
cd /sys/bus/cxl/devices
grep . decoder*/target_type
grep . decoder0.0/cap_*
```

```text
decoder1.0/target_type:expander
decoder2.0/target_type:expander
decoder2.1/target_type:expander
decoder2.2/target_type:expander
decoder2.3/target_type:expander
decoder0.0/cap_pmem:1
decoder0.0/cap_ram:1
decoder0.0/cap_type2:1
decoder0.0/cap_type3:1
```

decoder는 주소 범위를 장치에 이어 주는 레지스터 묶음입니다([Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)). `decoder2.0`부터 `2.3`까지가 이 장치의 것이고, `decoder1.0`은 host bridge의 것입니다. HDM-DB를 켰는데도 `expander`이고, `hdm-db=off`로 다시 띄워도 똑같이 나옵니다. **`target_type`으로는 장치가 HDM-DB를 지원하는지 알 수 없습니다.**

`decoder0.0`은 장치가 아니라 플랫폼의 주소 창(window)이라 `target_type`이 없습니다. 펌웨어가 ACPI의 CEDT(CXL Early Discovery Table)에 적은 제한에서 `cap_*`이 나옵니다. `cap_type2`는 장치가 일관성을 맡는 메모리를, `cap_type3`은 HDM-H를 이 창에 둘 수 있다는 뜻입니다. 창이 BISnp를 허용하는지도 따로 정하지만(QEMU에서는 `cxl-fmw.0.back-invalidate=on`), 이 커널은 sysfs로 보여 주지 않습니다.

### 레지스터에는 더 많이 적혀 있습니다

차이는 장치의 레지스터에 있습니다. 볼 것은 세 가지입니다.

| 위치 | 알 수 있는 것 |
|---|---|
| HDM Decoder Capability의 bit 22:21 | 장치가 지원하는 모델 |
| CXL BI Decoder Capability(ID 12)가 있는지 | BISnp 지원 여부 |
| decoder마다 있는 Control의 bit 12, 13 | 그 범위에 정해진 종류 |

위치는 [QEMU의 `cxl_component.h`](https://github.com/qemu/qemu/blob/v11.2.0/include/hw/cxl/cxl_component.h)와 [Linux의 `cxl.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxl.h#L59-L65)에서 확인할 수 있습니다.

마지막 줄의 bit 12(Linux 이름은 `CXL_HDM_DECODER0_CTRL_HOSTONLY`)가 1이면 HDM-H입니다. 0이면 장치가 일관성을 맡는 범위이고, bit 13(BI)이 1이면 BISnp를 보낼 수 있으므로 HDM-DB, 0이면 HDM-D입니다. 이 두 비트는 decoder가 commit된 뒤에야 실제 설정으로 읽습니다. commit은 소프트웨어가 적은 범위를 하드웨어가 받아들여 쓰기 시작하는 단계입니다. bit 12는 장치뿐 아니라 host bridge와 switch의 decoder에도 있습니다.

다음 프로그램은 이 값을 읽기만 합니다. 인자는 장치의 PCI 주소이며, `cxl list -M` 출력의 `host` 항목에 나옵니다. root 셸에서 실행하며, Secure Boot 등으로 kernel lockdown이 걸린 시스템에서는 커널이 접근을 막습니다. `Invalid argument`가 나오면 드라이버가 그 영역을 독점한 것이므로, `cxl_pci` 드라이버를 떼고 다시 읽습니다.

```python title="hdm_mode.py"
# hdm_mode.py - read the HDM coherency bits of a CXL memory device (Linux, root)
import mmap
import struct
import sys

dev = f"/sys/bus/pci/devices/{sys.argv[1]}"
cfg = open(f"{dev}/config", "rb").read()
if len(cfg) < 4096 or cfg[:2] == b"\xff\xff":
    sys.exit("need root and a PCIe device that responds")

def u32(buf, at):
    return struct.unpack_from("<I", buf, at)[0]

def component_block():                         # Register Locator DVSEC, ID 8
    at = 0x100
    while at:
        if u32(cfg, at) & 0xFFFF == 0x23 and u32(cfg, at + 4) & 0xFFFF == 0x1E98 \
                and cfg[at + 8] == 8:
            size = u32(cfg, at + 4) >> 20
            for e in range(at + 0xC, at + size, 8):
                lo, hi = u32(cfg, e), u32(cfg, e + 4)
                if lo >> 8 & 0xFF == 1:        # 1 = component registers
                    return lo & 7, hi << 32 | lo & 0xFFFF0000
        at = u32(cfg, at) >> 20
    sys.exit("no component registers")

bar, base = component_block()
with open(f"{dev}/resource{bar}", "rb") as f:
    regs = mmap.mmap(f.fileno(), 0x2000, prot=mmap.PROT_READ, offset=base)

cm = 0x1000                                    # CXL.cachemem registers
caps = {}
for i in range(1, (u32(regs, cm) >> 24) + 1):
    head = u32(regs, cm + 4 * i)
    caps[head & 0xFFFF] = cm + (head >> 20)

if 5 not in caps:                              # optional on Type 2 devices
    sys.exit("no HDM decoder capability")
hdm = caps[5]
cap = u32(regs, hdm)
# QEMU 11.2 sets only 0 and 3; print any other value as a number
models = {0: "unknown", 3: "host-only or device coherent"}
model = cap >> 21 & 3
print("supported models:", models.get(model, f"value {model}"))
print("BI decoder capability:", "yes" if 12 in caps else "no")
count = cap & 15
for n in range(count * 2 or 1):
    ctrl = u32(regs, hdm + 0x20 * n + 0x20)
    print(f"decoder {n}: committed={ctrl >> 10 & 1} type={ctrl >> 12 & 1} bi={ctrl >> 13 & 1}")
```

```bash
python3 hdm_mode.py 0000:0d:00.0
```

```text
supported models: host-only or device coherent
BI decoder capability: yes
decoder 0: committed=0 type=1 bi=0
decoder 1: committed=0 type=1 bi=0
decoder 2: committed=0 type=1 bi=0
decoder 3: committed=0 type=1 bi=0
```

`no component registers`가 나오면 이 방식으로 레지스터 위치를 알리지 않는 장치라 이 프로그램으로는 읽을 수 없습니다.

`hdm-db=off`로 띄우면 앞의 두 줄이 `unknown`과 `no`로 바뀝니다. sysfs에서는 같아 보이던 두 장치가 여기서 갈립니다.

그런데 HDM-DB를 지원하는 장치의 `type`이 왜 HDM-H를 뜻하는 1일까요? 장치가 정한 값이 아니라 Linux가 써 넣은 값입니다. 게스트에서 드라이버를 떼고 장치를 reset(레지스터를 초기값으로 되돌리는 일)한 뒤 읽으면 모두 0이고, 드라이버를 붙이면 1이 됩니다. 실제 장비에서는 따라 하지 않습니다. 사용 중인 CXL 메모리의 드라이버를 떼거나 장치를 reset하면 그 메모리를 쓰던 시스템이 멈출 수 있습니다. v6.12의 드라이버는 아직 commit되지 않은 decoder를 만나면 메모리 장치는 모두 HDM-H라고 보고 이 비트를 켭니다. region은 decoder들을 묶어 실제로 쓸 메모리 구간을 만든 것인데, 사용자가 만드는 region도 HDM-H로 만듭니다.

### 펌웨어가 먼저 정해 두었다면

드라이버보다 먼저 펌웨어가 decoder를 commit했다면 결과가 다릅니다. Linux는 그 설정을 존중해 bit 12를 그대로 읽습니다. 그래서 HDM-DB로 설정된 Type 3는 `accelerator`로 보여야 합니다. 게스트의 펌웨어는 이 일을 하지 않으므로, 드라이버를 잠시 떼고 그 역할을 대신해 봅니다.

> ⚠️ 아래 프로그램과 `unbind`·`bind` 명령은 QEMU 게스트에서만 씁니다. 레지스터 위치와 주소가 이 게스트에 맞춰져 있고, 실제 장비의 decoder를 고치면 사용 중인 메모리가 사라져 시스템이 멈출 수 있습니다. 게스트는 다시 켜면 원래대로 돌아갑니다.

```python title="fake_firmware.py"
# fake_firmware.py - QEMU 11.2 guest only: commit decoder 0 as device coherent
import mmap
import sys

HDM = 0x1128                                   # HDM decoder registers in BAR 0
with open(f"/sys/bus/pci/devices/{sys.argv[1]}/resource0", "r+b") as f:
    regs = memoryview(mmap.mmap(f.fileno(), 0x2000)).cast("I")
for at, value in ((0x04, 2),                   # enable the decoders
                  (0x10, 0), (0x14, 0x100),    # base 0x100_0000_0000
                  (0x18, 256 << 20), (0x1C, 0),  # size 256 MB
                  (0x20, 1 << 13 | 0 << 12 | 1 << 9)):  # BI=1, type=0, commit
    regs[(HDM + at) // 4] = value
```

```bash
D=0000:0d:00.0
echo $D > /sys/bus/pci/drivers/cxl_pci/unbind
python3 fake_firmware.py $D
echo $D > /sys/bus/pci/drivers/cxl_pci/bind
sleep 3
grep . /sys/bus/cxl/devices/decoder2.*/target_type
python3 hdm_mode.py $D
```

```text
/sys/bus/cxl/devices/decoder2.0/target_type:accelerator
/sys/bus/cxl/devices/decoder2.1/target_type:expander
/sys/bus/cxl/devices/decoder2.2/target_type:expander
/sys/bus/cxl/devices/decoder2.3/target_type:expander
supported models: host-only or device coherent
BI decoder capability: yes
decoder 0: committed=1 type=0 bi=0
decoder 1: committed=0 type=1 bi=0
decoder 2: committed=0 type=1 bi=0
decoder 3: committed=0 type=1 bi=0
```

같은 Type 3 장치인데 `decoder2.0`만 `accelerator`가 됐습니다. 같은 순서로 bit 12에 1을 쓰고 commit하면 `expander`가 됩니다. [커널의 sysfs 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-bus-cxl#L295-L304)도 이 값을 Type 2 메모리와 Type 3 메모리의 구분이라고 설명합니다. 그러나 commit된 decoder에서 드라이버가 실제로 옮기는 것은 bit 12 하나라서, 이 실험처럼 Type 3도 `accelerator`가 됩니다. commit된 decoder에서 `accelerator`는 "이 범위는 장치가 일관성을 맡는다"로, `expander`는 "HDM-H다"로 읽으면 맞습니다. commit 전의 `expander`는 드라이버의 기본값일 뿐입니다.

bit 13에도 1을 썼는데 `bi=0`으로 남았습니다. QEMU 11.2.0이 이 비트의 쓰기를 받지 않기 때문입니다. 실제 장비에서는 `committed=1`인 줄만 봅니다. Type 2의 그 줄이 `type=0`, `bi=0`이면 HDM-D입니다. `committed=0`이면 0은 아직 정하지 않았다는 뜻일 수 있습니다.

### 여기까지는 볼 수 없습니다

레지스터가 알려 주는 것은 정해진 규칙이지 지금의 상태가 아닙니다. 어느 페이지가 Device Bias인지, snoop filter가 얼마나 찼는지는 장치 안의 구현이라 이 방법으로 보이지 않습니다. QEMU도 도움이 되지 않습니다. `hdm-db=on`은 레지스터를 바꿀 뿐, 장치 모델이 BISnp를 주고받지는 않습니다.

실제 장비에서 가장 가까운 단서는 성능 카운터입니다. Linux의 [`cxl_pmu` 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L400-L406)는 BISnp를 종류별로 세는 이벤트를 `s2m_bisnp_inv` 같은 이름으로 내놓습니다. 장치나 포트가 이 카운터를 갖췄을 때만 쓸 수 있습니다. 장치도 쉬고 이 메모리를 함께 쓰는 다른 host도 없는데, host의 읽기만으로 `s2m_bisnp_inv`나 묶음 요청을 세는 `s2m_bisnp_invblk`가 늘면, 앞의 host loop처럼 snoop filter가 모자란 경우를 의심할 수 있습니다.

## 자주 하는 실수

### "bias와 BISnp 가운데 하나를 고른다"

bias는 기억하는 방법이고 BISnp는 거두는 길입니다. HDM-DB 장치도 bias로 기억할 수 있고, 그때 페이지 전환을 BISnp로 합니다. 고를 수 있는 것은 bias와 snoop filter입니다.

### "Type 3의 HDM은 언제나 HDM-H다"

메모리만 늘리는 카드라면 대개 그렇습니다. Type 3도 DCOH를 갖추면 HDM-DB를 쓸 수 있습니다. 쓸 수 없는 것은 HDM-D입니다.

## 정리

- 장치가 라인을 쓰기 전에 host의 사본을 거두지 않으면, 오류 표시 없이 양쪽이 옛값을 씁니다. HDM-H는 장치가 일관성을 맡지 않는 종류로, 스스로 값을 고치지 않는 메모리 확장 장치에 맞습니다.
- HDM-D와 HDM-DB를 가르는 것은 거두는 채널입니다. 라인을 하나씩 거두는 모델에서는 메시지 수가 기억하는 방법과 접근 방식으로 갈렸고, HDM-DB는 묶음 요청으로 여기서 더 줄일 수 있습니다.
- 페이지를 오래 독점하면 bias 전환이 이득이고, 라인 하나를 자주 주고받으면 손해입니다. snoop filter는 둘 다 잘 맞지만, 칸이 모자라면 host 캐시의 라인을 빼앗습니다.
- BISnp가 따로 있는 이유는 새 요청을 세워 둔 채로도 사본을 거두기 위해서입니다. host의 쓰기 채널이 막히지 않아야 이 순서가 끝납니다.
- Linux의 `target_type`은 commit된 decoder에서만 일관성 종류를 알려 주며, HDM-D와 HDM-DB는 구분하지 못합니다.

## 다음 편

[Ch 4: Pooling·GFAM·Fabric — Multi-host 메모리 공유](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)에서는 사본을 가진 host가 여럿일 때로 넘어갑니다. 메모리를 나누어 빌려주는 방식과, 한 영역을 함께 쓰는 방식을 구분합니다.

## 관련 항목

- [Ch 7: CXL.cache](/blog/embedded/hardware/cxl/chapter07-cxl-cache) — HDM-D가 빌려 쓰는 요청 채널의 전체 메시지
- [Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — `MemRd`·`Cmp`·`MemData`가 오가는 채널과 decoder의 주소 계산
- [Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver) — decoder가 commit되기까지의 드라이버 순서
- [Cache Coherency 프로토콜](/blog/embedded/performance-engineering/part4-09-cache-coherency) — CPU 코어끼리 같은 문제를 푸는 방법
- [HBM·GDDR 심화 Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 지연 시간과 대역폭에서 필요한 동시 요청 수를 구하는 계산

## 시리즈 자료 출처 안내

- [Coherence Deep Dive for CXL](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) — Rob Blankenship, CXL 컨소시엄, Hot Chips 2022 튜토리얼. 24~25쪽(HDM 세 종류와 채널), 30~37쪽(DCOH, bias 표, HDM-D 흐름), 39~41쪽(HDM-DB, snoop filter, 묶음 요청), 43~44쪽(P2P와 공유 메모리)
- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 3.5절(CXL.mem 흐름, Fig 8·9), 5.2~5.3절(Back-Invalidate와 공유 메모리, Fig 17·18)
- [CXL HDM-DB Support in Linux](https://lpc.events/event/19/contributions/2062/attachments/1810/3891/lpc25-dbueso-cxl-backinvalidate.pdf) — Davidlohr Bueso, Linux Plumbers Conference 2025. 2쪽과 5~6쪽(snoop filter와 BISnp가 생기는 경우), 9쪽(장치 종류별 HDM)
- [A Programming Model for Disaggregated Memory over CXL](https://arxiv.org/abs/2407.16300) — 2.1절(페이지 단위의 host-bias와 device-bias)
- [Linux v6.12 `core/hdm.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/hdm.c#L880-L926) — `init_hdm_decoder()`가 commit 여부에 따라 종류를 정하고 bit 12를 쓰는 부분. [`core/port.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/port.c#L132-L145)의 `target_type_show()`, [`core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2537), [`cxl_pmu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L400-L406)의 BISnp 이벤트
- [QEMU v11.2.0 `cxl-component-utils.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/cxl/cxl-component-utils.c), [`cxl_type3.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/mem/cxl_type3.c) — `hdm-db` 속성이 바꾸는 레지스터와 쓰기 마스크

