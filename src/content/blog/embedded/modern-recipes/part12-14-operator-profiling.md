---
title: "모델이 느릴 때 어느 연산자인지 찾기 — ONNX Runtime 연산자별 시간"
slug: "embedded/modern-recipes/part12-14-operator-profiling"
date: 2026-12-31T15:30:00
description: "추론이 느리면 가장 큰 층부터 줄이고 싶어집니다. 작은 모델을 만들어 연산자별 시간을 재고, 가중치의 98%를 가진 층은 시간의 7%뿐이라는 것과, 효과 없는 수정과 있는 수정을 전체 시간으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 168
tags: [recipes, edge-ai, onnx-runtime, profiling, performance]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **가중치가 많은 층과 시간이 오래 걸리는 층은 다릅니다.** 연산자별 시간을 재고, 그 합이 전체 시간과 맞는지 확인한 다음, 가장 큰 것부터 고칩니다. 고친 뒤에는 연산자가 아니라 전체 시간을 다시 잽니다.

## 어떤 상황에서 쓰나

카메라 영상을 분류하는 모델을 장치에 올렸더니 목표보다 느립니다. 모델 파일은 12.5 MB이고, 그 대부분이 뒤쪽의 완전 연결 층(fully connected layer) 하나에 있습니다. 그 층부터 줄이면 될 것 같습니다.

줄이기 전에 시간을 재 봅니다. 층을 바꾸면 다시 학습해야 하므로, 틀린 층을 고르면 며칠을 버립니다.

여기의 숫자는 모두 **Mac(Apple M2 Pro)의 CPU 코어 하나**에서 ONNX Runtime 1.32.0으로 잰 것입니다. **대상 장치에서는 재지 않았습니다.** 장치마다 순위가 달라질 수 있으니 가져갈 것은 숫자가 아니라 재는 순서입니다. 모델도 가중치를 무작위로 채운 연습용이라 정확도는 말할 수 없습니다.

카메라 읽기와 화면 표시까지 포함한 전체 지연은 [12-02](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)에서 단계별로 쟀습니다. 이 글은 그중 추론 단계가 범인으로 나온 다음의 일입니다.

## 1. 연습용 모델

합성곱(convolution) 세 개와 완전 연결 층 두 개입니다. `make_model.py`는 글 끝에 있습니다.

```bash
python3 -m venv ort && . ort/bin/activate
pip install onnxruntime==1.32.0 onnx==1.24.0 numpy
python make_model.py base.onnx
```

```text
conv1.w      2,400 weights
conv2.w     18,432 weights
conv3.w     36,864 weights
fc1.w    3,211,264 weights
fc2.w        2,560 weights
```

`fc1`이 전체 가중치의 98%를 차지합니다. 파일 크기만 보면 이 층이 범인입니다.

## 2. 전체 시간부터, 그다음 연산자별로

ONNX Runtime은 `enable_profiling`을 켜면 연산자마다 걸린 시간을 JSON 파일로 남깁니다. 이 파일을 그대로 읽으면 실수하기 쉬워서 짧은 스크립트로 정리했습니다.

```python title="profile_ops.py"
# profile_ops.py MODEL.onnx [RUNS]
import collections
import json
import os
import statistics
import sys
import time

import numpy as np
import onnxruntime as ort

path, runs = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 200
WARMUP = 10
image = np.random.default_rng(0).random((1, 3, 224, 224), dtype=np.float32)

def session(profile):
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1                 # one core, easier to compare
    so.log_severity_level = 3
    so.enable_profiling = profile
    so.profile_file_prefix = "prof"
    return ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])

def wall(sess):
    out = []
    for _ in range(runs + WARMUP):
        t = time.perf_counter()
        sess.run(None, {"image": image})
        out.append((time.perf_counter() - t) * 1000)
    return out

plain = wall(session(False))                    # the number to believe
sess = session(True)
wall(sess)
prof = sess.end_profiling()

per_op, kind = collections.defaultdict(list), {}
for e in json.load(open(prof)):
    if e.get("cat") == "Node" and e["name"].endswith("_kernel_time"):
        name = e["name"].removesuffix("_kernel_time")
        per_op[name].append(e["dur"] / 1000)
        kind[name] = e["args"]["op_name"]
os.remove(prof)

med = {n: statistics.median(d[WARMUP:]) for n, d in per_op.items()}
total = sum(med.values())
wall_ms = statistics.median(plain[WARMUP:])
print(f"first run {plain[0]:.2f} ms, median of {runs} after {WARMUP} warm-up runs {wall_ms:.2f} ms")
for n, ms in sorted(med.items(), key=lambda kv: -kv[1]):
    print(f"  {n:28s} {kind[n]:14s} {ms:7.3f} ms {100 * ms / total:5.1f} %")
print(f"sum of operators {total:.2f} ms")
```

