---
title: "산업용 통신 실시간 요구사항 — Determinism·Jitter·Cycle Time"
slug: "embedded/protocols/industrial-ethernet/chapter02-realtime-requirements"
date: 2026-05-13T09:02:00
updated: 2026-12-07T09:00:00+09:00
description: "두 모터가 같은 순간에 움직여야 할 때 허용되는 시간 차이를 기계의 치수에서 계산합니다. 로그의 시계 오차 13 ns가 실제로는 505 ns일 수 있는 이유를 작은 프로그램으로 확인하고, PTP와 EtherCAT DC의 동기를 무엇으로 검증할지 정리합니다."
series: "Industrial Ethernet 심화"
seriesOrder: 2
tags: [realtime, jitter, latency, cycle-time]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **시간 요구는 "몇 μs"가 아니라 기계가 견디는 위치 오차에서 나옵니다. 그리고 시계가 맞았는지는 장치가 보고한 숫자가 아니라 바깥에서 잰 신호로 확인합니다.** 동기 프로토콜은 케이블을 오가는 시간이 같다고 가정하므로, 그 가정이 틀린 만큼은 스스로 알 수 없습니다.

## 어떤 문제를 푸는가

긴 빔 하나를 양쪽 끝에서 모터 두 대가 밉니다. 레이저 절단기나 큰 3D 프린터에서 볼 수 있는 구조입니다. 두 모터가 다른 순간에 움직이면 빔이 비틀립니다.

[Ch 1](/blog/embedded/protocols/industrial-ethernet/chapter01-overview)에서는 명령이 늦는 원인을 없앴습니다. 명령이 제때 도착해도 문제가 남습니다. 두 드라이브가 받은 값을 **같은 순간에** 적용해야 합니다. 그래서 두 드라이브의 시계를 맞추고 "10시 정각에 적용"이라고 약속합니다. 드라이브의 로그에는 시계 오차가 13 ns라고 찍혀 있습니다.

이 정도면 충분할까요? 답하려면 두 가지를 알아야 합니다. **이 기계에는 몇 ns, 몇 μs가 필요한가**, 그리고 **로그의 13 ns를 믿어도 되는가**입니다. 이 글은 두 질문을 차례로 풀고, 뒤에서 EtherCAT과 POWERLINK가 같은 문제를 어떻게 다루는지 봅니다.

## 기계의 치수를 시간으로 바꿉니다

움직이는 물체에서 시간 차이는 곧 위치 차이입니다. 나누기 한 번이면 요구가 나옵니다.

> 허용되는 시간 차이 = 허용되는 위치 차이 ÷ 속도

| 기계 | 속도 | 허용 위치 차이 | 허용 시간 차이 |
|---|---:|---:|---:|
| 컨베이어 위 상자의 위치 표시 | 0.5 m/s | 1 mm | 2 ms |
| 빔을 양쪽에서 미는 두 축 | 1 m/s | 20 μm | 20 μs |
| 겹쳐 찍는 고속 인쇄 | 10 m/s | 10 μm | 1 μs |

속도와 허용 차이는 계산을 보이려고 정한 값입니다. 자기 기계의 도면에 있는 값을 넣습니다. 첫 줄이라면 시계를 맞추지 않아도 됩니다. 명령이 2 ms 넘게 흔들리지 않으면 그만입니다. 둘째 줄부터 시계 이야기가 시작되고, 셋째 줄에서는 시각을 어디서 찍는지까지 따집니다.

나온 20 μs를 모두 시계에 쓸 수는 없습니다. 두 드라이브의 시계가 어긋난 정도에, 약속한 시각이 됐을 때 드라이브가 실제로 전류를 바꾸기까지의 흔들림이 더해집니다. 드라이브마다 ±5 μs씩 흔들린다면 둘이 반대로 갔을 때 10 μs를 쓰므로, 시계에 남는 몫은 10 μs입니다. 이것도 두 드라이브가 나눠 씁니다. 하나는 기준보다 앞서고 하나는 뒤처질 수 있으므로, **드라이브마다 기준 시계에서 ±5 μs 안에 있어야 합니다.** 로그에 찍히는 값은 이 기준과의 차이입니다.

## 늦음, 흔들림, 어긋남은 다른 숫자입니다

