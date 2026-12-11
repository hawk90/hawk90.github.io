---
title: "NPU 구성 비교 — Vela의 MAC 수·메모리 추정 읽기"
slug: "embedded/modern-recipes/part12-03-npu-architecture"
date: 2026-04-21T09:01:00
description: "Vela 5.2.0으로 같은 Ethos-U55 모델의 MAC 구성과 플래시 조건을 따로 바꾸고, 단계별 최댓값과 전체 합으로 사이클 추정을 검산합니다."
series: "Modern Embedded Recipes"
seriesOrder: 139
tags: [recipes, edge-ai, npu, ethos, hexagon]
topics: ["embedded"]
---

## 한 줄 요약

**MAC 수를 네 배로 늘려도 전체 추정 사이클은 약 1.53배만 개선됐습니다.** 같은 모델의 메모리 접근과 연산이 단계마다 다른 비율로 겹치기 때문입니다. 이 글은 Arm Ethos-U55를 대상으로 컴파일러 보고서를 검산하고, 어떤 조건을 고정해야 비교가 성립하는지 보입니다.

앞 [추론 파이프라인 측정 편](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)에서는 전처리·추론·후처리의 시간을 나눴습니다. 여기서는 그중 추론 단계에 넣을 NPU(Neural Processing Unit, 신경망 처리 장치) 구성을 고르기 전에 읽는 **컴파일러 내부 추정치**를 다룹니다. 보드 지연 시간·전력·정확도 순위는 이 값으로 결정하지 않습니다.

## MAC 수와 데이터 공급을 함께 봅니다

MAC(Multiply-Accumulate)은 두 값을 곱해 누적하는 연산입니다. 처리할 곱셈이 많아도 입력과 가중치가 제때 도착하지 않으면 연산기를 모두 쓰지 못합니다. 같은 연산량을 처리하는 작업대를 늘려도 다음 재료가 늦으면 완료 시간이 같은 비율로 줄지 않는 것과 같습니다.

[Vela 5.2.0의 구성 정의](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/ethosu/vela/architecture_features.py)에서 U55 이름 끝의 64·128·256은 한 사이클당 MAC 수입니다. 실제 배치·연산 형태와 스케줄에 따라 사용률이 달라지므로, 숫자를 특정 정사각형 격자의 가로·세로 길이로 해석하지 않습니다. MAC에서 최대 연산량을 구하는 식은 [추론 장치 선택 편](/blog/embedded/modern-recipes/part12-01-edge-inference)에 맡깁니다.

메모리 비교에도 경계가 필요합니다. 이 글은 [동봉 `vela.ini`](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/ethosu/config_files/Arm/vela.ini)의 `Ethos_U55_High_End_Embedded`와 `Shared_Sram`을 명시합니다. SRAM(Static Random-Access Memory)은 중간 결과를 두는 작업 메모리이고, 여기서 선택한 외부 플래시는 상수 데이터를 두는 영역입니다. `Shared_Sram`은 SRAM을 호스트 소프트웨어와 공유하는 배치 모드이지, CPU와 NPU가 동시에 접근해도 충돌·대기 시간이 없다는 보장이 아닙니다.

![Shared_Sram 구성에서 외부 플래시의 상수 데이터와 SRAM의 중간 결과가 NPU 연산에 공급되는 개념적 메모리 배치](/images/blog/modern-recipes/diagrams/part12-03-memory-estimate.svg)

그림은 **선택한 메모리 모드의 개념적 배치**입니다. U55 내부 회로나 특정 데이터 흐름을 복원한 그림은 아닙니다. 설정에서 `const_mem_area=Axi1`, `arena_mem_area=Axi0`, `cache_mem_area=Axi0`이고, 이 시스템은 Axi1을 외부 플래시에, Axi0을 SRAM에 연결합니다. 가중치 버퍼도 SRAM을 쓸 수 있으므로 ‘플래시 사용량=가중치만’, ‘SRAM 사용량=중간 결과만’으로 단정하지 않습니다.

## 같은 입력과 설정으로 다시 컴파일합니다

