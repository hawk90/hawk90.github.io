---
title: "PCIe에서 CXL로 — 프로토콜 조합과 포트 상태 읽기"
slug: "embedded/modern-recipes/part11-15-pcie-to-cxl"
date: 2026-06-18T09:01:00
description: "CXL의 캐시 일관성과 메모리 접근 방향을 구분하고, QEMU 포트의 Flex Bus DVSEC에서 지원·제어·협상 보고값을 따로 읽습니다."
series: "Modern Embedded Recipes"
seriesOrder: 150
tags: [recipes, pcie, cxl, flex-bus, cache-coherency, interconnect]
topics: ["embedded"]
---

## PCIe 레지스터를 읽은 다음 무엇을 확인할까

[11-03 PCIe BAR 매핑](/blog/embedded/modern-recipes/part11-03-pcie-bar)에서는 BAR(Base Address Register)가 가리키는 장치 레지스터를 읽었습니다. 같은 물리 연결을 쓰는 CXL(Compute Express Link) 장치를 만났다고 그 BAR 전체가 CPU의 일반 메모리처럼 쓰이는 것은 아닙니다. 장치가 제공하는 프로토콜과 호스트의 메모리 경로를 따로 확인해야 합니다.

이 글은 **프로토콜의 접근 방향을 이해하고, 포트에서 지원·제어·상태 값을 구분해 읽는 레시피**입니다. 프로토콜 설명은 공개 논문인 [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227)를, 레지스터 배치는 [pciutils 3.14.0의 헤더 정의](https://github.com/pciutils/pciutils/blob/v3.14.0/lib/header.h#L1208-L1247)를 기준으로 합니다. 관측 예제는 QEMU 11.1.4의 직접 연결 Type 3 모델이며 실제 캐시 일관성이나 메모리 접근 성능을 검증하는 시험은 아닙니다.

## 캐시 일관성과 메모리 접근 방향

가속기가 호스트 메모리의 `x=1`을 자기 캐시에 보관한 뒤 CPU가 `x=2`를 쓰면, 가속기 사본이 낡을 수 있습니다. 캐시 일관성(cache coherence)은 같은 메모리 위치의 사본들이 해당 프로토콜의 규칙에 따라 일치하도록 관리하는 성질입니다. CXL.cache는 장치가 호스트 메모리를 캐시할 때 이 관리에 참여하도록 합니다. 장치는 다른 캐시와 직접 주고받지 않고, 호스트가 어느 사본이 유효한지 추적합니다(논문 3.4절). 일관성을 지원해도 소프트웨어의 실행 순서나 동기화까지 자동으로 정해지는 것은 아닙니다.

PCIe라는 이름만으로 장치의 호스트 메모리 캐시까지 관리된다고 가정하지 않습니다. 기존 플랫폼의 DMA(Direct Memory Access) 일관성 지원도 플랫폼마다 다르므로, ‘PCIe면 항상 수동 캐시 정리’라고 일반화하지 않습니다. CXL에서 확인할 것은 아래처럼 **누가 어느 메모리에 접근하는가**입니다.

| 프로토콜 | 주된 역할 | 접근 방향 |
|---|---|---|
| CXL.io | PCIe 기반 장치 발견·설정과 입출력 | 설정 공간·레지스터·DMA 등의 입출력 |
| CXL.cache | 장치가 호스트 메모리를 일관되게 캐시 | 장치 → 호스트 메모리 |
| CXL.mem | 호스트가 장치에 붙은 메모리에 접근 | 호스트 → 장치 메모리 |

CXL.io는 장치 발견과 열거에 필요합니다. CXL.cache와 CXL.mem의 지원 조합은 장치의 역할에 따라 달라집니다(논문 3.1절).

| 장치 유형 | 프로토콜 조합 | 구별할 점 |
|---|---|---|
| Type 1 | io + cache | 호스트 메모리를 캐시하며 CXL.mem으로 제공하는 메모리는 없음 |
| Type 2 | io + cache + mem | 호스트 메모리 캐시와 호스트에 제공할 장치 메모리를 함께 가짐 |
| Type 3 | io + mem | 호스트에 메모리를 제공하며 CXL.cache 요청을 내지 않음 |

이 표의 구분은 내부 RAM의 유무가 아니라 CXL 프로토콜로 호스트에 무엇을 제공하는지입니다. 아래 실습의 Type 3는 CXL.cache 없이 CXL.mem을 지원하므로, CXL을 전부 ‘가속기 캐시 기능’으로 읽으면 메모리 확장 장치의 역할을 놓칩니다.

## 같은 물리 계층이 호스트 지원을 대신하지 않습니다

PHY(Physical Layer)는 신호를 주고받는 물리 계층입니다. Flex Bus 포트는 링크 양쪽의 지원과 협상에 따라 PCIe 또는 CXL 모드로 동작합니다. CXL 장치는 PCIe와 같은 2.5 GT/s에서 링크 트레이닝을 시작하고, 상대가 CXL을 지원할 때 협상으로 CXL을 고릅니다(논문 3절). 일반 PCIe 포트가 있다는 사실만으로 CXL 모드에 들어갈 수 있는 것은 아닙니다.

CXL 1.x·2.0은 PCIe 5.0과 같은 32 GT/s를, CXL 3.0은 PCIe 6.0을 바탕으로 64 GT/s를 씁니다(논문 표 1·5.1절). 아래 그림은 논문 6.1절이 설명하는 계층의 관계를 줄여 그린 것입니다. ARB/MUX(Arbiter/Multiplexer)는 CXL.io 흐름과 CXL.cache+CXL.mem 흐름을 중재해 공통 물리 계층으로 보냅니다. 세 프로토콜을 각각 별도의 물리 링크에 연결한 구조가 아닙니다.

![CXL.io 링크 계층과 CXL.cache·CXL.mem 공통 링크 계층의 두 흐름이 ARB/MUX에서 합쳐져 Flex Bus 물리 계층으로 내려가는 관계](/images/blog/modern-recipes/diagrams/part11-15-protocol-paths.svg)

플릿(flit)은 링크 계층에서 정보를 묶어 보내는 단위입니다. 플릿 구성과 링크 대역폭의 오버헤드는 [CXL 인터커넥트 분석](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)에서 이어 읽을 수 있습니다. 이 그림이나 지원 비트만으로 두 프로토콜의 실제 처리 우선순위·지연을 계산하지 않습니다.

## Flex Bus DVSEC의 세 값을 분리해서 읽기

DVSEC(Designated Vendor-Specific Extended Capability)는 PCI 설정 공간의 확장 구조입니다. CXL의 Vendor ID는 `1e98h`이며, Flex Bus Port DVSEC의 ID는 `0007h`입니다. 이 ID를 장치 자체의 PCI Vendor/Device ID와 혼동하지 않습니다.

이 구조의 Revision 2에서 아래 세 레지스터는 각기 다른 질문에 답합니다. 위치는 DVSEC 시작을 기준으로 한 바이트 오프셋입니다.

| 위치 | 레지스터 | 하위 비트 0·1·2의 의미 | pciutils의 이름 |
|---|---|---|---|
| `0Ah` | Capability | cache·io·mem을 지원하는가? | Capable |
| `0Ch` | Control | cache·io·mem을 켜도록 설정했는가? | Enable |
| `0Eh` | Status | cache·io·mem이 활성화됐다고 보고하는가? | Enabled |

Control은 설정한 값이고 Status는 포트가 보고하는 값입니다. 둘이 다른 레지스터이므로 Control을 바꿨다는 사실만으로 운용 상태가 바뀌었다고 판단하지 않습니다. Status 역시 한 포트가 보고하는 값이므로 실제 메모리 접근까지 확인하려면 다음 단계의 증거가 필요합니다.

다음은 수집한 DVSEC 블록 하나를 읽는 전체 `flex-bus.mjs`입니다. Node.js의 바이트 배열인 `Buffer`를 인수로 받습니다. `readUInt16LE`는 지정 위치의 2바이트를 리틀엔디언 부호 없는 정수로 읽고, `readUInt32LE`는 4바이트를 읽습니다([Node.js 24 Buffer 문서](https://nodejs.org/docs/latest-v24.x/api/buffer.html#bufreaduint16leoffset)). 지원하는 Revision 2 이외의 구조는 해석을 멈춥니다.

```js title="flex-bus.mjs"
export function readFlexBus(dvsec) {
    if (dvsec.length < 0x20) throw new Error('short Flex Bus DVSEC');
    const h1 = dvsec.readUInt32LE(4);
    const length = h1 >>> 20;
    if ((dvsec.readUInt32LE(0) & 0xffff) !== 0x23 ||
        (h1 & 0xffff) !== 0x1e98 || ((h1 >>> 16) & 15) !== 2 ||
        dvsec.readUInt16LE(8) !== 7 || length !== 0x20 ||
        length > dvsec.length) throw new Error('unsupported Flex Bus DVSEC');
    const names = ['cache', 'io', 'mem'];
    const protocols = offset => names.filter((_, bit) =>
        dvsec.readUInt16LE(offset) & (1 << bit));
    return {
        supported: protocols(0x0a),
        control: protocols(0x0c),
        reported: protocols(0x0e),
        memoryAccess: 'not_tested'
    };
}
```

이 함수는 장치 유형을 자동 판정하지 않습니다. Root Port에도 같은 DVSEC과 프로토콜 비트가 있기 때문입니다. Type 1/2/3 표는 끝단 장치의 역할을 분류한 것이며, 포트 비트 조합에 바로 유형 번호를 붙이면 안 됩니다.

## QEMU의 두 포트에서 확인하기

저장소 루트에서 아래 명령을 실행합니다. Node.js와 `qemu-system-x86_64`, 로컬 유닉스 소켓을 만들 권한이 필요합니다. 수집기는 디스크·네트워크 없는 q35 CXL 모델을 만들고, 펌웨어의 PCI 열거 뒤 가상 CPU를 멈춰 설정 공간을 읽습니다. [QEMU CXL 문서](https://www.qemu.org/docs/master/system/devices/cxl.html)는 이 모델이 실제 일관성 프로토콜을 에뮬레이션하지 않는다고 설명합니다.

```bash
MODERN_CXL_WORK=/tmp/modern-cxl \
node scripts/verify-modern-recipes-pcie-cxl.mjs --capture
```

원본 설정 공간, QEMU 인수, 분류 결과는 작업 폴더에 저장합니다. 같은 수집 경로를 쓰는 `verify-cxl-security-inventory.mjs`를 내부에서 호출하며, 이 글은 그 덤프의 Flex Bus DVSEC을 위 함수로 읽습니다. 장치 설정이나 IDE 키를 쓰는 절차는 없습니다.

이 구성에서 얻은 값은 다음과 같습니다. `cap/ctl/sta`는 각각 Capability·Control·Status의 전체 16비트 원본 값이며, 프로토콜 해석에는 하위 3비트만 사용합니다.

| 포트·PCI 주소 | DVSEC 위치 | cap / ctl / sta | 해석한 지원 / 제어 / 보고값 |
|---|---|---|---|
| Root Port `0c:00.0` | `188h` | `0026h / 0002h / 0006h` | io+mem / io / io+mem |
| Type 3 `0d:00.0` | `170h` | `0026h / 0002h / 0026h` | io+mem / io / io+mem |

예를 들어 `0026h & 0007h = 0006h`입니다. 비트 1과 2가 켜져 있어 io와 mem을 뜻하고, 비트 0은 꺼져 있어 cache 지원은 없습니다. 상위의 비트 5(pciutils의 이름은 68B Flit and VH)는 이 프로토콜 마스크에 포함하지 않습니다. Root Port의 Status만 비트 5가 꺼진 것은 QEMU의 `cxl-rp`가 기본으로 256B Flit 모드(`x-256b-flit=on`)로, `cxl-type3`은 68B 모드로 설정되기 때문입니다. PCI 주소와 DVSEC 위치는 이 실행의 값이며 수집기는 연결된 목록을 따라 실제 위치를 찾습니다.

두 포트의 지원 비트는 모두 io+mem이지만, Root Port를 Type 3 장치라고 부르지는 않습니다. `mem0`가 Type 3인 것은 이 실습에서 `cxl-type3` 모델로 구성한 끝단 장치이기 때문입니다. 또한 Control의 mem이 0인데 Status의 mem이 1인 관측을 같은 값으로 덮어쓰지 않습니다. QEMU 보고값은 실제 링크 트레이닝을 거친 결과나 호스트 메모리 읽기 성공의 증거가 아닙니다.

스크립트는 Type 1/2/3 지원 조합의 합성 입력, Control과 Status가 다른 입력, 잘못된 Vendor·ID·Revision·길이도 검사합니다. 합성 입력은 분류기 동작을 확인하기 위한 자료이며 실제 Type 1·2 장치를 실행한 결과는 아닙니다.

## Linux 메모리로 쓰기 전에 남은 단계

PCI 설정 공간에서 CXL 지원을 발견한 뒤에는 플랫폼과 운영체제의 메모리 구성이 이어져야 합니다. CEDT(CXL Early Discovery Table)는 ACPI(Advanced Configuration and Power Interface)의 CXL 발견 표입니다. QEMU가 제공하는 호스트 브리지와 메모리 창도 이 경로로 전달됩니다([QEMU CXL 시스템 구성요소](https://www.qemu.org/docs/master/system/devices/cxl.html#cxl-system-components)).

| 관측 | 아직 확인해야 할 것 |
|---|---|
| PCI 장치와 CXL DVSEC 발견 | 호스트 포트·펌웨어·커널이 필요한 CXL 구성을 지원하는가? |
| 포트 Status의 mem 표시 | 호스트 주소에서 장치 메모리까지 매핑이 구성됐는가? |
| 커널의 memdev 등록 | 영역 구성·주소 변환·실제 접근까지 성공했는가? |
| 메모리 영역 구성 | 애플리케이션의 접근·수명·성능 요구에 맞는가? |

커널이 PCI·CXL 드라이버를 통해 sysfs 항목을 만들고, `cxl-cli`는 그 정보를 읽는 도구입니다. 아래는 Linux 환경에서 이어 사용할 조회 명령이며 이번 디스크 없는 관측에서는 실행하지 않았습니다. `CXL_BDF` 환경 변수에 조사할 실제 PCI 주소를 지정하고 실행합니다.

```bash
lspci -nn -vvv -s "$CXL_BDF"
ls /sys/bus/cxl/devices/
cxl list -M
```

`memdev`는 커널에 등록된 메모리 장치, 메모리 영역(region)은 호스트가 접근하도록 구성하는 주소 구간입니다. 장치가 목록에 나타났다는 사실과 그 영역에서 데이터가 읽힌다는 사실을 나눠 기록합니다. 커널·펌웨어 준비와 영역 구성은 [11-16 QEMU CXL 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)에서 이어집니다.

## 다음 글과 관련 항목

다음은 [11-16 QEMU CXL Type 3 에뮬레이션](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)입니다. 이 글에서 분리한 포트 지원 정보를 바탕으로 Linux 게스트 환경과 메모리 구성 단계를 확인합니다.

- [11-03 PCIe BAR 매핑](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 설정 공간과 메모리 매핑 레지스터의 차이를 다시 확인합니다.
- [11-17 Linux CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) — PCI 발견 뒤 드라이버·장치·영역 등록 중 어디서 실패했는지 좁힙니다.
- [CXL Ch 1 위치와 세대](/blog/embedded/hardware/cxl/chapter01-cxl-position) — 세대별 변화와 Flex Bus 구조를 더 자세히 읽습니다.