세 가지에 신경 썼습니다.

- **전체 시간은 프로파일링을 끈 세션에서 잽니다.** 기록하는 일도 시간이 들기 때문입니다. 믿을 숫자는 이쪽입니다.
- **앞의 10번은 버립니다.** 첫 실행에는 메모리를 처음 잡는 일이 섞입니다. 장치가 따뜻해지면 클럭을 낮추는 제품은 10번으로 모자랄 수 있습니다.
- **평균 대신 중앙값을 씁니다.** 다른 프로그램이 끼어든 몇 번이 값을 끌고 가지 않게 합니다.

```bash
python profile_ops.py base.onnx
```

```text
first run 6.36 ms, median of 200 after 10 warm-up runs 5.27 ms
  conv1                        FusedConv        3.463 ms  64.9 %
  pool1                        MaxPool          0.827 ms  15.5 %
  conv2                        FusedConv        0.440 ms   8.2 %
  fused fc1                    FusedGemm        0.355 ms   6.7 %
  conv3                        FusedConv        0.243 ms   4.6 %
  fc2                          Gemm             0.004 ms   0.1 %
  flatten                      Flatten          0.002 ms   0.0 %
sum of operators 5.33 ms
```

이름이 `FusedConv`인 까닭은 ONNX Runtime이 합성곱과 뒤따르는 `Relu`를 하나로 합쳤기 때문입니다. 내 모델에 없는 이름이 나와도 이상한 것이 아닙니다.

### 합이 맞는지 먼저 봅니다

연산자의 합은 5.33 ms, 따로 잰 전체는 5.27 ms입니다. 거의 같으니 이 표를 믿고 고를 수 있습니다. 크게 다르다면 표를 보기 전에 이유부터 찾습니다.

| 관계 | 의심할 것 |
|---|---|
| 전체가 합보다 훨씬 큼 | 연산자 밖의 시간. 입력과 출력 복사, CPU와 가속기 사이의 이동, 스레드를 기다린 시간 |
| 합이 전체보다 훨씬 큼 | 여러 연산자를 동시에 돌림. 또는 워밍업이나 다른 실행이 섞임 |
| 합과 전체가 비슷함 | 큰 연산자부터 봄 |

이 글에서는 스레드를 하나로 묶었기 때문에 셋째 줄만 나왔습니다. 앞의 두 줄은 만들어 보지 않았습니다. GPU나 NPU에서는 호출이 먼저 돌아오고 계산이 나중에 끝날 수 있으니, 그 벤더의 프로파일러로 재야 합니다.

## 3. 왜 가중치가 적은 층이 느린가

범인은 `fc1`이 아니라 `conv1`입니다. 가중치는 2,400개로 전체의 0.1%도 안 되는데 시간은 65%입니다.

곱셈의 횟수를 세면 이유가 보입니다. 완전 연결 층은 가중치 하나를 한 번만 씁니다. 합성곱은 같은 가중치를 **화면의 모든 자리에서** 다시 씁니다.

| 층 | 가중치 | 쓰는 자리 | 곱셈(계산값) | 잰 시간 |
|---|---:|---:|---:|---:|
| `conv1` | 2,400 | 224 × 224 | 약 1억 2,000만 | 3.463 ms |
| `fc1` | 3,211,264 | 1 | 약 320만 | 0.355 ms |

곱셈은 약 37배인데 시간은 10배쯤 차이 납니다. 곱셈 횟수가 시간과 비례하지는 않습니다. `fc1`은 12 MB가 넘는 가중치를 실행할 때마다 읽어야 하므로 그것이 한 이유로 보이지만, 따로 재 보지는 않았습니다. `pool1`은 곱셈이 하나도 없는데 두 번째로 느립니다. **횟수는 이유를 설명할 때 쓰고, 고를 때는 잰 시간을 씁니다.**