"jitter가 40 μs"라는 말만으로는 무엇을 잰 것인지 모릅니다. 250 μs마다 깨어나야 하는 프로그램의 기록을 예로 듭니다. 예정 시각은 `0, 250, 500, 750`, 실제 시각은 `0, 270, 500, 790`입니다. 단위는 μs입니다.

| 재는 것 | 계산 | 결과 |
|---|---|---:|
| 예정보다 늦은 시간 | `0, 20, 0, 40` | 최대 40 |
| 이웃한 두 시각의 간격 | `270, 230, 290` | 230~290 |
| 간격이 250에서 벗어난 폭 | `+20, -20, +40` | 최대와 최소의 차 60 |

같은 기록에서 40도 60도 나옵니다. 둘 다 jitter라고 불립니다. 여기에 빔의 문제에서 필요한 숫자가 하나 더 있습니다. **두 드라이브 사이의 차이**입니다. 둘이 똑같이 40 μs 늦으면 빔은 비틀리지 않습니다. 반대로 각각 10 μs만 흔들려도 서로 반대쪽이면 20 μs가 어긋납니다.

그래서 요구를 적을 때는 네 가지를 함께 적습니다. 빔의 요구는 이렇게 됩니다.

| 항목 | 예 |
|---|---|
| 무엇과 무엇의 차이인가 | 축 1과 축 2의 전류가 바뀐 시각 |
| 어떤 값인가 | 차이의 최댓값 |
| 상한 | 20 μs |
| 어떤 조건에서 | 최대 속도, 모든 트래픽이 있는 상태, 전원을 켜고 10분 뒤부터 8시간 |

"99.9%가 상한 이내"와 "언제나 이내"는 다른 요구입니다. 1 ms 주기라면 하루에 8,640만 번 움직입니다. 0.1%는 86,400번입니다. 재서 얻은 최댓값도 그동안의 최댓값일 뿐이고, 더 오래 재면 더 큰 값이 나올 수 있습니다. 보장이 필요하면 측정에 더해, 늦어지는 원인마다 상한을 따로 계산합니다.

## 주기가 짧다고 반응이 빠른 것은 아닙니다

cycle time도 세 가지로 쓰입니다. 센서를 읽는 간격, 프레임이 오가는 간격, 계산을 끝내야 하는 시한입니다. 셋은 서로 다릅니다.

읽은 값을 같은 주기 안에 내보내야 한다면 단계의 최악 시간을 더합니다. 읽기 40, 계산 80, 전송 60, 출력 30 μs면 합이 210 μs이고, 주기 250 μs에 40 μs가 남습니다. 단계들이 서로 맞춰져 있지 않으면 더 걸립니다. 때를 놓친 값은 다음 단계로 넘어갈 때마다 최대 한 주기를 더 기다립니다. 위의 네 단계 사이에는 넘어가는 곳이 셋이므로, 주기가 250 μs여도 750 μs가 더 붙을 수 있습니다. 센서의 값이 바뀐 뒤 읽힐 때까지의 시간은 여기에 또 더해집니다. 주기를 줄이기 전에 단계들의 시작 시각을 맞추는 편이 효과가 큽니다. 이것도 시계가 맞아야 할 수 있는 일입니다.

## PTP는 네 시각으로 시계를 맞춥니다

IEEE 1588 PTP(Precision Time Protocol)는 네트워크로 시계를 맞추는 표준입니다. "지금 10시"라는 말이 도착했을 때는 이미 그만큼 지난 뒤이므로, 가는 데 걸린 시간을 알아야 합니다. 그래서 한 번 왕복합니다.

![PTP의 네 시각. 마스터가 자기 시계로 t1에 Sync를 보내고 드라이브가 자기 시계로 t2에 받는다. 드라이브가 t3에 Delay_Req를 보내고 마스터가 t4에 받는다. 앞의 화살표가 가는 시간, 뒤의 화살표가 오는 시간이다](/images/blog/industrial-ethernet/diagrams/ch02-four-timestamps.svg)

t1과 t4는 마스터가 메시지에 담아 알려 줍니다. 드라이브는 네 값으로 두 가지를 구합니다.

- 가는 시간 = `((t2 − t1) + (t4 − t3)) / 2`
- 시계의 차이 = `((t2 − t1) − (t4 − t3)) / 2`

