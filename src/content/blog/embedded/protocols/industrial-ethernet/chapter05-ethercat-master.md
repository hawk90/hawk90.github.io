---
title: "EtherCAT Master 구현 — SOEM API와 구성·검증의 경계"
slug: "embedded/protocols/industrial-ethernet/chapter05-ethercat-master"
date: 2026-05-13T09:05:00
updated: 2026-12-07T09:00:00+09:00
description: "SOEM, IgH, TwinCAT 가운데 무엇으로 EtherCAT 마스터를 만들지 고르는 기준과, SOEM v1.4.0의 빌드부터 주기 루프까지를 다룹니다. 연결된 장치가 설계와 다르면 시작하지 않고, WKC가 연속으로 모자라면 멈추는 루프를 코드와 출력으로 확인합니다."
series: "Industrial Ethernet 심화"
seriesOrder: 5
tags: [ethercat, soem, igh, twincat]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **EtherCAT 마스터는 찾은 슬레이브가 설계와 다르면 시작하지 않고, WKC가 정한 횟수만큼 연속으로 모자라면 멈춰야 합니다.** 이 두 판단은 SOEM이 대신 해 주지 않으므로 프로그램에 넣습니다.

EtherCAT 슬레이브에는 ESC(EtherCAT Slave Controller)라는 전용 칩이 필요하지만, 마스터는 일반 NIC(Network Interface Card)와 소프트웨어로 만들 수 있습니다. 그래서 Linux 보드 한 대로 서보와 센서를 돌리려고 하면 두 가지를 정해야 합니다. 어떤 마스터 소프트웨어를 쓸지, 그리고 프로그램이 무엇을 확인하고 나서 출력을 내보낼지입니다.

이 글은 SOEM(Simple Open EtherCAT Master), IgH EtherCAT Master, TwinCAT 셋을 비교한 뒤, SOEM v1.4.0으로 빌드부터 주기 루프까지 따라갑니다. 예로 드는 장비는 [Ch 3](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture)의 실험과 같은 서보 두 대와 센서 한 대입니다. WKC(Working Counter)는 슬레이브가 datagram을 처리할 때마다 올리는 숫자이고, 이 장비의 정상값은 7입니다.

## 무엇으로 만들까

세 가지는 맡아 주는 범위와 NIC를 쓰는 방식이 다릅니다.

| 항목 | SOEM v1.4.0 | IgH EtherCAT Master 1.6.9 | TwinCAT |
|---|---|---|---|
| 형태 | C 라이브러리, userspace | 커널 모듈과 userspace 라이브러리 | Beckhoff의 상용 자동화 환경 |
| NIC 경로 | `PF_PACKET` raw socket | 패치한 전용 드라이버, 또는 generic 드라이버 | 호환 포트에 설치하는 실시간 드라이버 |
| 망 구성 | 슬레이브의 EEPROM을 읽어 자동 구성 | 프로그램이 위치, 제조사, 제품 코드를 적어 요청 | 구성 도구(XAE) |
| PLC 로직, HMI(Human-Machine Interface) | 없음 | 없음 | PLC와 모션 제어를 포함 |
| 라이선스 | GPLv2와 링크 예외, Beckhoff EtherCAT Master License 조건 | 커널 쪽 GPLv2, 라이브러리와 `ecrt.h`는 LGPL 2.1 | 상용 |

표를 결정 순서로 바꾸면 다음과 같습니다. 위에서부터 보고 처음 맞는 줄에서 멈춥니다.

1. **PLC 프로그램이나 모션 제어까지 한 제품에서 받아야 하면** TwinCAT을 먼저 봅니다. 개발은 Windows의 Visual Studio 기반 XAE에서 하고, 실행은 Windows, FreeBSD 기반 [TwinCAT/BSD](https://www.beckhoff.com/en-en/products/ipc/software-and-tools/twincat-bsd/), Beckhoff RT Linux에서 합니다([TC1200의 지원 운영체제](https://www.beckhoff.com/en-en/products/automation/twincat/tc1xxx-twincat-3-base/tc1200.html), 2026년 12월 확인). 쓰려는 NIC가 [실시간 드라이버를 설치할 수 있는 호환 포트](https://infosys.beckhoff.com/content/1033/el37x2/1036996875.html)인지도 확인합니다.
2. **Linux에서 내 프로그램에 EtherCAT만 붙이면** SOEM으로 시작합니다. 커널 모듈을 만들지 않아도 되고, 라이브러리 하나를 링크하면 됩니다.
3. **SOEM으로 잰 지연이 요구를 넘고, 그 원인이 네트워크 스택을 지나는 구간이면** IgH의 전용 드라이버로 옮깁니다. NIC와 커널 버전에 맞는 드라이버가 있어야 하고, 커널을 올릴 때마다 모듈도 맞춰야 합니다.

3번은 측정한 뒤에 고릅니다. 늦은 이유가 스레드가 늦게 깨어난 것이라면 마스터를 바꿔도 그대로 남습니다. IgH라도 generic 드라이버를 쓰면 프레임은 여전히 네트워크 스택을 지납니다. 구간을 나누어 재는 방법은 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)에 있습니다.

