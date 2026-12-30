---
title: "Matter·Thread 분석 — IoT 통합 표준·Commissioning·Multi-Fabric"
slug: "embedded/modern-recipes/part12-13-matter-thread"
date: 2026-04-21T09:11:00
description: "배터리 도어록이 앱의 명령에 어떤 때는 바로, 어떤 때는 5초 뒤에 답합니다. 지연이 생기는 자리를 OpenThread 실험으로 찾고, poll 주기를 배터리와 함께 고르고, 등록이 멈춘 단계와 두 번째 앱이 거부되는 이유를 가립니다."
series: "Modern Embedded Recipes"
seriesOrder: 149
tags: [recipes, iot, matter, thread, openthread, csa]
topics: ["embedded"]
---

## 한 줄 요약

> **"배터리 장치는 부르면 듣는 것이 아니라, 깨어나서 물어볼 때 듣습니다."** 그래서 응답 시간과 배터리 수명은 같은 숫자, poll 주기로 정해집니다.

## 어떤 상황에서 쓰나

배터리로 도는 도어록을 만들었습니다. 앱에서 잠금을 누르면 어떤 때는 바로 잠기고 어떤 때는 5초쯤 걸립니다. 전파 상태가 나쁜 줄 알고 도어록을 공유기 옆에 두었지만 그대로입니다. 여기에 문의가 둘 더 들어옵니다. 어떤 집에서는 등록이 끝나기 직전에 실패하고, 어떤 집에서는 이미 쓰던 앱 말고 다른 앱에 추가되지 않습니다.

세 문제는 서로 다른 층에서 생깁니다.

| 층 | 하는 일 | 이 글의 증상 |
|---|---|---|
| Matter | 장치의 기능과 등록, 권한을 정하는 규격 | 등록 실패, 두 번째 앱 |
| Thread | 저전력 장치를 IPv6 mesh로 묶는 네트워크 | 5초 지연 |
| IEEE 802.15.4 | 2.4 GHz 무선 | 가까이 두어 본 곳. 이번 원인은 아님 |

Matter는 Thread 말고 Wi-Fi와 Ethernet 위에서도 돕니다. Thread와 집의 Wi-Fi 사이는 border router가 이어 줍니다.

Thread 쪽은 OpenThread를 PC에서 simulation으로 실행했습니다. Matter 쪽은 실행하지 않고 공개 SDK인 connectedhomeip의 소스를 읽었습니다. 실제 무선과 보드로는 확인하지 않았습니다.

## 5초는 어디서 오나

Thread의 장치는 둘로 나뉩니다. 전원에 꽂힌 것은 router가 되어 남의 메시지를 전달합니다. 배터리로 도는 것은 router 하나를 부모로 정하고 child(자식)로 남습니다. 수신기는 켜 두기만 해도 전류를 쓰므로, 자식은 수신기를 꺼 두고 정해진 간격으로 깨어나 부모에게 "내 것이 있나요?"라고 묻습니다. 이 물음이 poll이고, 이런 자식을 sleepy child라고 합니다.

부모가 요청을 받아도 자식을 깨울 방법은 없습니다. 자식이 물어볼 때까지 들고 있습니다.

![1초 간격의 요청 다섯 개를 부모가 보관한다. 잠든 자식이 2.8초에 깨어 1, 2, 3번을, 5초 뒤인 7.8초에 다시 깨어 4, 5번을 받아 간다](/images/blog/modern-recipes/diagrams/part12-13-poll-wait.svg)

### OpenThread로 재현합니다

장치 셋을 프로그램으로 띄웁니다. 2026년 11월 15일의 `main`을 Debian 13 arm64에서 빌드했습니다.

```bash
git clone https://github.com/openthread/openthread.git
cd openthread
git checkout 5251dcebb3311f03a23e53e61db54693e16e7fd7    # the commit used here
git submodule update --init --recursive --depth 1    # without --recursive, mbedtls is incomplete
./script/cmake-build simulation
```

터미널 셋에서 하나씩 실행합니다. 숫자는 노드 번호입니다.

```bash
./build/simulation/examples/apps/cli/ot-cli-ftd 1    # becomes the parent
./build/simulation/examples/apps/cli/ot-cli-ftd 2    # becomes a router
./build/simulation/examples/apps/cli/ot-cli-mtd 3    # becomes the sleepy child
```