재현하려면 모델과 도구 버전을 먼저 고정합니다. 실행 환경은 macOS 27 arm64, Python 3.15.2, Vela 5.2.0, NumPy 2.5.5, FlatBuffers 25.12.19입니다. 모델은 TFLite Micro의 [고정 커밋에 있는 `person_detect.tflite`](https://github.com/tensorflow/tflite-micro/blob/aeac6f39e5c7475cea20c54e86d41e3a38312546/tensorflow/lite/micro/models/person_detect.tflite)입니다. 입력은 96×96×1 INT8이고, 이 실행의 연산량은 배치당 7,160,196 MAC입니다. INT8은 8비트 부호 있는 정수이며 양자화 식과 모델 변환은 [다음 편](/blog/embedded/modern-recipes/part12-04-quantization)에서 이어집니다.

다음 명령은 별도 가상환경에 버전을 고정해 설치하고 모델을 받습니다. 모델의 전체 SHA-256은 `808cfdfc0cf3a6fa6f6fa26bfa379ea97c16d5db7334637766e39c3408502e9d`이며 아래 저장소 검사기도 이 값이 다르면 중단합니다.

```bash
python3 -m venv /tmp/npu-venv
/tmp/npu-venv/bin/python -m pip install \
  ethos-u-vela==5.2.0 numpy==2.5.5 flatbuffers==25.12.19
curl -fL \
  https://raw.githubusercontent.com/tensorflow/tflite-micro/aeac6f39e5c7475cea20c54e86d41e3a38312546/tensorflow/lite/micro/models/person_detect.tflite \
  -o /tmp/person_detect.tflite
```

먼저 U55의 MAC 수만 바꿉니다. 모델·500 MHz·시스템 설정·메모리 모드·`Performance` 최적화를 고정한 컴파일러 내부의 민감도 비교입니다. 서로 다른 제품의 성능 차이로 읽지 않습니다.

```bash
for mac in 64 128 256; do
  /tmp/npu-venv/bin/vela /tmp/person_detect.tflite \
    --config Arm/vela.ini --accelerator-config ethos-u55-$mac \
    --system-config Ethos_U55_High_End_Embedded \
    --memory-mode Shared_Sram --optimise Performance \
    --verbose-cycle-estimate --verbose-performance --output-dir /tmp/npu-$mac
done
```

| MAC/사이클 | NPU 사이클 | 외부 플래시 접근 | 전체 사이클 | 전체÷500 MHz |
|---|---:|---:|---:|---:|
| 64 | 369,563 | 237,680 | 457,984 | 0.916 ms |
| 128 | 204,284 | 245,728 | 353,931 | 0.708 ms |
| 256 | 127,348 | 233,280 | 299,767 | 0.600 ms |

64→256에서 NPU 사이클은 약 2.90배, 전체는 약 1.53배 개선됐습니다. 외부 플래시 열은 전체에 더하는 추가 비용이 아닙니다. 다음 절에서는 왜 전체에서 NPU를 빼도 독립적인 ‘메모리 소요 시간’을 구할 수 없는지 검산합니다.

## 전체는 단계별 최댓값을 더합니다

[Vela 5.2.0의 Regor 성능 모델](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/ethosu/regor/compiler/network_performance.cpp)은 각 단계의 NPU 사이클과 메모리 접근 사이클 중 최댓값을 전체 사이클로 고릅니다. [집계 구조의 덧셈](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/ethosu/regor/compiler/network_performance.hpp)은 그 단계별 결과를 합합니다. Regor는 이 실행에서 사용한 Vela의 컴파일 엔진입니다. DRAM(Dynamic Random-Access Memory) 열도 형식에 포함되지만 이번 배치에서는 0입니다.

예를 들어 가정한 두 단계의 NPU/메모리가 10/4, 3/12사이클이라면 전체는 `max(10,4)+max(3,12)=22`입니다. 열 합계인 13과 16을 더한 29도, 합계의 최댓값인 16도 아닙니다. 이는 모델을 읽기 위한 작은 산술 예이며 이번 실행 수치가 아닙니다. NPU 열 자체에도 전송 대기를 다루는 계산이 있으므로 순수 MAC 실행 시간으로 바꾸어 읽지 않습니다.

U55-128의 실제 열 합계는 NPU 204,284, SRAM 99,745, 외부 플래시 245,728, 전체 353,931입니다. `전체−NPU=149,647`은 보고된 외부 플래시 245,728과도 다릅니다. 이 차이가 MAC 수와 함께 커졌다는 이유만으로 메모리 전송 자체가 느려졌다고 판단할 수 없는 이유입니다.

다음 `cycle-check.py`는 이 버전의 단계별 CSV와 요약 CSV를 검산하는 파일 전체입니다. CSV는 열 이름이 있는 텍스트 형식입니다. 각 행의 최댓값·열 합계·요약과의 일치를 확인하며, 빠진 값이나 잘못된 값을 0으로 채우지 않습니다.

```python title="cycle-check.py"
import csv
import json
import sys
from pathlib import Path

COLUMNS = dict(zip(
    ["NPU", "SRAM AC", "DRAM AC", "OnFlash AC", "OffFlash AC", "Op Cycles"],
    ["npu", "sram_access", "dram_access", "on_chip_flash_access",
     "off_chip_flash_access", "total"]))

def check(folder):
    folder = Path(folder)
    paths = list(folder.glob("*_summary_*.csv"))
    if len(paths) != 1:
        raise ValueError("expected one summary")
    with paths[0].open(newline="") as f:
        summaries = list(csv.DictReader(f))
    if len(summaries) != 1:
        raise ValueError("expected one network")
    with (folder / "person_detect_per-layer.csv").open(newline="") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise ValueError("empty per-layer report")
    sums = dict.fromkeys(COLUMNS, 0)
    for row in rows:
        values = {k: int(row[k]) for k in COLUMNS}
        if min(values.values()) < 0 or values["Op Cycles"] != max(
                values[k] for k in COLUMNS if k != "Op Cycles"):
            raise ValueError("invalid per-layer cycles")
        for k in sums:
            sums[k] += values[k]
    if any(float(summaries[0]["cycles_" + suffix]) != sums[k]
           for k, suffix in COLUMNS.items()):
        raise ValueError("summary mismatch")
    return {"rows": len(rows), "cycles": sums}

if __name__ == "__main__":
    print(json.dumps(check(sys.argv[1])))
```

예를 들어 `python3 cycle-check.py /tmp/npu-128`의 결과는 85행, 전체 353,931사이클로 요약과 일치합니다. 85는 최적화 후 보고 행 수입니다. 컴파일 로그의 `CPU operators = 0`·`NPU operators = 57`과 세는 대상이 다르므로, 그 차이를 CPU로 보낸 연산자 수로 취급하지 않습니다. [출력 항목 설명](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/PERFORMANCE.md)도 원본 연산자와 내부 연산이 일대일로 대응하지 않음을 설명합니다.

## 플래시 조건 하나만 바꿔 다시 컴파일합니다

MAC 수를 늘려도 전체가 비례해서 줄지 않았으므로, 다음은 데이터 공급 가정을 바꿉니다. U55-128·500 MHz·`Shared_Sram`과 나머지 설정은 같습니다. 다음 `sensitivity.ini`는 동봉 시스템 설정을 상속하고, 외부 플래시 클록 비율만 기준 0.125에서 0.0625/0.25로 바꿉니다. 비율은 모델 안의 설정값이며 실물 보드 설정 변경 명령이 아닙니다.

```ini title="sensitivity.ini"
[System_Config.Ethos_U55_LabSlow]
inherit=System_Config.Ethos_U55_High_End_Embedded
OffChipFlash_clock_scale=0.0625

[System_Config.Ethos_U55_LabFast]
inherit=System_Config.Ethos_U55_High_End_Embedded
OffChipFlash_clock_scale=0.25
```

설정 이름의 `Ethos_U55` 접두사도 유지합니다. [이 버전의 Regor 설정 변환 코드](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/ethosu/regor/regor.cpp)는 시스템 이름이 그 접두사로 시작하는지에 따라 AXI 버스 폭을 선택합니다. AXI(Advanced eXtensible Interface)는 여기서 메모리 접근에 쓰는 버스 인터페이스입니다. 저속 설정의 이름만 `LabSlow`로 줄인 별도 실행에서는 전체가 572,766 대신 350,041사이클로 나왔습니다. 따라서 이름을 바꿔도 같은 조건이라고 가정하지 않으며, 이 민감도 비교에서는 접두사를 고정합니다.

추가 설정을 `--config`로 뒤에 읽고, 바꾼 이름으로 같은 모델을 컴파일합니다.

```bash
for system in Ethos_U55_LabSlow Ethos_U55_LabFast; do
  /tmp/npu-venv/bin/vela /tmp/person_detect.tflite \
    --config Arm/vela.ini --config sensitivity.ini \
    --accelerator-config ethos-u55-128 --system-config $system \
    --memory-mode Shared_Sram --optimise Performance \
    --verbose-cycle-estimate --verbose-performance --output-dir /tmp/npu-$system
done
```

| 외부 플래시 클록 비율 | NPU 사이클 | 외부 플래시 접근 | 전체 사이클 | 전체÷500 MHz |
|---|---:|---:|---:|---:|
| 0.0625 | 205,480 | 497,504 | 572,766 | 1.146 ms |
| 0.125(기준) | 204,284 | 245,728 | 353,931 | 0.708 ms |
| 0.25 | 204,141 | 120,840 | 254,042 | 0.508 ms |

입력으로 바꾼 것은 매개변수 하나지만, 다시 컴파일할 때는 스케줄과 배치도 선택됩니다. 실제 플래시 사용량은 기준 228.265625 KiB에서 저속 조건의 228.296875 KiB로 바뀌었습니다. 따라서 같은 명령열의 전송만 느리게 한 실험이 아니라 **컴파일러 최적화를 포함하는 설정 민감도**입니다. U65 기본값처럼 클록·메모리 모드·시스템을 함께 바꾼 수치에서 SRAM만의 효과를 떼어내는 비교도 하지 않습니다.

## 성공 로그 뒤에 확인할 것

이번 다섯 설정은 컴파일과 CSV 검산에 성공했습니다. 로그의 57개 연산자는 모두 NPU 대상이지만 CPU의 입출력 처리·드라이버 호출이 사라지는 것은 아니며, 다른 모델의 모든 연산자 지원도 보장하지 않습니다. 부분 실행이 있으면 CPU 연산자와 경계 전송을 확인하고 파이프라인 전체를 다시 잽니다.

저장한 모델을 사용하는 다음 저장소 검사는 본문 코드를 추출해 다섯 설정을 다시 실행하고, CSV 최댓값·합계를 검산합니다. 설정 이름을 축약한 진단 실행도 별도로 기록합니다. 추가로 존재하지 않는 구성명과 손상된 모델의 컴파일 실패, CSV의 누락·음수·비수치·합계 불일치가 성공으로 바뀌지 않는지 확인합니다. 로그·모델/설정/본문 해시·생성물은 작업 폴더에 저장합니다.

```bash
VELA=/tmp/npu-venv/bin/vela NPU_PYTHON=/tmp/npu-venv/bin/python \
NPU_MODEL=/tmp/person_detect.tflite NPU_REVIEW_WORK=/tmp/npu-review \
node scripts/verify-modern-recipes-npu.mjs
```

존재하지 않는 구성명은 종료 코드 1로 실패했습니다. 모델을 8바이트로 자른 별도 입력은 스키마 오류 메시지 뒤 `SIGSEGV`(잘못된 메모리 접근 신호)로 종료됐습니다. 이는 정상 오류 반환이 아니므로 신호까지 기록하고, 손상 모델을 안전하게 처리했다는 결과로 계산하지 않습니다.

검산은 컴파일러 보고서의 정합성 확인입니다. 추론 실행·정확도·실물 메모리 경합·전력은 확인하지 않았습니다. [Vela 성능 추정 문서](https://gitlab.arm.com/artificial-intelligence/ethos-u/ethos-u-vela/-/blob/5.2.0/PERFORMANCE.md)는 내부 최적화 판단용 수치로 설명합니다. 이 설정 민감도를 제품 성능 순위로 삼지 않고, 실물에서 측정할 후보와 병목 가설을 고르는 자료로 사용합니다.

## 관련 항목

- [12-02: 추론 파이프라인 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) — 컴파일러 내부 수치를 떠나 입출력을 포함한 실행 시간을 잽니다.
- [12-04: 양자화](/blog/embedded/modern-recipes/part12-04-quantization) — 다음 편입니다. 입력 모델의 INT8 표현과 보정 절차를 다룹니다.
- [12-06: TFLite Micro](/blog/embedded/modern-recipes/part12-06-tflite-micro) — 변환한 모델을 넣는 실행 환경을 읽습니다.