## 4. 효과 없는 수정과 있는 수정

### fc1을 4분의 1로

처음 생각대로 `fc1`의 출력을 256개에서 64개로 줄입니다. 파일은 12.5 MB에서 3.3 MB가 됩니다.

```bash
python make_model.py small_fc.onnx --small-fc
python profile_ops.py small_fc.onnx
```

```text
first run 8.21 ms, median of 200 after 10 warm-up runs 5.09 ms
  conv1                        FusedConv        3.439 ms  68.5 %
  pool1                        MaxPool          0.833 ms  16.6 %
  conv2                        FusedConv        0.435 ms   8.7 %
  conv3                        FusedConv        0.239 ms   4.8 %
  fused fc1                    FusedGemm        0.072 ms   1.4 %
  ...
```

`fc1`만 보면 0.355 ms에서 0.072 ms로 5배 빨라졌습니다. 전체는 5.27 ms에서 5.09 ms입니다. 그런데 고치지 않은 모델을 마지막에 한 번 더 재니 5.64 ms가 나왔습니다. **같은 모델을 두 번 잰 차이가 이 수정의 효과보다 큽니다.** 플래시 용량이 문제였다면 좋은 수정이고, 속도가 문제였다면 아닙니다.

얻을 수 있는 최대는 미리 알 수 있습니다. 전체의 6.7%인 연산자는 0으로 만들어도 6.7%밖에 줄지 않습니다.

### conv1이 두 칸씩 건너뛰게

`conv1`을 모든 자리가 아니라 가로세로 한 칸씩 건너서 계산하게 합니다(stride 2). 뒤의 풀링을 4에서 2로 줄여 그다음 층의 크기는 그대로 두었습니다.

```bash
python make_model.py stride2.onnx --stride2
python profile_ops.py stride2.onnx
```

```text
first run 8.10 ms, median of 200 after 10 warm-up runs 2.28 ms
  conv1                        FusedConv        1.156 ms  51.5 %
  conv2                        FusedConv        0.430 ms  19.2 %
  fused fc1                    FusedGemm        0.330 ms  14.7 %
  conv3                        FusedConv        0.239 ms  10.6 %
  pool1                        MaxPool          0.086 ms   3.8 %
  ...
```

전체가 5.27 ms에서 2.28 ms로 줄었습니다. 두 번 잰 차이를 훨씬 넘습니다. 가중치의 수도 파일 크기도 그대로입니다. `conv1`의 곱셈은 4분의 1이 됐지만 시간은 3분의 1입니다. 처리할 자리가 줄어 `pool1`도 덩달아 빨라졌습니다.

공짜는 아닙니다. 입력을 듬성듬성 보게 되므로 작은 물체를 놓칠 수 있습니다. 실제 모델이라면 다시 학습하고 정확도를 확인한 다음에야 "고쳤다"고 말할 수 있습니다. 이 글의 모델은 학습하지 않았으므로 그 부분은 확인하지 못했습니다.

이제 표의 모양도 바뀌었습니다. 더 줄여야 한다면 여기서 다시 재고 고릅니다. 처음 표의 순서대로 계속 고치지 않습니다.

## 5. 장치에서 잴 때

순서는 같고 확인할 것이 늘어납니다.

- **대상 장치에서, 제품에 쓸 실행 방법으로 잽니다.** 연산자를 GPU나 NPU가 맡으면 순위가 바뀝니다. 지원하지 않는 연산자만 CPU로 돌아가고 그 앞뒤로 복사가 생기기도 합니다. 어느 쪽이 맡았는지는 프로파일의 `provider` 칸에 있습니다([12-07](/blog/embedded/modern-recipes/part12-07-onnx-runtime)).
- **스레드 수를 제품과 같게 합니다.** 여기서는 비교하기 쉽게 하나로 묶었습니다.
- **수정 전 모델을 앞뒤로 두 번 잽니다.** 그 차이보다 작은 개선은 개선이라고 부르지 않습니다. 이 글도 다른 작업이 많은 컴퓨터에서 쟀기 때문에 이 확인이 필요했습니다.
- **오래 돌려 봅니다.** 온도 때문에 느려지는 장치는 200번으로 드러나지 않을 수 있습니다.