PTP를 구현한 linuxptp v4.4의 [`tsproc.c`](https://github.com/richardcochran/linuxptp/blob/v4.4/tsproc.c#L122-L212)도 같은 계산을 합니다. 여기에 가정이 하나 숨어 있습니다. 왕복 시간을 **반으로 나눴습니다.** 가는 시간과 오는 시간이 같을 때만 맞는 식입니다.

## 보고된 오차와 실제 오차는 다릅니다

가정이 틀리면 어떻게 되는지 봅니다. 드라이브의 시계가 처음에 50 μs 앞서 있고, 1초에 한 번 네 시각을 주고받으며 차이의 4분의 1씩 고친다고 놓은 계산입니다. 두 시계가 같은 빠르기로 간다고도 놓았습니다. 실제 시계는 빠르기가 조금씩 달라 가만히 두면 벌어지므로, 진짜 PTP 프로그램은 빠르기도 함께 고칩니다. 아래 결과는 비대칭의 몫만 보려는 것입니다. 실제 망에서는 알 수 없는 **진짜 차이**를 프로그램은 알고 있으므로, 드라이브가 보고하는 값과 나란히 찍을 수 있습니다.

```js title="ptp-four-timestamps.mjs"
export function ptpExchange(t1, t2, t3, t4) {
  if (![t1,t2,t3,t4].every(x => typeof x === "bigint" && x >= 0n) ||
      t3 < t2 || t4 < t1) throw new RangeError("invalid exchange timestamps");
  const forward = t2 - t1, reverse = t4 - t3;
  if (forward + reverse < 0n) throw new RangeError("negative path delay");
  return {offsetTimesTwoNs: forward-reverse, pathDelayTimesTwoNs: forward+reverse};
}
```

이 함수는 위의 두 식을 계산하되 2로 나누지 않습니다. 정수로 나누면 0.5 ns가 버려지기 때문에, 두 배인 값을 그대로 돌려주고 쓰는 쪽에서 반으로 나눕니다. `BigInt`를 쓰는 것은 숫자가 크기 때문입니다. 1970년부터 센 나노초는 JavaScript의 보통 숫자로는 1 ns까지 정확하게 담지 못합니다. 다음 파일이 드라이브의 시계를 흉내 냅니다.

```js title="drive-clock.mjs"
// drive-clock.mjs - what a drive reports about its clock, and how wrong the clock is
import { ptpExchange } from "./ptp-four-timestamps.mjs";

let seed = 1;
const upTo = (n) => (seed = (seed * 48271) % 2147483647) % (n + 1);

function run(name, toDrive, toMaster, noise) {
  let error = 50_000;                 // the drive starts 50 us ahead, in ns
  let reported = 0, actual = 0;
  for (let i = 1; i <= 1000; i++) {
    const t1 = 1_000_000_000 * i;     // master clock, one exchange per second
    const t2 = t1 + toDrive + upTo(noise) + error;                  // drive clock
    const t3 = t2 + 100_000;                                        // drive clock
    const t4 = t3 - error + toMaster + upTo(noise);                 // master clock
    const { offsetTimesTwoNs } = ptpExchange(...[t1, t2, t3, t4].map(BigInt));
    const offset = Number(offsetTimesTwoNs) / 2;
    if (i > 100) {                    // after it has settled
      reported = Math.max(reported, Math.abs(offset));
      actual = Math.max(actual, Math.abs(error));
    }
    error -= Math.round(offset / 4);  // move the clock a quarter of the way
  }
  console.log(name.padEnd(28), "reported", String(Math.round(reported)).padStart(5),
              " actual", String(actual).padStart(5));
}

console.log("largest value after settling, in ns");
run("same delay both ways", 1500, 1500, 20);
run("1000 ns longer to the drive", 2000, 1000, 20);
run("stamped in software", 1500, 1500, 8000);
```

두 파일을 같은 디렉터리에 두고 `node drive-clock.mjs`로 실행합니다.

```text
largest value after settling, in ns
same delay both ways         reported    14  actual     5
1000 ns longer to the drive  reported    13  actual   505
stamped in software          reported  5216  actual  2089
```

둘째 줄이 처음 질문의 답입니다. 가는 길이 오는 길보다 1000 ns 길자, **드라이브는 13 ns라고 보고하면서 505 ns 틀린 시계를 갖고 있습니다.** 차이의 절반이 그대로 오차가 됩니다. 드라이브는 틀린 값을 0으로 만들려고 열심히 맞춘 것이므로 로그는 깨끗합니다. 더 오래 돌려도, 더 자주 주고받아도 줄지 않습니다.

두 드라이브가 같은 오차를 가졌다면 빔에는 문제가 없습니다. 한쪽만 길이 다르면 505 ns가 두 축의 차이로 남습니다. 빔의 요구 20 μs에는 넉넉하고, 인쇄기의 1 μs에는 절반을 써 버린 값입니다.

### 반대로, 보고값은 큰데 시계는 맞은 경우

셋째 줄은 시각을 소프트웨어가 찍는 경우입니다. 운영체제가 패킷을 처리하다 늦으면 그 시간까지 시각에 섞입니다. 지연은 0에서 8 μs 사이로 놓은 가정입니다.

실제로 어떤지는 가상 머신에서 확인했습니다. Debian 12(커널 6.1.0-56-arm64, linuxptp 3.1.1) 안에 네트워크 공간 두 개를 만들고 가상 케이블(veth)로 이어 양쪽에서 `ptp4l`을 돌렸습니다. `-S`가 소프트웨어로 시각을 찍으라는 옵션이고, `-s`를 준 쪽이 드라이브입니다. root로 실행합니다.

```bash
ip netns add gm; ip netns add sl
ip -n gm link add vgm type veth peer name vsl netns sl
ip -n gm link set vgm up; ip -n sl link set vsl up
ip netns exec gm ptp4l -i vgm -S -2 -m > gm.log &
ip netns exec sl ptp4l -i vsl -S -2 -s -m          # stop with Ctrl-C
kill %1; ip netns del gm; ip netns del sl
```

두 `ptp4l`의 옵션은 아래 출력을 얻을 때 쓴 것입니다. 앞의 세 줄과 마지막 정리 줄은 따라 할 수 있도록 새로 적었고, 이 형태로는 실행해 보지 않았습니다.

```text
ptp4l[780.128]: master offset         62 s0 freq   +2107 path delay      1396
ptp4l[781.129]: master offset        844 s0 freq   +2107 path delay      1364
...
ptp4l[790.163]: master offset       4313 s0 freq   +2107 path delay      1770
...
ptp4l[802.205]: master offset         84 s2 freq   +2038 path delay      1249
ptp4l[803.205]: master offset       -146 s2 freq   +2015 path delay      1104
```

`master offset`이 보고된 시계 차이(ns)입니다. `s0`은 아직 맞추기 전, `s2`는 맞추는 중이라는 뜻입니다. 두 공간은 한 컴퓨터의 같은 시계를 쓰므로 **실제 차이는 0입니다.** 그런데도 4313 ns까지 보고했고, 길이가 없는 케이블의 지연을 1 μs 넘게 쟀습니다. 모두 운영체제가 섞어 넣은 시간입니다. 이 값은 가상 머신의 것이므로 실제 장비의 정확도로 읽지 않습니다. [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#8021as-시계가-어긋나면-더-나빠진다)은 이 크기의 오차가 TSN의 시간표를 어떻게 무너뜨리는지 보여 줍니다.

## 오차를 줄이는 방법

두 문제는 고치는 방법이 다릅니다.

| 문제 | 고치는 방법 | 확인하는 법 |
|---|---|---|
| 운영체제의 지연이 시각에 섞임 | 네트워크 카드가 시각을 찍게 함(hardware timestamp) | `ethtool -T <장치>`에 `hardware-transmit`, `hardware-receive`와 `PTP Hardware Clock: 0` 같은 번호가 나옴 |
| 스위치 안에서 기다린 시간이 방향마다 다름 | PTP를 지원하는 스위치를 씀 | 경로에 있는 **모든** 스위치의 설명서 |
| 케이블이나 PHY의 지연이 방향마다 다름 | 차이를 재서 설정에 넣음. linuxptp는 `delayAsymmetry`에 **차이의 절반** | 바깥에서 잰 값과 비교 |

앞의 가상 머신에서 `ethtool -T`를 실행하면 `PTP Hardware Clock: none`이 나옵니다. 이때 `ptp4l`에는 `-S`만 쓸 수 있습니다. 카드가 지원하면 `-S`를 빼거나 `-H`를 줍니다.

`delayAsymmetry`에는 두 방향의 차이를 그대로 넣지 않습니다. linuxptp는 이 값을 가는 쪽(Sync)에서 빼고 오는 쪽(Delay_Req)에 더하므로 두 번 반영됩니다([`port.c:1693`](https://github.com/richardcochran/linuxptp/blob/v4.4/port.c#L1693), [`2748`](https://github.com/richardcochran/linuxptp/blob/v4.4/port.c#L2748)). 앞의 계산처럼 가는 길이 2000 ns, 오는 길이 1000 ns일 때를 넣어 보면 이렇습니다.

| `delayAsymmetry` | 남는 오차 |
|---:|---:|
| 0 | 500 ns |
| 500 | 0 ns |
| 1000 | 반대쪽으로 500 ns |

부호는 마스터에서 드라이브로 가는 길이 더 길면 양수입니다. 이때 드라이브의 시계는 늦어지고, 드라이브가 내는 신호도 그만큼 늦게 나옵니다. 오실로스코프에서 잰 평균 간격은 이미 절반인 값입니다. 드라이브의 신호가 마스터보다 평균 500 ns 늦다면 다시 반으로 나누지 않고 500을 넣습니다.

PTP를 지원하는 스위치는 두 종류입니다. **boundary clock**은 스위치가 먼저 자기 시계를 맞춘 뒤 다음 장치의 마스터가 됩니다. **transparent clock**은 메시지가 스위치 안에서 머문 시간을 메시지에 더해 적습니다. 어느 쪽이든 기다린 시간이 계산에서 빠집니다. 중간에 보통 스위치가 하나만 끼어도 그 구간의 기다림은 다시 섞입니다.

운영체제를 PREEMPT_RT로 바꾸는 것은 이 표에 없습니다. 프로그램이 제때 깨어나게 할 뿐, 길의 비대칭은 그대로입니다.

## EtherCAT Distributed Clock — PTP와 다른 방식

EtherCAT은 PTP를 쓰지 않고 DC(Distributed Clocks)로 맞춥니다. 슬레이브 쪽 통신 칩인 ESC(EtherCAT Slave Controller)가 프레임이 지나간 시각을 하드웨어로 찍어 둡니다. 마스터는 그 값을 모아 지연을 계산해 돌려줍니다. 기준은 마스터의 시계가 아니라 **DC를 지원하는 첫 슬레이브의 시계**입니다. 마스터의 운영체제가 흔들려도 기준은 흔들리지 않습니다.

순서는 이렇습니다. 오른쪽은 EtherCAT 마스터 라이브러리 SOEM v1.4.0의 [`ethercatdc.c`](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatdc.c#L250-L410)입니다.

| 단계 | 하는 일 | SOEM |
|---|---|---|
| 1. 시각 찍기 | 프레임 하나를 모두에게 보내, 포트마다 지나간 시각을 기록하게 함 | 270행 |
| 2. 대략 맞추기 | 슬레이브마다 시계의 차이를 적어 줌 | 303행 |
| 3. 지연 적기 | 포트별 시각의 차이로 케이블 지연을 계산해 적어 줌 | 404~408행 |
| 4. 계속 맞추기 | 주기 프레임마다 기준 시각을 읽어 나머지에 씀 | `ethercatmain.c`가 자동으로 붙임 |

3번의 코드에는 이런 주석이 있습니다. `assumption : forward delay equals return delay`. **EtherCAT도 가는 시간과 오는 시간이 같다고 가정합니다.** 운영체제와 스위치가 끼지 않아 비대칭이 작을 뿐, 스스로 알 수 없다는 점은 PTP와 같습니다.

처음 켤 때는 4번만으로 맞춰지는 데 오래 걸립니다. Beckhoff의 [ESC 데이터시트 Section I v2.3](https://web.archive.org/web/20200430195210/https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf)(2017-02-21, 9.1.5절)은 시작할 때 보정 명령을 따로 많이(예로 15,000개) 보내라고 권하고, 차이가 약 1초를 넘으면 안정적으로 맞는다고 보장하지 않습니다.

맞았는지는 슬레이브의 레지스터 `0x092C`(System Time Difference)로 봅니다. 기준 시각과 자기 시계의 차이를 평균한 값입니다. 부호 있는 정수로 읽으면 안 됩니다. bit 31은 방향이고 나머지 31비트가 크기(ns)입니다. `0x80000005`는 자기 시계가 기준보다 5 ns 앞섰다는 뜻이고, `0x00000005`는 5 ns 뒤처졌다는 뜻입니다([데이터시트 Section II v3.0](https://web.archive.org/web/20220119075937/https://download.beckhoff.com/download/Document/io/ethercat-development-products/ethercat_esc_datasheet_sec2_registers_3i0.pdf)의 표 103). 슬레이브마다 읽으려면 IgH의 `ethercat reg_read -p <번호> -t uint32 0x092c`를 씁니다.

IgH EtherCAT Master 1.6.9에는 프로그램에서 전체를 한 번에 살피는 [`ecrt_master_sync_monitor_queue()`](https://gitlab.com/etherlab.org/ethercat/-/blob/1.6.9/include/ecrt.h#L1291-L1318)와 결과를 받는 `ecrt_master_sync_monitor_process()`가 있습니다. 프레임 하나가 모든 슬레이브를 지나며 값을 겹쳐 읽으므로, 슬레이브마다의 값이 아니라 "가장 큰 차이도 이 정도를 넘지 않는다"는 어림값 하나가 나옵니다. 이 값이 크면 어느 슬레이브인지는 위의 명령으로 찾습니다. 주의할 점이 둘 있습니다.

- IgH는 설정할 때 이 차이가 10 μs 이하가 되기를 5초까지 기다리고, 안 되면 `Slave did not sync after ... ms.`라는 **경고만 남기고 계속합니다**([`fsm_slave_config.c`](https://gitlab.com/etherlab.org/ethercat/-/blob/1.6.9/master/fsm_slave_config.c#L1478-L1493)). 장치가 Op까지 올라갔다고 시계가 맞은 것은 아닙니다. `dmesg`에서 이 줄을 찾습니다.
- 이 값도 장치가 스스로 계산한 차이입니다. 3번에서 지연을 잘못 적었다면 값이 작아도 실제로는 어긋나 있습니다.

SOEM의 `ec_DCtime`은 기준 시계의 현재 시각이지 오차가 아닙니다. 이 값이 잘 늘어난다고 동기를 확인한 것으로 여기지 않습니다.

## PTP와 DC를 나란히 놓으면

| | PTP (E2E) | EtherCAT DC |
|---|---|---|
| 기준 시계 | 투표로 뽑은 장치(grandmaster) | DC를 지원하는 첫 슬레이브 |
| 지연을 재는 범위 | 마스터와 자기 사이 | 프레임이 지나간 포트 사이 |
| 중간 장치 | 보통 스위치도 지나가지만 정확도가 떨어짐 | 스위치를 두지 않음 |
| 대칭을 가정하는가 | 예 | 예 |

E2E(end-to-end)는 지금까지 본 방식입니다. PTP에는 이웃한 장치끼리 지연을 재며 시각을 넘기는 P2P(peer-to-peer) 방식도 있습니다. TSN에서 시계를 맞추는 IEEE 802.1AS가 이 방식을 쓰고, linuxptp의 [`gPTP.cfg`](https://github.com/richardcochran/linuxptp/blob/v4.4/configs/gPTP.cfg)에도 `delay_mechanism P2P`로 적혀 있습니다. 이때도 왕복을 반으로 나누므로 가정은 같습니다. 802.1AS는 [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#8021as-시계가-어긋나면-더-나빠진다)에서 봅니다.

기준을 뽑는 투표를 BMCA(Best Master Clock Algorithm)라고 합니다. 장치들이 서로의 시계 품질을 알리고 가장 좋은 하나를 고릅니다. 기준이 고장 나 다른 장치로 바뀌는 동안 두 축이 어떻게 움직일지는 따로 정합니다.

## 바깥에서 재야 확인이 끝납니다

지금까지의 로그와 레지스터가 말해 주는 것을 모으면 이렇습니다.

| 값 | 크면 | 작으면 |
|---|---|---|
| `ptp4l`의 `master offset` | 시계가 틀렸거나 시각을 거칠게 찍음 | 보고값만으로는 모름. 비대칭이 숨어 있을 수 있음 |
| `path delay`의 흔들림 | 운영체제나 스위치의 기다림이 섞임 | 기다림은 적음. 비대칭은 모름 |
| EtherCAT의 `0x092C` | 아직 맞지 않았거나 보정이 끊김 | 적어 준 지연이 맞다는 전제에서만 맞음 |

그래서 마지막 확인은 두 장치가 같은 순간에 내기로 한 신호를 오실로스코프 하나로 함께 보는 것입니다. PTP 장치라면 매초 정각에 나오는 PPS(Pulse Per Second) 출력을, EtherCAT 장치라면 DC가 만드는 SYNC0 신호를 씁니다. 두 탐침의 케이블 길이를 같게 하고, 먼저 한 신호를 두 채널에 넣어 오실로스코프 자체의 차이를 봅니다. 그다음 한 장치의 신호가 올라가는 순간을 트리거로 잡고, 다른 장치의 신호가 올라가는 순간까지의 간격을 수천 번 이상 모읍니다. 앞선 것과 늦은 것을 구분하도록 부호를 함께 적습니다.

- **평균**은 늘 같은 만큼 어긋난 양입니다. 비대칭만 들어 있지는 않습니다. 신호를 내보내는 회로가 장치마다 다르면 그 지연도 들어가고, EtherCAT에서 SYNC0의 시작 시각(shift)을 슬레이브마다 다르게 설정했다면 그 차이도 들어갑니다. 설정한 차이를 먼저 빼고, 출력 회로의 지연은 장치의 설명서에서 찾습니다. 그래도 남는 것을 비대칭으로 보고 설정에 넣습니다. 두 드라이브끼리만 재면 어느 쪽이 틀렸는지는 모르므로, 각각을 기준 장치의 신호와도 비교합니다.
- **흔들리는 폭**은 두 시계가 각각 흔들린 양과 출력 회로의 흔들림을 합친 것입니다. 설정값으로는 줄지 않고, 시각을 찍는 하드웨어나 경로를 바꿔야 줄어듭니다. 요구와 비교할 값은 평균이 아니라 간격의 최댓값입니다.

신호가 맞아도 모터의 전류가 맞는다는 뜻은 아닙니다. 드라이브가 신호를 받고 전류를 바꾸기까지의 시간이 남습니다. 요구를 적을 때 정한 두 지점, 여기서는 두 축의 전류를 마지막으로 잽니다.

## TDMA — 시간 슬롯 분할

시계를 정밀하게 맞추는 대신 **말할 차례를 정하는** 방법도 있습니다. 차례가 정해지면 서로 기다릴 일이 없으므로 도착 시각의 흔들림이 줄어듭니다. POWERLINK가 그렇습니다.

![POWERLINK의 한 주기. SoC로 시작해, 관리 노드가 장치마다 차례로 묻고 답을 받는 Isochronous 구간이 이어지고, 마지막에 일반 트래픽이 다니는 Asynchronous 구간이 온다. 구간의 길이는 설정에 따라 다르다](/images/blog/industrial-ethernet/diagrams/ch02-powerlink-cycle.svg)

관리 노드가 주기의 시작(SoC, Start of Cycle)을 모두에게 알리고, 장치를 하나씩 불러(PReq, Poll Request) 답(PRes, Poll Response)을 받습니다. 모두가 받는 시작 신호가 공통의 박자가 됩니다. 메시지의 종류와 시간 계산은 [Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink)에 있습니다. Sercos도 실시간 구간과 일반 구간을 시간으로 나눕니다. 다만 실시간 구간 안에서는 장치를 하나씩 부르지 않고, 지나가는 프레임을 여러 장치가 함께 읽고 씁니다([Sercos 전송 원리](https://www.sercos.org/technology/functions-and-features/transmission-principle/)).

대가는 설정에 묶인다는 것입니다. 장치를 하나 더하면 차례와 시간을 다시 계산해야 합니다. 차례를 정했다고 두 축이 같은 순간에 움직이지도 않습니다. 받은 값을 언제 적용할지는 여전히 약속해야 합니다.

## 내 기계에 적용하는 순서

1. 속도와 허용 위치 차이로 **허용 시간 차이**를 계산합니다.
2. 두 지점, 최댓값, 상한, 조건을 한 문장으로 적습니다.
3. 상한에서 드라이브가 반응하는 흔들림을 빼고, 남은 것을 시계에 줍니다.
4. 남은 몫이 ms 단위면 [Ch 1](/blog/embedded/protocols/industrial-ethernet/chapter01-overview)의 방법으로 명령의 늦음만 줄입니다. μs 단위면 시계를 맞추고 하드웨어가 시각을 찍는 장치를 고릅니다. EtherCAT의 DC는 처음부터 그렇게 되어 있습니다.
5. 로그가 깨끗해지면 오실로스코프로 두 신호의 간격을 잽니다. 평균이 0이 아니면 설정한 shift와 출력 회로의 지연을 빼고, 남은 평균을 부호와 함께 설정에 넣습니다. `delayAsymmetry`라면 반으로 나누지 않습니다.

빔의 두 축은 20 μs가 필요하고 시계의 몫은 10 μs였습니다. 드라이브마다 기준에서 ±5 μs입니다. 길의 비대칭이 1000 ns면 드라이브 하나가 0.5 μs 틀리고, 두 드라이브가 반대로 치우쳐도 서로 1 μs입니다. PTP의 하드웨어 timestamp로도, EtherCAT의 DC로도 예산에 들어갑니다. 같은 비대칭이 인쇄기에서는 1 μs를 모두 써 버립니다. 고르는 기준은 정확도가 아니라 드라이브가 지원하는 쪽과 [배선을 따로 쓸 수 있는지](/blog/embedded/protocols/industrial-ethernet/chapter01-overview#내-요구로-좁히는-순서)입니다.

## 정리

- 허용 시간 차이는 허용 위치 차이를 속도로 나눠 구합니다.
- jitter는 무엇과 무엇의 차이인지, 최댓값인지 폭인지를 함께 적습니다. 두 축에는 서로의 차이가 중요합니다.
- PTP도 EtherCAT DC도 가는 시간과 오는 시간이 같다고 가정합니다. 다르면 차이의 절반이 오차로 남고, 로그에는 나타나지 않습니다. 고칠 때 linuxptp에 넣는 값도 그 절반입니다.
- 소프트웨어가 찍은 시각에는 운영체제의 지연이 섞입니다. 시계가 완전히 맞아도 가상 머신의 `ptp4l`은 4 μs를 보고했습니다.
- 마지막 확인은 두 장치의 신호를 한 오실로스코프로 보는 것입니다.

다음 편은 [Ch 3: EtherCAT 아키텍처 — Processing on the Fly](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture)입니다. 슬레이브가 프레임을 멈추지 않고 읽고 쓰는 방법과, 케이블이나 설정이 잘못됐을 때 마스터에 무엇이 보이는지 확인합니다.

## 근거 자료

- [linuxptp v4.4](https://github.com/richardcochran/linuxptp/tree/v4.4): `tsproc.c`의 계산과 `port.c`의 `delayAsymmetry` 처리
- [SOEM v1.4.0 `ethercatdc.c`](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatdc.c): DC를 설정하는 순서와 대칭 가정
- [IgH EtherCAT Master 1.6.9](https://gitlab.com/etherlab.org/ethercat/-/tree/1.6.9): 동기 감시 함수와 10 μs, 5초 기준
- [Beckhoff EtherCAT Slave Controller Section I v2.3](https://web.archive.org/web/20200430195210/https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf)(2017-02-21, 보관본): 9.1절의 DC
- [Beckhoff EtherCAT Slave Controller Section II v3.0](https://web.archive.org/web/20220119075937/https://download.beckhoff.com/download/Document/io/ethercat-development-products/ethercat_esc_datasheet_sec2_registers_3i0.pdf)(2020-09-10, 보관본): 레지스터 `0x092C`의 비트
- [IEEE 1588-2019](https://standards.ieee.org/standard/1588-2019.html): PTP 표준의 안내 페이지

## 관련 항목

- [Ch 8: TSN](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn) — 시계가 몇 μs 어긋나면 시간표가 어떻게 되는지 계산합니다
- [Ch 11: Linux 실시간](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime) — 프로그램이 제때 깨어나는지 재는 법. 요구에서 드라이브와 제어기의 몫을 정할 때 필요합니다
- [Modern Embedded Recipes: IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — PTP 패킷을 처리하는 인터럽트를 정한 CPU로 옮기는 법
