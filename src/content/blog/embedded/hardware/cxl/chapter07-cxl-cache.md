---
title: "Ch 7: CXL.cache — D2H·H2D 흐름과 coherency state"
slug: "embedded/hardware/cxl/chapter07-cxl-cache"
date: 2026-05-16T09:07:00
description: "네트워크 카드와 CPU가 host 메모리의 카운터 하나를 함께 고칠 때, CXL.cache가 옛값을 막는 순서를 실행되는 모델로 따라가고 PCIe DMA·AtomicOps로 충분한 경우와 비교합니다."
series: "CXL 4.0 Internals"
seriesOrder: 7
tags: [cxl-cache, d2h, h2d, mesi, snoop]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL.cache는 장치가 host 메모리의 사본을 자기 캐시에 두고 고치게 해 주는 프로토콜입니다.** 고치기 전에는 host의 허락을 받고, 다른 쪽이 그 값을 찾으면 돌려줍니다. 같은 자리를 여러 번 고칠 때 이득이고, 한 번 쓰고 끝나는 데이터라면 PCIe DMA가 더 단순하고 메시지도 적습니다.

## 어떤 문제를 푸는가

네트워크 카드가 패킷을 처리할 때마다 host 메모리의 카운터에 1을 더합니다. CPU도 같은 카운터에 더하고, 가끔 읽습니다. 카드는 어떻게 더해야 할까요?

PCIe 장치는 DMA(Direct Memory Access)로 값을 읽어 와서, 1을 더하고, 다시 씁니다. 그 사이에 CPU가 더한 값은 사라집니다. 카운터가 10일 때 카드가 10을 읽고, CPU가 11로 고치고, 카드가 자기가 계산한 11을 씁니다. 두 번 더했는데 11입니다. 오류 표시는 어디에도 나오지 않습니다.

PCIe에는 이 경우를 위한 AtomicOps도 있습니다. "여기에 1을 더해 달라"고 부탁하면 host 쪽에서 한 번에 처리합니다. 값은 맞지만 더할 때마다 링크를 왕복합니다. CXL.cache는 다른 길을 냅니다. 카드가 카운터를 자기 캐시로 가져와 그 자리에서 더합니다. 그 대신 새 문제가 생깁니다. 같은 카운터의 사본이 CPU와 카드에 하나씩 있을 수 있습니다.

이 글은 이 카운터 하나를 끝까지 따라갑니다. **누가 언제 고쳐도 된다는 허락을 받고, 누가 옛값을 못 쓰게 막는가? 그리고 이 카드에 CXL.cache가 정말 필요한가?**

[Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)이 장치에 달린 메모리를 다뤘다면, 여기서는 host 메모리를 장치가 캐시합니다. 다만 host는 여기서 CPU와 그 캐시에 host 메모리까지 묶어 부르는 말이고, 장치는 카드입니다. [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture)의 분류로는 Type 1과 Type 2가 CXL.cache를 씁니다. 캐시는 64 B짜리 캐시 라인 단위로 움직이며, 줄여서 라인이라고 부릅니다. 상대의 캐시에 사본이 있는지 묻고 상태를 바꾸게 하는 일이 snoop입니다.

## 허락은 네 상태로 적습니다

양쪽이 마음대로 고치지 못하게 하려면, 라인마다 "지금 무엇을 해도 되는지"를 적어 두어야 합니다. CXL.cache는 CPU 캐시에서 널리 쓰는 MESI라는 네 상태를 씁니다.

| 상태 | 읽기 | 쓰기 | 다른 캐시의 사본 | 메모리의 값 |
|------|:---:|:---:|---|---|
| M(Modified) | 됨 | 됨 | 없음 | 옛값 |
| E(Exclusive) | 됨 | 됨 | 없음 | 최신 |
| S(Shared) | 됨 | 안 됨 | 있을 수 있음 | 최신 |
| I(Invalid) | 안 됨 | 안 됨 | 있을 수 있음 | 이 상태만으로는 모름 |

쓰려면 먼저 다른 사본이 모두 사라져야 합니다. 그래서 E와 M은 한 번에 한 곳에만 있습니다. E에서 값을 고치면 M이 되는데, 이때는 이미 허락을 받았으므로 아무에게도 알리지 않습니다. M인 라인은 최신 값이 거기에만 있으므로 그냥 버릴 수 없고, host에 돌려주어야 합니다.