제품에 넣어 배포한다면 이 순서보다 라이선스를 먼저 봅니다. SOEM v1.4.0의 [`LICENSE`](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/LICENSE)에는 조건이 두 겹으로 있습니다. 하나는 링크 예외가 붙은 GPLv2입니다. 다른 하나는 끝에서 두 번째 문단으로, SOEM으로 EtherCAT 마스터를 만들어 쓰거나 배포하려면 Beckhoff Automation에서 EtherCAT Master License를 받으라고 적습니다. IgH는 `README.md`에 GPLv2를, `lib/master.c`와 `include/ecrt.h`의 헤더에 LGPL을 적고, 저장소에 `COPYING`과 `COPYING.LESSER`(2.1)를 함께 둡니다.

## SOEM을 빌드하고 NIC를 고르기

SOEM은 프레임 생성, 슬레이브 탐색, EEPROM 읽기, mailbox, DC(Distributed Clocks) 설정을 C 라이브러리 하나에 담고 있습니다. 여기서는 tag v1.4.0만 다룹니다.

### 빌드 — 두 환경에서 만난 두 가지 문제

v1.4.0의 `CMakeLists.txt` 첫 줄은 `cmake_minimum_required(VERSION 2.8.4)`입니다. macOS(arm64, CMake 4.5.1, Apple clang 21.0.0)에서 그대로 configure하면 실패합니다.

```text
CMake Error at CMakeLists.txt:1 (cmake_minimum_required):
  Compatibility with CMake < 3.5 has been removed from CMake.
```

`-DCMAKE_POLICY_VERSION_MINIMUM=3.5`를 주면 configure가 통과하고 `libsoem.a`가 만들어집니다.

```bash
git clone --branch v1.4.0 --depth 1 https://github.com/OpenEtherCATsociety/SOEM.git
cmake -S SOEM -B soem-build -DCMAKE_POLICY_VERSION_MINIMUM=3.5
cmake --build soem-build --target soem --parallel 4
```

Debian 12 VM(arm64, CMake 3.25.1, GCC 12.2.0)에서는 configure는 되지만 컴파일이 멈춥니다. `CMakeLists.txt`가 Linux·macOS 모두에 `-Wall -Wextra -Werror`를 붙이는데, GCC 12가 `oshw/linux/oshw.c`의 `strncpy`에 경고를 내기 때문입니다.

```text
/root/SOEM/oshw/linux/oshw.c:83:11: error: ‘strncpy’ specified bound depends on the length of the source argument [-Werror=stringop-truncation]
cc1: all warnings being treated as errors
```

해당 코드는 바로 앞에서 길이를 `EC_MAXLEN_ADAPTERNAME - 1`로 자르고 끝에 `'\0'`을 넣으므로 실제 overflow는 아닙니다. 그래서 이 경고만 오류에서 빼고 빌드했습니다.

```bash
cmake -S SOEM -B soem-build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS="-Wno-error=stringop-truncation"
cmake --build soem-build --parallel 4
```

이렇게 하면 `libsoem.a`와 `simple_test`, `slaveinfo`, `eepromtool`이 모두 만들어집니다.

### NIC 목록 조회 예제

다음 프로그램은 SOEM이 찾은 adapter 목록을 출력하고 해제합니다. `ec_init()`이나 슬레이브 설정은 호출하지 않습니다.

```c title="soem-adapter-list.c"
#include <stdio.h>
#include "ethercat.h"
int main(void) {
    ec_adaptert *head = ec_find_adapters();
    if (!head) {
        fputs("No adapter list available\n", stderr);
        return 1;
    }
    for (ec_adaptert *adapter = head; adapter; adapter = adapter->next) {
        printf("%s\t%s\n", adapter->name, adapter->desc);
    }
    ec_free_adapters(head);
    return 0;
}
```

VM에서 SOEM include 경로 네 개를 주고 `libsoem.a`, `-lpthread -lrt`와 링크해 실행한 결과입니다. veth 한 쌍을 미리 만들어 두었습니다.

```text
# gcc -Wall -O2 -I SOEM/soem -I SOEM/osal -I SOEM/osal/linux -I SOEM/oshw/linux \
    soem-adapter-list.c soem-build/libsoem.a -lpthread -lrt -o soem-adapter-list
# ./soem-adapter-list
lo	lo
enp0s1	enp0s1
veth1	veth1
veth0	veth0
```

Linux port의 `ec_find_adapters()`는 인터페이스 이름을 `name`과 `desc`에 똑같이 넣습니다(`oshw/linux/oshw.c` 83·85행의 두 `strncpy`). 목록에 나온다는 것은 커널이 그 인터페이스를 안다는 뜻일 뿐, 슬레이브가 연결되어 있다는 뜻은 아닙니다.

## 켜는 순서와 멈춘 자리