FTD(Full Thread Device)는 router가 될 수 있는 빌드이고 MTD(Minimal Thread Device)는 자식으로만 남는 빌드입니다. 각 터미널에 입력할 명령입니다. 채널과 키처럼 네트워크를 정하는 설정 묶음을 dataset이라고 하고, 노드 1에서 만들어 나머지에 복사합니다.

```text
node 1: dataset init new / dataset channel 15 / dataset panid 0x1234
        dataset networkkey 00112233445566778899aabbccddeeff / dataset commit active
        ifconfig up / thread start
        dataset active -x                      (prints the hex string for the other nodes)
node 2: routerselectionjitter 1 / dataset set active <hex> / ifconfig up / thread start
node 3: mode - / pollperiod 5000 / dataset set active <hex> / ifconfig up / thread start
```

빗금은 명령을 하나씩 나눠 입력하라는 표시입니다. 키는 실험용이니 제품에 쓰지 않습니다. `routerselectionjitter 1`은 노드 2가 router로 바뀌기까지의 무작위 대기를 줄입니다. `mode -`가 수신기를 끄는 설정이고, `pollperiod 5000`이 5초마다 묻게 합니다. 노드 1에서 `child table`을 치면 자식이 보입니다.

```text
| ID  | RLOC16 | Timeout    | Age        | LQ In | C_VN |R|D|N|Ver|CSL|QMsgCnt|Suprvsn| Extended MAC     |
|   2 | 0x3c02 |        240 |          0 |     3 |  214 |0|0|0|  5| 0 |     0 |   129 | a2266e84e078ce9d |
```

`R`이 0이면 수신기를 꺼 둔 자식입니다. `Timeout` 240은 240초 동안 소식이 없으면 부모가 이 자식을 잊는다는 뜻입니다. `QMsgCnt`는 부모가 들고 있는 메시지 수입니다. 노드 3에서 `ipaddr mleid`로 주소를 얻어 노드 1에서 `ping <주소> 16 5 1 64 10`을 보냅니다. 16바이트를 1초 간격으로 다섯 번 보내고 응답을 10초까지 기다린다는 뜻입니다. 실험에서는 부모가 보내는 쪽도 겸합니다.

```text
16 bytes from fd00:534a:f8ec:793b:658:72cd:abe5:6c49: icmp_seq=1 hlim=64 time=2803ms
16 bytes from fd00:534a:f8ec:793b:658:72cd:abe5:6c49: icmp_seq=2 hlim=64 time=1806ms
16 bytes from fd00:534a:f8ec:793b:658:72cd:abe5:6c49: icmp_seq=3 hlim=64 time=803ms
16 bytes from fd00:534a:f8ec:793b:658:72cd:abe5:6c49: icmp_seq=4 hlim=64 time=4800ms
16 bytes from fd00:534a:f8ec:793b:658:72cd:abe5:6c49: icmp_seq=5 hlim=64 time=3800ms
5 packets transmitted, 5 packets received. Packet loss = 0.0%. Round-trip min/avg/max = 803/2802.400/4800 ms.
```

들쭉날쭉해 보이지만 보낸 시각을 더하면 규칙이 나옵니다.

| 번호 | 보낸 시각 | 걸린 시간 | 응답이 온 시각 |
|---|---:|---:|---:|
| 1 | 0초 | 2.803초 | 2.8초 |
| 2 | 1초 | 1.806초 | 2.8초 |
| 3 | 2초 | 0.803초 | 2.8초 |
| 4 | 3초 | 4.800초 | 7.8초 |
| 5 | 4초 | 3.800초 | 7.8초 |

응답은 두 번에 몰려서 왔고 그 사이가 5초입니다. 자식이 깨어난 시각입니다. 잃어버린 것은 하나도 없습니다. **지연이 0부터 poll 주기 사이에 고르게 흩어지고 손실이 없다면 전파가 아니라 poll입니다.** 전파 문제라면 거리를 옮길 때 손실이 달라집니다. `pollperiod`를 1000으로 바꾸자 같은 ping의 최대가 1,012 ms로 줄었습니다.

> ⚠️ 응답을 기다리는 시간이 poll 주기보다 짧음

`ping`에 마지막 숫자를 주지 않으면 기본값인 3초만 기다립니다. poll 주기 5초에서 그렇게 세 번 보냈더니 두 번이 실패로 나왔습니다. 장치는 정상입니다. 직접 만든 프로토콜이라면 timeout을 poll 주기보다 길게 잡습니다.