누가 무엇을 갖고 있는지 기록하는 일은 host가 도맡습니다. 도서관과 비슷합니다. 장치는 책을 빌리는 사람이고, 대출 장부를 쥔 사서는 host입니다. 빌리는 사람끼리 직접 연락하지 않습니다. 장치도 CPU 캐시나 다른 장치와 직접 이야기하지 않고 host에만 묻습니다. 복잡한 일을 host에 몰아 장치를 단순하게 만들려는 설계입니다([해설 논문](https://arxiv.org/abs/2306.11227) 3.4절).

허락은 GO(Global Observation)라는 응답으로 옵니다. "이 요청은 시스템 전체에 반영됐다"는 표시이고, 장치가 어떤 상태로 라인을 가져도 되는지가 함께 적혀 있습니다. `GO-S`면 읽기만, `GO-E`면 고쳐도 됩니다.

## 메시지는 여섯 채널로 나뉩니다

허락을 묻고, 답하고, 데이터를 보내는 일은 서로 다른 채널로 갑니다. 방향마다 요청(Req)·응답(Rsp)·데이터(Data) 셋이 있어 모두 여섯입니다. 장치에서 host로 가는 방향을 D2H(Device to Host), 반대를 H2D(Host to Device)라고 합니다.

| 채널 | 이 글에 나오는 메시지 | 뜻 |
|------|------|------|
| D2H Req | `RdShared` | 읽을 사본을 달라 |
| | `RdOwn` | 고칠 테니 나만 갖게 해 달라 |
| | `RdCurr` | 지금 값만 보여 달라. 상태는 받지 않음 |
| | `DirtyEvict` | 고친 라인을 돌려주겠다 |
| | `ItoMWr` | 사본 없이 라인 전체를 바로 쓰겠다 |
| H2D Rsp | `GO-S`, `GO-E` | 허락과 상태 |
| | `GO_WritePull` | 반영할 테니 데이터를 보내라 |
| H2D Req | `SnpData` | 읽을 곳이 생겼으니 S나 I로 내려라. 이 글의 모델은 S로 내림 |
| | `SnpInv` | 고칠 곳이 생겼으니 사본을 지워라 |
| D2H Rsp | `RspIHitSE` 등 | snoop의 결과 |
| D2H·H2D Data | 데이터 | 64 B |

D2H 요청은 모두 15종류입니다([CXL 컨소시엄의 Hot Chips 2022 발표](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) 22쪽). 여기 없는 것 가운데 하나만 알아 두면 됩니다. `RdOwnNoData`는 데이터 없이 허락만 받는 요청으로, 갖고 있던 S를 E로 올리거나 라인 전체를 새로 쓸 때 씁니다. Ch 3에서 장치가 읽을 때 쓴 `RdAny`도 15종류 가운데 하나입니다. H2D 요청에는 상태를 그대로 두고 지금 값만 묻는 `SnpCur`도 있지만 이 글에서는 쓰지 않습니다.

snoop의 응답은 이름을 둘로 끊어 읽습니다. 앞의 `RspI`와 `RspS`는 응답한 뒤의 상태이고, 뒤는 그 전에 무엇이 있었는지입니다. `RspIHitSE`는 "S나 E로 갖고 있다가 지웠다", `RspSFwdM`은 "고친 값을 보내고 S로 내렸다"입니다.

채널은 서로 기다리지 않습니다. 그래서 `GO-E`와 데이터는 어느 쪽이 먼저 와도 이상하지 않고, 장치는 둘 다 받아야 일을 시작합니다. 이 자유에 예외가 딱 하나 있는데, [엇갈리는 경우](#길이-엇갈리면-누가-막나)를 볼 때 그것이 왜 필요한지 드러납니다.

## 카운터 하나를 따라가 보기

메시지 이름만으로는 언제 무엇이 오가는지 잡히지 않습니다. 장치와 host, 여섯 채널을 흉내 내는 작은 모델로 카운터를 따라가 봅니다. Node.js 24의 표준 기능만 씁니다. 실제 링크가 아니므로 시간은 의미가 없고, 메시지의 순서와 수만 봅니다.

| 부분 | 성격 |
|---|---|
| 요청과 응답의 짝, `GO`와 데이터의 분리, E에서 M으로 조용히 바뀌는 것 | 공개 자료(발표 13·20·21쪽) |
| 엇갈릴 때의 두 규칙 | 공개 자료(해설 논문 3.4절과 Fig 7) |
| host가 라인마다 한 번에 한 요청만 처리 | 해설 논문은 snoop이 끝날 때까지 뒤의 요청을 세운다고 설명. [정형화 논문](https://arxiv.org/abs/2410.15908) 6쪽도 snoop의 답을 다 받기 전에는 같은 주소에 GO를 보내지 못한다고 적음 |
| host가 빌려준 라인을 빠짐없이 기억 | 해설 논문 5.4절의 snoop filter. 칸이 모자라는 경우는 없음 |
| `GO-E`는 왔고 데이터가 아직일 때 snoop이 오면, 장치가 한 번 더한 뒤 답함 | 가정 |
| S인 라인을 고칠 때도 `RdOwn`으로 데이터를 다시 받음 | 가정. `RdOwnNoData`를 쓰면 데이터 하나가 줄어듦 |
| CPU 캐시와 host 메모리를 한 자리로 합침. host 안의 snoop은 세지 않음 | 단순화 |
| 장치 캐시는 넘치지 않고, 장치는 일을 하나씩 처리 | 단순화 |
| PCIe 요청은 보낸 순서대로 도착 | 가정 |
| 캐시하는 접근과 PCIe 요청·`ItoMWr`를 같은 라인에 섞지 않음 | 단순화. 모델의 host는 PCIe 요청과 `ItoMWr`를 처리할 때 장치를 snoop하지 않음 |

모델은 길어서 접어 두었습니다. 읽어 볼 곳은 세 군데입니다. `send()`가 채널마다 순서를 지키고, `device()`가 허락과 데이터를 기다리며, `use()`와 `check()`가 심판입니다. 심판은 모든 덧셈을 따로 세어 두고, 옛값을 쓰거나 두 곳이 함께 고칠 수 있게 되면 기록합니다.

<details>
<summary>cxlcache.mjs — 장치 하나와 host 하나의 상태 기계</summary>

```js title="cxlcache.mjs"
// cxlcache.mjs - one host and one device sharing lines of host memory
const CHANNEL = {
  RdOwn: "D2H Req", RdShared: "D2H Req", RdCurr: "D2H Req",
  DirtyEvict: "D2H Req", ItoMWr: "D2H Req",
  SnpInv: "H2D Req", SnpData: "H2D Req",
  "GO-S": "H2D Rsp", "GO-E": "H2D Rsp", GO_WritePull: "H2D Rsp",
  MRd: "PCIe up", MWr: "PCIe up", FetchAdd: "PCIe up", CplD: "PCIe down",
};
const ASK = {                                    // what the device sends for each job
  add: "RdOwn", read: "RdShared", current: "RdCurr", evict: "DirtyEvict", stream: "ItoMWr",
  dmaRead: "MRd", dmaAdd: "MRd", dmaWrite: "MWr", fetchAdd: "FetchAdd",
};

export class System {
  constructor({ rules = {}, delay = () => 1, trace = false } = {}) {
    this.rules = { snoop: true, order: true, bogus: true, ...rules };
    Object.assign(this, { delay, trace, now: 0, events: [], serial: 0, arrived: {} });
    this.mem = {}; this.newest = {};             // line -> two 8-byte counters
    this.cpu = {}; this.holds = {};              // CPU state, what the host lent out
    this.busy = {}; this.queue = {};             // host: one transaction per line
    this.dev = {}; this.job = null; this.todo = [];
    this.messages = 0; this.payload = 0; this.stale = 0; this.conflict = 0;
  }
  at(time, run) { this.events.push({ time, run, n: this.serial++ }); }
  run() {
    while (this.events.length) {
      this.events.sort((a, b) => a.time - b.time || a.n - b.n);
      const e = this.events.shift();
      this.now = e.time; e.run(); this.check();
    }
    return this;
  }

  // --- link: each channel keeps its own order, channels do not wait for each other
  send(way, name, x, body = {}, bytes = 0) {
    const ch = CHANNEL[name] ?? `${way} ${name === "Data" ? "Data" : "Rsp"}`;
    let t = Math.max(this.now + this.delay(ch), this.arrived[ch] ?? 0);
    if (ch === "H2D Req" && this.rules.order) t = Math.max(t, this.arrived[`GO ${x}`] ?? 0);
    if (ch === "H2D Rsp") this.arrived[`GO ${x}`] = t;
    this.arrived[ch] = t;
    this.messages++; this.payload += bytes;
    this.at(t, () => {
      way === "D2H" ? this.host(name, x, body) : this.device(name, x, body);
      if (this.trace) console.log(`  ${String(t).padStart(3)}  ${ch}  `.padEnd(17)
        + (name + (body.bogus ? " (bogus)" : "")).padEnd(15)
        + `device=${this.dev[x]?.st ?? "I"} cpu=${this.cpu[x] ?? "I"}`);
    });
  }

  // --- device: one job at a time -------------------------------------------------
  deviceOp(kind, x, word = 0, bytes = 8) {
    this.touch(x); this.todo.push({ kind, x, word, bytes }); this.next();
  }
  next() {
    if (this.job || !this.todo.length) return;
    const op = this.todo.shift(), line = this.dev[op.x], st = line?.st ?? "I";
    const hit = op.kind === "add" ? /[EM]/.test(st) : op.kind === "read" && st !== "I";
    if (hit) {                                   // permission is here: no message
      if (op.kind === "add") line.st = "M";
      this.use(op, line.data);
    } else if (op.kind !== "evict" || st === "M") {
      this.job = op;
      const up = { dmaWrite: op.bytes, fetchAdd: 8 }[op.kind];
      this.send("D2H", ASK[op.kind], op.x, op, up);
      if (op.kind !== "dmaWrite") return;        // MWr is posted: nothing comes back
      this.job = null;
    }
    this.next();
  }
  device(name, x, body) {
    const op = this.job;
    if (name.startsWith("Snp")) {                // granted but no data yet: finish first
      if (op?.x === x && op.go && !op.data) op.snoop = name; else this.answer(name, x);
      return;
    }
    if (name === "GO_WritePull") {
      const line = this.dev[x], evict = op.kind === "evict";
      this.send("D2H", "Data", x, evict ? { data: [...line.data], bogus: line.st !== "M" } : {}, 64);
      if (evict) line.st = "I";
    } else if (name === "CplD") {
      if (op.kind === "dmaAdd")
        this.send("D2H", "MWr", x, { word: op.word, value: body.data[op.word] + 1 }, 8);
    } else {
      if (name === "Data") op.data = body.data; else op.go = name.at(-1);
      if (!op.data || (!op.go && op.kind !== "current")) return;
      if (op.go) this.dev[x] = { st: op.kind === "add" ? "M" : op.go, data: op.data };
      this.use(op, op.data);
      if (op.snoop) this.answer(op.snoop, x);
    }
    this.job = null; this.next();
  }
  answer(snoop, x) {
    const line = this.dev[x] ?? { st: "I" }, was = line.st, to = snoop === "SnpInv" ? "I" : "S";
    if (was !== "I") line.st = to;
    this.send("D2H", was === "I" ? "RspIHitI" : `Rsp${to}${was === "M" ? "FwdM" : "HitSE"}`, x);
    if (was === "M") this.send("D2H", "Data", x, { data: [...line.data] }, 64);
  }

  // --- host: CPU cache and memory in one place, one transaction per line ----------
  cpuOp(kind, x, word = 0) { this.touch(x); this.enter(x, { cpu: kind, word }); }
  enter(x, req) { (this.queue[x] ??= []).push(req); this.serve(x); }
  serve(x) {
    while (!this.busy[x] && this.queue[x]?.length) {
      const req = this.queue[x].shift(), { name, word } = req, mem = this.mem[x];
      if (req.cpu) {
        const add = req.cpu === "add";
        if (this.rules.snoop && (add ? this.holds[x] : this.holds[x] === "E")) {
          this.busy[x] = req;
          this.send("H2D", add ? "SnpInv" : "SnpData", x);
        } else this.cpuDone(x, req);
      } else if (name === "DirtyEvict" || name === "ItoMWr") {
        this.busy[x] = req;
        this.send("H2D", "GO_WritePull", x);
      } else if (name === "MWr" || name === "FetchAdd") {
        mem[word] = req.value ?? mem[word] + 1;
        this.newest[x][word]++; this.cpu[x] = "I";
        if (name === "FetchAdd") this.send("H2D", "CplD", x, {}, 8);
      } else if (name === "MRd") {
        this.send("H2D", "CplD", x, { data: [...mem] }, req.bytes);
      } else {                                   // RdOwn, RdShared, RdCurr
        const st = { RdOwn: "E", RdShared: "S" }[name];
        if (st) { this.holds[x] = st; this.send("H2D", `GO-${st}`, x); }
        if (st === "E") this.cpu[x] = "I"; else if (this.cpu[x] === "M") this.cpu[x] = "S";
        this.send("H2D", "Data", x, { data: [...mem] }, 64);
      }
    }
  }
  host(name, x, body) {
    if (CHANNEL[name]) return this.enter(x, { ...body, name });   // a new request
    const req = this.busy[x];
    if (req.name === "ItoMWr") {
      this.mem[x][req.word]++; this.newest[x][req.word]++; this.cpu[x] = "I";
    } else if (req.name === "DirtyEvict") {
      if (!(body.bogus && this.rules.bogus)) this.mem[x] = body.data;
      this.holds[x] = null;
    } else {                                     // answer to a snoop, in either order
      if (name === "Data") req.data = body.data; else req.rsp = name;
      if (!req.rsp || (req.rsp.endsWith("FwdM") && !req.data)) return;
      if (req.data) this.mem[x] = req.data;
      this.holds[x] = req.rsp.startsWith("RspS") ? "S" : null;
      this.cpuDone(x, req);
    }
    this.busy[x] = null; this.serve(x);
  }
  cpuDone(x, req) {
    if (req.cpu === "add") this.cpu[x] = "M"; else if (this.cpu[x] !== "M") this.cpu[x] = "S";
    this.use({ kind: req.cpu, x, word: req.word }, this.mem[x]);
  }

  // --- referee: knows the newest value, takes no part in the protocol -------------
  touch(x) { this.mem[x] ??= [0, 0]; this.newest[x] ??= [0, 0]; }
  use({ kind, x, word }, data) {
    if (kind !== "add" && kind !== "read") return;
    if (data[word] !== this.newest[x][word]) this.stale++;
    if (kind === "add") { data[word]++; this.newest[x][word]++; }
  }
  check() {                                      // a writer must be alone
    for (const x in this.dev) {
      const d = this.dev[x].st, c = this.cpu[x] ?? "I";
      if ((/[EM]/.test(d) && c !== "I") || (d === "S" && c === "M")) this.conflict++;
    }
  }
  final(x, word = 0) {
    const line = this.dev[x];
    return (line?.st === "M" ? line.data : this.mem[x])[word];
  }
  lost() {
    return Object.keys(this.mem).reduce((sum, x) => sum
      + this.newest[x][0] - this.final(x, 0) + this.newest[x][1] - this.final(x, 1), 0);
  }
}
```

</details>

다음 프로그램이 카운터를 여섯 번 건드립니다. 장치가 읽고, 더하고, 또 더합니다. 이어서 CPU가 읽고 더한 다음, 장치가 한 번 더하고 라인을 반납합니다. 두 파일을 같은 디렉터리에 두고 실행합니다.

```js title="flows.mjs"
// flows.mjs - what crosses the link while a counter changes hands
import { System } from "./cxlcache.mjs";

const s = new System({ trace: true });
const step = (title, run) => { console.log(title); run(); s.run(); };
step("device reads the counter", () => s.deviceOp("read", 0));
step("device adds 1", () => s.deviceOp("add", 0));
step("device adds 1 again", () => s.deviceOp("add", 0));
step("CPU reads it", () => s.cpuOp("read", 0));
step("CPU adds 1", () => s.cpuOp("add", 0));
step("device adds 1, then evicts the line", () => {
  s.deviceOp("add", 0); s.deviceOp("evict", 0);
});
console.log(`counter=${s.final(0)}, messages=${s.messages}`);
```

```bash
node flows.mjs
```

```text
device reads the counter
    1  D2H Req   RdShared       device=I cpu=I
    2  H2D Rsp   GO-S           device=I cpu=I
    2  H2D Data  Data           device=S cpu=I
device adds 1
    3  D2H Req   RdOwn          device=S cpu=I
    4  H2D Rsp   GO-E           device=S cpu=I
    4  H2D Data  Data           device=M cpu=I
device adds 1 again
CPU reads it
    5  H2D Req   SnpData        device=S cpu=I
    6  D2H Rsp   RspSFwdM       device=S cpu=I
    6  D2H Data  Data           device=S cpu=S
CPU adds 1
    7  H2D Req   SnpInv         device=I cpu=S
    8  D2H Rsp   RspIHitSE      device=I cpu=M
device adds 1, then evicts the line
    9  D2H Req   RdOwn          device=I cpu=I
   10  H2D Rsp   GO-E           device=I cpu=I
   10  H2D Data  Data           device=M cpu=I
   11  D2H Req   DirtyEvict     device=M cpu=I
   12  H2D Rsp   GO_WritePull   device=I cpu=I
   13  D2H Data  Data           device=I cpu=I
counter=4, messages=17
```

한 줄이 메시지 하나이고, 맨 앞은 도착한 시각입니다. `device`와 `cpu`는 메시지를 처리한 뒤의 상태입니다.

### 가져오고 고치기

처음 읽을 때 장치는 `RdShared`를 보내고 `GO-S`와 데이터를 받습니다. 이제 다시 읽을 때는 링크를 건너지 않습니다. 그런데 1을 더하려면 S로는 모자랍니다. `RdOwn`으로 `GO-E`를 받아야 하고, 이때 host는 다른 사본을 먼저 지웁니다.

출력에서 가장 중요한 곳은 `device adds 1 again` 아래입니다. **아무 메시지도 찍히지 않았습니다.** 이미 M이므로 물을 필요가 없습니다. CXL.cache의 이득은 이 빈칸에서 나옵니다.

### 돌려주기

CPU가 읽으려 하면 host는 장부를 보고 장치에 `SnpData`를 보냅니다. 장치는 고친 값을 내주고 S로 내려갑니다. 읽기만 한다면 사본이 양쪽에 있어도 됩니다. CPU가 고치려 할 때는 `SnpInv`가 가고 장치의 사본이 사라집니다. 이 라인은 S였으므로 메모리에 이미 최신 값이 있고, 데이터 없이 `RspIHitSE`만 돌아옵니다.

아래 그림은 이 가운데 핵심만 이었습니다. 파란 막대가 장치 혼자 라인을 가진 시간입니다.

![장치가 RdOwn을 보내면 host가 CPU 캐시의 사본을 지우고 GO-E와 64 B 데이터를 보내며, 장치는 메시지 없이 1을 여러 번 더하다가 CPU가 읽을 때 SnpData를 받고 RspSFwdM과 64 B 데이터를 돌려주는 순서 그림](/images/blog/cxl/diagrams/ch07-counter-handoff.svg)

아무도 찾지 않아도 장치 캐시에 자리가 모자라면 라인을 내보내야 합니다. 출력의 마지막 메시지 셋이 그 순서입니다. `DirtyEvict`로 알리고, host가 받을 준비가 되면 `GO_WritePull`을 보내고, 그때 데이터가 갑니다.

## 길이 엇갈리면 누가 막나

앞의 출력은 한 번에 하나씩 일어났습니다. 실제로는 허락이 오는 길에 "내놓으라"는 snoop도 함께 옵니다. 채널이 서로 기다리지 않으니 순서가 뒤집힐 수 있습니다. 규칙을 하나씩 빼서 무엇이 깨지는지 봅니다.

```js title="race.mjs"
// race.mjs - drop one rule and see what breaks
import { System } from "./cxlcache.mjs";

const verdict = (s) => `  added ${s.newest[0][0]}, counter says ${s.final(0)}`;
const slowGO = (ch) => (ch === "H2D Rsp" ? 5 : 1);

for (const order of [true, false]) {
  console.log(`GO is slow, a snoop follows it, order rule ${order ? "on" : "off"}`);
  const s = new System({ trace: true, rules: { order }, delay: slowGO });
  s.deviceOp("add", 0);
  s.at(2, () => s.cpuOp("add", 0));
  console.log(verdict(s.run()));
}
for (const bogus of [true, false]) {
  console.log(`eviction meets a snoop, bogus mark ${bogus ? "obeyed" : "ignored"}`);
  const s = new System({ rules: { bogus } });
  s.deviceOp("add", 0);
  s.run().trace = true;
  s.at(10, () => { s.deviceOp("evict", 0); s.cpuOp("add", 0); });
  console.log(verdict(s.run()));
}

function random(seed) {                          // xorshift, same numbers on every run
  let v = (seed * 2654435761) >>> 0;
  return (n) => { v ^= v << 13; v ^= v >>> 17; v ^= v << 5; v >>>= 0; return v % n; };
}
function shake(rules, seed, jobs) {              // 80 jobs on 2 lines, random delays
  const pick = random(seed), s = new System({ rules, delay: () => 1 + pick(20) });
  for (let i = 0; i < 40; i++) {
    const kind = jobs[pick(jobs.length)], x = pick(2);
    s.at(pick(600), () => s.deviceOp(kind, x));
    const cpu = ["add", "read"][pick(2)], y = pick(2);
    s.at(pick(600), () => s.cpuOp(cpu, y));
  }
  return s.run();
}
const CACHE = ["add", "add", "read", "evict", "current"];
console.log("\n2000 random runs             conflict  stale  lost");
for (const [title, rules, jobs] of [
  ["all rules", {}, CACHE],
  ["host does not snoop", { snoop: false }, CACHE],
  ["snoop may pass GO", { order: false }, CACHE],
  ["bogus mark ignored", { bogus: false }, CACHE],
  ["PCIe: DMA read, then write", {}, ["dmaAdd"]],
  ["PCIe: FetchAdd", {}, ["fetchAdd"]],
]) {
  const bad = { conflict: 0, stale: 0, lost: 0 };
  for (let seed = 1; seed <= 2000; seed++) {
    const s = shake(rules, seed, jobs);
    if (s.job || s.todo.length) throw new Error("a job never finished");
    if (s.conflict) bad.conflict++;
    if (s.stale) bad.stale++;
    if (s.lost()) bad.lost++;
  }
  console.log(`${title.padEnd(28)} ${String(bad.conflict).padStart(8)}`
    + `${String(bad.stale).padStart(7)}${String(bad.lost).padStart(6)}`);
}
```

```bash
node race.mjs
```

출력은 세 부분입니다. 앞의 둘은 정해 둔 상황이고, 마지막은 무작위 실행 2,000번의 집계입니다.

### snoop은 앞서 보낸 GO를 앞지르지 못합니다

장치가 `RdOwn`을 보내 허락을 받았습니다. 바로 뒤에 CPU도 더하려고 해서 host가 `SnpInv`를 보냅니다. `GO-E`가 느린 길에 걸렸다고 해 봅니다.

```text
GO is slow, a snoop follows it, order rule on
    1  D2H Req   RdOwn          device=I cpu=I
    2  H2D Data  Data           device=I cpu=I
    6  H2D Rsp   GO-E           device=M cpu=I
    6  H2D Req   SnpInv         device=I cpu=I
    7  D2H Rsp   RspIFwdM       device=I cpu=I
    7  D2H Data  Data           device=I cpu=M
  added 2, counter says 2
GO is slow, a snoop follows it, order rule off
    1  D2H Req   RdOwn          device=I cpu=I
    2  H2D Data  Data           device=I cpu=I
    3  H2D Req   SnpInv         device=I cpu=I
    4  D2H Rsp   RspIHitI       device=I cpu=M
    6  H2D Rsp   GO-E           device=M cpu=M
  added 2, counter says 1
```

규칙이 있으면 `SnpInv`는 먼저 도착할 수 있어도 `GO-E`를 기다립니다. 장치는 자기가 주인이 됐다는 것을 알고 나서 1을 더하고, 그 값을 내줍니다.

규칙을 빼면 `SnpInv`가 먼저 옵니다. 장치는 아직 아무것도 받지 않았으니 "없다"는 뜻의 `RspIHitI`로 답합니다. 거짓말은 아닙니다. host는 이 답을 믿고 CPU에 쓰기를 허락하는데, 뒤늦게 `GO-E`가 도착합니다. 마지막 줄의 `device=M cpu=M`이 그 결과입니다. 둘 다 0에 1을 더했고 하나가 사라졌습니다.

![왼쪽은 SnpInv가 GO-E 뒤에 도착해 장치가 1을 더한 값을 RspIFwdM으로 내주고 host가 2를 얻는 순서, 오른쪽은 SnpInv가 GO-E를 앞질러 장치가 RspIHitI로 답한 뒤 양쪽이 옛값 0에 1을 더하는 순서. 데이터 채널은 생략](/images/blog/cxl/diagrams/ch07-go-race.svg)

앞에서 미뤄 둔 예외가 이것입니다. **같은 라인이라면, snoop은 앞서 보낸 GO보다 먼저 보이면 안 됩니다**(해설 논문 3.4절, 발표 11쪽). 반대로 snoop이 정말 먼저 나간 경우에는 문제가 없습니다. host가 snoop을 끝낼 때까지 장치의 새 요청을 세워 두기 때문입니다.

### 늦게 도착한 반납은 버립니다

둘째 상황은 반납과 snoop이 마주치는 경우입니다. 장치가 `DirtyEvict`를 보낸 순간 CPU도 같은 카운터에 더하려고 합니다.

```text
eviction meets a snoop, bogus mark obeyed
   11  D2H Req   DirtyEvict     device=M cpu=I
   11  H2D Req   SnpInv         device=I cpu=I
   12  D2H Rsp   RspIFwdM       device=I cpu=I
   12  D2H Data  Data           device=I cpu=M
   13  H2D Rsp   GO_WritePull   device=I cpu=M
   14  D2H Data  Data (bogus)   device=I cpu=M
  added 2, counter says 2
eviction meets a snoop, bogus mark ignored
   11  D2H Req   DirtyEvict     device=M cpu=I
   11  H2D Req   SnpInv         device=I cpu=I
   12  D2H Rsp   RspIFwdM       device=I cpu=I
   12  D2H Data  Data           device=I cpu=M
   13  H2D Rsp   GO_WritePull   device=I cpu=M
   14  D2H Data  Data (bogus)   device=I cpu=M
  added 2, counter says 1
```

장치는 `SnpInv`에 답하며 최신 값 1을 내줬고, CPU는 그것을 2로 고쳤습니다. 그런데 host가 먼저 받아 둔 `DirtyEvict`를 처리할 차례가 이제야 옵니다. host가 `GO_WritePull`을 보내면 장치는 데이터를 보내기는 하되 `bogus`라고 표시합니다. 이미 낡은 값일 수 있으니 버리라는 뜻입니다. host가 이 표시를 무시하면 2 위에 1을 덮어씁니다.

두 상황을 합치면 처음 질문의 답이 나옵니다. 허락은 host가 `GO`로 주고, 옛값은 양쪽이 함께 막습니다. host는 허락과 snoop의 순서를 지키고, 장치는 자기가 보내는 값이 낡았을 때 그렇다고 밝힙니다.

### 무작위로 흔들어 보기

규칙이 이 두 상황에서만 통하는 것인지 확인하려고, 라인 두 개에 양쪽이 40번씩 접근하면서 메시지마다 지연을 무작위로 주었습니다. 숫자는 2,000번 가운데 문제가 생긴 횟수입니다.

```text
2000 random runs             conflict  stale  lost
all rules                           0      0     0
host does not snoop              2000   2000  2000
snoop may pass GO                1289   1213   994
bogus mark ignored                  0   1014  1021
PCIe: DMA read, then write          0   2000  2000
PCIe: FetchAdd                      0      0     0
```

`conflict`는 한쪽이 고칠 수 있는데 다른 쪽에도 사본이 있던 실행, `stale`은 옛값을 읽거나 옛값에 더한 실행, `lost`는 덧셈이 사라진 실행입니다. 모든 규칙을 지키면 문제가 한 번도 없었습니다. host가 snoop을 아예 보내지 않으면 매번 틀립니다. 앞의 두 규칙은 하나만 빼도 2,000번 가운데 1,000번 안팎에서 덧셈을 잃습니다.

나머지는 마지막 값이 맞게 나온다는 점이 더 까다롭습니다. 이 비율은 얼마나 자주 부딪치느냐에 달렸습니다. `race.mjs`의 `pick(600)` 두 곳을 `pick(60000)`으로 바꿔 같은 접근을 100배 긴 시간에 흩어 놓으면, 덧셈을 잃은 실행이 각각 11번과 14번으로 줄어듭니다. 시험을 몇 번 통과했다고 이런 결함이 없다고 말할 수 없습니다. 이 결과도 모델의 규칙을 시험한 것이지, 실제 장치를 검증한 것은 아닙니다.

아래 두 줄은 PCIe입니다. DMA로 읽고 쓰는 방식은 이 조건에서 모든 실행이 덧셈을 잃었습니다. AtomicOps 가운데 덧셈을 맡는 `FetchAdd`는 한 번도 잃지 않았습니다. host 쪽에서 한 번에 처리한다고 모델에 정해 둔 대로입니다. 그러니 **값이 맞아야 한다는 이유만으로 CXL.cache를 고를 필요는 없습니다.** 남은 차이는 비용입니다.

## 몇 번 고쳐야 본전인가

`FetchAdd`는 더할 때마다 왕복하고, CXL.cache는 라인을 가져올 때와 돌려줄 때만 오갑니다. 얼마나 자주 주고받느냐가 승부를 가릅니다. 다음 프로그램이 접근 방식을 바꿔 가며 100번씩 반복하고 평균을 냅니다.

```js title="count.mjs"
// count.mjs - messages and payload bytes per turn for each way to reach the counter
import { System } from "./cxlcache.mjs";

function perTurn(turn, turns = 100) {
  const s = new System();
  turn(s); s.run();                              // warm up
  s.messages = s.payload = 0;
  for (let i = 0; i < turns; i++) { turn(s); s.run(); }
  if (s.lost() || s.stale) throw new Error("wrong value");
  return `${s.messages / turns} (${s.payload / turns})`;
}
const repeat = (n, run) => { for (let i = 0; i < n; i++) run(); };
const row = (title, cells) => console.log(title.padEnd(26) + cells.map((c) => c.padStart(13)).join(""));

row("device adds per CPU read", ["DMA rd+wr", "FetchAdd", "CXL.cache"]);
for (const n of [1, 2, 3, 10, 100])
  row(`  ${n}`, ["dmaAdd", "fetchAdd", "add"].map((kind) => perTurn((s) => {
    repeat(n, () => s.deviceOp(kind, 0)); s.run(); s.cpuOp("read", 0);
  })));

row("\ndevice reads per CPU write", ["DMA read", "RdCurr", "CXL.cache"]);
for (const n of [1, 10, 100])
  row(`  ${n}`, ["dmaRead", "current", "read"].map((kind) => perTurn((s) => {
    s.cpuOp("add", 0); s.run(); repeat(n, () => s.deviceOp(kind, 0));
  })));

row("\nwrite 64 B once, CPU reads", ["DMA write", "ItoMWr", "RdOwn"]);
row("  1", ["dmaWrite", "stream", "add"].map((kind) => perTurn((s) => {
  s.deviceOp(kind, 0, 0, 64); s.run(); s.cpuOp("read", 0);
})));

row("\ntwo counters, both add", ["same line", "two lines"]);
row("  1 each", [[0, 1], [1, 0]].map(([line, word]) => perTurn((s) => {
  s.deviceOp("add", 0, 0); s.run(); s.cpuOp("add", line, word);
})));
```

```bash
node count.mjs
```

```text
device adds per CPU read      DMA rd+wr     FetchAdd    CXL.cache
  1                              3 (16)       2 (16)      6 (128)
  2                              6 (32)       4 (32)      6 (128)
  3                              9 (48)       6 (48)      6 (128)
  10                           30 (160)     20 (160)      6 (128)
  100                        300 (1600)   200 (1600)      6 (128)

device reads per CPU write     DMA read       RdCurr    CXL.cache
  1                               2 (8)       2 (64)       5 (64)
  10                            20 (80)     20 (640)       5 (64)
  100                         200 (800)   200 (6400)       5 (64)

write 64 B once, CPU reads    DMA write       ItoMWr        RdOwn
  1                              1 (64)       3 (64)      6 (128)

two counters, both add       same line    two lines
  1 each                        6 (128)        0 (0)
```

숫자는 링크를 건넌 메시지 수이고, 괄호 안은 그 메시지들이 실어 나른 데이터의 바이트 수입니다. 헤더는 빼고 셉니다. 카운터 하나는 8 B로 놓았습니다.

첫 표가 카운터 문제입니다. CXL.cache는 장치가 몇 번을 더하든 6개입니다. 가져오는 데 셋, CPU가 읽을 때 돌려주는 데 셋입니다. `FetchAdd`는 한 번에 2개이므로 **CPU가 한 번 볼 때마다 장치가 세 번 더하면 메시지 수가 같고, 네 번부터 CXL.cache가 적습니다.** 데이터만 세면 CXL.cache가 8 B를 고치려고 64 B를 옮기므로 여덟 번에 같아집니다. `FetchAdd`는 8 B마다 헤더가 따로 붙으므로, 헤더까지 세면 이보다 일찍 같아집니다.

이 셈은 모델이 `RdOwn`만 쓰기 때문이기도 합니다. CPU가 읽기만 해서 장치에 S가 남아 있다면 `RdOwnNoData`로 허락만 받을 수 있습니다. 모델을 그렇게 고치면 5개(64 B)가 되어 세 번부터 적습니다. CPU도 더하는 경우에는 S가 남지 않아 그대로 6개입니다.

둘째 표는 CPU가 가끔 바꾸는 설정값을 장치가 계속 읽는 경우입니다. 이때도 사본을 두면 5개로 고정되어, 세 번부터 적습니다. `RdCurr`는 CXL.cache 메시지이지만 상태를 받지 않아 사본을 둘 허락이 없습니다(해설 논문 6.3절). 읽을 때마다 2개가 들어 메시지 수는 DMA 읽기와 같고, 8 B만 필요해도 64 B가 옵니다. **CXL.cache를 쓴다고 모든 접근이 캐시되는 것은 아닙니다.**

셋째 표에서는 순서가 뒤집힙니다. 결과 64 B를 한 번 쓰고 CPU가 읽는다면 DMA 쓰기는 메시지 하나로 끝납니다. `RdOwn`은 허락을 받는 데 셋, CPU가 읽을 때 돌려주는 데 셋으로 6개가 듭니다. 그 가운데 하나는 곧 덮어쓸 옛 내용 64 B입니다. 이런 용도로 만든 `ItoMWr`도 3개입니다.

### 한 라인에 두 카운터를 두면

마지막 표는 카운터가 둘이고 장치와 CPU가 각자 자기 것만 고칩니다. 겹치는 데이터가 없는데도 같은 라인에 두면 한 번씩 더할 때마다 6개가 오갑니다. 허락의 단위가 변수가 아니라 라인이라서 그렇습니다. 이것을 false sharing이라고 합니다. 라인을 나누면 0개입니다.

공유 구조체를 이렇게 바꾸면 됩니다.

```c
#include <stdalign.h>
#include <stddef.h>
#include <stdint.h>

// Bad: both writers hit the same 64-byte line
struct nic_stats_shared {
    uint64_t rx_packets;                 /* the device adds */
    uint64_t rx_consumed;                /* the CPU adds */
};

// Good: one writer per line
struct nic_stats {
    alignas(64) uint64_t rx_packets;     /* the device adds */
    alignas(64) uint64_t rx_consumed;    /* the CPU adds */
};
_Static_assert(offsetof(struct nic_stats, rx_consumed) == 64, "one writer per line");
_Static_assert(sizeof(struct nic_stats) == 128, "nothing else shares the lines");
```

장치가 쓰는 필드와 CPU가 쓰는 필드를 다른 라인에 둡니다. 구조체의 크기도 64의 배수가 되어, 뒤에 놓인 다른 변수가 같은 라인에 끼어들지 않습니다. CPU끼리의 false sharing을 찾고 재는 방법은 [4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)에 있습니다.

## 실측과 시뮬레이션이 말하는 것

메시지 수가 적다고 그만큼 빠르다는 보장은 없습니다. [Cohet 논문](https://arxiv.org/abs/2511.23011)은 Intel Agilex FPGA 보드를 CXL 장치와 PCIe 장치로 바꿔 가며 같은 서버(Xeon Platinum 8468V, PCIe 5.0 x16)에서 쟀습니다. 두 구성 모두 400 MHz로 동작하고, CXL 쪽 장치 캐시는 128 KB입니다. 표의 값은 장치가 host 메모리에서 64 B를 읽을 때입니다(VI절, Fig 13·15). 대역폭은 CXL.cache가 64 B 요청 2,048개를 이어 보냈을 때와, DMA가 64 B씩 옮겼을 때의 평균입니다.

| 값이 있던 곳 | 지연 시간(중앙값) | 대역폭 |
|---|---:|---:|
| 장치 캐시 | 115 ns | 25.07 GB/s |
| LLC(Last Level Cache, CPU의 마지막 단계 캐시) | 576 ns | 14.10 GB/s |
| host 메모리 | 688 ns | 13.49 GB/s |
| host 메모리, PCIe DMA 읽기 | 2,170 ns | 0.92 GB/s |

장치 캐시에 있으면 host까지 가는 것보다 다섯 배에서 여섯 배 빠릅니다. 모델에서 메시지 없이 끝난 접근은 이 가운데 첫 줄에 해당합니다. 다만 표는 덧셈이 아니라 읽기를 잰 값입니다.

대역폭은 크기가 커지면 뒤집힙니다. 같은 논문에서 DMA는 256 KB를 한 번에 옮길 때 22.9 GB/s까지 올랐고(Fig 16), 이는 CXL.cache로 host 메모리를 읽는 속도보다 높습니다. 저자들도 큰 덩어리는 DMA가 낫다고 결론짓습니다.

이 표를 "CXL.cache가 세 배 빠르다"로 외우면 곤란합니다. DMA의 2,170 ns에는 DMA 엔진을 준비하는 시간이 들어 있습니다. 해설 논문은 PCIe로 host 메모리를 읽는 왕복을 약 275 ns로 적고(6.1절), CXL.cache로 같은 일을 하는 데는 170 ns를 추정합니다(Table 2). 앞은 LLC에 없고 주소 변환은 이미 되어 있을 때 Xeon의 핀에서 핀까지의 왕복이라 장치 안의 시간이 빠져 있고, 뒤는 장치가 값을 쓸 수 있을 때까지를 계산한 추정치입니다. 구간이 달라 비율을 내면 안 됩니다. 다만 2,170 ns의 대부분이 링크를 오가는 시간이 아니라는 것은 알 수 있습니다.

카운터에 가장 가까운 실험은 Cohet 논문의 시뮬레이션입니다. 앞의 표처럼 보드에서 잰 값이 아닙니다. 다른 서버가 보낸 원자적 연산(덧셈 등)을 네트워크 카드가 대신 처리하게 했더니, 모든 요청이 한 자리에 몰리면 처리량이 PCIe의 40.2배, 무작위 위치로 흩어지면 5.5배였습니다. 비교 대상은 DMA 읽기와 쓰기로 같은 연산을 하는 카드입니다. AtomicOps와 비교한 값은 이 실험에 없습니다.

## 내 장치에 CXL.cache가 필요한가

지금까지의 결과를 고르는 기준으로 바꿉니다. 위에서부터 읽고, 맞는 줄에서 멈추면 됩니다. 표의 횟수는 모델에서 센 메시지 수로 정한 출발점입니다. 실제 장치에서 시간이 언제 역전되는지는 이 글에서 재지 않았습니다.

| 장치가 하는 일 | 먼저 고를 것 | 이유 |
|---|---|---|
| 결과나 로그를 한 번 쓰고 CPU가 읽음 | DMA 쓰기 | 메시지 1개. 큰 덩어리일수록 유리 |
| 장치만 더하고 CPU는 조금 늦은 값을 읽어도 됨 | 장치 안에서 세고 가끔 DMA 쓰기 | 몇 번을 더하든 내보낼 때만 1개 |
| 양쪽이 더하고 CPU는 조금 늦은 값을 읽어도 됨 | 장치 안에서 모아 AtomicOps 한 번 | `FetchAdd`는 한 번에 여러 개를 더할 수 있어 왕복 2개로 끝남 |
| 양쪽이 더하지만, CPU가 손대기 전까지 장치가 한두 번만 더함 | AtomicOps | 왕복 2개로 끝나고 값도 맞음 |
| CPU가 언제 읽어도 최신 값이어야 하고, 그 전까지 장치가 같은 라인을 네 번 이상 고치거나 세 번 이상 읽음 | CXL.cache | 두 번째 접근부터 링크를 건너지 않음 |
| `FetchAdd`·Swap·CAS(Compare and Swap) 한 번으로 끝나지 않는 계산 | CXL.cache | 라인을 쥔 동안 장치가 어떤 계산이든 할 수 있음 |
| 순서를 지켜야 하는 작은 접근이 많음 | CXL.cache | 미리 가져와 두고, 완료는 캐시에서 순서대로 |

마지막 줄은 PCIe의 순서 규칙과 관련이 있습니다. PCIe에서는 뒤에 보낸 쓰기가 앞서 보낸 읽기를 앞지를 수 있습니다. 읽기 다음에 쓰기가 꼭 와야 한다면 장치는 읽기가 끝나기를 기다렸다가 써야 하고, 그만큼 한꺼번에 보내지 못합니다. CXL.cache 장치는 필요한 라인을 순서와 상관없이 미리 모아 두고, 캐시 안에서 프로그램 순서대로 끝냅니다(해설 논문 3.3절). PCIe의 Relaxed Ordering은 순서를 더 풀어 주는 기능이라 이 문제의 해결책이 아닙니다. 켜고 끄는 비트는 [PCIe Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp)에 있습니다.

AtomicOps는 양쪽 끝이 모두 지원해야 하고, 사이에 있는 switch도 전달할 수 있어야 합니다. 피연산자는 32비트나 64비트이고, 128비트는 CAS에만 있습니다. 주소도 그 크기에 맞아야 합니다([AMD ROCm 문서](https://rocm.docs.amd.com/en/docs-6.3.1/conceptual/pcie-atomics.html), [pciutils](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-caps.c#L1145-L1153)). `sudo lspci -vv`에서 root port의 `AtomicOpsCap`에 `64bit+`가 있는지, 장치의 `AtomicOpsCtl`이 `ReqEn+`인지 확인합니다. 사이에 switch가 있으면 그 포트가 `Routing+`이고 `EgressBlck-`인지도 봅니다.

### ATS는 경쟁자가 아니라 짝입니다

프로그램이 넘긴 가상 주소로 일하는 장치라면 하나가 더 필요합니다. ATS(Address Translation Services)는 장치가 가상 주소를 물리 주소로 바꾼 결과를 받아 두는 PCIe 기능입니다. CXL.cache의 메시지에는 host 물리 주소만 실립니다. 그래서 이런 장치는 ATS로 먼저 번역을 받아야 하고, CXL은 그 답에 "이 주소를 CXL.cache로 접근해도 되는지"를 더했습니다. 허용되지 않은 주소에는 CXL.io만 씁니다(해설 논문 3.4절). 둘 가운데 하나를 고르는 관계가 아닙니다. ATS는 [PCIe Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에서 다룹니다.

### 장치 캐시를 크게 만들면 해결되나

host는 빌려준 라인을 snoop filter라는 표에 하나씩 적습니다. 이 표가 작으면 장치 캐시가 아무리 커도 host 메모리를 그만큼 담을 수 없습니다(해설 논문 5.4절). 발표 자료는 장치 캐시를 1 MB까지로 예상하고(5쪽), 앞의 FPGA는 128 KB였습니다. 자주 쓰는 데이터가 이 크기를 넘으면 라인이 돌아올 새도 없이 밀려나고, 모델의 6개는 매번 드는 비용이 됩니다.

장치 수에도 한계가 있습니다. CXL 3.0 전에는 root port 하나에 CXL.cache 장치가 하나뿐이었고, 3.0부터 16개까지 가능합니다(발표 10쪽). 실제로 몇 개를 받는지는 host가 알리고, 소프트웨어가 장치를 찾을 때 그 한도를 지킵니다(해설 논문 5.4절).

## 내 시스템에서 볼 수 있는 것

장치가 CXL.cache를 쓰는지는 `lspci`로 확인합니다. 실제 장치가 없고, QEMU 11.2.0에도 CXL 장치 모델은 Type 3뿐이라 CXL.cache를 쓰는 장치를 만들 수 없습니다. 그래서 Type 3 장치를 switch 아래에 달고, 게스트(Debian 13, 커널 6.12.122, pciutils 3.13.0)에서 읽었습니다. 게스트를 띄우는 방법은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에 있습니다.

```bash
sudo lspci -vvv | grep -E '^[0-9a-f]|CXLCap:|CXLCtl:|CXLCap2|FBCap:|FBSta:'
```

switch의 위쪽 포트와 장치만 옮깁니다.

```text
0d:00.0 PCI bridge: Huawei Technologies Co., Ltd. Device a128 (prog-if 00 [Normal decode])
		FBCap:	Cache+ IO+ Mem+ 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
		FBSta:	Cache- IO+ Mem+ SynHdrByp- DrftBuf- 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
0f:00.0 CXL: Intel Corporation Device 0d93 (rev 01) (prog-if 10 [CXL Memory Device (CXL 2.x)])
		CXLCap:	Cache- IO+ Mem+ MemHWInit+ HDMCount 1 Viral-
		CXLCtl:	Cache- IO+ Mem+ CacheSFCov 0 CacheSFGran 0 CacheClean- Viral-
		CXLCap2:	Cache Size Not Reported
		FBCap:	Cache- IO+ Mem+ 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
		FBSta:	Cache- IO+ Mem+ SynHdrByp- DrftBuf- 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
```

옮긴 줄 가운데 `Cache+`나 `Cache-`가 나오는 곳은 네 가지이고, 뜻이 다릅니다. 여기서 뺀 `FBCtl`은 이 포트에 CXL.cache를 켜라고 설정했는지를 나타냅니다.

| 줄 | `Cache+`의 뜻 |
|---|---|
| `CXLCap` | 장치가 CXL.cache를 할 줄 안다 |
| `CXLCtl` | 소프트웨어가 장치의 CXL.cache를 켰다 |
| `FBCap` | 이 포트가 CXL.cache를 나를 수 있다 |
| `FBSta` | 지금 링크에서 CXL.cache가 켜져 있다 |

장치 `0f:00.0`은 `CXLCap`부터 `Cache-`이므로 CXL.cache를 쓰지 않습니다. switch는 `FBCap`이 `Cache+`이지만 `FBSta`는 `Cache-`입니다. 나를 수는 있는데 지금은 쓰지 않는 상태로 읽으면 됩니다. 다만 QEMU에서 이 값은 링크가 협상한 결과가 아니라 [소스에 적힌 상수](https://github.com/qemu/qemu/blob/v11.2.0/hw/pci-bridge/cxl_upstream.c#L121-L126)입니다. 실제 장비에서는 `CXLCap`, `CXLCtl`, `FBSta` 셋이 모두 `Cache+`인지 봅니다.

`CXLCap2`의 `Cache Size`는 장치가 알린 캐시 크기입니다. pciutils 3.13은 이 값을 16진수 바이트로 출력하므로, `00100000`이면 1 MB입니다.

### 메시지를 세는 카운터

Linux의 [`cxl_pmu` 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L340-L379)는 이 글의 메시지를 거의 그대로 이벤트 이름으로 내놓습니다. 장치에 이 카운터가 있으면 앞의 모델에서 센 것을 실제로 셀 수 있습니다.

| 알고 싶은 것 | 볼 이벤트 |
|---|---|
| 장치가 얼마나 자주 허락을 받나 | `d2h_req_rdown`, `d2h_req_rdshared` |
| CPU 때문에 라인을 자주 빼앗기나 | `h2d_req_snpinv`, `d2h_rsp_rspifwdm` |
| 장치 캐시가 모자라 자주 내보내나 | `d2h_req_dirtyevict` |
| 사본 없이 값만 자꾸 읽나 | `d2h_req_rdcurr` |

`h2d_req_snpinv`와 `d2h_rsp_rspifwdm`이 `d2h_req_rdown`을 따라 함께 늘면 라인이 양쪽을 오가는 핑퐁을 먼저 의심합니다. 양쪽이 같은 변수를 고치는지, 다른 변수가 같은 라인에 놓였는지부터 봅니다. 반대로 `d2h_req_dirtyevict`가 많으면 장치 캐시가 모자란지 봅니다. 고치지 않은 라인은 `d2h_req_cleanevict`로 따로 세어집니다.

걸리는 점이 하나 있습니다. 커널이 아는 카운터의 종류는 v6.12와 v7.4-rc7 모두 [메모리 장치용 하나](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/pmu.h#L10-L12)이고, [CXL 메모리 장치용 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L934)가 등록합니다. 네트워크 카드처럼 전용 드라이버를 쓰는 장치라면 이 이벤트가 나타나지 않으므로, 제조사의 도구나 장치 자체의 카운터를 찾아야 합니다. 이 글의 게스트에서도 확인할 수 없었습니다. Debian 13의 커널은 `CONFIG_CXL_PMU`를 끈 채 빌드됐고, QEMU의 Type 3 모델에도 이 카운터가 없습니다.

전용 드라이버를 쓰는 장치는 다른 경로로 등록합니다. v7.4-rc7에는 가속기 드라이버가 CXL 장치를 등록하는 함수가 있고, AMD 네트워크 카드의 [`sfc` 드라이버](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/net/ethernet/sfc/efx_cxl.c#L15-L84)가 이것을 씁니다. 이 코드가 하는 일은 카드의 송신 버퍼 256 MB를 host 주소에 올리는 것이라, 이 글이 다룬 방향과는 반대입니다.

## 자주 하는 실수

### "라인을 가졌으니 덧셈은 저절로 원자적이다"

읽고, 더하고, 쓰는 세 단계 사이에 라인을 빼앗기면 덧셈을 잃을 수 있습니다. 장치는 이 세 단계가 끝날 때까지 라인을 붙들고 snoop의 답을 미뤄야 합니다. Cohet 논문의 카드도 계산하는 동안 라인을 잠급니다(V절). 모델에서는 장치와 CPU의 덧셈이 한 번에 끝나므로 이 문제가 드러나지 않습니다.

CPU도 마찬가지입니다. `counter++`가 아니라 원자적 명령으로 더해야 합니다. `FetchAdd`를 고를 때도 같습니다.

### "일관성이 있으니 완료 신호는 필요 없다"

CXL.cache는 라인마다 최신 값을 보장할 뿐, 서로 다른 라인 사이의 순서는 지켜 주지 않습니다(해설 논문 3.3절, 정형화 논문 3쪽). 결과가 라인 여러 개라면 완료 표시가 먼저 보일 수 있습니다.

장치는 결과 라인을 쓸 허락을 모두 받아 다 쓴 다음에 완료 표시를 쓰고, CPU는 표시를 확인한 뒤에 결과를 읽습니다. CPU도 읽는 순서를 바꿀 수 있습니다. 일반 DMA의 완료 표시를 읽는 Linux 드라이버는 그 사이에 `dma_rmb()`를 둡니다([memory-barriers.txt](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L1914-L1952)).

### "캐시를 비우는 일은 드라이버가 한다"

M과 S 사이의 이동은 하드웨어가 메시지로 처리합니다. 드라이버가 라인마다 상태를 관리하지 않습니다. 드라이버와 프로그램이 정하는 것은 무엇을 같은 라인에 둘지, 언제 완료를 알릴지입니다.

## 정리

- 고칠 허락은 host가 `GO-E`로 줍니다. 장치는 허락과 데이터를 모두 받은 뒤 고치고, 그다음부터는 snoop이 올 때까지 메시지 없이 고칩니다.
- 옛값을 막는 것은 순서입니다. snoop은 앞서 보낸 `GO`를 앞지르지 못하고, 늦게 도착한 반납 데이터는 `bogus` 표시를 보고 버립니다. 모델에서 어느 하나를 빼면 2,000번 가운데 1,000번 안팎에서 덧셈이 사라졌습니다.
- 값을 맞추는 것만이 목적이면 AtomicOps로도 됩니다. 이 글의 모델에서는 CPU가 손대기 전에 장치가 같은 라인을 네 번 이상 고칠 때 CXL.cache의 메시지가 더 적었습니다. CPU가 조금 늦은 값을 읽어도 된다면 장치 안에서 모았다가 한 번에 더하는 편이 더 적습니다.
- 한 번 쓰고 끝나는 데이터와 큰 덩어리는 DMA가 낫습니다.
- 장치가 쓰는 필드와 CPU가 쓰는 필드는 다른 라인에 둡니다.

## 다음 편

[Ch 8: CXL.mem — M2S·S2M·HDM Decoder](/blog/embedded/hardware/cxl/chapter08-cxl-mem)에서는 방향을 바꿉니다. 장치가 host 메모리를 가져오는 대신, CPU가 장치에 달린 메모리를 읽고 쓸 때 어떤 메시지가 오가고 주소가 어떻게 장치로 이어지는지 봅니다.

## 관련 항목

- [Ch 3: 메모리 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model) — 장치에 달린 메모리를 양쪽이 캐시할 때. HDM-D는 이 글의 요청 채널을 빌려 쓰지만, 자기 메모리에 대한 요청이라 답은 `GO`가 아니라 `MemRdFwd`로 옵니다
- [Ch 6: CXL.io](/blog/embedded/hardware/cxl/chapter06-cxl-io) — `lspci`가 읽은 레지스터가 놓인 곳
- [Ch 9: Flit Format](/blog/embedded/hardware/cxl/chapter09-flit-format) — 메시지와 64 B 데이터를 링크에 담는 상자
- [4-09: Cache Coherency 프로토콜](/blog/embedded/performance-engineering/part4-09-cache-coherency) — CPU 코어 사이의 MESI와 snoop을 먼저 보고 싶을 때
- [PCIe Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — DMA를 골랐다면 이어서 볼 Linux API

## 시리즈 자료 출처 안내

- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 3.3절(PCIe의 순서 규칙), 3.4절과 Fig 7(채널, GO, ATS, 엇갈리는 두 경우), 5.4절(snoop filter와 장치 수), 6.1~6.2절과 Table 2(지연 시간)
- [Coherence Deep Dive for CXL](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) — CXL 컨소시엄, Hot Chips 2022. 5~8쪽(캐시 크기, MESI, snoop), 10~11쪽(채널과 순서), 13·20·21쪽(읽기·쓰기·바로 쓰기의 흐름), 22쪽(요청 15종류)
- [Cohet: A CXL-Driven Coherent Heterogeneous Computing Framework](https://arxiv.org/abs/2511.23011) — V절(원자적 덧셈을 처리하는 카드), VI절과 Table I, Fig 13·15·16·17(측정 조건과 결과)
- [Formalising CXL Cache Coherence](https://arxiv.org/abs/2410.15908) — 3쪽(라인 사이의 순서), 5~6쪽(snoop의 답과 GO의 순서)
- [How ROCm uses PCIe atomics](https://rocm.docs.amd.com/en/docs-6.3.1/conceptual/pcie-atomics.html) — AtomicOps의 종류와 조건
- [Linux v6.12 `cxl_pmu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L340-L379), [pciutils v3.13.0 `header.h`](https://github.com/pciutils/pciutils/blob/v3.13.0/lib/header.h#L1096-L1126)([포트 쪽](https://github.com/pciutils/pciutils/blob/v3.13.0/lib/header.h#L1191-L1223))와 [`ls-ecaps.c`](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-ecaps.c#L755-L815)([포트 쪽](https://github.com/pciutils/pciutils/blob/v3.13.0/ls-ecaps.c#L1045-L1075)), [QEMU v11.2.0 `cxl_upstream.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/pci-bridge/cxl_upstream.c#L121-L126) — 이벤트 이름, `Cache` 비트의 뜻, QEMU가 넣는 값