[공식 simple_test](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/test/linux/simple_test/simple_test.c)의 순서를 단계로 나누면, 어디에서 멈췄는지에 따라 볼 곳이 정해집니다. Pre-Op, Safe-Op, Op는 슬레이브가 차례로 올라가는 상태이고, 뜻은 [Ch 3의 상태 머신 절](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#상태-머신-준비된-만큼만-연다)에 있습니다. 표에 나오는 다른 이름은 이렇습니다.

- **FMMU**(Fieldbus Memory Management Unit): 마스터가 쓰는 논리 주소를 슬레이브의 메모리에 이어 주는 설정
- **SyncManager**: 마스터와 슬레이브의 MCU가 같은 데이터를 동시에 건드리지 않게 막는 장치
- **AL Status**: 슬레이브의 현재 상태를 담은 레지스터. AL Status Code에는 상태를 올리지 못한 이유가 번호로 남음

| 호출 | 하는 일 | 여기서 멈추면 볼 것 |
|---|---|---|
| `ec_init(ifname)` | raw socket을 엶 | 인터페이스 이름, 실행 권한 |
| `ec_config_init(FALSE)` | 슬레이브를 찾고 Pre-Op를 요청 | 0대면 링크, 첫 케이블, 전원 |
| `ec_config_map(&IOmap)` | 입출력 데이터를 메모리에 배치하고 Safe-Op를 요청 | PDO(Process Data Object) 크기, SyncManager와 FMMU 설정, `IOmap`의 크기 |
| `ec_configdc()` | DC를 지원하는 장치의 시계를 맞춤 | DC가 필요한 장치인지. 이 글의 `cyclic.c`는 DC를 쓰지 않아 부르지 않음 |
| 한 번 주고받은 뒤 `ec_writestate(0)` | Op를 요청 | 장치별 AL Status와 AL Status Code |
| `ec_statecheck()`를 되풀이 | Op 도달을 기다림 | 기다리는 동안에도 process data를 보내는지 |

앞 단계의 반환값을 기록하지 않고 처음부터 다시 스캔하면 원래 멈춘 자리를 잃어버립니다. 단계마다 반환값을 남깁니다. 마지막 단계의 대기는 50 ms짜리 확인을 최대 201번 되풀이하므로, 장치가 끝내 올라오지 않으면 송수신 시간을 빼고도 약 10초가 지나서야 실패를 알게 됩니다.

`ec_config_map()`에는 함정이 있습니다. 이 함수는 버퍼 주소만 받고 길이는 받지 않습니다([1643행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatconfig.c#L1643)). 4096바이트 배열을 주었는데 장치들의 입출력이 그보다 크면 배열 뒤의 메모리를 덮어씁니다. 반환값이 실제로 쓴 크기이므로 넘쳤는지는 알 수 있지만, 이미 덮어쓴 뒤입니다. 그래서 **찾은 장치가 설계와 같은지 먼저 확인하고, 다르면 이 함수를 부르지 않습니다.** 모르는 장치의 입출력이 얼마나 클지 알 수 없기 때문입니다. 버퍼는 설계의 입출력 합계보다 크게 잡고, 반환값 검사에서 걸리면 복구하지 말고 프로그램을 끝냅니다.

## 시작해도 되는가, 계속 돌아도 되는가

simple_test는 기대 WKC를 이렇게 계산합니다.

```c title="test/linux/simple_test/simple_test.c:65"
expectedWKC = (ec_group[0].outputsWKC * 2) + ec_group[0].inputsWKC;
```

출력에 2를 곱하는 이유는 LRW(Logical Read Write) 명령에서 쓰기 성공이 2, 읽기 성공이 1을 더하기 때문입니다([Ch 4의 WKC 절](/blog/embedded/protocols/industrial-ethernet/chapter04-ethercat-frame#working-counter-wkc--응답-채널)). 서보 두 대가 3씩, 입력만 있는 센서가 1을 더해 7이 됩니다.

문제는 이 값이 **방금 찾은 슬레이브**로 계산된다는 점입니다. 켤 때 이미 센서 케이블이 빠져 있으면 SOEM은 두 대를 찾고 기대값을 6으로 계산합니다. 돌아오는 WKC도 6이라 비교는 늘 맞고, 센서가 없다는 사실은 드러나지 않습니다. 기대값은 설계에서 가져와야 합니다.

도는 중에도 정할 것이 있습니다. WKC가 한 번 모자랐다고 바로 멈추면 프레임 하나가 늦을 때마다 설비가 섭니다. 끝까지 무시하면 끊어진 센서의 옛값으로 축을 움직입니다. 그래서 연속으로 몇 번까지 참을지를 정합니다.

![마스터의 두 판단: 찾은 슬레이브가 설계와 다르면 시작하지 않는다. 도는 중에는 WKC가 설계값과 같을 때만 새 입력을 쓰고, 다르면 지난 입력을 유지하며 세다가 연속 실패가 정한 횟수를 넘으면 출력을 안전하게 하고 Safe-Op로 내린다](/images/blog/industrial-ethernet/diagrams/ch05-master-decisions.svg)

코드로 옮기면 주기 루프의 핵심은 다음 부분입니다. 전체 코드는 [아래](#전체-코드로-재현하기)에 있습니다.

```c
if (wkc == DESIGN_WKC) {
    memcpy(good, in, in_len);
    bad = 0;
} else {
    all_bad++;
    bad++;
    if (all_bad <= 4) printf("cycle %d: WKC %d, bad %d in a row\n", c, wkc, bad);
    if (tolerate >= 0 && bad > tolerate) stop_at = c;
}
```

제어 계산은 SOEM의 입력 메모리가 아니라 `good`을 읽습니다. SOEM은 WKC가 모자란 프레임의 데이터도 입력 메모리에 복사하므로([1944~1949행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatmain.c#L1944-L1949)), 새로 온 값과 옛값이 섞일 수 있기 때문입니다.

### 켤 때 이미 한 대가 빠져 있으면

센서 케이블을 미리 끊고 시작한 결과입니다.

```text
slaves: found 2, design 3 -> DIFFERENT
not starting
```

입출력을 메모리에 배치하기 전에 멈췄습니다. simple_test처럼 스캔한 값만 믿었다면 기대 WKC를 6으로 계산하고 그대로 시작했을 상황입니다. 장치가 설계보다 많을 때도 같은 자리에서 멈춥니다. 비교는 대수만 보지 않고 제품 코드도 봅니다. 서보 두 대의 순서가 바뀌면 대수와 WKC는 같을 수 있지만 명령이 서로 다른 축으로 갑니다. 실제 장비라면 제조사 번호인 `eep_man`도 함께 비교합니다. 제품 코드는 제조사마다 따로 매기기 때문입니다.

### 한 번 늦은 것과 끊어진 것

이번에는 100번째 주기에 고장을 넣습니다. 먼저 응답 하나를 기다리지 않고 넘어가, 프레임이 늦은 상황을 만듭니다. 허용 횟수는 3입니다.

```text
slaves: found 3, design 3 -> ok
WKC: from the scan 7, design 7
cycle 100: WKC -1, bad 1 in a row
ran to the end, 1 bad cycles
```

`-1`은 SOEM의 `EC_NOFRAME`으로, 제한 시간 안에 프레임이 돌아오지 않았다는 뜻입니다. 다음 주기에 정상으로 돌아와 계속 돕니다. 허용 횟수를 0으로 두면 같은 일로 멈춥니다.

```text
cycle 100: WKC -1, bad 1 in a row
STOP at cycle 100
```

센서 앞의 케이블을 끊으면 모습이 다릅니다. 허용 횟수는 다시 3입니다.

```text
cycle 100: WKC 6, bad 1 in a row
cycle 101: WKC 6, bad 2 in a row
cycle 102: WKC 6, bad 3 in a row
cycle 103: WKC 6, bad 4 in a row
STOP at cycle 103
```

프레임은 돌아오지만 센서 몫 1이 빠져 6입니다. 네 번째 실패에서 멈춥니다. 판정하지 않고 계속 돌게 하면(`-1`) 남은 300주기를 전부 옛 센서값으로 돕니다. 멈춘 뒤 어느 장치가 빠졌는지는 [Ch 3의 확인 순서](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#내-장비에서-짚어-가는-순서)로 찾습니다.

위 출력은 실제 장비가 아니라 소프트웨어에서 얻었습니다. SOEM 코드와 Ch 3의 `slave.c`를 한 프로세스에 묶고, 호스트의 지연이 섞이지 않게 가상 시각으로 돌렸습니다. 판정 순서를 보여 줄 뿐, 실제 망에서 프레임이 얼마나 자주 늦는지는 말해 주지 않습니다.

### 몇 번까지 참을까

허용 횟수는 통신이 아니라 기계가 정합니다. 주기가 1 ms이고 3번까지 참으면, 네 번째 실패에서 멈출 때까지 마지막으로 받은 입력으로 약 4 ms를 더 움직입니다. 축이 1 m/s로 가고 있다면 4 mm입니다(계산값). 충돌까지의 여유가 2 mm라면 3은 너무 큽니다. 정지 명령을 받은 뒤 실제로 멈추는 거리는 여기에 더합니다.

이 규칙이 잡지 못하는 경우도 있습니다.

- **성공과 실패가 번갈아 나오는 경우**: 성공할 때마다 `bad`가 0이 되므로 멈추지 않습니다. 고장을 `alternate`로 주어 100번째 주기부터 한 주기 걸러 응답을 놓치게 했더니, 허용 횟수가 3인데도 끝까지 돌았습니다. 마지막 줄은 `ran to the end, 150 bad cycles`입니다. 최근 1초의 실패 횟수처럼 구간 합계에도 한도를 둡니다.
- **WKC는 맞는데 명령이 먹지 않는 경우**: 슬레이브가 Safe-Op로 내려가도 WKC는 그대로일 수 있습니다. `ec_readstate()`로 상태를 따로, 더 느린 주기로 확인합니다.
- **WKC는 맞는데 입력이 옛값인 경우**: 슬레이브의 펌웨어가 멈춰도 ESC는 마지막 값을 계속 내주므로 WKC는 그대로입니다. [Ch 3의 실험](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#wkc는-맞는데-값이-틀린-세-경우)처럼 슬레이브가 측정할 때마다 올리는 번호를 입력에 넣고, 그 번호가 멈췄는지 봅니다.
- **정지 명령이 닿지 않는 경우**: 끊어진 케이블 뒤의 장치에는 마스터의 마지막 출력도 가지 않습니다. 슬레이브의 watchdog과 드라이브의 정지 기능이 따로 있어야 합니다. 사람을 보호하는 정지는 이 루프가 아니라 안전 회로의 일입니다.

> ⚠️ `cyclic.c`는 멈출 때 출력을 0으로 채웁니다. 이 실험에서만 안전한 값입니다. 출력이 목표 위치라면 0은 "원점으로 가라"는 명령일 수 있습니다. 실제 장비에서는 드라이브 문서에서 정지에 해당하는 값을 찾아 넣습니다.

### 주기를 지키는 부분

루프는 `nanosleep(1 ms)`처럼 "지금부터 1 ms"를 자지 않습니다. 그러면 처리에 걸린 시간만큼 매 주기 밀립니다. 다음 목표 시각을 1 ms씩 더해 두고, `clock_nanosleep()`에 `TIMER_ABSTIME`을 주어 그 시각까지 잡니다. 신호를 받아 `EINTR`로 돌아오면 같은 목표로 다시 잡니다.

`cyclic.c`에는 처리가 늦어 목표 시각이 이미 지났을 때의 규칙이 없습니다. 밀린 주기를 쉬지 않고 이어서 돌게 됩니다. 놓친 주기를 건너뛰고 다음 목표를 잡는 계산은 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime#overrun-이후의-deadline-계산)에 있습니다.

보내고, 받고, 계산하는 순서도 봐 둡니다. 이번 입력으로 계산한 출력은 **다음 송신**에 실립니다. 같은 주기에 반응한다고 가정하면 한 주기의 지연을 빠뜨립니다. 또 주기마다 콘솔에 출력하면 그 시간이 루프에 섞입니다. 위 코드가 처음 네 번의 실패만 출력하는 것도 그 때문이며, 실제 프로그램에서는 미리 잡아 둔 메모리에 기록하고 다른 스레드에서 내보냅니다. 멈춘 뒤 원인을 찾으려면 주기마다 다음을 남깁니다.

- 주기 번호, 깨어나려던 시각과 실제로 깨어난 시각
- 받은 WKC, 연속 실패 수와 누적 실패 수
- 슬레이브의 상태가 바뀌었다면 장치 번호와 새 상태, AL Status Code

## IgH로 옮기면 달라지는 것

IgH는 마스터가 커널 모듈 안에 있습니다. 애플리케이션이 `ecrt.h`의 함수를 부르면 라이브러리가 `/dev/EtherCAT0` 같은 장치 파일로 커널에 요청을 보냅니다. 이 장치 파일은 `master/master.c` 369행이 마스터마다 하나씩 만듭니다.

![IgH 구조. 애플리케이션이 ecrt_*() 함수로 IgH 라이브러리를 부르고, 라이브러리가 /dev/EtherCAT0에 ioctl을 보내 커널 모듈이 패치 드라이버 또는 generic 드라이버로 NIC를 쓰는 흐름](/images/blog/industrial-ethernet/diagrams/ch05-igh-stack.svg)

앞에서 만든 두 판단은 IgH에서도 필요합니다. 다만 일부를 마스터가 대신합니다.

| 판단 | SOEM에서 | IgH에서([`ecrt.h`](https://gitlab.com/etherlab.org/ethercat/-/blob/1.6.9/include/ecrt.h)) |
|---|---|---|
| 설계와 같은 장치인가 | 프로그램이 `eep_id`를 비교 | `ecrt_master_slave_config()`(798행)에 제조사와 제품 코드를 넘김. 다르면 그 장치를 설정하지 않고 오류를 남김 |
| 모두 처리했는가 | WKC를 설계값과 비교 | `ecrt_domain_state()`(2261행)의 상태가 `EC_WC_COMPLETE`인지 확인 |
| Op에 있는가 | `ec_readstate()` | `ecrt_slave_config_state()`(1903행)의 `operational` |
| 몇 번 실패하면 멈출까 | 프로그램이 정함 | 프로그램이 정함 |

마스터 요청부터 해제까지 함수를 부르는 순서는 [Ch 11의 IgH 절](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime#igh-ethercat-설정-수락과-유효-io)에 있습니다. `ecrt_master_activate()` 뒤에는 애플리케이션이 송신과 수신 함수를 주기적으로 불러야 통신이 유지됩니다. 예제는 저장소의 `examples/user`와 `examples/dc_user`에 있습니다.

### 내 NIC에 전용 드라이버가 있나

`devices/`에는 커널 버전별로 고친 드라이버가 `*-<버전>-ethercat.c`라는 이름으로, 원본 `*-<버전>-orig.c`와 나란히 들어 있습니다. 이 드라이버를 쓰면 NIC가 일반 네트워크 스택에서 떨어지고 마스터가 직접 폴링합니다. 1.6.9에 Linux 6.12용 파일이 있는 드라이버는 다음과 같습니다. 지금 쓰는 드라이버 이름은 `ethtool -i eth0`으로 확인합니다.

| 드라이버 | 6.12 파일 | 가장 이른 버전 |
|---|---|---|
| e1000, e1000e, e100, 8139too | 있음 | 3.x |
| igb | 있음 | 3.18 |
| igc | 있음 | 5.14 |
| r8169 | 있음 | 5.10 (3.x용은 `devices/` 최상위) |
| genet | 있음 | 5.10 |
| stmmac | 있음 | 6.1 |

이름이 표에 있어도 쓰는 커널 버전의 파일이 있는지 따로 봅니다. 없으면 `devices/generic.c`의 generic 드라이버를 씁니다. 커널 안에서 `PF_PACKET` raw socket을 열어(219행) 일반 드라이버를 그대로 쓰므로 NIC를 가리지 않지만, 네트워크 스택을 지나는 것은 SOEM과 같습니다.

## 설계값은 어디에서 가져오나

`design[]`에 넣을 제품 코드와 입출력 크기는 슬레이브를 설명하는 자료에 있습니다. 이름이 비슷한 세 가지를 구분합니다.

| 이름 | 위치 | 누가 읽나 |
|---|---|---|
| SII(Slave Information Interface) | 슬레이브의 EEPROM | 마스터가 실행 중에 ESC를 통해 읽음 |
| ESI(EtherCAT Slave Information) | 제조사가 배포하는 XML 파일 | 구성 도구가 오프라인으로 읽음 |
| ENI(EtherCAT Network Information) | 구성 도구가 만든 XML 파일 | 마스터가 망 전체 구성을 불러옴 |

SOEM v1.4.0은 ESI와 ENI를 읽지 않습니다. `ec_config_init()`이 SII에서 mailbox 설정을 읽고, `ec_config_map()`이 SII나 CoE(CANopen over EtherCAT)로 PDO 크기를 구합니다. 그래서 TwinCAT으로 만든 ENI를 SOEM에 그대로 넣을 수 없습니다. 같은 구성을 쓰려면 PDO 배치를 코드에서 CoE로 직접 설정합니다.

마스터의 요청을 받아 SII를 내주는 것은 슬레이브 보드의 ESC입니다. 다음 그림은 MCU를 쓰는 보드의 한 예로, ESC로 LAN9252를, MCU로 STM32F4를 골랐습니다. MCU는 PDI(Process Data Interface)로 ESC의 메모리를 읽고 씁니다. 단순한 입출력 모듈이라면 MCU 없이 ESC가 핀을 직접 다루기도 합니다. ESC마다 다른 자원은 [Ch 3의 표](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#syncmanager-쓰는-도중의-값을-읽지-않게-한다)에 있습니다.

![EtherCAT 슬레이브 보드의 예: RJ45 두 개가 ESC인 LAN9252에 이어지고, ESC와 MCU인 STM32F4가 SPI 방식의 PDI로 데이터를 주고받는다](/images/blog/industrial-ethernet/diagrams/ch05-slave-hw.svg)

### SII의 identity 주소

SOEM v1.4.0의 `ethercattype.h` 301~303행은 identity 항목을 다음처럼 정의합니다.

```c title="soem/ethercattype.h:301-303"
ECT_SII_MANUF       = 0x0008,
ECT_SII_ID          = 0x000a,
ECT_SII_REV         = 0x000c,
```

이 값은 **16-bit word 주소**입니다. byte 주소로 바꾸면 vendor ID는 0x10, product code는 0x14, revision은 0x18입니다. word 0x0000~0x0007은 ESC Configuration Area입니다. [ESC 데이터시트 Section I v2.3](https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf)의 Table 40은 word 0x0을 PDI Control, 0x4를 Configured Station Alias, 0x7을 checksum으로 정의합니다. SOEM은 vendor ID, product code, revision을 `ec_slave[].eep_man`, `eep_id`, `eep_rev`에 넣어 줄 뿐 기대값과 비교하지는 않습니다. 비교는 `cyclic.c`의 `same_as_design()`처럼 프로그램이 합니다.

## 자주 하는 실수

### "root로 실행해야만 한다"

raw socket을 여는 권한이 필요한 것은 맞습니다. VM에서 `nobody` 사용자로 `slaveinfo`를 실행하면 소켓을 열지 못합니다. 다음은 root 셸에서 사용자를 바꿔 실행한 결과입니다.

```text
# su nobody -s /bin/sh -c "/root/soem-build/test/linux/slaveinfo/slaveinfo veth0"
SOEM (Simple Open EtherCAT Master)
Slaveinfo
Starting slaveinfo
No socket connection on veth0
Excecute as root
End program
```

그렇다고 root일 필요는 없습니다. `setcap cap_net_raw+ep <실행 파일>`로 `CAP_NET_RAW`만 주어도 `ec_init on veth0 succeeded.`까지 갑니다.

> ⚠️ 이 설정은 파일에 붙습니다. 그 파일을 실행할 수 있는 모든 사용자가 raw socket을 열 수 있게 되므로, 실행 권한을 필요한 그룹으로 좁힙니다. 되돌릴 때는 `setcap -r <실행 파일>`을 씁니다.

root와 다른 점은 하나 있습니다. SOEM은 소켓을 연 뒤 인터페이스에 `IFF_PROMISC`를 켜는데([163~164행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/oshw/linux/nicdrv.c#L163-L164)), 여기에는 `CAP_NET_ADMIN`이 필요하고 SOEM은 실패를 확인하지 않습니다. VM에서도 `CAP_NET_RAW`만으로는 PROMISC가 켜지지 않았고 root로는 켜졌습니다. SOEM 프레임의 목적지는 broadcast라서 꺼져 있어도 돌아온 프레임을 받습니다.

### "ec_init()이 성공했으니 슬레이브와 연결됐다"

`ec_init()`은 소켓을 열었다는 뜻입니다. 반대편에 아무것도 없는 veth에서도 성공합니다. 그다음 `slaveinfo`가 `No slaves found!`를 출력하면 슬레이브 0대입니다. 링크 상태(`ethtool eth0`의 `Link detected`)와 슬레이브 전원을 보고, 케이블이 첫 슬레이브의 입력 포트(port 0)에 꽂혔는지 확인합니다. ESC는 MAC 주소로 프레임을 고르지 않으므로 MAC 설정은 원인이 아닙니다.

### "WKC가 절반이니 절반이 고장 났다"

출력과 입력의 무게가 달라 비율은 단서가 되지 않습니다. 입출력이 하나씩인 슬레이브 한 대의 기대값 3에서 출력만 빠지면 1, 입력만 빠지면 2입니다. 여러 대면 같은 부족분이 여러 조합에서 나옵니다. 어느 장치인지는 `ec_readstate()`가 읽어 온 장치별 상태로 가립니다.

### "DC를 한 번 맞추면 계속 맞는다"

시계 보정은 주기 프레임에 실린 FRMW(Configured Address Physical Read Multiple Write) 명령이 기준 시각을 계속 나눠 주어야 유지됩니다([Ch 2의 Distributed Clock 절](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements#ethercat-distributed-clock--ptp와-다른-방식)). SOEM은 `ec_configdc()` 뒤에 `ec_send_processdata()`가 만드는 프레임에 이 명령을 자동으로 붙입니다. LRW를 직접 만들어 보낸다면 FRMW도 직접 넣어야 합니다.

## 전체 코드로 재현하기

[Ch 3의 재현 절](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#전체-코드로-재현하기)에서 `slave.c`와 `lab.sh`를 받아 `slave`까지 빌드한 폴더를 그대로 씁니다. root 권한이 있는 Linux가 필요합니다.

> ⚠️ `cyclic`은 슬레이브를 Op로 올리고 출력을 씁니다. `lab.sh`가 만드는 가상 인터페이스 `m0`에만 실행합니다.

```c title="cyclic.c"
/* cyclic.c - 1 ms EtherCAT master loop with SOEM v1.4.0 that decides when to stop.
   usage: cyclic NIC TOLERATE FAULT
   TOLERATE  bad cycles in a row to ride through; 0 stops at the first one, -1 never stops
   FAULT     from cycle 100: none, late (does not wait for one reply),
             alternate (misses every other reply) or a shell command */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "ethercat.h"

enum { CYCLES = 400, FAULT_AT = 100, PERIOD_NS = 1000000 };

/* The machine as it was designed. Do not derive this from the scan. */
static const uint32 design[] = { 0x1001, 0x1002, 0x1003 };      /* product codes, in cable order */
enum { DESIGN_SLAVES = sizeof design / sizeof design[0], DESIGN_WKC = 7 };

static uint8 image[4096], good[4096];           /* good: inputs of the last complete cycle */

static int same_as_design(void)
{
    int ok = ec_slavecount == DESIGN_SLAVES;
    for (int s = 1; s <= ec_slavecount && s <= DESIGN_SLAVES; s++)
        if (ec_slave[s].eep_id != design[s - 1]) ok = 0;
    printf("slaves: found %d, design %d -> %s\n", ec_slavecount, DESIGN_SLAVES, ok ? "ok" : "DIFFERENT");
    return ok;
}

static int go_op(void)
{
    ec_statecheck(0, EC_STATE_SAFE_OP, EC_TIMEOUTSTATE);
    ec_send_processdata();                      /* valid outputs before Op */
    ec_receive_processdata(EC_TIMEOUTRET);
    ec_slave[0].state = EC_STATE_OPERATIONAL;
    ec_writestate(0);
    for (int i = 0; i < 100; i++) {
        ec_send_processdata();
        ec_receive_processdata(EC_TIMEOUTRET);
        if (ec_statecheck(0, EC_STATE_OPERATIONAL, 5000) == EC_STATE_OPERATIONAL) return 1;
    }
    return 0;
}

static int sleep_until(struct timespec *next)
{
    int e;
    next->tv_nsec += PERIOD_NS;
    if (next->tv_nsec >= 1000000000) { next->tv_sec++; next->tv_nsec -= 1000000000; }
    while ((e = clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, next, NULL)) == EINTR) { }
    return e == 0;
}

int main(int argc, char **argv)
{
    if (argc != 4) { fprintf(stderr, "usage: cyclic NIC TOLERATE FAULT\n"); return 2; }
    int tolerate = atoi(argv[2]), bad = 0, all_bad = 0, stop_at = -1;
    if (!ec_init(argv[1])) { puts("no socket: root or CAP_NET_RAW is needed"); return 1; }
    if (ec_config_init(FALSE) <= 0) { puts("no slaves answered"); return 1; }
    if (!same_as_design()) { puts("not starting"); ec_close(); return 1; }     /* before mapping */
    int size = ec_config_map(image);            /* does not know how long image is */
    if (size > (int)sizeof image) { puts("image too small, memory is already damaged"); abort(); }
    int scan_wkc = ec_group[0].outputsWKC * 2 + ec_group[0].inputsWKC;
    printf("WKC: from the scan %d, design %d\n", scan_wkc, DESIGN_WKC);
    if (scan_wkc != DESIGN_WKC) { puts("not starting"); ec_close(); return 1; }
    if (!go_op()) { puts("not all slaves reached Op"); ec_close(); return 1; }

    int once = !strcmp(argv[3], "late"), alternate = !strcmp(argv[3], "alternate");
    int built_in = once || alternate || !strcmp(argv[3], "none");
    uint8 *in = ec_slave[0].inputs;
    size_t in_len = ec_slave[0].Ibytes;
    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    for (int c = 0; c < CYCLES && stop_at < 0; c++) {
        if (!sleep_until(&next)) { stop_at = c; break; }
        if (c == FAULT_AT && !built_in && system(argv[3]))
            puts("the fault command failed");
        ec_send_processdata();
        int late = (once && c == FAULT_AT) || (alternate && c >= FAULT_AT && c % 2 == 0);
        int wkc = ec_receive_processdata(late ? 0 : 500);       /* microseconds */
        if (wkc == DESIGN_WKC) {
            memcpy(good, in, in_len);
            bad = 0;
        } else {
            all_bad++;
            bad++;
            if (all_bad <= 4) printf("cycle %d: WKC %d, bad %d in a row\n", c, wkc, bad);
            if (tolerate >= 0 && bad > tolerate) stop_at = c;
        }
        /* control law: read good[], write ec_slave[s].outputs for the next cycle */
    }
    if (stop_at >= 0) {
        memset(ec_slave[0].outputs, 0, ec_slave[0].Obytes);     /* zero is safe for this lab only */
        ec_send_processdata();
        ec_receive_processdata(500);
        ec_slave[0].state = EC_STATE_SAFE_OP;
        ec_writestate(0);
        printf("STOP at cycle %d\n", stop_at);
    } else {
        printf("ran to the end, %d bad cycles\n", all_bad);
    }
    ec_close();
    return stop_at >= 0;
}
```

`lab.sh`에서 마스터를 부르는 줄만 바꾼 `lab2.sh`를 만듭니다. 두 번째 인자는 허용 횟수, 세 번째 인자는 시작 전에 실행할 명령입니다.

```bash
gcc -O2 -Wall -Wextra -I SOEM/soem -I SOEM/osal -I SOEM/osal/linux -I SOEM/oshw/linux \
  -o cyclic cyclic.c soem-build/libsoem.a -lpthread
sed -e 's|^\./master \$nic|./cyclic $nic ${2:-3}|' \
    -e 's/in-off|in-short/late|alternate|in-off|in-short/' \
    -e 's/^sleep 0\.5$/sleep 0.5; $3/' lab.sh > lab2.sh
chmod +x lab2.sh
sudo ./lab2.sh ok 3 "ip link set s2b down"   # one slave missing at start
sudo ./lab2.sh late 3                        # one late reply
sudo ./lab2.sh late 0
sudo ./lab2.sh alternate 3                   # every other reply missed
sudo ./lab2.sh cable-23 3                    # sensor cable cut while running
sudo ./lab2.sh cable-23 -1                   # never stop
```

`in-`으로 시작하는 Ch 3의 고장은 `master.c`가 직접 넣는 것이라 `cyclic`에서는 쓸 수 없습니다. veth를 쓰는 이 경로는 스크립트 문법만 확인했고 Linux에서 실행한 출력은 아닙니다. 실시간 설정이 없는 컴퓨터에서는 고장과 무관한 `WKC -1`이 끼어들 수 있습니다. 허용 횟수를 0으로 두면 그 한 번에도 멈춥니다.

## 정리

- PLC와 모션 제어까지 필요하면 TwinCAT, Linux 프로그램에 EtherCAT만 붙이면 SOEM으로 시작합니다. IgH는 네트워크 스택 구간이 문제라는 측정이 있을 때 옮기며, NIC와 커널에 맞는 전용 드라이버가 있어야 합니다.
- 배포할 제품이라면 라이선스를 먼저 봅니다. SOEM v1.4.0에는 GPLv2와 별도로 Beckhoff의 마스터 라이선스 조건이 있습니다.
- SOEM v1.4.0은 CMake 4에서 `CMAKE_POLICY_VERSION_MINIMUM`이, GCC 12에서 `-Wno-error=stringop-truncation`이 필요했습니다.
- 기대 WKC는 스캔이 아니라 설계에서 가져옵니다. 스캔으로 계산하면 빠진 장치만큼 기대값도 함께 줄어듭니다.
- 연속 실패 허용 횟수는 그 시간 동안 기계가 움직이는 거리로 정하고, 구간 합계와 장치 상태도 따로 봅니다.
- `ec_config_map()`은 버퍼 길이를 모릅니다. 설계와 같은 장치인지 확인한 뒤에 부르고, 버퍼를 크게 잡고, 반환값을 확인합니다.

다음 편은 **Ch 6: PROFINET 개요 — RT·IRT 클래스**입니다. 드라이브 10대를 한 줄로 이은 설비에서 가장 늦은 도착을 계산해 보고, RT로 충분한지 IRT가 필요한지 정합니다.

## 관련 항목

- [Ch 3: EtherCAT 아키텍처 분해](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture) — WKC가 모자랄 때 어느 장치와 케이블인지 찾는 순서를 봅니다.
- [Ch 4: EtherCAT 프레임 구조 분석](/blog/embedded/protocols/industrial-ethernet/chapter04-ethercat-frame) — WKC가 명령마다 얼마씩 늘어나는지 바이트로 봅니다.
- [Ch 11: 리눅스 실시간 산업 통신](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime) — 주기를 놓쳤을 때의 계산과 지연을 구간별로 재는 방법을 봅니다.
- [Ch 12: 산업용 이더넷 프로토콜 비교](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) — EtherCAT을 고르기 전 단계의 기준을 봅니다.
- [Modern Embedded Recipes: IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — NIC 인터럽트를 주기 스레드와 다른 CPU로 옮길 때 봅니다.
- [SOEM v1.4.0 소스](https://github.com/OpenEtherCATsociety/SOEM/tree/v1.4.0), [IgH EtherCAT Master 1.6.9 소스](https://gitlab.com/etherlab.org/ethercat/-/tree/1.6.9), [EtherLab 프로젝트](https://etherlab.org/en/ethercat/)
