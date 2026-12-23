---
title: "PCIe·CXL IDE 분석 — 링크 무결성과 데이터 암호화"
slug: "embedded/embedded-security/chapter11-pcie-cxl-ide"
date: 2026-06-17T09:01:00
description: "PCIe 슬롯과 카드 사이에 누가 끼어들었을 때 IDE가 무엇을 막고 무엇을 남기는지 AES-GCM 모델로 공격해 보고, lspci 덤프로 양 끝의 스트림이 켜졌고 장치를 덮는지 확인합니다."
series: "Embedded Security"
seriesOrder: 11
tags: [cxl, pcie, ide, integrity, encryption, aes-gcm, link-security]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **IDE는 포트와 포트 사이를 지나는 데이터를 암호화하고, 값을 바꾸면 들키게 합니다.** 순서를 바꾸는 것도 대부분 들키지만, 규격에서 빈틈이 하나 발견됐습니다. 주소와 길이는 그대로 보이고, 포트 안쪽은 지키지 않습니다. 켜졌는지는 한쪽 장치의 기능 표시가 아니라 양 끝의 상태와 덮는 범위를 함께 읽어야 압니다.

## 어떤 문제를 푸는가

[Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)까지는 장치 하나의 보안을 다뤘습니다. 이 장부터 Ch 13까지는 장치와 장치를 잇는 PCIe와 CXL 링크로 범위를 넓힙니다.

서버의 PCIe 슬롯에 카드가 꽂혀 있습니다. 누군가 슬롯과 카드 사이에 얇은 기판을 끼웁니다. 카드는 전과 똑같이 동작하고 `lspci`에도 잘 보입니다. 그런데 이 기판은 지나가는 신호를 모두 읽고, 원하면 값을 바꾸거나 전에 본 것을 다시 보냅니다. 이렇게 중간에 끼우는 장비를 인터포저(interposer)라고 합니다.

IDE(Integrity and Data Encryption)는 이 상황을 위해 PCIe와 CXL에 들어간 기능입니다. 통합 개발 환경이나 옛 디스크 규격인 IDE와는 이름만 같습니다. 이 글의 질문은 셋입니다.

1. IDE를 켜면 무엇이 막히고, 언제 들키는가?
2. 켜도 그대로 뚫려 있는 것은 무엇인가?
3. 내 서버에서 정말 켜졌는지는 무엇을 보고 아는가?