### 눌렀을 때만 느린 이유

도어록에서 손잡이를 돌린 소식은 앱에 바로 뜹니다. 자식이 보낼 때는 스스로 깨어나므로 기다릴 일이 없습니다. 늦는 것은 자식을 **부르는** 방향뿐입니다.

첫 명령만 느리고 이어지는 명령은 빠른 것도 정상입니다. Matter SDK는 배터리 장치를 ICD(Intermittently Connected Device)라고 부르고 poll 주기를 둘로 나눕니다. 쉴 때는 slow poll, 통신이 있은 뒤 5초(기본값) 동안은 fast poll입니다. 그보다 뜸을 들인 다음 명령은 다시 느립니다.

| SDK의 설정 | 기본값 | 뜻 |
|---|---:|---|
| `CHIP_DEVICE_CONFIG_ICD_SLOW_POLL_INTERVAL` | 5,000 ms | 쉬는 동안의 poll 주기. 첫 명령의 최대 대기 |
| `CHIP_DEVICE_CONFIG_ICD_FAST_POLL_INTERVAL` | 200 ms | 깨어 있는 동안의 poll 주기 |
| `CHIP_DEVICE_CONFIG_ICD_SIT_SLOW_POLL_LIMIT` | 15,000 ms | 보통의 ICD에 허용되는 slow poll의 상한 |

도입의 5초는 이 기본값이었습니다. SDK 헤더의 주석은 15초가 규격의 상한이라고 적습니다. 이보다 오래 자는 장치는 LIT(Long Idle Time)라는 다른 방식을 씁니다. 장치가 깨어날 때 등록해 둔 앱에 먼저 알리는 방식이라 온도 센서에는 맞지만, 부르면 곧 움직여야 하는 도어록에는 맞지 않습니다.

## poll 주기를 고릅니다

허용할 대기 시간이 상한을 정하고, 배터리가 하한을 정합니다. poll 한 번에 드는 전하를 Q, 나머지 평균 전류를 I라고 하면 평균 전류는 I + Q ÷ 주기입니다. 다음 스크립트에 숫자를 넣습니다. **네 값은 계산을 보이려고 정한 가정이며 어느 제품의 값도 아닙니다.** 특히 Q는 전류계로 poll 한 번의 파형을 잡아 구합니다.

```python
# poll_budget.py: replace the first four numbers with values measured on your board.
SLEEP_UA = 5.0          # current between polls
POLL_UC = 30.0          # charge of one empty poll: current x time, in microcoulombs
CAPACITY_MAH = 1200.0   # usable capacity
OTHER_UA = 10.0         # motor, sensor and reports, averaged over a day

print('poll    wait avg  wait max  current   life')
for poll in (0.5, 1, 2, 5, 15, 60):
    average = SLEEP_UA + OTHER_UA + POLL_UC / poll
    years = CAPACITY_MAH * 1000 / average / 24 / 365
    print(f'{poll:4} s  {poll / 2:5.2f} s   {poll:5.1f} s   {average:5.1f} uA  {years:4.1f} years')
print(f'polling equals everything else at {POLL_UC / (SLEEP_UA + OTHER_UA):.1f} s')
```

```text
poll    wait avg  wait max  current   life
 0.5 s   0.25 s     0.5 s    75.0 uA   1.8 years
   1 s   0.50 s     1.0 s    45.0 uA   3.0 years
   2 s   1.00 s     2.0 s    30.0 uA   4.6 years
   5 s   2.50 s     5.0 s    21.0 uA   6.5 years
  15 s   7.50 s    15.0 s    17.0 uA   8.1 years
  60 s  30.00 s    60.0 s    15.5 uA   8.8 years
polling equals everything else at 2.0 s
```

주기를 1초에서 2초로 늘리면 수명이 1.5년 늘지만, 15초에서 60초로 늘려도 0.8년만 늡니다. poll 말고 다른 전류가 남기 때문입니다. 마지막 줄의 2.0초는 poll이 쓰는 전류와 나머지가 같아지는 주기입니다. 이보다 짧으면 poll이 배터리의 절반 넘게 쓰고, 이보다 몇 배 길면 늘려도 얻는 것이 적습니다. 자가 방전과 온도는 넣지 않았으므로 수명은 비교용으로만 씁니다.

