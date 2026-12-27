---
title: "CXL TEE 확장 — PCI TSM 관측과 보안 상태의 경계"
slug: "embedded/embedded-security/chapter13-cxl-tee"
date: 2026-06-17T09:03:00
description: "Linux v7.0 PCI TSM의 connect·bound를 읽어 연결 이름과 실제 운용 상태를 구분하고, 파일 없음·빈 값·읽기 오류를 보존하는 수집기로 CXL TSP까지 추론할 수 없는 경계를 확인합니다."
series: "Embedded Security"
seriesOrder: 13
tags: [cxl, tdisp, confidential-computing, arm-cca, sev-tio, tvm]
draft: false
topics: ["embedded"]
---

[SPDM 인증 흐름](/blog/embedded/embedded-security/chapter12-spdm-cma)에서는 장치가 제시한 신원·측정값과 호스트의 수락 정책을 구분했습니다. 인증한 장치를 가상 머신에 붙일 때는 설정과 접근 경로도 보호해야 합니다. 호스트를 신뢰하지 않는 모델에서 호스트가 장치 설정이나 메모리 접근 경로를 바꿀 수 있다면, 앞서 확인한 신원만으로 가상 머신의 데이터를 보호했다고 판단할 수 없기 때문입니다.

이번 장의 질문은 **Linux에서 장치의 연결 이름을 읽었을 때 어디까지 확인했다고 말할 수 있는가**입니다. PCI TSM의 읽기 결과를 수집하고, 이름이 보이는 경우·빈 값·파일 없음·읽기 오류를 구분합니다. CXL 메모리의 보안 상태와 그 조회 메시지는 [CXL 3.1 보안 편](/blog/embedded/hardware/cxl/chapter14-security)에 맡기고, 이 장은 소프트웨어 관측을 그 상태의 증거로 오인하지 않는 데 집중합니다.

## 실행 환경과 장치 관리자의 역할을 나눕니다

TEE(Trusted Execution Environment)는 외부 소프트웨어와 분리해 보호하는 신뢰 실행 환경입니다. TVM(Trusted Virtual Machine)은 이 문맥에서 보호 대상으로 삼는 신뢰 가상 머신입니다. CPU 안의 격리를 다룬 [OP-TEE 편](/blog/embedded/embedded-security/chapter05-tee)과 달리, 여기서는 가상 머신이 쓰는 외부 장치까지 경계를 확장할 때 필요한 관측을 봅니다.

TDISP(TEE Device Interface Security Protocol)는 PCI-SIG가 정의한 PCIe 장치 인터페이스 보안 프로토콜입니다. Linux의 TSM(TEE Security Manager)은 플랫폼 쪽 보안 관리자입니다. CXL의 TSP(TEE Security Protocol)는 메모리 장치 쪽의 신뢰 경계를 다루며 TDISP와 별개입니다. 이 역할들을 하나의 ‘TEE 지원’ 표시로 합치면, 장치를 찾았다는 사실이 메모리까지 보호된다는 주장으로 바뀝니다.

