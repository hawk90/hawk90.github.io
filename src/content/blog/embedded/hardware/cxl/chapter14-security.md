---
title: "Ch 14: CXL 3.1 보안 — 지원 정보와 보호 상태 구분"
slug: "embedded/hardware/cxl/chapter14-security"
date: 2026-05-16T09:14:00
description: "CXL.io와 CXL.cachemem의 IDE 지원 정보를 따로 읽고, SPDM 인증·키 설정·TSP 상태와 구별하며 QEMU 포트의 읽기 전용 관측으로 확인합니다."
series: "CXL 4.0 Internals"
seriesOrder: 14
tags: [cxl, ide, spdm, tsp, tdisp]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 메모리 경로의 어느 구간을 믿는가

[Ch 13의 스위치와 패브릭](/blog/embedded/hardware/cxl/chapter13-switching-fabric)은 프로세서 밖의 메모리를 여러 호스트에 연결합니다. 데이터가 물리 링크를 지나면, 그 링크의 보호와 연결된 장치의 신뢰 여부를 각각 확인해야 합니다. 이 장은 **어디의 지원 정보를 읽었고, 어느 보호 상태를 아직 확인하지 않았는지**를 구분하는 방법을 다룹니다.

IDE 설명은 CXL 컨소시엄의 [CXL IDE 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_CXL-IDE-Webinar_FINAL.pdf)와 [질의응답](https://computeexpresslink.org/blog/questions-from-the-compute-express-link-cxl-link-level-integrity-and-data-encryption-webinar-2428/)을, 레지스터 번호는 공개된 펌웨어·커널 헤더를 기준으로 합니다. 시리즈 이름과 별개로 아래 TSP 범위는 [CXL 3.1 백서](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_3.1-White-Paper_FINAL.pdf) 기준입니다. [CXL 3.2 공식 발표](https://computeexpresslink.org/wp-content/uploads/2024/12/CXL_3.2-Spec-Announcement_FINAL-1.pdf)는 TSP 확장을 명시하므로, 3.1의 범위를 후속 버전 전체의 제약으로 옮겨 읽지 않습니다.

## 인증·키 전달·링크 보호는 다른 증거입니다

IDE(Integrity and Data Encryption)는 링크 트래픽을 보호합니다. 반면 SPDM(Security Protocol and Data Model)은 장치 신원·측정값을 확인하고 보안 세션을 수립하는 메시지 규격입니다. 이 둘은 장치 내부 메모리의 소유권이나 실행 환경까지 같은 방식으로 보호하지 않습니다.

| 확인할 대상 | 관련 요소 | 확보할 증거 |
|---|---|---|
| 상대 장치의 신원·측정값 | SPDM | 인증서·측정 정책과 실제 검증 결과 |
| IDE 키 전달 | CXL_IDE_KM | 보호된 SPDM 세션에서의 키 관리 교환 |
| 포트 사이 트래픽 | IDE | 해당 링크 양 끝의 구성·상태와 운용 기록 |
| 신뢰 가상 머신의 메모리 경계 | TSP | 대상 메모리의 설정·잠금·오류 상태 |

웨비나 자료 6쪽은 인증된 키 교환으로 세션을 만들고, 그 세션으로 IDE 키를 감싸 포트에 설정한다고 설명합니다. CXL_IDE_KM은 이 키 관리에 쓰는 별도 메시지이며, DMTF의 [libspdm 3.8.0 `cxl_idekm.h`](https://github.com/DMTF/libspdm/blob/3.8.0/include/industry_standard/cxl_idekm.h#L31-L40)에서 `KEY_PROG`·`K_SET_GO` 같은 메시지 번호를 볼 수 있습니다. **SPDM 세션 키를 그대로 IDE 데이터 키로 읽지 않습니다.** SPDM 메시지 전체 순서는 [Embedded Security의 SPDM 인증 흐름](/blog/embedded/embedded-security/chapter12-spdm-cma)에서 이어 읽을 수 있습니다.

CXL.cachemem IDE는 인접 포트 사이의 점대점 보호입니다. 스위치를 통과하면 루트 포트와 스위치 사이, 스위치와 장치 사이가 서로 다른 키를 쓰므로(질의응답), 각 물리 링크와 스위치 자체를 함께 봅니다. TCB(Trusted Computing Base)는 보호가 성립하려면 신뢰해야 하는 구성 요소 집합이고, 이 경로의 스위치도 그 안에 들어갑니다(웨비나 자료 3쪽). 한 포트의 표시를 경로 전체의 상태로 확대하지 않습니다.

## IDE를 찾는 두 레지스터 영역

CXL.io는 PCIe IDE 정의를 따르고, CXL.cache와 CXL.mem은 CXL.cachemem IDE로 구분합니다(웨비나 자료 7쪽). 두 기능은 서로 독립된 선택 기능이고 링크 양쪽이 모두 지원해야 쓸 수 있습니다(질의응답). 그래서 둘을 같은 레지스터 목록 하나에서 찾으면 잘못된 결론을 내릴 수 있습니다.

| 영역 | 찾는 항목 | 이 장에서 읽는 값 |
|---|---|---|
| PCI 설정 공간의 확장 기능 목록 | PCIe IDE, DOE | 기능 식별자가 목록에 있는가? |
| CXL 구성요소의 capability 배열 | CXL IDE capability 헤더 | 식별자 `0007h`가 있는가? |

DOE(Data Object Exchange)는 PCI 설정 공간에서 메시지를 주고받는 수단입니다. DOE 항목이 있다는 사실만으로 SPDM 인증이 성공했다고 판단하지 않습니다. PCIe IDE의 확장 기능 식별자 `0030h`와 CXL IDE 헤더 식별자 `0007h`도 서로 다른 번호 공간입니다. PCIe의 IDE·DOE 식별자 값은 [pciutils 3.14.0의 헤더 정의](https://github.com/pciutils/pciutils/blob/v3.14.0/lib/header.h)에서도 확인할 수 있습니다. PCIe 쪽 레지스터와 스트림 상태를 자세히 읽는 법은 [PCIe·CXL IDE 분석](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)으로 이어집니다.

CXL 구성요소의 위치는 Register Locator DVSEC(Designated Vendor-Specific Extended Capability)가 알려 줍니다. 여기서 Component Registers 블록과 BAR(Base Address Register)를 찾고, 그 블록의 `1000h` 위치에 있는 CXL.cachemem 기본 capability 배열을 읽습니다. `1000h` 위치와 배열 헤더의 필드는 [Linux v6.12 `drivers/cxl/cxl.h` 29~38행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxl.h#L29-L38)에, IDE의 식별자 `0007h`는 [EDK2 `Cxl20.h` 76행](https://github.com/tianocore/edk2/blob/edk2-stable202505/MdePkg/Include/IndustryStandard/Cxl20.h#L76)에 있습니다. 이 경로를 건너뛰고 PCIe 목록만 읽으면 CXL.cachemem 쪽 확인이 빠집니다.

아래 그림은 같은 포트에서 두 영역을 따로 확인하는 관계입니다. 인증이나 실제 트래픽 보호의 성공 여부는 이 두 목록의 존재만으로 결정되지 않습니다.

![한 포트의 PCI 설정 공간에서 PCIe IDE와 DOE를 읽는 경로와 CXL 구성요소 배열에서 CXL IDE 헤더를 읽는 별도 경로](/images/blog/cxl/diagrams/ch14-capability-domains.svg)

### 0을 읽었다면 먼저 헤더를 검증합니다

메모리 매핑 입출력인 MMIO(Memory-Mapped Input/Output)는 레지스터가 지원하는 접근 폭을 사용해야 합니다. 아래 QEMU 예제는 CXL 구성요소 헤더를 32비트 읽기로 수집합니다. 헤더가 모두 0이거나 길이가 부족하면 ‘IDE 없음’으로 바꾸지 않고 읽기 실패로 거절합니다.

다음 `inventory.mjs`는 이미 수집한 두 영역을 분류하는 전체 파일입니다. Node.js에서 실행하며 두 인수는 바이트 배열인 `Buffer`입니다. `pci`는 PCI 설정 공간의 4,096 B 스냅샷, `component`는 CXL.cachemem 헤더와 뒤따르는 배열입니다. [Buffer의 `readUInt32LE(offset)`](https://nodejs.org/docs/latest-v24.x/api/buffer.html#bufreaduint32leoffset)는 지정 위치의 4바이트를 리틀엔디언 부호 없는 정수로 읽고, `readUInt16LE`는 2바이트를 읽습니다. 이 함수는 인증·키 교환·보호 활성화를 수행하지 않습니다.

```js title="inventory.mjs"
export function inventory(pci, component) {
    if (pci.length !== 4096 || [0, 0xffff].includes(pci.readUInt16LE(0))) {
        throw new Error('invalid PCI snapshot');
    }
    const pciIds = [];
    const seen = new Set();
    for (let off = 0x100; off !== 0;) {
        if ((off & 3) || off < 0x100 || off + 4 > pci.length || seen.has(off)) {
            throw new Error('invalid PCI capability chain');
        }
        seen.add(off);
        const header = pci.readUInt32LE(off);
        if (header === 0) break;
        if (header === 0xffffffff) throw new Error('unreadable PCI capability');
        pciIds.push(header & 0xffff);
        off = header >>> 20;
    }
    if (component.length < 4) throw new Error('short CXL header');
    const header = component.readUInt32LE(0);
    const count = header >>> 24;
    if ((header & 0xffff) !== 1 || ((header >>> 16) & 15) !== 1 ||
        4 * (count + 1) > component.length) {
        throw new Error('invalid CXL capability array');
    }
    const cxlIds = [];
    for (let i = 1; i <= count; ++i) cxlIds.push(component.readUInt32LE(i * 4) & 0xffff);
    return {
        pcieIdeHeader: pciIds.includes(0x30),
        doeHeader: pciIds.includes(0x2e),
        cxlIdeHeader: cxlIds.includes(7),
        protection: 'not_observed',
        pciIds, cxlIds
    };
}
```

포인터 순환·정렬 오류·범위 밖 읽기는 검사 실패로 남깁니다. CXL 배열은 기본 헤더 식별자와 버전, 선언된 길이를 검증한 뒤 해석합니다. `protection`을 `not_observed`로 두는 이유는 목록을 읽었다는 증거와 링크가 보호 중이라는 증거를 분리하기 위해서입니다.

## 디스크 없는 QEMU 모델에서 읽기

다음 명령은 QEMU 11.1.4의 `q35,cxl=on` 모델에 Root Port 하나와 직접 연결된 Type 3 장치 하나를 만듭니다. 운영체제 디스크 없이 펌웨어가 PCI 장치를 열거한 뒤 가상 CPU를 멈추고, QMP(QEMU Machine Protocol)와 QTest로 읽습니다. 설정 파일과 바이너리 덤프, 명령 기록은 작업 폴더에 저장합니다.

```bash
CXL_SECURITY_WORK=/tmp/cxl-security \
node scripts/verify-cxl-security-inventory.mjs --capture
```

수집기는 QEMU가 배정한 BAR와 Register Locator를 대조하고, PCI 설정 공간과 CXL 헤더 배열을 별도로 읽습니다. 실제 장치의 설정 공간이나 호스트 메모리에 접근하지 않으며, IDE 키 설정과 보호 트래픽 교환도 하지 않습니다. 로컬 실행 환경에서 QMP·QTest 소켓을 만들 권한이 필요합니다.

이 구성의 출력은 다음과 같습니다. `false`는 검증된 목록에서 해당 헤더를 찾지 못했다는 뜻입니다.

| 포트 | PCI 주소 | PCIe IDE 헤더 | DOE 헤더 | CXL IDE 헤더 | 보호 상태 |
|---|---|---|---|---|---|
| Root Port `rp0` | `0c:00.0` | `false` | `false` | `false` | `not_observed` |
| Type 3 `mem0` | `0d:00.0` | `false` | `true` | `false` | `not_observed` |

CXL 기본 헤더는 각각 `07110001h`와 `03110001h`입니다. 상위 바이트의 배열 개수는 7개와 3개이며, 두 배열 모두 `0007h`를 포함하지 않습니다. 헤더가 0이라서 기능을 없다고 처리한 결과와 구별할 수 있습니다. PCI 주소와 BAR 배치는 펌웨어·구성에 따라 달라지므로 수집기가 찾은 값을 사용합니다.

이 모델에서 endpoint의 DOE는 보였지만, 두 포트 모두 PCIe IDE 항목과 CXL IDE 헤더는 보이지 않았습니다. 이는 **이 QEMU 버전·장치 구성의 관측**입니다. 실제 장치나 다른 QEMU 버전의 지원 목록으로 일반화하지 않습니다. 이 결과로 SPDM 인증·IDE 키 설정·TSP 잠금에 성공했다고 보고할 수도 없습니다.

### 실패 자료도 같은 분류기로 읽습니다

검사 스크립트는 별도로 만든 작은 합성 입력도 실행합니다. PCIe IDE만 있는 경우, CXL IDE 헤더만 있는 경우, DOE만 있는 경우를 분리해 두 번호 공간을 섞지 않는지 확인합니다. 두 IDE 헤더가 모두 있는 합성 입력에서도 결과는 `protection=not_observed`입니다.

짧은 PCI 자료, capability 포인터 순환·정렬 오류, 읽지 못한 값, 잘못된 CXL 헤더·버전·길이는 모두 거절합니다. 이 시험은 분류기의 경계 처리 확인이며, 합성 입력을 실제 장치의 지원이나 활성 상태로 제시하지 않습니다.

## 활성 상태를 확인하려면 증거를 더 모읍니다

다음 표는 제품을 점검할 때의 관측 질문입니다. 이 장의 수집 결과로 채워지는 것은 기능 목록뿐입니다. 상태가 확인되지 않은 칸을 임의로 성공이나 미지원으로 바꾸지 않습니다.

| 단계 | 확인할 내용 | 위 수집기의 결과만으로 판정 가능한가? |
|---|---|---|
| 지원 정보 | 정확한 영역에서 읽은 capability와 지원 비트 | 헤더 목록만 확인; 나머지는 별도 읽기 |
| 장치 인증 | 신뢰 정책에 맞는 신원·측정값 검증 | 불가 |
| 키 설정 | 각 포트의 키 관리 교환과 구성 결과 | 불가 |
| 링크 보호 | 필요한 방향·스트림의 상태와 오류 처리 | 불가 |
| 가상 머신 메모리 경계 | 대상 메모리 설정과 TSP 상태 | 불가 |

장치에 capability가 있다는 사실, 제어 비트를 설정했다는 사실, 상대 포트와 보호 상태가 맞는다는 사실은 다른 관측입니다. 적용한 스트림과 데이터 경로가 일치하는지, 링크 양 끝을 같은 시점·구성으로 기록했는지도 함께 봅니다. IDE의 암호 방식과 무결성 검사 모드의 세부 규칙은 [IDE 분석 장](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)에 맡깁니다.

## TSP는 메모리의 신뢰 경계를 다룹니다

TEE(Trusted Execution Environment)는 외부 소프트웨어와 분리해 데이터를 보호하는 신뢰 실행 환경이고, TVM(Trusted Virtual Machine)은 그 경계에서 실행하는 신뢰 가상 머신입니다. 데이터가 CXL 메모리에 있으면 장치의 메모리 접근 제어와 상태도 그 경계에 포함해야 합니다.

TSP(TEE Security Protocol)는 CXL 메모리의 이 문제를 다룹니다. PCI-SIG의 TDISP(TEE Device Interface Security Protocol)가 PCIe 장치 인터페이스를 다루는 것과 별개의 프로토콜입니다. [CXL 3.1 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf) 20~21쪽은 TSP를 접근 제어·설정·인증·메모리 암호화·전송 보안으로 나누고, 호스트와 장치 사이의 링크에는 IDE를 함께 그립니다. 링크 보호는 IDE가 맡고, TSP는 그 링크 끝에 있는 메모리까지 경계를 넓힌다고 읽으면 됩니다.

이 절의 범위는 **3.1의 직접 연결 메모리 확장 장치**입니다. CXL 3.1 백서는 TSP의 대상을 호스트에 직접 연결된(direct attached) CXL 메모리 확장 장치로 적고, 웨비나 자료 21쪽은 3.1이 다루는 메모리를 HDM-H(Host-only Coherent Host-managed Device Memory, 호스트만 일관성을 관리하는 장치 메모리)로 표시합니다. 후속 버전의 제품은 해당 버전과 장치의 지원 범위를 다시 확인합니다.

상태는 ‘기능을 지원한다’는 한 비트보다 구체적입니다. 웨비나 자료 21쪽은 장치가 지원하는 보안 기능을 확인하고, 필요한 기능을 켠 뒤, 설정을 잠그는 순서를 제시합니다. 이 순서에 대응하는 메시지와 상태는 DMTF의 [libspdm 3.8.0 `cxl_tsp.h`](https://github.com/DMTF/libspdm/blob/3.8.0/include/industry_standard/cxl_tsp.h)에서 볼 수 있습니다.

| 순서 | 요청 메시지(29~33행) | 응답에서 읽을 것 |
|---|---|---|
| 지원 기능 확인 | `GET_TARGET_CAPABILITIES` | 메모리 암호화·접근 제어의 지원 비트 |
| 필요한 기능 설정 | `SET_TARGET_CONFIGURATION` | 요청을 받아들였는지 |
| 설정 잠금 | `LOCK_TARGET_CONFIGURATION` | 요청을 받아들였는지 |
| 현재 상태 조회 | `GET_TARGET_CONFIGURATION` | 켜진 기능과 `current_tsp_state` |

`current_tsp_state`의 값은 `CONFIG_UNLOCKED`(0), `CONFIG_LOCKED`(1), `ERROR`(2)입니다(263~265행). 지원 비트가 모두 1이어도 이 값이 `CONFIG_LOCKED`가 아니면 설정이 잠겼다고 판단하지 않습니다.

보호가 깨졌을 때의 처리도 링크 쪽에 따로 있습니다. CXL IDE 웨비나 자료 14쪽은 IDE 무결성 오류가 나면 링크를 리셋할 때까지 이후 IDE 트래픽을 모두 버리고, 장치가 내부의 평문을 지우거나 접근을 막아 유출을 방지하며, 리셋 뒤 연결을 다시 수립한다고 설명합니다. 오류 뒤에는 이전에 읽은 상태와 키를 그대로 유효하다고 보지 않습니다.

위 상태는 이번 QEMU 관측에서 실행하지 않았습니다. Linux PCI TSM의 연결 이름 관측과 실제 운용 상태를 구분하는 법은 [CXL TEE 확장](/blog/embedded/embedded-security/chapter13-cxl-tee)에서 이어 읽을 수 있습니다. IDE 링크 보호의 존재만으로 장치 내부 데이터와 TVM의 메모리 소유권까지 확인됐다고 판단하지 않습니다.

## 다음 편과 관련 항목

다음은 [Ch 15 RAS·성능·적합성](/blog/embedded/hardware/cxl/chapter15-ras-performance)입니다. 기능·활성 상태를 나눠 보는 관점을 바탕으로 오류 보고와 운용·검증 자료를 읽습니다.

- [Ch 13 스위칭과 패브릭 관리](/blog/embedded/hardware/cxl/chapter13-switching-fabric) — 데이터 경로에 들어오는 링크와 신뢰할 스위치를 찾습니다.
- [SPDM 인증 흐름](/blog/embedded/embedded-security/chapter12-spdm-cma) — 인증과 측정 메시지를 실제 정책에 연결하는 순서를 읽습니다.
- [PCIe·CXL IDE 분석](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — IDE 스트림·키 전달·무결성 검사 모드를 자세히 비교합니다.
- [CXL TEE 확장](/blog/embedded/embedded-security/chapter13-cxl-tee) — Linux PCI TSM의 connect·bound 읽기와 부재·오류 분류를 재현합니다.

## 시리즈 자료 출처 안내

이 장은 CXL 컨소시엄의 백서·웨비나 자료와 Linux·EDK2·libspdm의 공개 소스만 근거로 삼고, CXL 3.2의 변경 존재는 공식 발표문을 근거로 표시합니다. QEMU 관측은 지원 정보의 읽기 예제이며 실제 보안 프로토콜 실행과 구별합니다. 시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