이 가정에서 최대 2초를 기다리게 할 수 있다면 2초로 두고 4.6년을 얻습니다. 0.5초를 원하면 1.8년입니다. 둘 다 얻으려면 Q를 줄여야 합니다. 부모와 시간을 맞춰 두고 정해진 순간에만 잠깐 듣는 CSL(Coordinated Sampled Listening)이 그런 방법인데, 자식의 무선 칩과 부모가 모두 지원해야 합니다.

OpenThread를 직접 쓴다면 이 함수로 설정합니다. 헤더에 맞춰 Cortex-M4용으로 컴파일만 했습니다.

```c
// ot_poll.c: turn a Thread end device into a sleepy child and change its poll period.
#include <openthread/link.h>
#include <openthread/thread.h>

otError lock_sleep(otInstance *ot, uint32_t poll_ms) {
    // Receiver off when idle, minimal device, no full network data. Same as CLI "mode -".
    otLinkModeConfig mode = { .mRxOnWhenIdle = false, .mDeviceType = false, .mNetworkData = false };
    otError err = otThreadSetLinkMode(ot, mode);
    return err != OT_ERROR_NONE ? err : otLinkSetPollPeriod(ot, poll_ms);
}
```

Matter SDK를 쓴다면 이 함수를 직접 부르지 않고 앞의 SDK 설정을 바꿉니다. 상태가 바뀔 때마다 SDK가 poll 주기를 다시 쓰기 때문입니다.

> ⚠️ slow poll을 늘리면 손실의 대가도 커집니다

보내는 쪽은 장치가 알려 준 간격으로 재전송 시점을 정합니다. SDK는 이 간격에 slow poll 주기를 더해 알립니다. Thread용 기본값이면 2,000 + 5,000 = 7,000 ms입니다. 재전송 코드가 여기에 1.1을 곱하고 0~25%를 더하므로, 쉬는 장치에 보낸 첫 메시지가 사라지면 다음 시도는 7.7~9.6초 뒤입니다(소스의 식으로 계산한 값). 다시 보낸 메시지도 다음 poll까지 최대 5초를 더 기다리므로 전체는 15초 가까이 될 수 있습니다. 가끔 10초가 걸린다면 poll이 아니라 손실이 원인일 수 있습니다. 이때는 전파를 봅니다.

## 등록이 멈춘 단계를 찾습니다

새 장치를 앱에 등록하는 과정을 commissioning이라고 합니다. 앱 화면은 "실패"만 보여 주지만 SDK의 controller는 단계마다 로그를 남깁니다. SDK의 명령줄 도구 `chip-tool`로 같은 장치를 등록해 봅니다. SDK 소스에서 직접 빌드하는 도구이고, 방법은 참고 자료의 안내서에 있습니다. BLE로 등록하므로 BLE가 되는 PC에서 돌립니다. PIN과 discriminator는 장치의 등록 코드에 든 값이고, discriminator는 등록을 기다리는 장치가 여럿일 때 하나를 고르는 번호입니다.

```bash
./chip-tool pairing ble-thread <node_id> hex:<dataset> <pin> <discriminator> 2>&1 | tee pairing.log
grep -E 'commissioning step|Secure Pairing|Pairing Failure' pairing.log
```

`Performing next commissioning step '...'`의 마지막 이름과 `Error on commissioning step '...'`를 봅니다. 단계 줄이 하나도 없고 `Secure Pairing Failed`만 있으면 표의 첫 줄에서 멈춘 것입니다. 순서대로 다음과 같습니다.

| 로그의 단계 | 하는 일 | 여기서 멈추면 |
|---|---|---|
| `Secure Pairing Success` 또는 `Failed` | PIN으로 임시 보안 연결(PASE)을 엶 | PIN, discriminator, BLE 거리, 등록 창이 열려 있는지 |
| `ArmFailSafe` | 실패하면 되돌릴 시간을 정함 | 다른 앱이 등록하는 중인지 |
| `SendPAICertificateRequest` ~ `AttestationVerification` | 공장에서 넣은 인증서로 정품인지 확인 | DAC와 PAI 인증서, 앱이 믿는 제조사 목록 |
| `SendOpCertSigningRequest` ~ `SendNOC` | 이 집에서 쓸 인증서(NOC)를 설치 | `TableFull`이면 등록할 자리가 없음 |
| `ThreadNetworkSetup`, `ThreadNetworkEnable` | Thread 설정을 넘기고 접속 | dataset, 채널, 부모가 될 router와의 거리 |
| `FindOperationalForCommissioningComplete` | BLE 대신 집의 네트워크로 장치를 다시 찾아 정식 연결(CASE)을 엶 | border router, 앱과 같은 네트워크인지, IPv6와 mDNS |
| `SendComplete` | 끝났다고 알림 | fail-safe 시간이 먼저 끝났는지 |