TensorRT를 쓰는 Jetson이라면 [12-09](/blog/embedded/modern-recipes/part12-09-jetson)에서 `trtexec`로 재는 방법을 다룹니다.

## 정리

- 모델 파일에서 큰 층과 느린 층은 다를 수 있습니다. 이 모델에서는 가중치의 98%가 시간의 7%였습니다.
- 연산자의 합과 전체 시간을 맞춰 본 뒤에 표를 믿습니다.
- 고치기 전에 그 연산자의 비율을 봅니다. 그것이 얻을 수 있는 최대입니다.
- 결과는 전체 시간으로, 같은 모델을 두 번 잰 차이와 견주어 판단합니다.

<details>
<summary>make_model.py 전체</summary>

```python title="make_model.py"
# make_model.py OUT.onnx [--small-fc] [--stride2]    random weights: for timing only
import sys
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

small_fc, stride2 = "--small-fc" in sys.argv, "--stride2" in sys.argv
rng = np.random.default_rng(1)
weights, nodes = [], []

def weight(name, *shape):
    weights.append(numpy_helper.from_array(
        (rng.standard_normal(shape) * 0.05).astype(np.float32), name))
    return name

def conv(name, src, cin, cout, k, stride):
    nodes.append(helper.make_node("Conv", [src, weight(name + ".w", cout, cin, k, k)],
                                  [name + ".out"], name=name,
                                  kernel_shape=[k, k], strides=[stride] * 2, pads=[k // 2] * 4))
    nodes.append(helper.make_node("Relu", [name + ".out"], [name + ".relu"], name=name + "_relu"))
    return name + ".relu"

x = conv("conv1", "image", 3, 32, 5, 2 if stride2 else 1)
pool = 2 if stride2 else 4                              # same size after the pool either way
nodes.append(helper.make_node("MaxPool", [x], ["p"], name="pool1",
                              kernel_shape=[pool] * 2, strides=[pool] * 2))
x = conv("conv2", "p", 32, 64, 3, 2)
x = conv("conv3", x, 64, 64, 3, 2)                      # 64 x 14 x 14
nodes.append(helper.make_node("Flatten", [x], ["f"], name="flatten"))
hidden = 64 if small_fc else 256
nodes.append(helper.make_node("Gemm", ["f", weight("fc1.w", 64 * 14 * 14, hidden)], ["h"], name="fc1"))
nodes.append(helper.make_node("Relu", ["h"], ["hr"], name="fc1_relu"))
nodes.append(helper.make_node("Gemm", ["hr", weight("fc2.w", hidden, 10)], ["score"], name="fc2"))

graph = helper.make_graph(
    nodes, "demo",
    [helper.make_tensor_value_info("image", TensorProto.FLOAT, [1, 3, 224, 224])],
    [helper.make_tensor_value_info("score", TensorProto.FLOAT, [1, 10])], weights)
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)
onnx.checker.check_model(model)
onnx.save(model, sys.argv[1])
for w in weights:
    print(f"{w.name:8s} {int(np.prod(w.dims)):>9,d} weights")
```

</details>

## 참고 자료

- ONNX Runtime 문서: [Profiling tools](https://onnxruntime.ai/docs/performance/tune-performance/profiling-tools.html) — `enable_profiling`과 결과 파일
- ONNX Runtime 문서: [Graph optimizations](https://onnxruntime.ai/docs/performance/model-optimizations/graph-optimizations.html) — 연산자를 합치는 단계
- ONNX [연산자 목록](https://onnx.ai/onnx/operators/) — `Conv`, `Gemm`, `MaxPool`

## 관련 항목

- [12-02: Edge 추론 Pipeline 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) — 추론이 정말 느린 단계인지부터 확인하기
- [12-07: ONNX Runtime 분석](/blog/embedded/modern-recipes/part12-07-onnx-runtime) — 연산자를 어느 하드웨어가 맡았는지 보기
- [12-09: Jetson Orin 실행 경로 선택](/blog/embedded/modern-recipes/part12-09-jetson) — GPU와 DLA에 나눌 때의 측정
