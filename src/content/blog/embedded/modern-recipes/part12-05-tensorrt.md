---
title: "TensorRT 엔진 만들기 — 빌드·출력 검증·실행 시간 분리"
slug: "embedded/modern-recipes/part12-05-tensorrt"
date: 2026-04-21T09:03:00
description: "FP16으로 계산하면 오류 없이 0만 나오는 모델을 CPU에서 재현하고, TensorRT 10.3에서 출력 비교와 넘치는 계층 찾기로 어느 엔진을 제품에 넣을지 정한 뒤 C++ 프로그램으로 옮깁니다."
series: "Modern Embedded Recipes"
seriesOrder: 141
tags: [recipes, tensorrt, jetson, cuda, onnx]
topics: ["embedded"]
---

## 한 줄 요약

> **엔진이 빌드되고, 빠르게 돌고, 값도 멀쩡한 숫자로 나오는데 답은 틀릴 수 있습니다.** 실제 전처리를 거친 입력으로 참조 출력과 맞춰 본 엔진만 시간을 잽니다. FP16 엔진만 어긋나면 FP16에 담기지 않는 텐서를 찾아 그 주변 계층만 FP32로 되돌립니다.

## 어떤 상황에서 쓰나

사진을 128개 숫자의 벡터로 바꿔 서로 비교하는 임베딩(embedding) 모델을 Jetson에 올립니다. ONNX 파일로 TensorRT 엔진을 두 개 만들었습니다. 하나는 기본 설정, 하나는 `--fp16`입니다. 둘 다 오류 없이 빌드됐고 벤치마크도 끝까지 돌았습니다. FP16 엔진이 더 빠릅니다. **이 엔진을 제품에 넣어도 될까요?**

이 글은 이 질문을 끝까지 따라갑니다. 엔진을 만들고, 출력을 맞춰 보고, 틀리면 고치고, 그다음에 시간을 잽니다. 뒤에서 만들 작은 모델은 CPU에서 FP16으로 계산하면 오류도 `nan`도 없이 0만 내놓습니다. 실제 엔진도 그런지 가려내는 방법까지 봅니다.