DAC(Device Attestation Certificate)는 장치마다 하나씩 넣는 인증서이고 PAI(Product Attestation Intermediate)는 그것에 서명한 중간 인증서입니다. 개발 보드의 시험용 인증서는 상용 앱에서 거부될 수 있습니다. 제품이라면 장치마다 다른 DAC를 넣고 개인 키는 읽어 낼 수 없는 곳에 둡니다.

**끝나기 직전의 실패**는 여섯째 줄을 먼저 봅니다. 그때까지는 휴대폰이 BLE로 장치와 직접 이야기했습니다. 여기서 처음으로 border router를 거칩니다. 장치는 멀쩡한데 집마다 결과가 다른 이유가 되기 쉽습니다. OpenThread CLI를 쓸 수 있는 장치라면 `state`가 `child`인지 봅니다. `child`면 Thread에는 붙은 것이니 border router 쪽을, `detached`면 바로 앞 줄을 봅니다.

## 두 번째 앱에 추가하기

한 회사의 앱이 관리하는 장치들의 묶음을 fabric이라고 합니다. Matter 장치는 여러 fabric에 동시에 들어갈 수 있고 fabric마다 NOC를 따로 받습니다. 이것이 multi-fabric입니다.

두 번째 앱이 거부되는 흔한 이유는 상자에 인쇄된 코드를 다시 쓰는 것입니다. 등록이 끝난 장치는 등록 창을 닫아 둡니다. **이미 등록된 앱이 창을 다시 열어 줘야** 하고, 그때 나온 새 코드를 두 번째 앱에 넣습니다. 창이 열려 있는 동안에는 이 코드를 아는 사람이 도어록을 자기 앱에 등록할 수 있으므로, 시간을 짧게 두고 코드를 남에게 보이지 않습니다. `chip-tool`로 하면 다음과 같습니다.

```bash
./chip-tool pairing open-commissioning-window 1 1 300 1000 2365       # first admin: open for 300 s
./chip-tool pairing code 1 <new code> --commissioner-name beta        # second admin
./chip-tool onoff toggle 1 1 --commissioner-name beta                 # the second fabric works
```

첫 줄은 노드 1의 창을 새 코드 방식(`1`)으로 300초 동안 엽니다. 남은 두 숫자는 암호 계산의 반복 횟수와 discriminator입니다. 셋째 줄은 SDK 안내서의 예이며 on/off 기능이 있는 장치에서만 됩니다.

창을 열었는데도 안 되면 자리가 찼는지 봅니다. 장치는 `SupportedFabrics`(가능한 수)와 `CommissionedFabrics`(지금 수)를 알려 줍니다.

```bash
./chip-tool operationalcredentials read supported-fabrics 1 0
./chip-tool operationalcredentials read commissioned-fabrics 1 0
```

규격의 데이터 모델은 최소 5개를 요구하고 SDK의 기본값은 16개입니다. 메모리를 아끼려고 `CHIP_CONFIG_MAX_FABRICS`를 줄이더라도 5보다 작게 두지 않습니다. 앱을 지워도 장치에는 등록이 남을 수 있으므로 공장 초기화 방법을 함께 만들어 둡니다.

## 펌웨어에서 손댈 곳

Matter 장치의 기능은 cluster로 나뉘고 상태는 attribute로 보입니다. on/off cluster가 있는 전등이라면 명령 처리는 SDK가 하고, 내 코드는 attribute가 바뀐 뒤에 불립니다. SDK 전등 예제(`examples/lighting-app/linux/main.cpp`)의 구현입니다.