[Linux v7.0 PCI sysfs ABI](https://github.com/torvalds/linux/blob/v7.0/Documentation/ABI/testing/sysfs-bus-pci)를 이 장의 소프트웨어 기준으로 삼습니다. sysfs는 커널이 장치 정보를 파일 형태로 제공하는 인터페이스입니다. 같은 이름의 파일이라도 다른 커널·플랫폼은 지원 범위와 나타나는 시점을 다시 확인해야 합니다.

| 관측 위치 | 확인하는 대상 |
| --- | --- |
| `/sys/class/tsm/` | 등록된 플랫폼 보안 관리자 |
| PCI 장치의 `tsm/` | 해당 기능에 제공된 TSM 인터페이스 |
| `tsm/connect` | 연결된 TSM 이름 또는 빈 값 |
| `tsm/bound` | bind 후 표시되는 TSM 이름 또는 빈 값 |

ABI는 `tsm/`이 장치의 인증·인터페이스 보안 지원과 플랫폼 수락 조건에 따라 동적으로 나타난다고 설명합니다. 클래스 장치가 나타나기 전의 디렉터리 부재를 영구 미지원으로 판정하지 않습니다. 클래스 목록 자체도 장치의 할당 성공이나 개별 보안 상태를 보여 주는 값은 아닙니다.

## bound의 이름에서 RUN을 역으로 알아낼 수는 없습니다

`connect`를 읽으면 연결된 TSM 이름을 얻습니다. 연결 수립은 보통 SPDM 보안 세션을 포함하고 PCIe IDE 수립을 포함할 수도 있다고 ABI가 설명합니다. IDE(Integrity and Data Encryption)는 링크 트래픽 보호이고, 이름을 읽는 이 인터페이스가 인증 측정 정책이나 모든 링크 상태를 함께 반환하는 것은 아닙니다.

`bound`는 connect와 bind 성공 뒤 TDISP의 LOCKED·RUN·ERROR 중 하나인 상태에서 이름을 보여 줍니다. 따라서 **같은 `tsm0` 문자열이 세 상태에서 모두 가능**합니다. ERROR도 여기에 포함되므로, 비어 있지 않다는 검사만으로 RUN이라고 출력하는 도구는 관측에 없는 정보를 만들어 냅니다.

![TDISP의 LOCKED·RUN·ERROR 세 상태가 모두 bound 이름 tsm0로 관측될 수 있어 그 이름만으로 상태를 하나로 결정할 수 없다는 관계](/images/blog/embedded-security/diagrams/ch13-bound-observation.svg)

그림은 상태 전이도가 아니라 상태와 읽기 값의 대응입니다. 세 상태가 같은 값으로 모이므로, 읽기 값을 얻은 뒤 어느 상태였는지 하나로 되돌릴 수 없습니다. 빈 값도 별도의 관측이며, 파일이 없거나 읽기에 실패한 것과 같게 처리하지 않습니다.

실제 bind는 장치 할당을 처리하는 VFIO(Virtual Function I/O)·IOMMUFD 경로가 시작합니다. [VFIO 문서](https://github.com/torvalds/linux/blob/v7.0/Documentation/driver-api/vfio.rst)는 장치 접근을 사용자 공간에 제공하는 프레임워크를 설명하고, [IOMMUFD 문서](https://github.com/torvalds/linux/blob/v7.0/Documentation/userspace-api/iommufd.rst)는 IOMMU(Input/Output Memory Management Unit)의 주소 변환을 파일 디스크립터로 관리하는 API를 설명합니다. IOMMUFD는 여기서 그 사용자 인터페이스의 이름입니다. `connect`에 쓰는 동작과 VM에 장치를 할당하는 bind를 같은 조작으로 보지 않습니다.

## 관측 결과를 잃지 않고 분류합니다

다음 `tsm-view.mjs`는 보안 프로토콜 구현이 아니라 **파일 관측의 분류기**입니다. 입력의 `sysfs`·`function`·`interface`는 디렉터리 관측이고, `connect`·`bound`는 파일 관측입니다. 디렉터리의 `present`는 존재, 파일의 `name`은 읽은 이름, `empty`는 성공적으로 읽은 빈 값을 뜻합니다. `missing`과 `error`는 각각 경로 부재와 읽기 오류입니다.

결과의 `stage`는 이 도구가 붙인 관측 분류 이름이며 커널이나 TDISP의 상태 이름이 아닙니다. 모든 결과에 실제 TDISP 상태·CXL TSP 상태·작업 실행은 확인하지 못했다는 값을 남깁니다. 입력 기록에 임의의 RUN 라벨이 있어도 이 분류기는 그것을 보안 상태의 증거로 쓰지 않습니다.

```js title="tsm-view.mjs"
export function viewTsm(s) {
  const dirs = [s.sysfs, s.function, s.interface];
  const attrs = [s.connect, s.bound];
  if (dirs.some(v => !v || !['present', 'missing', 'error'].includes(v.kind)) ||
      attrs.some(v => !v || !['name', 'empty', 'missing', 'error'].includes(v.kind)))
    throw new TypeError('invalid observation');
  for (const v of attrs) {
    if (v.kind === 'name' &&
        (typeof v.value !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(v.value)))
      throw new TypeError('invalid TSM name');
  }
  let stage;
  if ([...dirs, ...attrs].some(v => v.kind === 'error')) stage = 'read_error';
  else if (s.sysfs.kind === 'missing') stage = 'sysfs_not_observed';
  else if (s.function.kind === 'missing') stage = 'function_not_observed';
  else if (s.interface.kind === 'missing') stage = 'interface_not_observed';
  else if (attrs.some(v => v.kind === 'missing')) stage = 'partial_attributes';
  else if (s.bound.kind === 'name') {
    stage = s.connect.kind === 'name' && s.connect.value === s.bound.value
      ? 'bound_name_observed' : 'inconsistent_snapshot';
  } else stage = s.connect.kind === 'name' ? 'connected_name_observed' : 'empty_names';
  return {stage, tdispState: 'not_determined', tspState: 'not_observed',
          workload: 'not_observed'};
}
```

두 이름이 다르거나 `bound`만 채워진 경우에는 `inconsistent_snapshot`으로 기록합니다. 관측 도중 연결이 바뀌었을 수도 있고 원인을 별도로 조사해야 할 수도 있습니다. 이 경우 임의로 한 이름을 골라 성공 판정을 내리지 않습니다.

다음 `tsm-read.mjs`는 Node.js에서 위 분류기에 넣을 기록을 만듭니다. 디렉터리를 확인하고 두 파일을 읽을 뿐이며, `connect`·`disconnect`에 쓰지 않습니다. `ENOENT`는 경로가 없다는 오류이고 그 밖의 접근 거부·입출력 오류는 `error`와 원래 오류 코드로 보존합니다. 잘못된 주소를 경로에 넣지 않도록 PCI 주소 형식도 먼저 검사합니다.

```js title="tsm-read.mjs"
import {stat, readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {viewTsm} from './tsm-view.mjs';

async function directory(path) {
  try {
    return (await stat(path)).isDirectory()
      ? {kind: 'present'} : {kind: 'error', code: 'ENOTDIR'};
  } catch (e) {
    return e.code === 'ENOENT' ? {kind: 'missing'} : {kind: 'error', code: e.code};
  }
}
async function name(path) {
  try {
    const value = (await readFile(path, 'utf8')).trim();
    if (value === '') return {kind: 'empty'};
    return /^[A-Za-z0-9_.-]+$/.test(value)
      ? {kind: 'name', value} : {kind: 'error', code: 'INVALID_TEXT'};
  } catch (e) {
    return e.code === 'ENOENT' ? {kind: 'missing'} : {kind: 'error', code: e.code};
  }
}
export async function readTsm(root, bdf) {
  if (!/^[\da-f]{4}:[\da-f]{2}:[01][\da-f]\.[0-7]$/i.test(bdf))
    throw new RangeError('invalid PCI address');
  bdf = bdf.toLowerCase();
  const started = new Date().toISOString();
  const device = join(root, 'bus/pci/devices', bdf);
  const s = {sysfs: await directory(root), function: await directory(device),
    interface: await directory(join(device, 'tsm')),
    connect: await name(join(device, 'tsm/connect')),
    bound: await name(join(device, 'tsm/bound'))};
  let managers;
  try { managers = {kind: 'present', names: (await readdir(join(root, 'class/tsm'))).sort()}; }
  catch (e) { managers = e.code === 'ENOENT' ? {kind: 'missing'} : {kind: 'error', code: e.code}; }
  return {root, bdf, started, ended: new Date().toISOString(), atomic: false,
    managers, observations: s, interpretation: viewTsm(s)};
}
```

`bdf`는 PCI의 도메인·버스·장치·기능을 가리키는 주소 문자열이며 예를 들면 `0000:5e:00.0`입니다. 수집은 여러 파일을 순서대로 읽으므로 원자적 스냅샷이 아닙니다. `started`·`ended`와 `atomic: false`를 함께 남기며, 이름이 일치한 경우에도 그 사이에 상태가 바뀌지 않았다는 보장으로 해석하지 않습니다. 클래스 목록의 읽기 오류 역시 `managers`에 별도로 남습니다.

## 같은 이름의 반례와 파일 오류를 재현합니다

저장소 루트에서 다음 명령을 실행합니다. Node.js가 필요하며, 검증기는 본문의 두 모듈을 그대로 추출합니다. **임시 디렉터리에 만든 파일은 sysfs 모양의 합성 입력**이며, TSM 장치나 보안 세션을 실행한 결과가 아닙니다.

```bash
node scripts/verify-security-pci-tsm.mjs
```

핵심 반례는 LOCKED·RUN·ERROR라는 외부 라벨을 붙인 세 입력입니다. 세 입력의 실제 파일 내용은 모두 `connect=tsm0`, `bound=tsm0`입니다. 분류기는 아래와 같은 결과를 세 번 반환해야 하며, 외부 라벨은 시험 설명일 뿐 커널에서 읽은 값이 아닙니다.

```json
{
  "stage": "bound_name_observed",
  "tdispState": "not_determined",
  "tspState": "not_observed",
  "workload": "not_observed"
}
```

| 입력 상황 | 이 도구의 결과 |
| --- | --- |
| 두 파일을 읽었고 모두 빈 값 | `empty_names` |
| connect 이름만 있고 bound는 빈 값 | `connected_name_observed` |
| connect는 있으나 bound 파일은 없음 | `partial_attributes` |
| 이름이 서로 다르거나 bound만 채워짐 | `inconsistent_snapshot` |
| 읽기 권한 부족·파일 대신 디렉터리·잘못된 텍스트 | `read_error` |
| TSM 인터페이스 디렉터리가 없음 | `interface_not_observed` |

같은 이름의 세 입력 외에, 이 검사는 빈 값과 부재를 바꿔 넣었을 때 결과도 바뀌는지 확인합니다. 오류를 빈 값으로 숨기는 구현이라면 권한 부족 시험에서 잘못된 분류가 나오게 됩니다. 모든 합성 사례의 입력·분류 결과와 추출 소스 해시는 작업 폴더의 `report.json`에 남습니다.

실제 Linux 시스템에서 읽을 때는 해당 장치 주소를 확인한 뒤 아래처럼 실행합니다. 주소는 예시입니다. `--capture`는 `/sys`를 읽고 관측 JSON을 출력하며, 프로세스가 정상 종료했다는 사실 자체는 보안 검증 성공이 아닙니다. `/sys`나 대상 장치가 없는 환경도 그 부재를 기록합니다.

```bash
node scripts/verify-security-pci-tsm.mjs --capture 0000:5e:00.0
```

이번 실행 검증의 대상은 파일 수집·분류와 그 반례입니다. 실제 플랫폼의 장치 인증·연결·TVM 할당·IDE 활성화·TSP 잠금이나 오류 복구는 실행하지 않았습니다.

## CXL 메모리 보호에는 다른 증거가 필요합니다

PCI TSM 이름을 얻었다고 CXL 메모리의 TSP 상태가 정해지지는 않습니다. CXL 컨소시엄의 [CXL 3.1 백서](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_3.1-White-Paper_FINAL.pdf)는 TSP를 호스트에 직접 연결된(direct attached) CXL 메모리 확장 장치를 TVM의 신뢰 경계에 넣는 프로토콜로 소개합니다. 이 설명을 스위치 뒤 장치나 여러 호스트가 공유하는 메모리까지 넓혀 읽지 않습니다.

TSP에는 PCI TSM의 연결 이름과 별개인 상태가 있습니다. DMTF가 공개한 [libspdm 3.8.0의 `cxl_tsp.h`](https://github.com/DMTF/libspdm/blob/3.8.0/include/industry_standard/cxl_tsp.h#L256-L265)는 설정 조회 응답에 `current_tsp_state` 필드를 두고, 값으로 `CONFIG_UNLOCKED`·`CONFIG_LOCKED`·`ERROR` 세 상태를 정의합니다. 상태를 읽는 메시지·적용 범위·지원 정보와 실제 링크 보호의 구분은 [Ch 14: CXL 3.1 보안 — 지원 정보와 보호 상태 구분](/blog/embedded/hardware/cxl/chapter14-security)에서 이어 읽을 수 있습니다. Linux의 `bound=tsm0`는 이 세 상태를 읽어 주는 인터페이스가 아닙니다.

장치를 재할당하려면 관측 파일의 이름 외에, 어떤 장치·설정·가상 머신에 관한 기록인지와 플랫폼의 실제 운용 상태, 메모리 정리 완료 증거가 필요합니다. 어떤 항목이 비어 있거나 읽히지 않으면 이유를 보존하고, 그 빈칸을 ‘미지원’이나 ‘검증 성공’으로 채우지 않습니다.

## 시리즈를 마치며

이 시리즈의 증거는 서로 다른 질문에 답합니다. 부팅에서 신뢰한 코드는 장치의 현재 펌웨어 측정값과 다르고, 장치 인증은 링크의 현재 보호 상태와 다릅니다. 이번 장의 파일 이름 관측도 VM의 작업 실행이나 CXL 메모리 보호 상태와 구분해야 합니다. 필요한 관측이 빠졌을 때 그 사실을 남기는 것이 다음 검증으로 넘어가는 출발점입니다.

- [임베디드 보안 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 어떤 주체를 신뢰하고 어떤 자산을 보호할지 먼저 정합니다.
- [PCIe·CXL IDE 분석](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — 세션 연결 이름과 별개로 링크 트래픽 보호를 확인할 항목을 읽습니다.
- [Linux CXL 드라이버 분석](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) — CXL 장치가 커널에 나타나는 경로와 보안 프로토콜 관측의 차이를 이어 봅니다.
