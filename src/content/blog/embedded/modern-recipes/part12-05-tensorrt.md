---
title: "TensorRT 엔진 만들기 — 빌드·출력 검증·실행 시간 분리"
slug: "embedded/modern-recipes/part12-05-tensorrt"
date: 2026-04-21T09:03:00
description: "TensorRT 10.3에서 ONNX를 엔진으로 저장하고, 동적 입력 범위·참조 출력 비교·실행 시간 측정을 분리한 뒤 C++ 프로그램에서 엔진을 읽어 실행하는 절차를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 141
tags: [recipes, tensorrt, jetson, cuda, onnx]
topics: ["embedded"]
---

## 한 줄 요약

> **"엔진 빌드 성공, 출력 일치, 시간 예산 통과는 서로 다른 시험입니다."** 셋을 따로 실행하고 로그도 따로 남깁니다.

## 어떤 상황에서 쓰나

[양자화 편](/blog/embedded/modern-recipes/part12-04-quantization)에서는 모델의 표현을 바꿨습니다. 이번에는 그 모델을 NVIDIA GPU에서 실행할 엔진으로 만드는 단계입니다. 한 번의 벤치마크 명령에 셋을 섞으면 무엇을 확인했는지 흐려집니다.

Linux 셸과 ONNX 모델의 입력 이름·크기·자료형을 아는 독자를 대상으로 합니다. 예제는 [JetPack 6.2](https://developer.nvidia.com/embedded/jetpack-sdk-62)에 포함된 **TensorRT 10.3**에 맞춥니다. NVIDIA GPU가 없어 아래 엔진을 빌드하거나 실행하지 않았습니다. 명령 옵션은 [10.3의 CLI 구현](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleOptions.cpp), 정밀도 설정은 [같은 버전의 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInfer.h)와 대조한 장치 실행 절차입니다.

## ONNX와 엔진을 따로 보관합니다

ONNX는 신경망의 연산과 가중치를 표현하는 입력이고, 엔진(plan)은 TensorRT 빌더가 고른 실행 방법을 직렬화한 결과물입니다. 배포할 때는 원본 ONNX와 엔진, 빌드 명령, TensorRT 버전, 대상 GPU를 묶어 보관합니다. 모델 파일명만 같아도 가중치가 달라질 수 있으므로 원본의 해시도 기록합니다. 가중치가 `model.onnx.data`로 나뉜 모델이라면([12-07](/blog/embedded/modern-recipes/part12-07-onnx-runtime)) 두 파일의 해시를 모두 남깁니다.

[TensorRT 10.x 호환성 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/version-compatibility.html)에 따르면 기본 엔진은 빌드에 쓴 TensorRT 버전과 장치 종류에서만 호환됩니다. 다른 종류의 장치에서도 돌게 하는 호환 모드가 있지만 JetPack에서는 지원하지 않습니다. 그래서 Jetson용 엔진은 대상 장치에서 빌드합니다.

다음 표처럼 산출물을 나누면 빌드 실패와 실행 실패를 분리할 수 있습니다. 뒤의 명령은 `trtexec`가 PATH에 있고 현재 디렉터리에 `model.onnx`가 있다는 전제입니다. 셸에서 `command -v trtexec`로 경로를 찾지 못하면 설치 위치부터 확인합니다. JetPack 6.2에서는 `dpkg -L libnvinfer-bin`이 설치 경로(`/usr/src/tensorrt/bin/trtexec`)를 보여 줍니다.

| 단계 | 입력 | 남길 결과 |
| --- | --- | --- |
| 모델 고정 | ONNX, 입력 계약, 참조 출력 | 원본 해시, 전처리 규칙, 출력 허용 오차 |
| 엔진 빌드 | 모델, 대상 장치, 빌드 옵션 | `.plan`, 빌드 로그, 패키지 버전 |
| 출력 검증 | 엔진, 고정 시험 입력 | 참조 출력과의 비교 결과 |
| 시간 측정 | 검증을 통과한 엔진 | 실행 로그와 측정 범위 |

## 고정 입력으로 GPU 엔진을 먼저 만듭니다

첫 시도에서는 최적화 옵션보다 입력 계약을 단순하게 둡니다. 아래 기본 예제는 **입력 크기가 고정된 모델**을 전제로 합니다. 동적 크기의 모델은 다음 절의 프로파일을 먼저 지정해야 합니다.

다음 명령은 모델 해시를 기록하고 엔진만 저장합니다. `--skipInference`로 빌드 뒤의 추론 측정을 건너뛰며, `--fp16`을 주지 않은 기준 엔진과 FP16 허용 후보를 서로 다른 파일로 남깁니다. 각 명령 바로 뒤에 `echo $?`가 0인지, `.plan` 파일이 생겼는지 확인합니다. 0이 아니면 로그의 `[E]` 줄부터 읽습니다.

```bash
sha256sum model.onnx > model.sha256
trtexec --onnx=model.onnx --saveEngine=gpu-default.plan \
  --skipInference > build-default.log 2>&1
trtexec --onnx=model.onnx --fp16 --saveEngine=gpu-fp16.plan \
  --skipInference > build-fp16.log 2>&1
```

`--fp16`은 모든 연산이 FP16이라는 보장이 아닙니다. 10.3의 `BuilderFlag::kFP16`은 FP16 계층 선택을 허용하며 FP32 fallback을 둡니다. 기본 엔진도 FP32 연산에 TF32를 쓰는 것을 허용합니다. TF32는 입력의 가수를 10비트로 줄여 곱하고 23비트 가수로 누적하므로, 결과가 FP32와 조금 다를 수 있습니다. 그래서 `gpu-default.plan`을 엄격한 FP32 수치 기준이라고 부르지 않습니다. 수치 기준은 학습 프레임워크 등에서 별도로 확보한 참조 출력입니다.

이 명령은 양자화하지 않은 ONNX를 전제로 합니다. 12-04에서 만든 Q/DQ INT8 모델은 어디를 INT8로 계산할지가 모델 안에 이미 적혀 있으므로, 빌더에게 정밀도를 고르게 하는 `--fp16` 대신 모델의 자료형을 그대로 따르는 `--stronglyTyped`로 빌드합니다. 단, 10.3은 zero-point가 0인 대칭 양자화만 받습니다([10.3 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInfer.h)의 `IQuantizeLayer`). 12-04의 `quantize_static()` 예제를 그대로 쓰면 activation의 zero-point가 0이 아닌 값이 되므로, `extra_options={"ActivationSymmetric": True}`를 더해 다시 만듭니다. 작은 모델로 해 보니 기본 설정에서는 zero-point 7개 중 5개가 0이 아니었고, 이 옵션을 주면 모두 0이었습니다.

두 경로는 섞지 않습니다. [10.3 공식 예제](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/trtexec/README.md#example-6-create-a-strongly-typed-plan-file)는 이 모드와 `--int8`·`--best`의 병용을 허용하지 않고, `--fp16`을 함께 주면 [10.3 CLI](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleOptions.cpp)가 메시지만 남기고 FP16 설정을 끈 채 계속 진행합니다. TensorRT 11.0부터는 strongly typed만 지원하고 `kFP16`·`kINT8` 플래그가 제거됐으므로([11.0.0 release notes](https://docs.nvidia.com/deeplearning/tensorrt/latest/getting-started/release-notes-11/11.0.0.html)), 이 절의 정밀도 설명은 10.x에만 적용합니다.

## 동적 입력은 허용 범위와 이번 입력을 나눕니다

카메라 개수에 따라 배치 크기가 달라지는 모델이라면 엔진이 허용하는 범위가 필요합니다. 최솟값·최적값·최댓값을 지정하는 프로파일과 지금 실행할 크기는 다른 정보입니다. [10.3의 동적 입력 예](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/trtexec/README.md#example-3-running-an-onnx-model-with-full-dimensions-and-dynamic-shapes)가 이 두 설정을 구분합니다.

아래 명령은 입력 텐서 이름이 `input`이고 ONNX 크기가 `[-1, 3, 224, 224]`인 모델만을 위한 예입니다. 배치 범위 1~4, 최적값 1은 예제의 선택이며 모델에서 읽어 낸 실측 최적값이 아닙니다. 다른 입력 이름·공간 크기·추가 입력이 있으면 그 모델의 계약으로 바꿉니다.

```bash
trtexec --onnx=model.onnx \
  --minShapes=input:1x3x224x224 \
  --optShapes=input:1x3x224x224 \
  --maxShapes=input:4x3x224x224 \
  --saveEngine=gpu-dynamic.plan --skipInference > build-dynamic.log 2>&1

trtexec --loadEngine=gpu-dynamic.plan --shapes=input:1x3x224x224 \
  --warmUp=1000 --duration=60 > run-dynamic-b1.log 2>&1
```

프로파일 안의 크기라는 것만으로 애플리케이션이 지원하는 입력이 되는 것은 아닙니다. 전처리와 출력 해석도 그 크기에 맞아야 합니다. 운영할 각 크기로 출력 검증과 시간 측정을 반복하고, 범위 밖 입력은 애플리케이션 진입점에서 거절하도록 설계합니다.

## 랜덤 입력 벤치마크와 출력 검증을 구분합니다

`trtexec`의 기본 입력은 랜덤 데이터입니다. 명령이 실행됐다고 모델 정확도를 검사한 것은 아닙니다. [공식 입력 예](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/trtexec/README.md#description)처럼 텐서별 이진 입력을 제공할 수 있지만, 그 파일을 생성하는 전처리 규칙도 원본 모델과 같아야 합니다.

다음 예는 입력 이름이 `input`인 모델에 `input.bin`을 넣고, 두 엔진의 출력을 각각 저장합니다. 먼저 [ONNX Runtime](/blog/embedded/modern-recipes/part12-07-onnx-runtime)으로 같은 입력의 참조 출력을 만듭니다. 실제로 쓸 때는 난수 대신 전처리를 마친 시험 데이터를 넣습니다. 자료형·요소 수·배치 순서가 모델 입력과 같아야 합니다.

```python title="make_reference.py"
"""Write input.bin and reference.json for one fixed input."""
import json

import numpy as np
import onnxruntime as ort

sess = ort.InferenceSession("model.onnx", providers=["CPUExecutionProvider"])
inp = sess.get_inputs()[0]
x = np.random.default_rng(0).random(inp.shape, dtype=np.float32)  # use a real sample
x.tofile("input.bin")

names = [o.name for o in sess.get_outputs()]
ref = [{"name": name,
        "dimensions": "(" + ", ".join(map(str, out.shape)) + ")",
        "values": out.flatten().tolist()}
       for name, out in zip(names, sess.run(names, {inp.name: x}))]
with open("reference.json", "w") as f:
    json.dump(ref, f)
```

이제 두 엔진에 같은 `input.bin`을 넣습니다.

```bash
for precision in default fp16; do
  trtexec --loadEngine=gpu-$precision.plan --loadInputs=input:input.bin \
    --warmUp=0 --duration=0 --iterations=1 \
    --exportOutput=output-$precision.json > check-$precision.log 2>&1
done
```

`--exportOutput`은 텐서마다 `name`·`dimensions`·`values`를 담은 JSON을 씁니다([10.3 구현](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleReporting.cpp)). `make_reference.py`가 같은 형식으로 저장했으므로 아래 스크립트로 비교할 수 있습니다.

```python title="compare_output.py"
"""Compare two trtexec --exportOutput JSON files: reference, output, abs_tol, rel_tol."""
import json
import sys

ref_path, out_path = sys.argv[1:3]
abs_tol, rel_tol = map(float, sys.argv[3:5])
ref = {t["name"]: t for t in json.load(open(ref_path))}
out = {t["name"]: t for t in json.load(open(out_path))}
if ref.keys() != out.keys():
    sys.exit("output names differ")

ok = True
for name, r in ref.items():
    o = out[name]
    if r["dimensions"] != o["dimensions"] or len(r["values"]) != len(o["values"]):
        sys.exit(f"{name}: shape differs")
    diffs = [abs(a - b) for a, b in zip(r["values"], o["values"])]
    bad = sum(not d <= abs_tol + rel_tol * abs(a) for d, a in zip(diffs, r["values"]))
    print(f"{name}: max abs {max(diffs):.6g}, over tolerance {bad}/{len(diffs)}")
    ok &= bad == 0
sys.exit(0 if ok else 1)
```

```bash
python3 compare_output.py reference.json output-fp16.json 1e-3 1e-3
```

두 스크립트는 작은 합성곱 모델을 ONNX Runtime 1.32.0 CPU로 돌려 확인했습니다. 참조 출력에 최대 0.0005의 오차를 넣은 파일은 종료 코드 0, 네 값 중 두 값을 약 0.05씩 바꾼 파일은 `over tolerance 2/4`와 종료 코드 1이 나왔습니다. `nan`도 통과하지 않습니다. `trtexec` 출력의 `nan`은 JSON 해석에서 실패하고, 참조 파일의 `NaN`은 허용 오차를 넘은 값으로 셉니다. TensorRT 엔진의 출력으로는 아직 확인하지 못했습니다.

허용 오차 `1e-3`은 예시입니다. 실제 값은 모델의 목적에 맞게 시험 전에 정하고, 결과를 본 뒤 통과하도록 늘리지 않습니다. 분류 모델이라면 값의 차이와 함께 최종 라벨이 같은지도 봅니다. 두 엔진이 모두 참조와 어긋나면 입력 파일과 전처리를, FP16 엔진만 어긋나면 정밀도를 먼저 의심합니다. 한 입력으로 경로를 확인한 뒤에는 실제 배포를 대표하는 시험 집합으로 넓힙니다.

## 빌드 시간을 뺀 실행 비용을 비교합니다

엔진 저장과 실행을 나누면 매번 최적화하는 비용을 추론 시간에 섞지 않습니다. 출력 검증이 끝난 고정 크기 엔진에 대해 아래처럼 같은 측정 옵션을 적용합니다. 준비 시간은 ms, 측정 시간은 초이며, 1000 ms·60초는 이 비교를 위한 선택값입니다.

```bash
trtexec --loadEngine=gpu-default.plan --warmUp=1000 --duration=60 \
  > run-default.log 2>&1
trtexec --loadEngine=gpu-fp16.plan --warmUp=1000 --duration=60 \
  > run-fp16.log 2>&1
```

로그에서는 세 값을 구분합니다. 뜻은 [10.3의 출력 정의](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleReporting.cpp)를 따랐습니다.

| 로그 항목 | 뜻 |
| --- | --- |
| `GPU Compute Time` | GPU가 커널을 실행한 시간 |
| `Latency` | 위 시간에 입력 전송(H2D)과 출력 전송(D2H)을 더한 값 |
| `Throughput` | 질의 수를 전체 실행 시간으로 나눈 값 |

셋 다 카메라 입력·전처리·후처리·대기열을 포함하지 않으므로 전체 응답 시간으로 옮겨 적지 않습니다. `--noDataTransfers`를 주면 호스트와 장치 사이 전송이 빠집니다. Jetson 같은 통합 GPU에서는 입출력 버퍼의 메모리 종류까지 바뀌므로, 이 옵션을 준 결과와 위 결과를 나란히 비교하지 않습니다.

처리량을 늘리는 후보로는 같은 엔진에 `--infStreams=2`를 지정해 비교할 수 있습니다. 10.3의 CLI는 이 옵션으로 여러 실행 컨텍스트를 만들어 동시 추론을 시도합니다. 단일 요청 지연과 처리량을 함께 기록하고, 실제 겹침은 [Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight)의 시간선에서 확인합니다.

| 실패 위치 | 먼저 대조할 것 | 다음 행동 |
| --- | --- | --- |
| ONNX 파싱·엔진 빌드 | 입력 이름·차원, 파서 로그, 플러그인 요구 | 실행 시간 비교 전에 모델을 빌드 가능하게 만듭니다. |
| 엔진 로드 | 빌드·실행 장치와 TensorRT 구성 | 대상 장치에서 같은 옵션으로 다시 빌드합니다. |
| 출력 비교 | 입력 이진 파일, 전처리·출력 해석, 정밀도 | 기준 엔진과 후보를 나눠 원인을 찾습니다. |
| 지연·처리량 예산 | 전송 포함 여부, 컨텍스트 수, 전력·온도 | 전체 파이프라인과 엔진 단독 결과를 분리합니다. |

## C++ 프로그램에서 엔진을 만들고 실행합니다

`trtexec`로 출력과 시간을 모두 확인했다면, 제품 코드에서는 C++ API로 같은 일을 합니다. 빌드, 읽기, 실행의 세 조각으로 나눠 봅니다. 먼저 빌드입니다. 다음 함수는 앞의 `trtexec --fp16 --saveEngine`에 해당하고, 입력 크기가 고정된 모델만 다룹니다.

```cpp title="build_engine.cpp"
#include <NvInfer.h>
#include <NvOnnxParser.h>

#include <fstream>
#include <iostream>
#include <memory>

using namespace nvinfer1;

class Logger : public ILogger {
    void log(Severity s, const char *msg) noexcept override {
        if (s <= Severity::kWARNING) std::cerr << msg << "\n";
    }
};

bool build_engine(const char *onnx_path, const char *plan_path) {
    static Logger logger;
    std::unique_ptr<IBuilder> builder{createInferBuilder(logger)};
    if (!builder) return false;
    std::unique_ptr<INetworkDefinition> network{builder->createNetworkV2(0)};
    std::unique_ptr<nvonnxparser::IParser> parser{
        nvonnxparser::createParser(*network, logger)};
    if (!parser->parseFromFile(onnx_path, static_cast<int>(ILogger::Severity::kWARNING)))
        return false;

    std::unique_ptr<IBuilderConfig> config{builder->createBuilderConfig()};
    config->setFlag(BuilderFlag::kFP16);  // same as trtexec --fp16

    std::unique_ptr<IHostMemory> plan{builder->buildSerializedNetwork(*network, *config)};
    if (!plan) return false;
    std::ofstream file(plan_path, std::ios::binary);
    file.write(static_cast<const char *>(plan->data()),
               static_cast<std::streamsize>(plan->size()));
    return file.good();
}
```

두 번째는 읽기입니다. `createInferRuntime(logger)`로 만든 런타임에 `.plan`의 내용을 넘기면 엔진이 복원됩니다([10.3 런타임 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInferRuntime.h)).

```cpp title="load_engine.cpp"
#include <NvInferRuntime.h>

#include <fstream>
#include <iterator>
#include <vector>

// The caller owns the returned engine. nullptr means a missing or incompatible file.
nvinfer1::ICudaEngine *load_engine(nvinfer1::IRuntime &runtime, const char *plan_path) {
    std::ifstream file(plan_path, std::ios::binary);
    std::vector<char> plan{std::istreambuf_iterator<char>(file), {}};
    if (plan.empty()) return nullptr;
    return runtime.deserializeCudaEngine(plan.data(), plan.size());
}
```

마지막은 실행입니다. 엔진은 여러 컨텍스트가 함께 쓰는 실행 계획이고, 한 번의 추론이 쓰는 상태는 실행 컨텍스트(execution context)가 가집니다. CUDA stream은 GPU에 맡긴 일을 넣은 순서대로 처리하는 줄입니다. 프레임 하나에 필요한 컨텍스트, stream, 입출력 버퍼를 한 묶음으로 만듭니다.

```cpp title="infer_slot.cpp"
#include <NvInferRuntime.h>
#include <cuda_runtime_api.h>

#include <cstddef>

// One slot owns everything a frame needs, so two slots never share a buffer.
struct Slot {
    nvinfer1::IExecutionContext *ctx = nullptr;
    cudaStream_t stream = nullptr;
    void *in = nullptr;   // device memory
    void *out = nullptr;  // device memory
};

bool slot_init(Slot &s, nvinfer1::ICudaEngine &engine,
               std::size_t in_bytes, std::size_t out_bytes) {
    s.ctx = engine.createExecutionContext();
    return s.ctx && cudaStreamCreate(&s.stream) == cudaSuccess
        && cudaMalloc(&s.in, in_bytes) == cudaSuccess
        && cudaMalloc(&s.out, out_bytes) == cudaSuccess
        && s.ctx->setTensorAddress("input", s.in)
        && s.ctx->setTensorAddress("output", s.out);
}

// Queues copy-in, inference and copy-out. The result is valid after slot_wait().
bool slot_submit(Slot &s, const void *host_in, std::size_t in_bytes,
                 void *host_out, std::size_t out_bytes) {
    return cudaMemcpyAsync(s.in, host_in, in_bytes,
                           cudaMemcpyHostToDevice, s.stream) == cudaSuccess
        && s.ctx->enqueueV3(s.stream)
        && cudaMemcpyAsync(host_out, s.out, out_bytes,
                           cudaMemcpyDeviceToHost, s.stream) == cudaSuccess;
}

bool slot_wait(Slot &s) {
    return cudaStreamSynchronize(s.stream) == cudaSuccess;
}
```

텐서 이름 `input`·`output`은 모델의 이름으로 바꿉니다. `host_in`과 `host_out`은 `cudaMallocHost()`로 잡은 고정(pinned) 호스트 메모리를 넘깁니다. 일반 `malloc()` 메모리를 넘기면 이름이 Async인 복사도 끝날 때까지 CPU를 붙잡을 수 있어([CUDA 12.6 문서](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-runtime-api/api-sync-behavior.html)), 묶음을 두 개 만들어도 겹쳐 돌지 않을 수 있습니다.

고정 메모리라면 `slot_submit()`은 GPU에 일을 맡기고 바로 돌아옵니다. 그래서 `slot_wait()`가 끝나기 전에는 `host_in`을 고치거나 `host_out`을 읽지 않습니다. 해제 코드는 생략했습니다. 끝낼 때는 `slot_wait()` 뒤에 컨텍스트를 `delete`하고 버퍼와 stream을 `cudaFree()`·`cudaStreamDestroy()`로 돌려줍니다.

처리량을 높이려면 이 묶음을 두 개 만들어 번갈아 씁니다. `--infStreams=2`로 시험한 동시 추론을 코드로 옮긴 모습입니다. 0번 묶음에 프레임을 맡기고, 그것이 도는 동안 1번 묶음에 다음 프레임을 맡깁니다. 0번을 다시 쓸 차례가 오면 0번의 `slot_wait()`부터 부릅니다.

하나의 엔진에서 컨텍스트를 여러 개 만들 수 있지만, 컨텍스트 하나를 두 stream에서 동시에 쓰지는 않습니다. 동적 입력으로 만든 엔진이라면 동시에 쓰는 컨텍스트마다 최적화 프로파일도 따로 있어야 합니다. 앞에서 만든 `gpu-dynamic.plan`은 프로파일이 하나뿐이라 이 방식에 그대로 쓸 수 없습니다.

빌드가 지원하지 않는 연산 때문에 실패하면 그 연산을 플러그인(plugin)으로 직접 구현합니다. 10.3 헤더에서 `IPluginV2` 계열은 폐기 예정(deprecated)이므로 새로 쓴다면 `IPluginV3`를 씁니다.

세 파일은 [10.3 헤더](https://github.com/NVIDIA/TensorRT/tree/release/10.3/include)로 문법과 타입 검사(`-fsyntax-only`)를 통과했습니다. CUDA 헤더는 필요한 함수 선언만 적은 대체 파일을 썼고, 링크와 실행은 하지 않았습니다.

## 정리

- 원본 ONNX의 해시, 빌드 명령, TensorRT 버전, 대상 장치를 엔진과 함께 보관합니다.
- `--fp16`은 FP16을 허용할 뿐이고 기본 엔진도 TF32를 쓸 수 있으므로, 수치 기준은 따로 만든 참조 출력입니다.
- 동적 입력은 허용 범위를 정한 프로파일과 이번에 실행할 크기를 따로 지정합니다.
- 두 엔진 모두 출력을 비교한 뒤에 시간을 잽니다.
- `trtexec`의 `Latency`는 엔진과 전송의 시간이지 전체 응답 시간이 아닙니다.

C++ 프로그램에서는 프레임마다 컨텍스트, stream, 버퍼를 한 묶음으로 두고, 그 묶음의 일이 끝난 뒤에 다시 씁니다. 추론 전용 블록인 DLA(Deep Learning Accelerator)와 공유 메모리는 [Jetson 편](/blog/embedded/modern-recipes/part12-09-jetson)에서 이 엔진을 기준선으로 삼아 다룹니다.

다음 [TFLite Micro 편](/blog/embedded/modern-recipes/part12-06-tflite-micro)은 GPU 엔진 대신 MCU 메모리 예산 안에서 모델을 실행하는 경로를 다룹니다.

## 관련 항목

- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — 모델 표현과 출력 오차를 먼저 검토합니다.
- [12-09: Jetson](/blog/embedded/modern-recipes/part12-09-jetson) — DLA 후보와 전력 모드·공유 DRAM의 차이를 추가합니다.
- [PE 5-08: Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) — 복사와 실행이 겹치는지, 어디서 기다리는지 추적합니다.