```cpp
void MatterPostAttributeChangeCallback(const chip::app::ConcreteAttributePath & attributePath, uint8_t type, uint16_t size,
                                       uint8_t * value)
{
    if (attributePath.mClusterId == OnOff::Id && attributePath.mAttributeId == OnOff::Attributes::OnOff::Id)
    {
        LightingMgr().InitiateAction(*value ? LightingManager::ON_ACTION : LightingManager::OFF_ACTION);
    }
}
```

| 시작점 | 내용 |
|---|---|
| connectedhomeip `examples/lighting-app/linux` | 보드 없이 Linux에서 도는 전등. `docs/guides/BUILDING.md`의 준비 뒤 `gn gen out/debug`, `ninja -C out/debug` |
| connectedhomeip `examples/lock-app` | 도어록 예제 |
| esp-matter `examples/light` | ESP32용. `node::create()`로 노드를, `endpoint`의 `create()`로 기능을 만들고 `esp_matter::start()`로 시작 |

무선 펌웨어 업데이트(OTA, Over-the-Air)도 cluster가 있습니다. Provider(`0x0029`)와 Requestor(`0x002A`)가 새 이미지가 있는지 묻고 전달합니다. 받은 이미지를 검증하고, 부팅에 실패하면 되돌리는 것은 bootloader의 일입니다([12-12](/blog/embedded/modern-recipes/part12-12-tfm-trustzone)). 배터리 장치는 받는 동안 fast poll이 이어지므로 OTA 한 번의 전하도 따로 잽니다.

## 보드에서 잴 것

simulation은 전파의 손실과 간섭을 흉내 내지 않았습니다. 다음은 실제 장치에서 잽니다.

| 잴 것 | 방법 |
|---|---|
| 첫 명령의 지연 | 10초 넘게 쉬게 한 뒤 보내기를 되풀이해 분포를 봄. 연달아 보내면 fast poll만 재게 됨 |
| poll 한 번의 전하 | 배터리 자리에 전류계를 넣고 파형의 넓이를 구함 |
| router 하나를 껐을 때 | 자식이 새 부모를 찾기까지의 시간과 그동안의 전류 |
| 등록 시간 | `pairing.log`의 단계별 시각 |

## 정리

| 증상 | 먼저 볼 것 |
|---|---|
| 지연이 0~주기 사이에 흩어지고 손실이 없음 | poll 주기 |
| 첫 명령만 느림 | 정상. slow poll 주기를 줄일지 배터리와 함께 결정 |
| 가끔 주기보다 훨씬 길게 걸림 | 손실 뒤의 재전송. 전파와 부모와의 거리 |
| 등록이 끝나기 직전 실패 | border router와 앱의 네트워크 |
| 두 번째 앱이 거부됨 | 첫 앱에서 등록 창을 열었는지, fabric 자리가 남았는지 |

- poll 주기의 상한은 사람이 기다릴 시간이, 하한은 배터리가 정합니다.
- 배터리의 다른 전류가 더 커진 뒤에는 주기를 늘려도 얻는 것이 적습니다.

다음 편은 [PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl)입니다. 작은 무선 장치를 떠나 서버 안의 장치 연결을 봅니다.

## 참고 자료

- [OpenThread 소스](https://github.com/openthread/openthread/tree/5251dcebb3311f03a23e53e61db54693e16e7fd7): `src/core/mac/data_poll_sender.cpp`(poll), `src/core/config/ping_sender.h`(ping의 3초), `src/cli/README.md`(명령)
- [connectedhomeip 소스](https://github.com/project-chip/connectedhomeip/tree/e0a616e8102645974bd4074667e1fd7d773e66b8), 2026년 11월 16일: `CHIPDeviceConfig.h`(ICD 설정), `ReliableMessageProtocolConfig.cpp`와 `ReliableMessageMgr.cpp`(재전송), `CommissioningDelegate.h`(등록 단계)
- 같은 저장소의 [CHIP Tool 안내서](https://github.com/project-chip/connectedhomeip/blob/e0a616e8102645974bd4074667e1fd7d773e66b8/docs/development_controllers/chip-tool/chip_tool_guide.md): 등록과 multi-admin 명령

## 관련 항목

- [12-12: TF-M TrustZone](/blog/embedded/modern-recipes/part12-12-tfm-trustzone) — DAC 개인 키를 숨길 곳과 이미지 검증
- [5-12: Ethernet MAC과 PHY](/blog/embedded/modern-recipes/part5-12-ethernet-mac-phy) — 같은 Matter를 유선으로 올릴 때의 아래층