Linux 셸을 쓸 줄 알고 ONNX 모델의 입력 이름·크기·자료형을 아는 독자를 대상으로 합니다. 기준은 [JetPack 6.2](https://developer.nvidia.com/embedded/jetpack-sdk-62)에 든 **TensorRT 10.3**입니다.

- **실행한 것:** Python 스크립트는 모두 Mac의 CPU에서 돌렸습니다(Python 3.14, ONNX Runtime 1.32.0, onnx 1.24.0, onnxconverter-common 1.16.0). FP16의 수 범위를 보여 주는 계산이지 TensorRT의 결과가 아닙니다.
- **실행하지 않은 것:** NVIDIA GPU가 없어 `trtexec` 명령과 C++ 코드는 돌리지 못했습니다. 10.3의 소스, 헤더, 문서와 대조했습니다.

## 엔진 두 개를 만듭니다

ONNX는 신경망의 연산과 가중치를 적은 파일이고, 엔진(plan)은 TensorRT가 특정 GPU에서 실행할 방법을 골라 저장한 파일입니다. [10.x 호환성 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/version-compatibility.html)에 따르면 기본 엔진은 빌드에 쓴 TensorRT 버전과 장치 종류에서만 돌아갑니다. 다른 장치에서도 돌게 하는 호환 모드가 있지만 JetPack에서는 지원하지 않습니다. 그래서 Jetson용 엔진은 그 Jetson에서 빌드합니다.

다음 명령은 모델의 해시를 남기고 엔진 두 개를 저장합니다. 입력 크기가 고정된 모델이 전제입니다. `--skipInference`는 빌드 뒤의 시간 측정을 건너뜁니다. JetPack 6.2에서 `trtexec`는 `/usr/src/tensorrt/bin/trtexec`에 있습니다. PATH에 없으면 `dpkg -L libnvinfer-bin`으로 확인합니다.

```bash
sha256sum model.onnx > model.sha256
trtexec --onnx=model.onnx --saveEngine=gpu-default.plan \
  --skipInference --verbose > build-default.log 2>&1
trtexec --onnx=model.onnx --fp16 --saveEngine=gpu-fp16.plan \
  --skipInference --verbose > build-fp16.log 2>&1
```

각 명령 뒤에 `echo $?`가 0인지, `.plan` 파일이 생겼는지 봅니다. 0이 아니면 로그의 `[E]` 줄부터 읽습니다. 나중에 엔진을 다시 만들 수 있도록 ONNX와 해시, 빌드 명령, TensorRT 버전, 대상 장치를 엔진과 함께 보관합니다. 가중치가 `model.onnx.data`로 나뉜 모델이라면([12-07](/blog/embedded/modern-recipes/part12-07-onnx-runtime)) 두 파일의 해시를 모두 남깁니다.

`--fp16`은 모든 계층을 FP16으로 바꾸라는 뜻이 아닙니다. FP16 구현도 골라도 된다고 허락할 뿐이고, 어느 계층이 FP16이 될지는 빌더가 속도를 재서 정합니다. 기본 엔진도 순수한 FP32가 아닙니다. 10.3은 합성곱과 행렬 곱에 TF32를 쓰는 것을 기본으로 허용합니다. TF32는 곱할 값의 가수를 10비트로 줄이고 FP32로 더하므로 결과가 조금 다를 수 있습니다([정밀도 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/precision-control.html)). 그래서 정답 기준은 두 엔진 어느 쪽도 아니고, 바깥에서 만든 참조 출력입니다.

## 같은 입력으로 참조 출력을 만듭니다

`trtexec`가 끝까지 돌았다는 것은 답이 맞다는 뜻이 아닙니다. 입력 파일을 주지 않으면 `trtexec`는 실수 입력을 -1~1의 난수로 채웁니다([`sampleInference.cpp` 1403행](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleInference.cpp#L1403)). 모델이 0~255 픽셀을 그대로 받는다면, 벤치마크는 실제로 들어올 값을 한 번도 넣어 보지 않은 셈입니다.

이 차이가 무엇을 숨기는지 보려고 작은 임베딩 모델을 만듭니다. 특징 128개를 뽑고, 제곱해서 더한 뒤 제곱근으로 나눠 벡터의 길이를 1로 맞춥니다(L2 정규화). 가중치는 난수이고, 볼 곳은 뒤쪽의 `square`·`sum`·`sqrt`입니다. 아래 스크립트는 `model.onnx`를 새로 씁니다. 자기 모델을 덮어쓰지 않도록 빈 디렉터리에서 실행하고, 장치에서 비교하려면 앞의 빌드 명령도 그 디렉터리에서 다시 돌립니다.

```bash
python3 -m pip install numpy onnx==1.24.0 onnxruntime==1.32.0 onnxconverter-common==1.16.0
```

```python title="make_model.py"
"""Embedding model: 128 features, then L2 normalization. Weights are random."""
import numpy as np
import onnx
from onnx import TensorProto, helper as h, numpy_helper

w = np.random.default_rng(1).normal(0, 0.05, (128, 3, 8, 8)).astype(np.float32)
nodes = [
    h.make_node("Conv", ["input", "w"], ["conv_out"], "conv", strides=[8, 8]),
    h.make_node("Relu", ["conv_out"], ["relu_out"], "relu"),
    h.make_node("GlobalAveragePool", ["relu_out"], ["feat"], "pool"),
    h.make_node("Mul", ["feat", "feat"], ["sq"], "square"),
    h.make_node("ReduceSum", ["sq", "axes"], ["sq_sum"], "sum"),
    h.make_node("Sqrt", ["sq_sum"], ["norm"], "sqrt"),
    h.make_node("Div", ["feat", "norm"], ["output"], "normalize"),
]
graph = h.make_graph(
    nodes, "embedding",
    [h.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 224, 224])],
    [h.make_tensor_value_info("output", TensorProto.FLOAT, [1, 128, 1, 1])],
    [numpy_helper.from_array(w, "w"),
     numpy_helper.from_array(np.array([1], np.int64), "axes")])
model = h.make_model(graph, opset_imports=[h.make_opsetid("", 17)], ir_version=8)
onnx.save(model, "model.onnx")
```

다음 스크립트는 입력 하나와 그 답을 ONNX Runtime으로 만듭니다. 인자는 입력의 크기입니다. `1`이면 0~1, `255`면 0~255의 값이 나옵니다. 실제로 쓸 때는 난수 대신 전처리를 마친 시험 사진을 넣습니다.

```python title="make_reference.py"
"""Write input.bin and reference.json. Usage: make_reference.py <input scale>"""
import json
import sys

import numpy as np
import onnxruntime as ort

def save(path, names, outs):
    tensors = [{"name": n, "dimensions": "(" + ", ".join(map(str, o.shape)) + ")",
                "values": o.flatten().tolist()} for n, o in zip(names, outs)]
    with open(path, "w") as f:
        json.dump(tensors, f)

if __name__ == "__main__":
    sess = ort.InferenceSession("model.onnx", providers=["CPUExecutionProvider"])
    inp = sess.get_inputs()[0]
    x = np.random.default_rng(0).random(inp.shape, dtype=np.float32)
    x *= np.float32(sys.argv[1])            # replace with a real preprocessed sample
    x.tofile("input.bin")
    names = [o.name for o in sess.get_outputs()]
    save("reference.json", names, sess.run(names, {inp.name: x}))
```

`reference.json`은 `trtexec --exportOutput`이 쓰는 것과 같은 형식입니다([`sampleReporting.cpp`](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleReporting.cpp)). 그래서 엔진의 출력을 아래 스크립트로 바로 비교할 수 있습니다. 텐서마다 가장 큰 차이와 허용 오차를 넘은 개수를 찍고, 하나라도 넘으면 종료 코드 1을 냅니다. `nan`도 통과하지 못합니다.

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

장치에서는 두 엔진에 같은 `input.bin`을 넣고 비교합니다. `input`은 모델의 입력 이름입니다.

```bash
for precision in default fp16; do
  trtexec --loadEngine=gpu-$precision.plan --loadInputs=input:input.bin \
    --warmUp=0 --duration=0 --iterations=1 \
    --exportOutput=output-$precision.json > check-$precision.log 2>&1
  python3 compare_output.py reference.json output-$precision.json 1e-3 1e-3
done
```

허용 오차 `1e-3`은 예로 든 값입니다. 모델의 목적에 맞춰 시험 전에 정하고, 결과를 본 뒤 통과하도록 늘리지 않습니다. 분류 모델이라면 값과 함께 최종 라벨도 같은지 봅니다.

## FP16에서는 멀쩡한 숫자로 틀립니다

엔진 대신 CPU에서 같은 모델을 FP16으로 계산해 봅니다. 아래 스크립트는 모델을 FP16으로 바꿔 onnx의 참조 실행기로 돌립니다. 이름을 준 계층은 FP32로 남깁니다.

```python title="fp16_cpu.py"
"""Evaluate model.onnx in FP16 on the CPU. Nodes named in argv[2:] stay in FP32."""
import sys

import numpy as np
import onnx
from onnx.reference import ReferenceEvaluator
from onnxconverter_common.float16 import convert_float_to_float16
from make_reference import save

model = convert_float_to_float16(onnx.load("model.onnx"), keep_io_types=True,
                                 node_block_list=sys.argv[2:])
x = np.fromfile("input.bin", np.float32).reshape(1, 3, 224, 224)
out = ReferenceEvaluator(model).run(["output"], {"input": x})[0]
save(sys.argv[1], ["output"], [out])
print(f"finite {np.isfinite(out).all()}, max abs {np.abs(out).max():.3f}")
```

0~1 입력과 0~255 입력을 차례로 넣습니다. numpy가 내는 overflow 경고는 뺐습니다.

```text
$ python3 make_reference.py 1
$ python3 fp16_cpu.py output-cpu16.json
finite True, max abs 0.335
$ python3 compare_output.py reference.json output-cpu16.json 1e-3 1e-3
output: max abs 0.000175849, over tolerance 0/128
$ python3 make_reference.py 255
$ python3 fp16_cpu.py output-cpu16.json
finite True, max abs 0.000
$ python3 compare_output.py reference.json output-cpu16.json 1e-3 1e-3
output: max abs 0.334659, over tolerance 104/128
```

0~1 입력은 통과했습니다. 0~255 입력에서는 출력 128개가 모두 0입니다. 그런데 104개만 걸린 것은 나머지 24개의 참조값이 0이거나 0.001 이하라, 0과의 차이가 허용 오차 안에 들기 때문입니다. FP16이 담을 수 있는 가장 큰 값은 65,504입니다. 이보다 큰 제곱합은 무한대가 되고, 특징을 무한대로 나누니 0이 됐습니다. **무한대가 중간에서 사라졌으므로 출력에 `inf`나 `nan`이 있는지만 봐서는 못 찾습니다.** `trtexec`의 -1~1 난수로는 넘침 자체가 일어나지 않습니다. 이 모델의 가중치로 상한을 계산하면 제곱합이 7,422를 넘을 수 없기 때문입니다.

TensorRT 문서도 넘치기 쉬운 계층으로 값을 모아 더하는 Reduce와 거듭제곱을 꼽습니다([정확도 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/accuracy-considerations.html), [문제 해결 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/reference/troubleshooting.html)). 다만 실제 엔진에서 이 계층이 FP16으로 도는지는 빌더의 선택에 달렸습니다. CPU에서 넘쳤다면 엔진에서 확인할 후보이고, 판정은 앞 절의 `output-fp16.json` 비교로 합니다.

## 넘치는 계층만 FP32로 되돌립니다

FP16을 통째로 포기하기 전에 어디서 넘쳤는지 찾습니다. 다음 스크립트는 모델을 FP32로 한 번 돌리면서 모든 중간 텐서의 최댓값을 봅니다. 65,504를 넘는 텐서가 있으면 그것을 만들거나 받는 계층의 이름을 찍습니다. GPU 없이 엔진을 빌드하기 전에도 돌려 볼 수 있습니다.

```python title="fp16_risk.py"
"""List tensors that overflow FP16. Usage: fp16_risk.py <onnx> <input.bin>"""
import sys

import numpy as np
import onnx
import onnxruntime as ort

model = onnx.load(sys.argv[1])
names = [n for node in model.graph.node for n in node.output if n]
have = {o.name for o in model.graph.output}
model.graph.output.extend(onnx.ValueInfoProto(name=n) for n in names if n not in have)
sess = ort.InferenceSession(model.SerializeToString(), providers=["CPUExecutionProvider"])
inp = sess.get_inputs()[0]
x = np.fromfile(sys.argv[2], np.float32).reshape(inp.shape)
peak = {n: float(np.abs(v).max()) for n, v in zip(names, sess.run(names, {inp.name: x}))
        if v.dtype == np.float32 and v.size}

over = {n for n, p in peak.items() if not p <= 65504}       # also catches NaN
for n in sorted(peak, key=peak.get, reverse=True)[:3]:
    print(f"{n:8s} {peak[n]:10.1f} {'OVER' if n in over else 'ok'}")
keep = [n.name for n in model.graph.node if over & {*n.input, *n.output}]
print("keep in FP32:", ",".join(f"{k}:fp32" for k in keep) or "none")

# TensorRT splits these nodes into several layers. The values between them are not visible here.
SPLIT = {"ReduceL2", "LpNormalization", "GlobalLpPool", "LpPool", "ReduceLogSumExp"}
print("check by hand:", ",".join(n.name for n in model.graph.node if n.op_type in SPLIT) or "none")
```

```text
$ python3 fp16_risk.py model.onnx input.bin
sq_sum     463677.1 OVER
sq          51930.2 ok
norm          680.9 ok
keep in FP32: sum:fp32,sqrt:fp32
check by hand: none
$ python3 fp16_cpu.py output-mixed.json sum sqrt
finite True, max abs 0.335
$ python3 compare_output.py reference.json output-mixed.json 1e-3 1e-3
output: max abs 0.000154421, over tolerance 0/128
```

넘친 텐서는 `sq_sum` 하나입니다. 이 값을 만드는 `sum`과 받는 `sqrt`만 FP32로 두자 나머지가 FP16이어도 오차가 0.0002 아래로 돌아왔습니다. 제곱값 `sq`도 한계의 79%까지 차 있어 더 밝은 사진에서는 넘을 수 있습니다. 입력 하나로 끝내지 말고 가장 밝은 사진, 가장 어두운 사진처럼 값이 커질 만한 입력을 함께 넣습니다.

### 노드 하나 안에서 넘치면 보이지 않습니다

이 스크립트는 ONNX 노드의 출력만 봅니다. 많은 모델은 L2 정규화를 `ReduceL2` 노드 하나로 적습니다. 위 모델의 `square`·`sum`·`sqrt`를 `ReduceL2` 하나로 바꾸고 같은 0~255 입력을 넣으면 결과가 이렇게 달라집니다.

```text
$ python3 fp16_cpu.py output-cpu16.json
finite True, max abs 0.335
$ python3 compare_output.py reference.json output-cpu16.json 1e-3 1e-3
output: max abs 0.000154421, over tolerance 0/128
$ python3 fp16_risk.py model.onnx input.bin
norm          680.9 ok
conv_out      372.4 ok
relu_out      372.4 ok
keep in FP32: none
check by hand: l2
```

CPU 계산도 통과하고 넘친 텐서도 없습니다. 그런데 10.3의 ONNX 파서는 `ReduceL2`를 제곱, 합, 제곱근 세 계층으로 나눕니다([`onnxOpImporters.cpp`](https://github.com/onnx/onnx-tensorrt/blob/release/10.3-GA/onnxOpImporters.cpp#L4325)). 엔진에서는 처음 모델과 똑같은 463,677이 중간에 생기므로, 그 계층이 FP16으로 돌면 넘칩니다. 실제 엔진으로 확인한 것은 아니고 파서 코드에서 따라간 결론입니다.

그래서 마지막 줄 `check by hand`에 이름이 나오면 직접 계산합니다. `ReduceL2`는 출력이 제곱합의 제곱근이므로 최댓값이 256 이상이면 제곱합이 FP16을 넘습니다. 여기서는 680.9라 넘습니다. 고칠 때는 ONNX에서 그 노드를 위 모델처럼 `Mul`·`ReduceSum`·`Sqrt`로 풀어 놓습니다. 그러면 스크립트에 값이 보이고 계층마다 이름을 줄 수 있습니다. 목록은 파서가 나누는 연산의 일부이므로, 이 줄이 `none`이어도 엔진의 출력 비교는 건너뛰지 않습니다.

### 찾은 계층을 빌드에 넘깁니다

장치에서는 찾은 이름을 빌드 명령에 넘깁니다.

```bash
trtexec --onnx=model.onnx --fp16 --precisionConstraints=obey \
  --layerPrecisions=sum:fp32,sqrt:fp32 --saveEngine=gpu-mixed.plan \
  --skipInference --verbose > build-mixed.log 2>&1
```

`--precisionConstraints=obey`는 지정한 정밀도를 지키지 못하면 빌드를 실패시킵니다. 이 옵션을 빼면 `--layerPrecisions`는 효과가 없고 경고만 남습니다([`sampleOptions.cpp`](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleOptions.cpp)). 10.3의 ONNX 파서는 계층 이름을 ONNX 노드 이름에서 가져오고, 겹치면 뒤에 번호를 붙입니다. `build-fp16.log`의 `Registering layer:` 줄에서 실제 이름을 확인합니다. 새 엔진도 앞의 비교를 다시 통과해야 합니다.

대상 장치에 Python 환경이 있다면 NVIDIA의 [Polygraphy](https://github.com/NVIDIA/TensorRT/tree/release/10.3/tools/Polygraphy/examples/cli/run/01_comparing_frameworks)로 엔진을 직접 비교할 수도 있습니다. `polygraphy run model.onnx --trt --fp16 --onnxrt`가 TensorRT와 ONNX Runtime의 출력을 한 번에 맞춰 봅니다. 기본 입력은 스스로 만든 값이므로 이때도 실제 범위의 입력을 따로 넣어야 합니다.

입력을 0~1로 줄여 다시 학습할 수 있다면 그 편이 근본적인 해결입니다. 계층을 지정하는 방법은 모델을 바꿀 수 없을 때 씁니다.

## INT8 모델은 다른 옵션으로 빌드합니다

지금까지는 양자화하지 않은 ONNX 이야기였습니다. [12-04](/blog/embedded/modern-recipes/part12-04-quantization)에서 만든 Q/DQ INT8 모델은 어디를 INT8로 계산할지가 모델 안에 이미 적혀 있습니다. 빌더에게 고르게 하는 `--fp16` 대신, 모델의 자료형을 그대로 따르는 `--stronglyTyped`로 빌드합니다.

- **대칭 양자화만 됩니다.** 10.3은 `zero_point`가 0인 모델만 받습니다([10.3 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInfer.h)의 `IQuantizeLayer`). 12-04의 `quantize_static()`에 `extra_options={"ActivationSymmetric": True, "QuantizeBias": False}`를 더해 다시 만듭니다. 뒤의 옵션은 bias를 양자화하지 않고 실수로 남깁니다. ONNX Runtime은 기본으로 bias를 INT32로 바꾸는데, 10.3의 `IDequantizeLayer`는 INT8·FP8·INT4만 받습니다.
- **정밀도 옵션과 섞지 않습니다.** [공식 예제](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/trtexec/README.md#example-6-create-a-strongly-typed-plan-file)는 `--int8`·`--best`와 함께 쓰는 것을 허용하지 않습니다. `--fp16`을 같이 주면 메시지만 남기고 FP16을 끈 채 계속합니다.
- **GPU 전용입니다.** strongly typed 네트워크는 DLA를 지원하지 않습니다. DLA용 INT8은 [12-09](/blog/embedded/modern-recipes/part12-09-jetson)에서 다룹니다.

TensorRT 11.0부터는 strongly typed만 남고 `kFP16`·`kINT8` 플래그가 없어졌습니다([11.0.0 release notes](https://docs.nvidia.com/deeplearning/tensorrt/latest/getting-started/release-notes-11/11.0.0.html)). `--fp16`과 `--layerPrecisions`로 고친 방법은 10.x에서만 통합니다. 11에서는 모델 파일 안에서 계층의 자료형을 정합니다.

## 출력이 맞는 엔진만 시간을 잽니다

이제 통과한 엔진끼리 비교합니다. 저장된 엔진을 읽어 돌리므로 빌드 시간이 섞이지 않습니다. 준비 1000 ms와 측정 60초는 비교를 위해 고른 값입니다. 두 엔진은 같은 전력 모드에서 잽니다. 모드를 확인하고 바꾸는 방법은 [12-08](/blog/embedded/modern-recipes/part12-08-thermal)에 있습니다.

```bash
for precision in default mixed; do
  trtexec --loadEngine=gpu-$precision.plan --warmUp=1000 --duration=60 \
    > run-$precision.log 2>&1
done
```

로그의 세 값은 재는 범위가 다릅니다.

| 로그 항목 | 뜻 |
| --- | --- |
| `GPU Compute Time` | GPU가 커널을 실행한 시간 |
| `Latency` | 위 시간에 입력 전송(H2D)과 출력 전송(D2H)을 더한 값 |
| `Throughput` | 질의 수를 전체 실행 시간으로 나눈 값 |

셋 다 카메라 입력, 전처리, 후처리, 대기열을 빼고 잰 값입니다. 전체 응답 시간은 [12-02](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)의 방법으로 따로 잽니다. `--noDataTransfers`를 주면 전송이 빠지는데, Jetson 같은 통합 GPU에서는 입출력 버퍼의 메모리 종류까지 바뀝니다. 이 옵션을 준 결과와 주지 않은 결과는 나란히 비교하지 않습니다.

처리량이 목표라면 같은 엔진에 `--infStreams=2`를 더해 봅니다. 추론 두 개를 동시에 맡겨 보는 옵션입니다. 처리량이 올라도 요청 하나의 지연은 늘 수 있으므로 둘을 함께 적고, 실제로 겹쳤는지는 [Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight)의 시간선에서 봅니다.

## 입력 크기가 바뀌는 모델

카메라 수에 따라 배치 크기가 달라지는 모델이라면 엔진이 받을 범위를 빌드할 때 정해야 합니다. 이 범위가 프로파일이고, 실행할 때 주는 크기와는 별개입니다. 다음은 입력이 `input`이고 크기가 `[-1, 3, 224, 224]`인 모델에 배치 1~4를 허용하는 예입니다.

```bash
trtexec --onnx=model.onnx \
  --minShapes=input:1x3x224x224 \
  --optShapes=input:1x3x224x224 \
  --maxShapes=input:4x3x224x224 \
  --saveEngine=gpu-dynamic.plan --skipInference > build-dynamic.log 2>&1

trtexec --loadEngine=gpu-dynamic.plan --shapes=input:1x3x224x224 \
  --warmUp=1000 --duration=60 > run-dynamic-b1.log 2>&1
```

프로파일에 든 크기라고 답까지 맞는 것은 아닙니다. 운영할 크기마다 출력 비교와 시간 측정을 되풀이하고, 범위 밖의 입력은 프로그램 입구에서 거절합니다.

## C++ 프로그램으로 옮깁니다

통과한 설정을 제품 코드로 옮길 때는 빌드, 읽기, 실행의 세 조각으로 나눕니다. 먼저 빌드입니다. 다음 함수는 앞의 `gpu-mixed.plan`을 만드는 명령에 해당합니다. `fp32_layers`에 든 이름의 계층만 FP32로 묶고, 이름을 하나라도 못 찾으면 실패합니다. 오타 때문에 조용히 FP16으로 되돌아가는 일을 막습니다.

```cpp title="build_engine.cpp"
#include <NvInfer.h>
#include <NvOnnxParser.h>

#include <fstream>
#include <iostream>
#include <memory>
#include <set>
#include <string>

using namespace nvinfer1;

class Logger : public ILogger {
    void log(Severity s, const char *msg) noexcept override {
        if (s <= Severity::kWARNING) std::cerr << msg << "\n";
    }
};

bool build_engine(const char *onnx_path, const char *plan_path,
                  std::set<std::string> fp32_layers) {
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
    if (!fp32_layers.empty()) config->setFlag(BuilderFlag::kOBEY_PRECISION_CONSTRAINTS);
    for (int32_t i = 0; i < network->getNbLayers(); ++i) {
        ILayer *layer = network->getLayer(i);
        if (fp32_layers.erase(layer->getName())) layer->setPrecision(DataType::kFLOAT);
    }
    if (!fp32_layers.empty()) return false;  // a name did not match any layer

    std::unique_ptr<IHostMemory> plan{builder->buildSerializedNetwork(*network, *config)};
    if (!plan) return false;
    std::ofstream file(plan_path, std::ios::binary);
    file.write(static_cast<const char *>(plan->data()),
               static_cast<std::streamsize>(plan->size()));
    return file.good();
}
```

읽을 때는 `createInferRuntime(logger)`로 만든 런타임에 `.plan`의 내용을 넘깁니다([10.3 런타임 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInferRuntime.h)).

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

마지막은 실행입니다. 엔진은 여럿이 함께 쓰는 실행 계획이고, 추론 한 번이 쓰는 중간값은 실행 컨텍스트(execution context)가 가집니다. CUDA stream은 GPU에 맡긴 일을 넣은 순서대로 처리하는 줄입니다. 프레임 하나에 필요한 컨텍스트, stream, 입출력 버퍼를 한 묶음으로 만듭니다.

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

텐서 이름 `input`·`output`은 모델의 이름으로 바꿉니다. `host_in`과 `host_out`은 `cudaMallocHost()`로 잡은 고정(pinned) 메모리를 넘깁니다. `malloc()` 메모리를 넘기면 이름이 Async인 복사도 끝날 때까지 CPU를 붙잡을 수 있습니다([CUDA 12.6 문서](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-runtime-api/api-sync-behavior.html)).

고정 메모리라면 `slot_submit()`은 일을 맡기고 바로 돌아옵니다. 그래서 `slot_wait()`가 끝나기 전에는 `host_in`을 고치거나 `host_out`을 읽지 않습니다. 해제 코드는 생략했습니다. 끝낼 때는 `slot_wait()` 뒤에 컨텍스트를 `delete`하고 버퍼와 stream을 `cudaFree()`·`cudaStreamDestroy()`로 돌려줍니다.

처리량을 높이려면 묶음 두 개를 번갈아 씁니다. `--infStreams=2`로 시험한 동시 추론을 코드로 옮긴 모습입니다.

![묶음 두 개를 번갈아 쓰는 시간 순서. 묶음 0이 프레임 0을 입력 복사, 추론, 출력 복사하는 동안 묶음 1이 프레임 1의 복사를 시작하고, 프레임 2는 묶음 0의 slot_wait가 끝난 뒤 맡김](/images/blog/modern-recipes/diagrams/part12-05-two-slots.svg)

그림처럼 한쪽이 추론하는 동안 다른 쪽이 입력을 복사합니다. 0번을 다시 쓸 차례가 오면 0번의 `slot_wait()`부터 부릅니다. 이 순서를 빠뜨리면 GPU가 읽는 중인 입력을 다음 프레임으로 덮어씁니다.

컨텍스트 하나를 두 스레드에서 동시에 쓰면 결과가 정해지지 않습니다([10.x 문서의 Threading](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/architecture/how-trt-works.html)). 동적 입력으로 만든 엔진이라면 동시에 쓰는 컨텍스트마다 프로파일도 따로 있어야 합니다. 앞의 `gpu-dynamic.plan`은 프로파일이 하나뿐이라 이 방식에 그대로 쓸 수 없습니다.

세 파일은 10.3 헤더로 문법과 타입 검사(`-fsyntax-only`)를 통과했습니다. CUDA 헤더는 필요한 함수 선언만 적은 대체 파일을 썼고, 링크와 실행은 하지 않았습니다.

## 어디서 막혔는지로 다음 일을 고릅니다

처음 질문으로 돌아가면, FP16 엔진은 실제 범위의 입력으로 참조 출력과 맞고 시간 예산도 지킬 때 넣습니다. 그 전에 막혔다면 아래에서 고릅니다.

| 증상 | 먼저 볼 것 | 다음 행동 |
| --- | --- | --- |
| 빌드 실패 | `[E]` 줄, 입력 이름과 크기 | 지원하지 않는 연산이면 바꾸거나 플러그인(plugin)으로 구현합니다. 10.3에서 새로 쓴다면 `IPluginV3`입니다. |
| 엔진을 읽지 못함 | 빌드한 장치와 TensorRT 버전 | 대상 장치에서 같은 옵션으로 다시 빌드합니다. |
| 두 엔진 모두 참조와 다름 | `input.bin`의 자료형·순서, 전처리 | 정밀도는 그대로 두고 입력부터 맞춥니다. |
| FP16 엔진만 다름 | `fp16_risk.py`가 찍은 계층 | 그 계층만 FP32로 되돌려 다시 비교합니다. |
| FP16만 다른데 넘친 텐서가 없음 | `check by hand` 줄에 나온 노드 | 노드를 풀어 다시 봅니다. 그래도 없으면 [작은 차이를 키우는](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/accuracy-considerations.html) Softmax·Sigmoid부터 하나씩 FP32로 바꿔 오차가 줄어드는 곳을 찾습니다. |
| 출력은 맞고 시간이 모자람 | 전송 포함 여부, 전력 모드, 온도 | 엔진과 전체 파이프라인을 나눠 잽니다. |

## 정리

- 벤치마크 성공은 답이 맞다는 증거가 아닙니다. `trtexec`의 기본 입력은 -1~1의 난수입니다.
- FP16에서 넘친 값은 0이 되어 나올 수도 있습니다. `inf`·`nan` 검사 대신 참조 출력과 비교합니다.
- 노드 사이로 드러난 넘침은 GPU가 없어도 찾을 수 있습니다. 노드 안에 숨은 넘침은 풀어 보거나 엔진의 출력으로 확인합니다.
- C++에서는 프레임마다 컨텍스트, stream, 버퍼를 한 묶음으로 두고 일이 끝난 묶음만 다시 씁니다.

다음 [TFLite Micro 편](/blog/embedded/modern-recipes/part12-06-tflite-micro)은 GPU 대신 MCU의 작은 메모리 안에서 모델을 실행합니다.

## 관련 항목

- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — INT8로 바꾼 모델의 답이 달라졌을 때 원인을 가릅니다.
- [12-09: Jetson](/blog/embedded/modern-recipes/part12-09-jetson) — 여기서 만든 GPU 엔진을 기준으로 DLA에 옮길지 정합니다.
- [PE 5-08: Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) — 복사와 추론이 실제로 겹치는지 시간선에서 봅니다.