앞의 둘은 작은 모델에 공격자를 넣어 답합니다. 모델은 Node.js 24에 든 AES-GCM을 쓰지만 실제 링크가 아니라 규칙만 옮긴 것입니다. 셋째는 `lspci`와 Linux 소스로 답합니다. IDE를 지원하는 서버와 카드로 돌려 본 결과는 이 글에 없습니다. 지금 확인할 서버가 있다면 [확인하는 순서](#내-서버에서-확인하는-순서)부터 봐도 됩니다.

PCIe 쪽 설명은 PCI-SIG가 공개한 [IDE 발표 자료](https://pcisig.com/sites/default/files/files/PCIe%20Security%20Webinar_Aug%202020_PDF.pdf)(2020년 8월), CXL 쪽은 CXL 컨소시엄의 [IDE 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_CXL-IDE-Webinar_FINAL.pdf)(2021년 9월, CXL 2.0 기준)를 따릅니다. 앞의 자료는 IDE가 초안일 때 나온 것이라, 레지스터와 숫자는 Linux 7.4와 pciutils의 소스로 다시 맞췄습니다.

## CRC가 있는데 왜 바꿔도 모를까

PCIe는 데이터를 TLP(Transaction Layer Packet)라는 단위로 보냅니다. "이 주소에 이 값을 써라"가 TLP 하나입니다. 앞쪽 헤더에 주소와 길이가 있고 뒤에 데이터가 따라옵니다. 링크를 건널 때는 순서 번호와 LCRC(Link CRC)라는 검사 값이 붙습니다([PCIe Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)).

LCRC는 잡음으로 깨진 비트를 찾는 값입니다. 계산하는 법이 공개되어 있고 비밀이 들어가지 않으니, 공격자도 값을 바꾼 뒤 맞는 LCRC를 새로 만들 수 있습니다. 봉투에 적은 "3장 들어 있음"이라는 메모와 같습니다. 실수로 한 장이 빠진 것은 알려 주지만, 내용을 바꾸는 사람은 메모도 고쳐 씁니다.

필요한 것은 비밀 키를 아는 쪽만 만들 수 있는 검사 값입니다. 이것을 MAC(Message Authentication Code)이라고 합니다. IDE는 AES-GCM이라는 방식으로 암호화와 MAC을 한 번에 처리합니다. 키는 256비트, MAC은 96비트(12 B)입니다.

![IDE가 없을 때 TLP는 순서 번호, 헤더, 데이터, LCRC로 이루어지고 모두 보호되지 않는다. IDE를 켜면 IDE 표시와 헤더는 읽히지만 바꾸면 들키고, 데이터는 읽히지 않으며, 뒤에 12바이트 MAC이 붙는다. TLP 둘을 묶으면 MAC은 둘째 TLP에만 붙는다](/images/blog/embedded-security/diagrams/ch11-tlp-protection.svg)

그림에서 볼 곳은 노란 칸입니다. 초록 칸은 노란 칸과 파란 칸을 함께 확인하는 MAC입니다. 스위치가 길을 찾으려면 주소를 읽어야 하므로 헤더는 암호화하지 않습니다. 대신 MAC 계산에 넣어 바꾸면 들키게 합니다. 회색 칸인 순서 번호와 LCRC는 IDE의 보호 밖입니다. LCRC는 암호화된 내용 위에서 계산하고 복호화보다 먼저 검사하므로, 잡음으로 깨진 TLP는 예전처럼 재전송으로 해결됩니다(CXL 자료 7쪽).

MAC만으로는 전에 본 TLP를 다시 보내는 공격을 막지 못합니다. 그 MAC도 진짜이기 때문입니다. 그래서 **카운터**를 씁니다. 양쪽은 MAC을 하나 처리할 때마다 자기 카운터를 올리고 그 값을 계산에 넣습니다. 카운터는 링크로 보내지 않습니다. 받는 쪽이 다섯 번째를 기다리는데 두 번째가 다시 오면, 카운터가 달라 MAC이 맞지 않습니다.

## 공격자를 넣어 보기

여덟 개의 쓰기를 보내고, 가운데서 공격자가 하나씩 손을 댑니다. 받는 쪽은 네 가지입니다.

- `CRC only`: IDE가 없는 링크입니다. 공격자가 순서 번호와 CRC를 새로 씁니다.
- `MAC each`: 쓰기마다 MAC이 붙습니다.
- `MAC/4 hold`: 넷에 MAC 하나를 붙이고, 확인할 때까지 넷을 모두 붙잡아 둡니다.
- `MAC/4 early`: 넷에 MAC 하나는 같지만, 오는 대로 먼저 쓰고 MAC은 나중에 봅니다. 뒤에 나올 CXL의 Skid 방식을 쓰기 단위로 옮긴 것이고, PCIe의 받는 쪽도 이렇게 해도 된다는 뜻은 아닙니다.

읽을 곳은 `receive()`입니다. `count`가 받는 쪽 혼자 세는 카운터이고, `early`가 먼저 쓸지를 정합니다.

```js title="ide-link.mjs"
// ide-link.mjs - one attacker, eight writes, four ways to protect the link (a model)
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {crc32} from 'node:zlib';

const MAC = {authTagLength: 12};                       // 96-bit MAC
const iv = n => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
const crc = p => crc32(Buffer.concat([Buffer.from([p.seq]), p.head, p.data]));

// Eight writes. The header carries the address, the data carries a setting.
const WRITES = Array.from({length: 8}, (_, i) => ({
  head: Buffer.from(`write 0x${(0x1000 + 16 * i).toString(16)}`),
  data: Buffer.from(`fan${i + 1} rpm = 1200`)}));

// IDE style: `group` writes share one MAC, and one counter value is used per MAC.
function seal(key, packets, group) {
  const wire = [];
  for (let i = 0, count = 1n; i < packets.length; i += group, count++) {
    const unit = packets.slice(i, i + group);
    const c = createCipheriv('aes-256-gcm', key, iv(count), MAC);
    c.setAAD(Buffer.concat(unit.map(p => p.head)));    // readable, but covered by the MAC
    wire.push(...unit.map(p => ({head: p.head, data: c.update(p.data)})));
    c.final();
    wire.at(-1).mac = c.getAuthTag();
  }
  return wire;
}

// early = hand each write over at once and look at the MAC when it finally arrives.
function receive(key, wire, early) {
  const used = [];
  let unit = [], count = 1n;
  for (const [i, p] of wire.entries()) {
    unit.push(p);
    const d = createDecipheriv('aes-256-gcm', key, iv(count), MAC);
    d.setAAD(Buffer.concat(unit.map(q => q.head)));
    const plain = unit.map(q => ({head: q.head, data: d.update(q.data)}));
    if (!p.mac) {
      if (early) used.push(plain.at(-1));
      continue;
    }
    d.setAuthTag(p.mac);
    try { d.final(); } catch { return {used, stop: i + 1}; }
    used.push(...(early ? plain.slice(-1) : plain));
    unit = [];
    count++;                                           // both sides count, nothing is sent
  }
  return {used};
}

// A plain link has a sequence number and a CRC. Neither needs a secret,
// so the attacker writes new ones after changing the writes.
const stamp = wire => wire.map((p, i) => { const q = {...p, seq: i}; return {...q, crc: crc(q)}; });
function receivePlain(wire) {
  const used = [];
  for (const [i, p] of wire.entries()) {
    if (p.seq !== i || p.crc !== crc(p)) return {used, stop: i + 1};
    used.push(p);
  }
  return {used};
}

const flip = (buf, at, bits) => { const b = Buffer.from(buf); b[at] ^= bits; return b; };
const ATTACKS = {
  'nothing':           w => w,
  'change data of 3':  w => w.with(2, {...w[2], data: flip(w[2].data, 11, 0x08)}),
  'change address 3':  w => w.with(2, {...w[2], head: flip(w[2].head, 10, 0x01)}),
  'send 2 again':      w => w.toSpliced(4, 0, w[1]),
  'swap 2 and 3':      w => w.with(1, w[2]).with(2, w[1]),
  'delete 3':          w => w.toSpliced(2, 1),
  'delete the last':   w => w.slice(0, -1),
};

// used/wrong: how many writes the device acted on, and how many were not the ones sent.
const show = ({used, stop}) => {
  const wrong = used.filter((p, i) => !WRITES[i] ||
    !p.head.equals(WRITES[i].head) || !p.data.equals(WRITES[i].data)).length;
  return `${used.length}/${wrong}` + (stop ? ` stop@${stop}` : '');
};
const line = (name, cells) =>
  console.log((name.padEnd(18) + cells.map(c => c.padEnd(13)).join('')).trimEnd());

const key = randomBytes(32);
const each = seal(key, WRITES, 1), four = seal(key, WRITES, 4);
console.log('what the attacker reads from write 3');
console.log('  plain link:', `${WRITES[2].head} | ${WRITES[2].data}`);
console.log('  with IDE:  ', `${each[2].head} | ${each[2].data.length} bytes, ` +
            `readable: ${each[2].data.equals(WRITES[2].data)}`);

console.log();
line('attack', ['CRC only', 'MAC each', 'MAC/4 hold', 'MAC/4 early']);
for (const [name, attack] of Object.entries(ATTACKS)) {
  line(name, [receivePlain(stamp(attack(WRITES))), receive(key, attack(each), false),
              receive(key, attack(four), false), receive(key, attack(four), true)].map(show));
}

const {used} = receive(key, ATTACKS['change data of 3'](four), true);
console.log('\nwhat the early receiver did with write 3:', String(used[2].data));
```

```bash
node ide-link.mjs
```

```text
what the attacker reads from write 3
  plain link: write 0x1020 | fan3 rpm = 1200
  with IDE:   write 0x1020 | 15 bytes, readable: false

attack            CRC only     MAC each     MAC/4 hold   MAC/4 early
nothing           8/0          8/0          8/0          8/0
change data of 3  8/1          2/0 stop@3   0/0 stop@4   3/1 stop@4
change address 3  8/1          2/0 stop@3   0/0 stop@4   3/1 stop@4
send 2 again      9/5          4/0 stop@5   4/0 stop@9   8/4 stop@9
swap 2 and 3      8/2          1/0 stop@2   0/0 stop@4   3/2 stop@4
delete 3          7/5          2/0 stop@3   0/0 stop@3   2/0 stop@3
delete the last   7/0          7/0          4/0          7/0

what the early receiver did with write 3: fan3 rpm = 9200
```

칸은 `쓴 개수/잘못 쓴 개수`이고, `stop@3`은 세 번째로 도착한 것에서 멈췄다는 뜻입니다. 보낸 쪽의 같은 순번과 내용이 다르면 잘못 쓴 것으로 셉니다. 네 가지를 읽을 수 있습니다.

**CRC만 있으면 한 번도 멈추지 않습니다.** 바꾸고, 다시 보내고, 지워도 모두 받아들입니다.

**MAC이 매번 있거나 확인할 때까지 붙잡아 두면 잘못된 값을 하나도 쓰지 않습니다.** 데이터든 주소든 순서든 어긋난 것을 쓰기 전에 멈춥니다. 전에 본 것을 다시 보내기, 순서 바꾸기, 삭제를 잡은 것은 MAC에 넣은 카운터입니다. 대신 `MAC/4 hold`는 셋째가 바뀌면 멀쩡한 첫째와 둘째도 쓰지 못합니다(`0/0`).

**마지막 것을 지우면 아무도 모릅니다.** 표의 맨 아래 줄에는 `stop`이 없습니다. 삭제는 다음 쓰기가 와서 카운터가 어긋나거나, 뒤에서 볼 "앞의 쓰기 수"를 적은 읽기가 올 때 드러납니다. 그 뒤로 아무것도 오지 않으면 IDE만으로는 알지 못합니다. 지워진 것이 답을 기다리는 읽기라면 시간 초과로 알 수 있습니다.

**먼저 쓰는 방식은 들키기 전에 이미 써 버립니다.** 마지막 줄의 팬 속도는 1200이 아니라 9200입니다. 공격자는 키도 내용도 모르지만, AES-GCM에서는 암호문의 비트 하나를 뒤집으면 평문의 같은 자리 비트가 뒤집힙니다. 데이터의 형식을 짐작한다면 원하는 자리를 바꿀 수 있습니다. 한 개 뒤에 들키더라도 팬은 이미 그 속도로 돌기 시작했습니다.

## MAC을 묶으면 무엇을 내주나

매번 MAC을 붙이고 확인하면 안전한데 왜 묶을까요? 12 B는 공짜가 아니기 때문입니다. PCIe는 최대 8개의 TLP를 묶을 수 있습니다(PCI-SIG 자료 9쪽). CXL.cache와 CXL.mem은 flit이라는 고정 크기 상자로 보내고, 여러 flit을 묶은 구간마다 MAC 하나를 보냅니다. 이 둘을 묶어 CXL.cachemem이라고 부릅니다. 구간의 길이는 두 가지이고, 받는 방식도 함께 정해집니다(CXL 자료 10쪽).

| 모드 | 구간 | 받는 쪽 | 모델에서는 |
|---|---|---|---|
| Containment | 5 flit | MAC을 확인할 때까지 붙잡아 둠 | `hold` |
| Skid | 128 flit | 확인하기 전에 넘김 | `early` |

이 숫자는 68B flit을 쓰던 CXL 2.0의 값입니다. MAC은 늦어도 구간이 끝난 뒤 여섯 번째 flit에 실려 옵니다(11쪽). flit의 모양은 [CXL Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 다룹니다. 다음 프로그램은 대역폭과 "들키기 전에 넘어가는 양"을 계산합니다.

```js title="ide-cost.mjs"
// ide-cost.mjs - what the MAC costs, and how much a late check lets through
const AROUND = 24;                     // bytes around a payload without IDE
const PREFIX = 4, MAC = 12;            // added by IDE: one prefix each, one MAC per group

console.log('PCIe, payload share of the link');
console.log('  payload   no IDE   MAC on each      MAC per 8');
for (const size of [64, 256, 512]) {
  const plain = size / (size + AROUND);
  const cells = [1, 8].map(n => {
    const share = size / (size + AROUND + PREFIX + MAC / n);
    return `${(100 * share).toFixed(1)}% (-${(100 * (1 - share / plain)).toFixed(1)}%)`;
  });
  console.log(`  ${String(size).padStart(5)} B   ${(100 * plain).toFixed(1)}%   ${cells.join('   ')}`);
}

const FLIT = 68, DATA = 64, SLOTS = 4;               // CXL 68B flit
const NS = FLIT * 8 / (16 * 32);                     // time per flit, x16 at 32 GT/s
console.log('\nCXL.cachemem, 68B flit, x16 at 32 GT/s');
for (const [mode, epoch] of [['containment', 5], ['skid', 128]]) {
  const flits = epoch + 5;                           // the MAC rides on the 6th flit at the latest
  console.log(`  ${mode.padEnd(12)} MAC slots ${(100 / (epoch * SLOTS)).toFixed(1)}%, ` +
    `up to ${flits} flits (${flits * DATA} B, ${((flits + 1) * NS).toFixed(0)} ns) before the check`);
}

const years = (bytes, gbps) => 2 ** 64 * bytes / (gbps * 1e9) / (365.25 * 86400);
console.log(`\na 64-bit counter at one MAC per 5 flits lasts ${years(5 * FLIT, 64).toFixed(0)} years`);
```

```bash
node ide-cost.mjs
```

```text
PCIe, payload share of the link
  payload   no IDE   MAC on each      MAC per 8
     64 B   72.7%   61.5% (-15.4%)   68.4% (-5.9%)
    256 B   91.4%   86.5% (-5.4%)   89.7% (-1.9%)
    512 B   95.5%   92.8% (-2.9%)   94.6% (-1.0%)

CXL.cachemem, 68B flit, x16 at 32 GT/s
  containment  MAC slots 5.0%, up to 10 flits (640 B, 12 ns) before the check
  skid         MAC slots 0.2%, up to 133 flits (8512 B, 142 ns) before the check

a 64-bit counter at one MAC per 5 flits lasts 3105 years
```

첫 표에서 괄호 안은 IDE 때문에 줄어든 비율입니다. 256 B씩 옮기면 MAC을 매번 붙여도 5.4%가 줄고, 여덟씩 묶으면 1.9%입니다. 작은 TLP를 많이 보낼수록 IDE가 비쌉니다. 64 B에서는 15.4%입니다. TLP 주위의 24 B는 [PCIe Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp#데이터는-괜찮은가-얼마나-느려지는가)의 값이고, IDE 표시는 4 B로 놓았습니다. 헤더가 16 B이고, 선택 기능인 PCRC와 ECRC는 끈 경우입니다. PCRC는 암호 엔진의 고장을, ECRC는 끝에서 끝까지의 손상을 찾는 추가 검사 값입니다. 이 표시는 TLP 앞에 붙는 prefix이고, Linux도 오류 기록에서 prefix 하나를 4바이트 단위 하나로 [셉니다](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/pcie/tlp.c#L25-L34). TLP의 모양이 다른 Flit Mode에는 이 표를 쓰지 않습니다.

둘째 표가 묶음의 진짜 값입니다. flit 하나는 칸(slot) 네 개로 되어 있고, `MAC slots`는 그 칸 가운데 MAC이 차지하는 비율입니다. Skid는 대역폭을 거의 쓰지 않는 대신, 변조된 flit이 구간의 첫 자리에 있으면 최대 8,512 B(헤더 칸 포함)를 넘긴 뒤, 142 ns쯤 지나야 MAC이 도착합니다. Containment에서는 같은 양이 넘어가지 않고 버퍼에서 기다립니다. 많아야 640 B, 12 ns입니다. 컨소시엄의 발표자들도 Skid에는 추가 위험이 있으니 지연 시간과 대역폭의 이득에 견주어 정하라고 [답합니다](https://computeexpresslink.org/blog/questions-from-the-compute-express-link-cxl-link-level-integrity-and-data-encryption-webinar-2428/).

그러니 선택은 이렇게 갈립니다. 들킨 뒤에 그때까지의 작업을 통째로 버릴 수 있다면 Skid를 쓸 수 있습니다. 넘어간 값이 곧바로 되돌릴 수 없는 일을 한다면, 예를 들어 모터를 돌리거나 밖으로 전송한다면 Containment가 맞습니다.

계산에서 뺀 것도 있습니다. 암호 엔진을 지나는 시간, 링크가 비어 있을 때 구간을 일찍 끝내는 동작입니다. 모든 칸이 찬 바쁜 링크의 값이므로 실제 손해는 장비에서 재야 합니다.

### 들킨 다음에는 다시 연결해야 합니다

IDE의 오류는 LCRC 오류처럼 다시 보내서 넘어가지 않습니다. CXL.cachemem은 문제의 flit을 버리고, 링크를 리셋할 때까지 그 뒤의 IDE 트래픽도 모두 버립니다. 리셋하면 키를 지우고 처음부터 다시 연결합니다(CXL 자료 14쪽). 공격자가 비트 하나를 뒤집고 LCRC까지 맞춰 보내면, 그 뒤의 보호된 통신이 멈추는 셈입니다. 서비스를 멈추게 하는 공격은 IDE가 막는 범위에 들어 있지 않습니다(3쪽).

### 카운터가 되돌아가면 암호가 풀립니다

카운터에는 역할이 하나 더 있습니다. AES-GCM은 키와 카운터로 만든 난수 같은 값을 평문에 XOR합니다. 같은 키에서 같은 카운터를 두 번 쓰면 이 값도 같아집니다.

```js title="ide-reuse.mjs"
// ide-reuse.mjs - the same key and the same counter value, used for two messages
import {createCipheriv, randomBytes} from 'node:crypto';

const key = randomBytes(32);
const xor = (a, b) => Buffer.from(a.map((v, i) => v ^ b[i]));
function encrypt(count, text) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(count, 4);
  return createCipheriv('aes-256-gcm', key, iv).update(text);
}

const known = 'status: all good';                      // the attacker can guess this one
const secret = 'disk key a81f93c';
for (const [label, second] of [['counter goes on', 8n], ['counter restarts', 7n]]) {
  const guess = xor(xor(encrypt(7n, known), encrypt(second, secret)), Buffer.from(known));
  console.log(`${label.padEnd(17)} attacker gets the secret: ${guess.toString() === secret}`);
}
```

```bash
node ide-reuse.mjs
```

```text
counter goes on   attacker gets the secret: false
counter restarts  attacker gets the secret: true
```

둘째 줄에서 공격자는 키를 모릅니다. 두 암호문을 XOR하고, 짐작할 수 있는 쪽의 평문을 다시 XOR했을 뿐입니다. 이 성질은 [Ch 3](/blog/embedded/embedded-security/chapter03-mcu-crypto#aes-gcm--반환값과-인증-실패)에서 MCU의 AES-GCM을 쓸 때 본 것과 같습니다. NIST [SP 800-38D](https://nvlpubs.nist.gov/nistpubs/legacy/sp/nistspecialpublication800-38d.pdf) 8절은 이 조건이 키를 지키는 일과 거의 같을 만큼 중요하다고 적습니다.

그래서 카운터를 처음으로 되돌릴 때는 반드시 새 키를 씁니다. 리셋 뒤에 키를 지우고 다시 연결하는 이유이기도 합니다. 반대로 카운터가 저절로 한 바퀴 돌 걱정은 없습니다. 앞의 계산에서 64비트 카운터는 x16, 32 GT/s의 Containment로도 3,105년을 갑니다.

## 하나하나는 진짜인데 순서가 틀리면

앞의 모델은 모든 쓰기가 한 줄로 흘렀습니다. 실제 PCIe에는 줄이 셋 있습니다. 답을 기다리지 않는 요청(Posted, 줄여서 PR, 쓰기), 답을 기다리는 요청(Non-Posted, NPR, 읽기), 그리고 그 답(Completion, CPL)입니다. 읽기가 밀려 있어도 쓰기는 앞질러 갈 수 있어야 하므로, IDE는 줄마다 키와 카운터를 따로 둡니다. 이 줄을 sub-stream이라고 부릅니다(PCI-SIG 자료 10쪽).

반대로 읽기가 앞의 쓰기를 앞지르면 안 됩니다. 드라이버는 이 규칙에 기댑니다. 레지스터에 쓴 다음 같은 장치를 읽어, 답이 오면 쓰기도 도착했다고 봅니다([PCIe Ch 2](/blog/embedded/hardware/pcie/chapter02-tlp#posted-쓰기와-read-back)). 그런데 줄마다 카운터가 따로라면 공격자가 읽기를 앞으로 당겨도 두 줄의 MAC은 모두 맞습니다.

IDE의 답은 개수를 적는 것입니다. 보내는 쪽은 읽기를 보낼 때 "지난번 읽기 뒤로 쓰기를 몇 개 보냈다"를 함께 적고, 다시 0부터 셉니다. 답(Completion)을 보낼 때도 같은 식으로 따로 셉니다. 받는 쪽이 아직 그만큼 받지 못했다면 순서가 바뀐 것입니다. 이 개수는 1바이트라, 넘치기 직전에 0으로 되돌리고 Sync라는 쓰기 메시지로 받는 쪽과 맞춥니다([Intel 블로그](https://www.intel.com/content/www/us/en/security/security-practices/blogs/mitigating-pcie-vuln-ide-escort.html)).

여기에 구멍이 있었습니다. 2025년 12월에 공개된 CVE-2025-9612입니다. Intel의 [공개 안내](https://www.intel.com/content/www/us/en/developer/articles/technical/software-security-guidance/advisory-guidance/forbidden-ide-reordering.html)는 끝까지 못 잡는 경우와 늦게 잡는 경우를 설명합니다. 이 둘을 모델로 옮겨 봅니다. Sync에 보낸 쓰기 수를 싣고 받은 수와 견주는 부분은 모델의 가정입니다. 장치의 상태는 `old`로 시작하고, 마지막 쓰기가 `new`로 바꿉니다. 그 뒤의 읽기를 공격자가 앞으로 당깁니다.

```js title="ide-order.mjs"
// ide-order.mjs - can a read overtake a write without anyone noticing? (a model)
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

const MAC = {authTagLength: 12};
const KEYS = {posted: randomBytes(32), read: randomBytes(32)};   // one key per sub-stream
const iv = n => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; };

function sender() {
  const count = {posted: 0, read: 0}, wire = [];
  let sent = 0;                                        // 8-bit count of posted TLPs
  const put = (sub, kind, text, posted = 0) => {
    const head = Buffer.from([posted]);                // the count travels in the clear
    const c = createCipheriv('aes-256-gcm', KEYS[sub], iv(++count[sub]), MAC);
    c.setAAD(head);
    const data = c.update(text);
    c.final();
    wire.push({sub, kind, head, data, mac: c.getAuthTag()});
  };
  return {
    wire,
    write(text) { put('posted', 'write', text); sent++; },
    sync() { put('posted', 'sync', '', sent); sent = 0; },   // before the count overflows
    read() { put('read', 'read', 'status?', sent); sent = 0; },
  };
}

function device(wire, checkCount) {
  const count = {posted: 0, read: 0};
  let arrived = 0, status = 'old', answer = 'none';
  for (const p of wire) {
    const d = createDecipheriv('aes-256-gcm', KEYS[p.sub], iv(++count[p.sub]), MAC);
    d.setAAD(p.head).setAuthTag(p.mac);
    const text = d.update(p.data).toString();
    try { d.final(); } catch { return `answered ${answer}, stopped by the MAC`; }
    if (p.kind !== 'write') {
      if (checkCount && arrived < p.head[0])
        return `answered ${answer}, stopped by the count (at the ${p.kind})`;
      arrived -= p.head[0];
    }
    if (p.kind === 'write') { arrived++; status = text; }
    if (p.kind === 'read') answer = status;
  }
  return `answered ${answer}, no alarm`;
}

function run(label, {writes, sync = false, more = 0, to, checkCount = true}) {
  const s = sender();
  for (let i = 1; i <= writes + more; i++) {
    s.write(i === writes + more ? 'new' : 'old');
    if (sync && i === writes) s.sync();
  }
  s.read();
  const moved = s.wire.slice(0, -1);
  moved.splice(to, 0, s.wire.at(-1));                  // the attacker moves only the read
  console.log(label);
  console.log(`  in order:   ${device(s.wire, checkCount)}`);
  console.log(`  read moved: ${device(moved, checkCount)}`);
}

run('A. 1 write, read; MAC only', {writes: 1, to: 0, checkCount: false});
run('B. 1 write, read; MAC and count', {writes: 1, to: 0});
run('C. 255 writes, sync, read', {writes: 255, sync: true, to: 254});
run('D. 255 writes, sync, 1 write, read', {writes: 255, sync: true, more: 1, to: 255});
```

```bash
node ide-order.mjs
```

```text
A. 1 write, read; MAC only
  in order:   answered new, no alarm
  read moved: answered old, no alarm
B. 1 write, read; MAC and count
  in order:   answered new, no alarm
  read moved: answered none, stopped by the count (at the read)
C. 255 writes, sync, read
  in order:   answered new, no alarm
  read moved: answered old, no alarm
D. 255 writes, sync, 1 write, read
  in order:   answered new, no alarm
  read moved: answered old, stopped by the count (at the sync)
```

A는 개수를 적지 않은 경우이고, B는 IDE가 뜻한 대로 들킨 경우입니다. C가 구멍입니다. Sync가 개수를 0으로 되돌린 직후의 읽기에는 "앞의 쓰기 0개"라고 적힙니다. 그러면 언제 도착해도 조건이 맞습니다. 장치는 옛 값을 답하고, 뒤에 온 Sync의 255도 받은 쓰기 수와 맞아 아무도 모릅니다.

D에서는 읽기에 1이 적혀 있지만 이미 쓰기 255개가 와 있어 검사를 통과합니다. 뒤따라온 Sync의 255와 셈이 어긋나서야 들키는데, 그때는 옛 값을 답한 뒤입니다. 공개 안내도 이 경우는 늦어도 Sync가 도착할 때 들킨다고 적습니다.

![B에서는 읽기에 앞의 쓰기가 1개라고 적혀 있는데 받은 쓰기가 0개라 들킨다. C에서는 Sync 뒤의 읽기에 0이 적혀 있어 255번째 쓰기보다 먼저 도착해도 통과하고, 뒤따라온 Sync의 255도 맞는다](/images/blog/embedded-security/diagrams/ch11-read-overtake.svg)

화살표는 읽기가 원래 있던 자리에서 당겨진 자리로 갑니다. 이 공격에는 물리적으로 끼어들거나, 중간의 스위치를 다시 프로그램할 수 있어야 합니다. 스위치는 암호를 풀지 않고 순서만 바꾸면 되므로 키가 없어도 됩니다. 심각도 점수는 매긴 곳에 따라 다릅니다. CVSS 3.1로 Intel은 [3.0점(낮음)](https://www.intel.com/content/www/us/en/security-center/advisory/intel-sa-01409.html), CVE 레코드에 붙은 CISA의 평가는 5.1점(보통)입니다. 공격할 틈은 드뭅니다. Intel은 Sync가 IDE 트래픽의 많아야 0.4%라고 적는데, 쓰기 255개마다 Sync 하나가 오면 256개 중 하나이므로 맞는 값입니다.

두 건이 더 있습니다. CERT/CC의 [VU#404544](https://kb.cert.org/vuls/id/404544)가 함께 적습니다. CVE-2025-9613은 시간 초과 뒤의 정리가 모자라 다른 답을 받아들일 수 있는 문제입니다. CVE-2025-9614는 스트림을 비우거나 키를 바꾸는 과정이 모자라 옛 TLP를 받아들일 수 있는 문제입니다. 셋 모두 특정 제품이 아니라 규격의 문제입니다.

순서 문제의 해결책은 IDE Escort입니다. Sync 뒤의 첫 읽기나 답 앞에 표시한 쓰기를 하나 붙여, 앞질렀는지를 따로 셉니다. Intel에 따르면 2026년 9월에 나온 PCIe Base 7.1에 들어갔고, 양 끝이 모두 지원해야 켤 수 있습니다. 그전까지 Intel은 TDX Connect(기밀 VM에 PCIe 장치를 붙이는 Intel의 기능)를 쓰는 환경에서 프로그램할 수 있는 스위치를 쓰지 말라고 권하고, 이렇게 해도 인터포저를 쓰는 공격은 남을 수 있다고 적습니다.

## 어디에서 어디까지 지키나

IDE로 보호하는 연결 하나를 스트림(stream)이라고 합니다. 양 끝은 언제나 포트입니다. CPU 쪽 끝을 루트 포트(root port), 카드 쪽 끝을 endpoint라고 합니다. 스트림에는 두 종류가 있고, 차이는 중간의 스위치를 믿느냐입니다.

![루트 포트, 스위치, 카드가 이어진 경로에서 Link IDE는 링크마다 다른 키를 써서 스위치 안에서는 평문이 되고, Selective IDE는 루트 포트와 카드가 키 하나를 나눠 스위치를 지나도 데이터가 암호화된 채로 있다](/images/blog/embedded-security/diagrams/ch11-link-selective.svg)

- **Link IDE**는 바로 이어진 두 포트 사이입니다. Selective로 고르지 않은 TLP를 덮습니다. 스트림은 TC(Traffic Class)라는 트래픽 등급마다 따로 켭니다. 스위치에서 풀었다가 다시 암호화하므로 스위치가 안전해야 합니다.
- **Selective IDE**는 고른 TLP만 덮고, 스위치를 지나 끝까지 갑니다. 고르는 기준은 상대의 주소 범위와 RID(Requester ID), 그리고 TC입니다. RID는 `01:00.0` 같은 버스·장치·기능 번호를 숫자 하나로 적은 값입니다. 장치 쪽은 `Default`를 켜서 위로 보내는 TLP를 모두 태울 수도 있습니다.

CXL에서는 프로토콜마다 다릅니다. CXL.io는 PCIe의 IDE를 그대로 써서 둘 다 됩니다. CXL.cachemem은 Link IDE만 됩니다. 여러 목적지로 갈 flit들에 MAC 하나를 붙이므로, 스위치가 풀지 않고는 나눠 보낼 수 없습니다([웨비나 Q&A](https://computeexpresslink.org/blog/questions-from-the-compute-express-link-cxl-link-level-integrity-and-data-encryption-webinar-2428/)). 헤더도 조금 다릅니다. 헤더가 있는 flit에서는 헤더의 32비트만 읽히고 나머지는 암호화됩니다. 데이터만 실은 flit은 전부 암호화됩니다(CXL 자료 7쪽).

두 프로토콜의 IDE는 서로 독립된 선택 기능이고, 켜고 끄는 것도 따로입니다(웨비나 Q&A). **CXL 메모리 카드에서 CXL.io의 IDE가 켜져 있어도 메모리 데이터가 보호된다는 뜻은 아닙니다.** CXL.cachemem 쪽 레지스터를 찾는 법은 [CXL Ch 14](/blog/embedded/hardware/cxl/chapter14-security)에 있습니다.

## 키는 누가 넣나

키를 링크에 그냥 흘려보내면 끼어든 장비가 읽습니다. 그래서 키를 넣기 전에 상대가 누구인지 확인하고 안전한 통로를 먼저 만듭니다. 보통은 다음 순서입니다.

1. 호스트 쪽 관리자가 DOE(Data Object Exchange)로 카드에 말을 겁니다. DOE는 설정 공간에 있는 우편함으로, 여기에 메시지를 써넣고 답을 읽습니다.
2. 그 위에서 SPDM(Security Protocol and Data Model)으로 카드의 인증서를 확인하고 암호화된 세션을 엽니다. 이 과정은 [Ch 12](/blog/embedded/embedded-security/chapter12-spdm-cma)에서 다룹니다.
3. 세션 안에서 IDE_KM(IDE Key Management) 메시지로 키를 넣고 스트림을 켭니다. CXL.cachemem은 CXL_IDE_KM을 씁니다.

SPDM 세션의 키가 IDE의 키가 되는 것은 아닙니다. 세션은 IDE 키를 나르는 통로입니다(CXL 자료 6쪽). DMTF의 참조 구현 libspdm에서 [IDE_KM 정의](https://github.com/DMTF/libspdm/blob/4.0.0/include/industry_standard/pci_idekm.h)를 보면 순서가 이름에 드러납니다. 주요 메시지는 다음과 같습니다.

| 메시지 | 하는 일 |
|---|---|
| `QUERY` / `QUERY_RESP` | 포트의 IDE 기능과 레지스터를 묻고 답함 |
| `KEY_PROG` / `KP_ACK` | 키와 카운터의 처음 값을 넣음 |
| `K_SET_GO` | 넣어 둔 키를 쓰기 시작 |
| `K_SET_STOP` | 그 키를 그만 씀 |
| `K_SET_GOSTOP_ACK` | 위 두 메시지에 답함 |

`KEY_PROG`는 스트림 번호, 방향(Rx, Tx), sub-stream(PR, NPR, CPL)마다 하나씩 보냅니다. 스트림 하나에 키가 여섯 개인 셈입니다. 앞 그림의 키 A, B, C는 이 여섯 개를 한 묶음으로 그린 것입니다. 키를 넣을 자리는 `K0`와 `K1` 둘이라, 한쪽을 쓰는 동안 다른 쪽에 새 키를 넣을 수 있습니다. CXL.cachemem도 데이터를 잃지 않고 키를 바꾸는 것을 전제로 합니다(CXL 자료 9쪽). 한 번 넣은 키를 끝까지 쓰는 구조가 아닙니다.

## 정말 켜졌는지 보기

### QEMU에서는 DOE까지만 보입니다

`lspci -vv`는 설정 공간의 확장 기능(extended capability)을 풀어 보여 줍니다. DOE는 ID `0x2e`, IDE는 `0x30`입니다. 먼저 QEMU 11.2.0의 NVMe에 SPDM을 붙여 봅니다. 응답할 상대가 없으면 QEMU가 시작하지 않으므로, 연결만 받아 주는 서버를 먼저 띄웁니다. 평소 쓰는 QEMU 명령에 아래 옵션을 더하면 됩니다.

```bash
python3 -m http.server --bind 127.0.0.1 2323 &
qemu-img create -f raw nvme.img 64M
# add to your QEMU command line (-M virt or -M q35):
#   -device pcie-root-port,id=rp1,chassis=1
#   -drive if=none,id=nv,file=nvme.img,format=raw
#   -device nvme,bus=rp1,serial=ide01,drive=nv,spdm_port=2323,spdm_trans=doe
```

게스트는 Debian 13(커널 6.12, pciutils 3.13.0)입니다. 게스트 안에서 `sudo lspci -vv -s 01:00.0`을 실행하면 이 부분이 나옵니다.

```text
Capabilities: [100 v1] Data Object Exchange
	DOECap: IntSup+
		IntMsgNum 0
	DOECtl: IntEn-
	DOESta: Busy- IntSta- Error- ObjectReady-
```

`Integrity & Data Encryption`은 이 게스트의 어느 장치에도 없습니다. QEMU 11.2.0의 PCIe, NVMe, CXL 장치 모델에는 IDE capability를 만드는 코드가 없기 때문입니다. NVMe가 DOE로 받는 것은 [SPDM과 암호화된 SPDM 두 가지](https://github.com/qemu/qemu/blob/v11.2.0/hw/nvme/ctrl.c#L9177-L9181)입니다. **DOE가 보인다는 것은 우편함이 있다는 뜻이고, 그 우편함으로 IDE 키를 받을 수 있는지는 별개입니다.**

### Linux는 6.19부터 스트림을 만듭니다

| 커널 | 들어 있는 것 |
|---|---|
| 6.18까지 | `drivers/pci/ide.c`가 없음. `lspci`는 레지스터를 직접 읽으므로 이 커널에서도 IDE를 보여 줌 |
| 6.19 | [`ide.c`](https://github.com/torvalds/linux/blob/v6.19/drivers/pci/ide.c)와 PCI TSM. 스트림을 켜는 플랫폼 드라이버는 AMD SEV-TIO(`sev-dev-tsm.c`) |
| 7.4 | 구조는 같음. Intel TDX의 호스트 드라이버(`tdx-host.c`)는 아직 IDE 함수를 부르지 않음 |

기밀 VM은 호스트를 믿지 않아도 되도록 격리한 가상 머신입니다. 이렇게 다른 소프트웨어와 떼어 놓은 실행 환경을 TEE(Trusted Execution Environment)라고 합니다. TSM(TEE Security Manager)은 기밀 VM이 쓸 장치를 인증하고 링크를 암호화하는 플랫폼 쪽 관리자입니다. Linux의 IDE는 이 관리자가 부르는 부품이고, 사용자가 `ide=on`처럼 켜는 옵션이 아닙니다. 루트 포트와 endpoint 사이의 Selective IDE만 만들고, Link IDE는 켜지 않습니다. 설정할 때 쓰는 비트에는 [묶음과 PCRC가 없으니](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/ide.c#L514-L525) Linux가 쓴 값대로라면 TLP마다 MAC을 붙입니다. 플랫폼 펌웨어가 바꿨는지는 뒤에 나올 `NPR`, `PR`, `CPL`로 확인합니다.

sysfs에도 흔적이 남습니다. 연결하면 `/sys/devices/pciDDDD:BB/` 아래에 `stream0.0.0` 같은 심벌릭 링크가 생기고, `available_secure_streams`의 숫자가 줄어듭니다. 여기에 함정이 둘 있습니다.

- `available_secure_streams`에 256이 보여도 IDE를 지원한다는 증거가 아닙니다. 커널이 모든 호스트 브리지에 [256을 먼저 넣어 두고](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/ide.c#L731-L737), 0만 아니면 파일을 보여 줍니다.
- 링크가 있어도 지금 안전하다는 증거가 아닙니다. 7.4의 AMD 드라이버는 스트림을 켜는 함수의 [결과를 확인하지 않고](https://github.com/torvalds/linux/blob/v7.4/drivers/crypto/ccp/sev-dev-tsm.c#L302-L306) 링크를 만듭니다. 켜진 뒤 상태가 풀려도 링크는 남습니다.

그래서 마지막 판단은 레지스터로 합니다.

### 레지스터에서 읽을 다섯 가지

IDE 장비가 없으니, IDE가 켜진 루트 포트와 NVMe를 흉내 낸 설정 공간 덤프를 만들어 `lspci`에 읽혔습니다. 값을 읽는 연습용이고 어느 제품의 모습도 아닙니다. 덤프를 만드는 `make_dump.py`는 [글 끝](#전체-코드)에 있습니다.

```bash
python3 make_dump.py
lspci -F good.txt -vv
```

`good.txt`에서 루트 포트의 IDE 부분입니다. 줄 앞의 `SelectiveIDE#0`은 `Sel#0`으로 줄였습니다.

```text
IDECap: Lnk=0 Sel=1 FlowThru- PartHdr- Aggr- PCPC- IDE_KM+ ...
IDECtl: FTEn-
Sel#0 Cap: RID#=1
Sel#0 Ctl: En+ NPR- PR- CPL- PCRC- CFG- HdrEnc=no ... TC0 ID5
Sel#0 Sta: secure RecvChkFail-
Sel#0 RID: Valid+ Base=100 Limit=100 SegBase=0
Sel#0 RID#0: Valid+ Base=80000000 Limit=801fffff
```

| 볼 것 | 이 출력에서 | 뜻 |
|---|---|---|
| 켰는가 | `En+` | 켜라고 썼다는 뜻. 성공했다는 뜻은 아님 |
| 지금 안전한가 | `Sta: secure` | `insecure`면 보호하지 않는 상태 |
| 실패를 받았나 | `RecvChkFail-` | `+`면 상대가 MAC 검사 실패를 알려 옴 |
| 누구와인가 | `ID5`, `RID` 0x100 | 스트림 번호 5, 상대는 `01:00.0` |
| 어느 주소인가 | `RID#0`의 범위 | 이름은 RID지만 주소 범위. 이 안으로 가는 TLP만 이 스트림을 탐 |

`TC0`은 이 스트림이 맡는 TC가 0번이라는 뜻입니다. `HdrEnc=no`는 헤더 일부도 암호화하는 선택 기능(partial header encryption)을 쓰지 않는다는 뜻입니다. `NPR-`, `PR-`, `CPL-`은 줄마다의 묶음 설정이고, `-`면 묶지 않습니다.

한 가지는 `lspci`를 믿으면 안 됩니다. Link IDE 줄의 `PCRC`입니다. pciutils 3.12.0부터 3.15.0까지 이 자리에 PCRC 비트가 아니라 [켜짐 비트를 한 번 더](https://github.com/pciutils/pciutils/blob/v3.15.0/ls-ecaps.c#L1701-L1715) 출력합니다. PCRC를 끈 `link.txt`에서도 이렇게 나옵니다.

```text
LinkIDE#0 Ctl: En+ NPR- PR- CPL- PCRC+ HdrEnc=no ... TC0 ID7
```

진짜 값은 원본 비트로 봅니다. 뒤에 나올 `ide_check.py`는 제어 레지스터의 비트 8을 직접 읽어서, 같은 `link.txt`에 `link #0: id 7, secure, PCRC off`라고 답합니다. Selective IDE 줄의 `PCRC`는 맞습니다. 기능 줄의 `PCPC`는 `PCRC`의 오타입니다.

## 내 서버에서 확인하는 순서

루트 포트 하나와 장치 하나를 정하고 시작합니다. `lspci -t`가 어느 루트 포트 아래인지 보여 줍니다.

> ⚠️ `lspci`의 man page는 설정 공간을 깊이 읽으면 멈추는 장치가 있다고 경고합니다. 운영 중인 서버라면 점검 시간에 하고, 볼 두 장치만 골라 읽습니다.

덤프는 root로 받아야 합니다. 일반 사용자로 받으면 앞 64바이트만 나와 IDE가 없는 것처럼 보입니다.

```bash
sudo lspci -xxxx -s 00:01.0 > dump.txt      # root port
sudo lspci -xxxx -s 01:00.0 >> dump.txt     # endpoint
python3 ide_check.py dump.txt 00:01.0 01:00.0
```

`ide_check.py`는 덤프를 읽기만 하므로 다른 컴퓨터에서 돌려도 됩니다. 전체 코드는 [글 끝](#전체-코드)에 있습니다. 다음 순서로 보고, 처음 걸린 곳에서 멈춥니다.

| 순서 | 묻는 것 | 아니라면 |
|---|---|---|
| 1 | 양 끝에 IDE capability가 있나 | 한쪽만 지원하면 쓸 수 없음. 장치와 플랫폼, 펌웨어 설정을 봄. 중간에 스위치가 있으면 그 포트의 `IDECap`에서 `FlowThru+`(IDE 스트림을 풀지 않고 통과시키는 기능)도 봄 |
| 2 | 같은 번호의 Selective 스트림이 양쪽에서 켜졌나 | TSM 드라이버가 연결했는지 봄. Linux라면 `tsm/connect`([Ch 13](/blog/embedded/embedded-security/chapter13-cxl-tee)) |
| 3 | 양쪽 모두 `secure`이고 실패 기록이 없나 | 키를 넣지 못했거나 풀린 것. `lspci -vv`에서 고칠 수 없는 오류를 모은 `UESta` 줄을 봄. `IDECheck+`는 IDE 검사 실패, `MisIDETLP+`는 잘못된 곳으로 간 IDE TLP. `dmesg`의 AER 기록도 함께 봄 |
| 4 | 루트 포트의 RID 범위와 주소 범위가 장치를 덮나 | 범위 밖의 주소로 가는 쓰기와 읽기는 이 스트림을 타지 않음 |
| 5 | 장치가 보내는 요청도 이 스트림을 타나 | 장치 쪽 스트림에 `Default`가 켜졌는지 봄. 주소와 RID에 상관없이 장치가 위로 보내는 TLP를 모두 이 스트림에 태우는 비트. 꺼져 있으면 DMA가 가는 주소가 장치 쪽 주소 범위에 드는지 직접 확인 |

4번을 빠뜨리기 쉽습니다. 연습용 덤프 넷 가운데 둘은 켜져 있어도 통과하지 못합니다.

```bash
for f in good insecure short; do python3 ide_check.py $f.txt 00:01.0 01:00.0 | tail -1; done
```

```text
OK: both ends secure, device and BARs mapped
STOP: 01:00.0 is not in a clean secure state
STOP: BAR at 0x80100000 is outside the stream
```

`insecure`는 루트 포트만 보면 `En+`에 `secure`로 완벽합니다. 카드 쪽이 풀려 있을 뿐입니다. `short`는 양쪽이 모두 `secure`인데, 주소 범위가 장치의 레지스터가 있는 BAR(Base Address Register)를 덮지 않습니다. **안전한 스트림이 있다는 것과 내 데이터가 그 스트림을 탄다는 것은 다릅니다.**

QEMU 게스트의 진짜 덤프를 넣으면 1번에서 멈춥니다. 여기서 `00:03.0`은 그 게스트의 루트 포트입니다.

```text
STOP: 00:03.0 has no IDE capability
```

이 검사가 말해 주지 않는 것도 있습니다.

- BAR는 시작 주소만 보고 끝은 보지 않습니다. 확장 ROM은 보지 않습니다.
- Link IDE는 상태를 출력만 하고 판정하지 않습니다. 중간에 스위치가 있으면 링크마다 따로 봐야 합니다.
- 설정 공간 요청은 판정에 넣지 않습니다. 출력에 `config`가 없으면 이 스트림이 설정 요청을 보호하지 않습니다.
- TC0이 아닌 스트림과 RID의 세그먼트 번호는 직접 봐야 합니다. 같은 주소가 다른 스트림에도 걸려 있는지도 보지 않습니다.

`TEE-limited`가 켜진 스트림은 이름 그대로 TEE의 트래픽으로 제한된 것이라 `PARTLY`로 답합니다. 7.4의 AMD 드라이버는 endpoint에 이 비트를 켭니다. 그리고 `secure`는 하드웨어가 보고한 상태입니다. 링크에 실제로 암호문이 흐르는지는 프로토콜 분석기로 봐야 확인됩니다.

## IDE가 막지 못하는 것

처음의 끼어든 기판으로 돌아갑니다. IDE를 제대로 켜도 다음은 남습니다.

| 남는 것 | 왜 | 무엇으로 막나 |
|---|---|---|
| 카드 자체가 가짜 | IDE는 키를 가진 상대와 안전하게 말할 뿐, 그 상대가 믿을 만한지는 모름 | SPDM 인증과 측정값([Ch 12](/blog/embedded/embedded-security/chapter12-spdm-cma)) |
| 주소, 길이, 횟수, 시각 | 헤더는 암호화하지 않고, 데이터가 있다는 사실도 보임 | 주소의 일부 비트는 partial header encryption(`HdrEnc`가 `17:2` 등으로 표시). 양 끝이 지원할 때만 |
| 카드와 CPU 안의 데이터 | IDE는 포트에서 끝남 | 장치의 메모리 보호, TEE([Ch 13](/blog/embedded/embedded-security/chapter13-cxl-tee)) |
| Link IDE에서 스위치 안 | 스위치가 풀었다가 다시 암호화함 | Selective IDE, 또는 스위치도 인증 |
| 스트림이 덮지 않는 TLP | 범위 밖의 주소는 보호 없이 나감 | 앞 절의 4번과 5번 확인 |
| 서비스 중단 | 비트 하나를 바꾸고 LCRC를 맞추면 보호된 통신이 멈춤 | IDE의 범위 밖. 물리적 접근을 막음 |
| Sync 직후의 순서 바꾸기 | CVE-2025-9612 | 양 끝의 IDE Escort. 그전에는 프로그램할 수 있는 스위치를 피하되 인터포저는 남음 |

둘째 줄은 모델의 첫 출력에서 이미 봤습니다. 공격자는 팬 속도를 읽지 못했지만, 주소 `0x1020`에 15바이트를 썼다는 것은 알았습니다. 어느 레지스터를 얼마나 자주 건드리는지만으로 하는 일을 짐작할 수 있는 장치라면 이것도 위협에 넣습니다.

장치 안쪽의 디버그 포트도 잊기 쉽습니다. PCI-SIG 자료(14쪽)는 키를 지키고, 암호화를 돌아가는 길을 없애고, 디버그 기능을 통제하는 일을 장치의 책임으로 적습니다.

## 자주 하는 실수

### "lspci에 IDE가 보이니 암호화되고 있다"

`IDECap` 줄은 기능이 있다는 표시일 뿐입니다. 연습용 `insecure.txt`처럼 루트 포트가 `En+`에 `secure`여도 카드 쪽이 풀려 있을 수 있으니, 위 순서의 3번까지는 양 끝을 봐야 합니다.

### "IDE를 켰으니 서버의 데이터는 안전하다"

IDE가 지키는 것은 포트 사이뿐입니다. 카드의 DRAM에 저장된 데이터, 카드 펌웨어의 결함, CPU 쪽 메모리는 그대로입니다. IDE는 [Ch 1](/blog/embedded/embedded-security/chapter01-threat-model)의 위협 모델에 "링크에 물리적으로 끼어드는 공격자"가 있을 때 고르는 대책입니다.

### "Skid 모드면 검사를 하지 않는다"

검사는 똑같이 합니다. 결과가 데이터보다 늦게 나올 뿐입니다. 그 사이에 넘어간 데이터를 버릴 수 있는지는 소프트웨어가 답해야 합니다.

## 정리

- LCRC는 잡음을 찾고 MAC은 사람을 찾습니다. 차이는 비밀 키입니다. 전에 본 것을 다시 보내거나 순서를 바꾸는 것은 MAC에 넣은 카운터가 잡습니다.
- MAC을 묶으면 대역폭을 아끼고 늦게 들킵니다. 68B flit의 Skid는 0.2%만 쓰는 대신 최대 8,512 B를 먼저 넘깁니다.
- 줄마다 MAC이 맞아도 줄 사이의 순서는 개수로 따로 지킵니다. 그 개수를 되돌리는 순간에 CVE-2025-9612가 있었습니다.
- 켜도 남는 것은 주소와 길이, 포트 안쪽의 데이터, 스트림이 덮지 않는 TLP, 그리고 통신을 멈추게 하는 공격입니다.
- 켜졌는지는 양 끝의 `En`, `secure`, 스트림 번호, 주소와 RID 범위로 판단합니다. sysfs의 링크나 256이라는 숫자로는 알 수 없습니다.

## 다음 편

IDE는 키를 가진 상대가 누구인지 묻지 않습니다. [Ch 12: SPDM과 CMA 인증 흐름](/blog/embedded/embedded-security/chapter12-spdm-cma)에서는 키를 넣기 전에 카드의 신원과 펌웨어를 확인하는 과정을 봅니다.

## 전체 코드

`make_dump.py`는 연습용 덤프 넷을 만들고, `ide_check.py`는 덤프에서 경로 하나를 확인합니다. 둘 다 Python 3.8 이상의 표준 라이브러리만 씁니다.

<details>
<summary>덤프 만들기: make_dump.py</summary>

```python title="make_dump.py"
# make_dump.py - writes config space dumps of a made-up root port and endpoint
import struct

def port(kind, bus_regs, streams, link=None):
    c = bytearray(4096)
    put = lambda at, v: struct.pack_into("<I", c, at, v & 0xFFFFFFFF)
    put(0x00, 0x000C1B36 if kind == "root" else 0x00101B36)
    put(0x04, 0x00100006)                               # memory + bus master, has capabilities
    put(0x08, 0x06040000 if kind == "root" else 0x01080200)
    c[0x0E] = 1 if kind == "root" else 0
    for at, v in bus_regs.items():
        put(at, v)
    c[0x34] = 0x40
    put(0x40, 0x00420010 if kind == "root" else 0x00020010)   # PCIe capability
    cap = 0x42 | (len(streams) - 1) << 16               # selective, IDE_KM
    put(0x100, 0x1402002E if kind == "end" else 0x14010000)   # DOE on the endpoint
    if link is not None:
        cap |= 1
    put(0x140, 0x00010030)
    put(0x144, cap)
    at = 0x14C
    if link is not None:
        put(at, link)
        put(at + 4, 2)
        at += 8
    for ctl, status, rid, mem in streams:
        put(at, 1)                                      # one address block
        put(at + 4, ctl)
        put(at + 8, status)
        put(at + 12, rid[1] << 8)
        put(at + 16, rid[0] << 8 | 1)
        if mem:
            put(at + 20, (mem[1] >> 20) << 20 | (mem[0] >> 20) << 8 | 1)
        at += 32
    return c

def save(name, root, end):
    with open(name, "w") as f:
        for bdf, title, c in (("00:01.0", "PCI bridge", root), ("01:00.0", "NVMe", end)):
            print(bdf, title, file=f)
            for i in range(0, 4096, 16):
                print(f"{i:02x}: {c[i:i + 16].hex(' ')}", file=f)
            print(file=f)

BRIDGE = {0x18: 0x00010100, 0x20: 0x80108000}           # bus 1, window 0x80000000-0x801fffff
BAR = {0x10: 0x80100000}
ON, ID5, DEFAULT = 1, 5 << 24, 1 << 22
WINDOW, SHORT = (0x80000000, 0x801FFFFF), (0x80000000, 0x800FFFFF)

def pair(root_state=2, end_state=2, window=WINDOW, link=None):
    root = port("root", BRIDGE, [(ON | ID5, root_state, (0x100, 0x100), window)], link)
    end = port("end", BAR, [(ON | ID5 | DEFAULT, end_state, (0x008, 0x008), None)], link)
    return root, end

save("good.txt", *pair())
save("insecure.txt", *pair(end_state=0))
save("short.txt", *pair(window=SHORT))
save("link.txt", *pair(link=ON | 7 << 24))
```

</details>

<details>
<summary>경로 확인: ide_check.py</summary>

```python title="ide_check.py"
#!/usr/bin/env python3
"""Is this PCIe path inside a secure Selective IDE stream?
usage: lspci -xxxx > dump.txt; ide_check.py dump.txt ROOT_PORT ENDPOINT"""
import re, sys

BDF = r"(?:([0-9a-f]{4,}):)?([0-9a-f]{2}:[0-9a-f]{2}\.[0-7])"

def name(text):
    """0000:01:00.0 and 01:00.0 are the same device."""
    m = re.fullmatch(BDF, text.lower())
    return m and f"{m[1] or '0000'}:{m[2]}"

def load(path):
    devs, cur = {}, None
    for line in open(path, errors="replace"):
        if m := re.match(BDF + " ", line):
            bdf = name(m[0].strip())
            if bdf in devs:
                sys.exit(f"STOP: {bdf} is in the file twice. Use one dump.")
            cur = devs[bdf] = bytearray()
        elif cur is None:
            continue
        elif m := re.match(r"[0-9a-f]{2,3}: ((?:[0-9a-f]{2} ?)+)$", line):
            cur += bytes.fromhex(m[1])
    return devs

def u32(c, at): return int.from_bytes(c[at:at + 4], "little")

def rid(bdf):
    bus, dev, fn = re.split("[:.]", bdf)[-3:]
    return int(bus, 16) << 8 | int(dev, 16) << 3 | int(fn)

def port_type(c):
    """PCIe device/port type: 0 endpoint, 4 root port. None if there is no PCIe capability."""
    at, left = c[0x34] & 0xFC, 48
    while at >= 0x40 and left:
        if c[at] == 0x10:
            return c[at + 2] >> 4
        at, left = c[at + 1] & 0xFC, left - 1
    return None

def ide_cap(c):
    at, seen = 0x100, set()
    while at and at not in seen:
        seen.add(at)
        head = u32(c, at)
        if head & 0xFFFF == 0x30:
            return at
        at = head >> 20
    return None

def streams(c, at):
    """Yield every stream register block as a dict."""
    cap, pos = u32(c, at + 4), at + 0xC
    if cap & 1:                                         # Link IDE blocks come first
        for i in range((cap >> 13 & 7) + 1):
            ctl, sts = u32(c, pos), u32(c, pos + 4)
            yield dict(name=f"link #{i}", ctl=ctl, sts=sts, rids=None, mem=[])
            pos += 8
    if cap & 2:
        for i in range((cap >> 16 & 255) + 1):
            count, ctl, sts, r1, r2 = (u32(c, pos + 4 * k) for k in range(5))
            pos += 20
            mem = []
            for _ in range(count & 15):
                a, limit, base = (u32(c, pos + 4 * k) for k in range(3))
                if a & 1:
                    mem.append((base << 32 | (a >> 8 & 0xFFF) << 20,
                                limit << 32 | (a >> 20) << 20 | 0xFFFFF))
                pos += 12
            rids = (r2 >> 8 & 0xFFFF, r1 >> 8 & 0xFFFF) if r2 & 1 else None
            yield dict(name=f"selective #{i}", ctl=ctl, sts=sts, rids=rids, mem=mem)

def show(s):
    state = {0: "insecure", 2: "secure"}.get(s["sts"] & 15, "reserved")
    text = f"  {s['name']}: id {s['ctl'] >> 24}, {state}, PCRC {'on' if s['ctl'] & 0x100 else 'off'}"
    if s["rids"]:
        text += ", RID %04x-%04x" % s["rids"]
    text += "".join(", mem %x-%x" % m for m in s["mem"])
    for bit, word in ((22, "default"), (9, "config"), (23, "TEE-limited")):
        text += f", {word}" if s["ctl"] >> bit & 1 else ""
    return text + (", FAIL message received" if s["sts"] >> 31 else "")

def bars(c):
    at = 0x10
    while at < 0x28:
        v = u32(c, at)
        wide = v & 7 == 4
        base = (v & ~15) | (u32(c, at + 4) << 32 if wide else 0)
        if base and not v & 1:
            yield base
        at += 8 if wide else 4

def check(root, end, r, e, c):
    for bdf, s in ((root, r), (end, e)):
        if s["sts"] & 15 != 2 or s["sts"] >> 31:
            return f"STOP: {bdf} is not in a clean secure state"
    if (r["ctl"] | e["ctl"]) >> 14 & 0xFF:              # algorithm and traffic class
        return "STOP: the stream is not AES-GCM-256 on TC0, check it by hand"
    if not r["rids"] or not r["rids"][0] <= rid(end) <= r["rids"][1]:
        return f"STOP: the root port does not map {end} to this stream"
    found = list(bars(c))
    if not found or not c[4] & 2:
        return f"STOP: {end} has no active memory BAR to check"
    for base in found:
        if not any(lo <= base <= hi for lo, hi in r["mem"]):
            return f"STOP: BAR at {base:#x} is outside the stream"
    if not e["ctl"] >> 22 & 1:
        return "STOP: the endpoint has no default stream, check its DMA addresses by hand"
    if (r["ctl"] | e["ctl"]) >> 23 & 1:
        return "PARTLY: the stream is limited to TEE traffic"
    return "OK: both ends secure, device and BARs mapped"

def main(path, root, end):
    devs, on = load(path), {}
    for bdf, kind, word in ((root, 4, "a root port"), (end, 0, "an endpoint")):
        c = devs.get(name(bdf))
        if c is None:
            return f"STOP: {bdf} is not in the dump"
        if len(c) != 4096:
            return "STOP: dump is short. Run lspci as root with -xxxx."
        if port_type(c) != kind:
            return f"STOP: {bdf} is not {word}"
        at = ide_cap(c)
        if at is None:
            return f"STOP: {bdf} has no IDE capability"
        on[bdf] = [s for s in streams(c, at) if s["ctl"] & 1]
        print(f"{bdf}: IDE at {at:#x}, {len(on[bdf])} enabled")
        for s in on[bdf]:
            print(show(s))
    bridge, dev = devs[name(root)], devs[name(end)]
    if name(root)[:-7] != name(end)[:-7] or not bridge[0x19] <= rid(end) >> 8 <= bridge[0x1A]:
        return f"STOP: {end} is not behind {root}"
    pairs = [(r, e) for r in on[root] for e in on[end] if r["ctl"] >> 24 == e["ctl"] >> 24
             and r["name"][:4] == e["name"][:4] == "sele"]
    if not pairs:
        return "STOP: no selective stream is enabled with the same ID on both ends"
    answers = [check(root, end, r, e, dev) for r, e in pairs]
    return next((a for a in answers if a[:4] != "STOP"), answers[0])

if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    answer = main(*sys.argv[1:])
    print(answer)
    sys.exit(answer[:2] != "OK")
```

</details>

레지스터의 위치와 비트는 Linux 7.4의 [`pci_regs.h`](https://github.com/torvalds/linux/blob/v7.4/include/uapi/linux/pci_regs.h#L1262-L1339)를 따랐습니다.

## 관련 항목

- [Ch 10: 임베디드 보안 개발 라이프사이클](/blog/embedded/embedded-security/chapter10-sdlc) — 이 장의 확인 결과를 릴리스의 증거로 남기는 법
- [Ch 4: ARM TrustZone 분석](/blog/embedded/embedded-security/chapter04-trustzone), [Ch 5: OP-TEE](/blog/embedded/embedded-security/chapter05-tee) — 포트 안쪽, CPU의 격리
- [Ch 13: CXL TEE 확장](/blog/embedded/embedded-security/chapter13-cxl-tee) — Linux의 `tsm/connect`와 `bound`를 읽는 법
- [CXL Ch 14: 보안](/blog/embedded/hardware/cxl/chapter14-security) — CXL.cachemem IDE의 레지스터를 찾는 다른 경로
- [PCIe Ch 13: Virtualization II](/blog/embedded/hardware/pcie/chapter13-virtualization-2) — 장치를 VM에 넘길 때 IDE와 TDISP가 놓이는 자리
- [HBM·GDDR 심화 Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — 이 링크 너머의 메모리에 어떤 데이터가 놓이는지
- [3-12: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — IDE의 비용을 견줄 실제 지연 시간

## 참고 자료

- [PCI-SIG, IDE ECN Deep Dive](https://pcisig.com/sites/default/files/files/PCIe%20Security%20Webinar_Aug%202020_PDF.pdf)(2020년 8월) — 8쪽(위협과 스트림), 9쪽(TLP 배치와 묶음), 10쪽(sub-stream과 순서), 11쪽(보호의 끝), 14쪽(장치의 책임)
- [CXL 컨소시엄, CXL IDE 웨비나](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_CXL-IDE-Webinar_FINAL.pdf)(2021-09-30)와 [Q&A](https://computeexpresslink.org/blog/questions-from-the-compute-express-link-cxl-link-level-integrity-and-data-encryption-webinar-2428/) — 3쪽(위협 모델), 7쪽(보호하는 부분), 9~11쪽(키, 카운터, 두 모드), 14쪽(오류 처리)
- Intel의 [Forbidden IDE Reordering 안내](https://www.intel.com/content/www/us/en/developer/articles/technical/software-security-guidance/advisory-guidance/forbidden-ide-reordering.html)(2025-12-09), [IDE Escort 블로그](https://www.intel.com/content/www/us/en/security/security-practices/blogs/mitigating-pcie-vuln-ide-escort.html)(2026-09-23), [INTEL-SA-01409](https://www.intel.com/content/www/us/en/security-center/advisory/intel-sa-01409.html) — 순서를 못 잡는 두 경우, 개수와 Sync, 심각도
- [CERT/CC VU#404544](https://kb.cert.org/vuls/id/404544) — 세 CVE의 요약
- [NIST SP 800-38D](https://nvlpubs.nist.gov/nistpubs/legacy/sp/nistspecialpublication800-38d.pdf) — 8절, Appendix A
- Linux 7.4 [`ide.c`](https://github.com/torvalds/linux/blob/v7.4/drivers/pci/ide.c), [`sysfs-devices-pci-host-bridge`](https://github.com/torvalds/linux/blob/v7.4/Documentation/ABI/testing/sysfs-devices-pci-host-bridge) — 스트림 설정과 sysfs
