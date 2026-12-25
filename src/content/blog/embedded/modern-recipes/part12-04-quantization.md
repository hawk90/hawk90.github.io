---
title: "딥러닝 Quantization 분석 — PTQ·QAT·INT8·INT4·Calibration"
slug: "embedded/modern-recipes/part12-04-quantization"
date: 2026-04-21T09:02:00
description: "MobileNetV2를 INT8로 바꾼 뒤 답이 달라진 원인을 calibration·weight·activation으로 나눠 재고, 어디부터 고칠지와 QAT로 넘어갈 때를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 140
tags: [recipes, quantization, int8, int4, qat, ptq, gptq]
topics: ["embedded"]
---

## 한 줄 요약

> **INT8로 바꾼 모델의 답이 이상하면 calibration 입력, weight, activation 순서로 하나씩 되돌려 가며 원인을 가릅니다.** 이 글의 MobileNetV2는 calibration에서 전처리를 빠뜨리자 정확도가 65.6%에서 7.8%로 무너졌습니다. 전처리를 맞추면 100장으로 64.1%까지 돌아왔습니다. 무너진 정확도의 대부분은 재학습 없이 되찾았습니다.

## 어떤 상황에서 쓰나

PC에서 잘 되던 모델을 NPU에 올리려고 INT8로 바꿨습니다. 파일은 4분의 1 가까운 크기로 줄었는데 답이 자주 틀립니다. 학습부터 다시 해야 할까요, 변환 설정만 고치면 될까요?

양자화(quantization)는 32-bit 실수(FP32)를 INT8처럼 폭이 좁은 정수로 바꾸는 일입니다. 하는 방법은 둘입니다.

| 방법 | 하는 일 | 필요한 것 |
|------|---------|-----------|
| PTQ(Post-Training Quantization) | 학습이 끝난 모델을 그대로 변환 | 대표 입력 수십~수백 개, 정답은 없어도 됨 |
| QAT(Quantization-Aware Training) | 양자화 오차를 흉내 내며 다시 학습 | 학습 코드와 정답이 붙은 학습 데이터 |

PTQ는 몇 분이면 끝나고 QAT는 학습을 다시 합니다. 그래서 PTQ로 할 수 있는 일을 다 해 보고 QAT로 넘어갑니다. 이 글은 공개된 MobileNetV2 하나를 PTQ로 바꾸면서 일부러 잘못도 저질러 보고, 어느 잘못이 얼마나 크게 나타나는지 잽니다.

읽는 데는 Python과 합성곱 신경망이 층으로 이루어진다는 정도만 알면 됩니다. weight는 학습으로 정해진 고정값이고, activation은 입력을 넣을 때마다 층 사이로 흐르는 값입니다. 이 둘의 차이가 이 글 전체를 가릅니다.

## INT8 한 칸의 크기가 오차를 정합니다

INT8에는 값이 256개뿐입니다. 실수를 이 256칸에 어떻게 대응시키는지는 [LiteRT 양자화 명세](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/quantization_spec)의 식 하나로 정해집니다. LiteRT는 TensorFlow Lite의 새 이름입니다.

```text
real_value = (int8_value - zero_point) × scale
```

`scale`은 한 칸의 크기이고, `zero_point`는 실수 0이 놓이는 칸의 번호입니다. 거꾸로 실수를 넣을 때는 `q = round(x / scale) + zero_point`로 계산하고, 범위를 벗어난 값은 양 끝 칸으로 자릅니다. 0~6 사이의 값을 담으려면 `scale`은 6 / 255 = 0.0235, `zero_point`는 -128입니다.

| 실수 | 저장되는 INT8 | 되돌린 값 |
|-----:|--------------:|----------:|
| 0 | -128 | 0 |
| 2 | -43 | 2.000 |
| 3 | 0 | 3.012 |
| 6 | 127 | 6.000 |

오차가 생기는 길은 둘입니다. 범위를 넓게 잡으면 한 칸이 커져 **반올림 오차**가 늘고, 좁게 잡으면 범위 밖의 값이 **잘립니다**. 범위를 정하는 방법은 weight와 activation이 다릅니다.

- **weight:** 이미 아는 값이므로 가장 큰 절댓값을 찾으면 끝입니다. `zero_point`는 0으로 둡니다. 0이 아니면 추론할 때마다 activation과 곱해 빼는 계산이 더 들기 때문입니다.
- **activation:** 입력을 넣어 봐야 압니다. 대표 입력을 흘려 층마다 최솟값과 최댓값을 기록합니다. 이 과정이 **calibration**입니다. 범위가 한쪽으로 치우칠 때가 많아 `zero_point`를 자유롭게 옮겨 씁니다.

weight가 틀릴 이유는 모델 안에 있고, activation이 틀릴 이유는 대개 넣어 준 입력에 있습니다. 원인을 가를 때 이 구분을 씁니다.

## 실험 준비

모델은 ONNX Model Zoo의 [`mobilenetv2-12.onnx`](https://github.com/onnx/models/tree/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/classification/mobilenet)입니다. ImageNet 1,000종을 분류합니다. 사진은 ImageNet에서 열 종만 모은 [Imagenette](https://github.com/fastai/imagenette)의 160 px 판입니다. 모델은 14 MB, 사진은 99 MB입니다.

```bash
python3.13 -m venv venv
venv/bin/pip install onnxruntime==1.32.0 onnx==1.24.0 numpy==2.5.5 pillow==13.0.0
curl -LO https://github.com/onnx/models/raw/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/classification/mobilenet/model/mobilenetv2-12.onnx
curl -O https://s3.amazonaws.com/fast-ai-imageclas/imagenette2-160.tgz
tar xzf imagenette2-160.tgz
```

공통 함수는 다음 파일에 둡니다. 볼 곳은 `load()`의 마지막 줄과 `quantize()`입니다. 모델이 학습할 때 받던 입력과 같게 만드는 전처리가 그 한 줄이고, ONNX Runtime의 `quantize_static()`이 calibration과 변환을 함께 합니다.

```python title="quant_common.py"
import glob, logging, os
import numpy as np
import onnx, onnxruntime as ort
from PIL import Image
from onnxruntime.quantization import (CalibrationDataReader, QuantFormat,
                                      QuantType, quantize_static)

logging.disable(logging.WARNING)
CLASS = {"n01440764": 0, "n02102040": 217, "n02979186": 482, "n03000684": 491,
         "n03028079": 497, "n03394916": 566, "n03417042": 569, "n03425413": 571,
         "n03445777": 574, "n03888257": 701}   # folder -> ImageNet class index
MEAN = np.array([0.485, 0.456, 0.406], np.float32)[:, None, None]
STD = np.array([0.229, 0.224, 0.225], np.float32)[:, None, None]

def load(path, normalize=True):
    im = Image.open(path).convert("RGB")
    s = 256 / min(im.size)                     # short side 256, then center crop 224
    im = im.resize((round(im.width * s), round(im.height * s)))
    x, y = (im.width - 224) // 2, (im.height - 224) // 2
    a = np.asarray(im.crop((x, y, x + 224, y + 224)), np.float32).transpose(2, 0, 1)
    return ((a / 255 - MEAN) / STD if normalize else a)[None]

def images(split, per_class, **kw):
    pick = [(p, idx) for c, idx in CLASS.items()
            for p in sorted(glob.glob(f"imagenette2-160/{split}/{c}/*.JPEG"))[:per_class]]
    return [load(p, **kw) for p, _ in pick], np.array([idx for _, idx in pick])

class Reader(CalibrationDataReader):           # feeds calibration inputs one by one
    def __init__(self, xs):
        self.it = iter({"input": x} for x in xs)
    def get_next(self):
        return next(self.it, None)

def quantize(name, calib, per_channel=True, act=QuantType.QInt8, **kw):
    quantize_static("model17.onnx", name, Reader(calib), quant_format=QuantFormat.QDQ,
                    per_channel=per_channel, activation_type=act,
                    weight_type=QuantType.QInt8, **kw)
    return name

def predict(name, xs):
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 2
    s = ort.InferenceSession(name, opt, providers=["CPUExecutionProvider"])
    return np.concatenate([s.run(None, {"input": x})[0] for x in xs])
```

`QuantFormat.QDQ`는 원래 연산 사이에 `QuantizeLinear`와 `DequantizeLinear`를 끼워 넣는 형식입니다. 그래프에 `scale`과 `zero_point`가 그대로 적히므로 이 형식을 읽는 다른 도구에도 넘길 수 있습니다. 단, TensorRT 10.3은 `zero_point`가 모두 0인 모델만 받습니다(원인 3에서 다룹니다).

> ⚠️ 오래된 ONNX 모델에 `per_channel=True`

Model Zoo의 원본은 opset(ONNX 연산 규격의 판) 12입니다. 이 파일을 그대로 per-channel로 변환하면 변환은 끝나는데, 불러올 때 다음 오류가 납니다.

```text
INVALID_GRAPH : Load model from pc.onnx failed: ...
Error Unrecognized attribute: axis for operator DequantizeLinear
```

channel마다 `scale`을 두는 `axis` 속성은 [opset 13](https://github.com/onnx/onnx/blob/v1.24.0/docs/Changelog.md#QuantizeLinear-13)에 들어왔습니다. 그래서 다음 `quant_steps.py`는 가장 먼저 모델을 opset 17로 올립니다.

실험은 한 파일입니다. 설정을 하나씩만 바꿔 변환하고, calibration에 쓰지 않은 사진 1,000장으로 결과를 비교합니다. M2 Pro에서 몇 분 걸리고, 설정 하나가 끝날 때마다 한 줄씩 나옵니다.

이 1,000장 가운데 866장은 파일 이름으로 보아 원래 ImageNet 학습 세트의 사진입니다. 모델이 학습 때 본 사진일 수 있으므로 정확도를 모델의 실력으로 읽지 않고, 설정끼리 비교하는 데만 씁니다.

```python title="quant_steps.py"
from quant_common import *
from onnx import version_converter

onnx.save(version_converter.convert_version(onnx.load("mobilenetv2-12.onnx"), 17), "model17.onnx")
test, label = images("val", 100)               # 1000 images the calibration never sees
good, _ = images("train", 10)                  # 100 calibration images
raw, _ = images("train", 10, normalize=False)  # same images, preprocessing forgotten
dark = [((x * STD + MEAN) * 0.15 - MEAN) / STD for x in good]

ref = predict("model17.onnx", test)
def report(title, name):
    out = predict(name, test)
    ans, fp = out.argmax(1), ref.argmax(1)
    print(f"{title:32s} top-1 {100 * (ans == label).mean():5.1f}%   same as FP32 "
          f"{100 * (ans == fp).mean():5.1f}%   {os.path.getsize(name):>10,} B", flush=True)
    return ans

report("FP32", "model17.onnx")
report("calibration not normalized", quantize("raw.onnx", raw))
report("calibration too dark", quantize("dark.onnx", dark))
report("1 image", quantize("one.onnx", good[:1]))
report("10 images", quantize("ten.onnx", good[::10]))
report("100 images", quantize("int8.onnx", good))
report("100 images, per-tensor", quantize("pt.onnx", good, per_channel=False))
nodes = [n.name for n in onnx.load("model17.onnx").graph.node]
tail = nodes[nodes.index([n for n in nodes if n.startswith("Conv")][-10]):]
report("last 10 Conv to output in FP32", quantize("tail.onnx", good, nodes_to_exclude=tail))
report("symmetric activation", quantize("sym.onnx", good, extra_options={"ActivationSymmetric": True}))
report("INT16 activation", quantize("a16.onnx", good, act=QuantType.QInt16))
report("INT16 activation, per-tensor", quantize("a16pt.onnx", good, per_channel=False,
                                                act=QuantType.QInt16))

int8, fp = predict("int8.onnx", test).argmax(1), ref.argmax(1)
print("right -> wrong", ((fp == label) & (int8 != label)).sum(),
      "  wrong -> right", ((fp != label) & (int8 == label)).sum(),
      "  wrong -> other wrong", ((fp != label) & (int8 != label) & (int8 != fp)).sum())
top2 = np.sort(ref, axis=1)[:, -2:]
gap = top2[:, 1] - top2[:, 0]                  # FP32 margin between its two best classes
print("median FP32 margin: same answer %.2f, changed answer %.2f"
      % (np.median(gap[int8 == fp]), np.median(gap[int8 != fp])))
```

```text
$ venv/bin/python quant_steps.py
FP32                             top-1  65.6%   same as FP32 100.0%   13,968,794 B
calibration not normalized       top-1   7.8%   same as FP32   8.0%    3,832,563 B
calibration too dark             top-1  33.4%   same as FP32  41.4%    3,832,527 B
1 image                          top-1  58.1%   same as FP32  78.1%    3,832,554 B
10 images                        top-1  64.2%   same as FP32  86.5%    3,832,536 B
100 images                       top-1  64.1%   same as FP32  88.1%    3,832,536 B
100 images, per-tensor           top-1  66.3%   same as FP32  80.4%    3,596,124 B
last 10 Conv to output in FP32   top-1  63.1%   same as FP32  91.3%   12,083,341 B
symmetric activation             top-1  62.8%   same as FP32  81.1%    3,845,690 B
INT16 activation                 top-1  64.5%   same as FP32  93.2%    3,832,552 B
INT16 activation, per-tensor     top-1  64.1%   same as FP32  83.5%    3,596,140 B
right -> wrong 39   wrong -> right 24   wrong -> other wrong 56
median FP32 margin: same answer 2.37, changed answer 0.30
```

macOS arm64(M2 Pro)의 ONNX Runtime CPU 실행기로 돌린 결과입니다. 다른 CPU에서는 숫자가 조금 다를 수 있습니다. 특히 VNNI(INT8 곱셈 명령)가 없는 x86 CPU에서는 곱셈 중간값이 넘쳐 정확도가 더 떨어질 수 있어, ONNX Runtime 문서는 `reduce_range=True`를 권합니다.

두 숫자를 봅니다.

- **top-1:** 모델이 고른 답 하나가 정답과 같은 비율입니다.
- **same as FP32:** 원래 모델과 같은 답을 고른 비율입니다. 양자화가 바꾼 것만 보여 줍니다.

둘을 함께 봐야 하는 이유가 `per-tensor` 줄에 있습니다. 층 하나의 weight가 `scale` 하나를 함께 쓰는 설정이고, 다른 줄은 출력 channel마다 `scale`을 따로 둡니다(원인 2에서 자세히 봅니다). top-1은 66.3%로 FP32보다 높은데, 답은 다섯 장 중 한 장꼴로 바뀌었습니다. 좋아진 것이 아니라, 틀리던 사진 일부가 우연히 맞고 맞던 사진 일부가 틀린 것입니다. 정확도만 봤다면 문제가 없다고 넘겼을 설정입니다. 정답이 없는 현장 데이터에서도 두 번째 숫자는 잴 수 있습니다.

## 원인 1 — calibration 입력

답이 크게 무너졌다면 여기부터 봅니다. 출력에서 가장 크게 무너진 두 줄은 모두 calibration 입력이 잘못된 경우입니다. 첫 층의 입력 범위가 어떻게 잡혔는지 보면 이유가 보입니다.

![세 calibration이 잡은 입력 범위. 제대로 전처리하면 -2.12에서 2.64까지를 256칸으로 나누고, 어두운 사진만 쓰면 0보다 큰 쪽이 잘리며, 정규화를 빠뜨리면 0보다 작은 쪽이 잘리고 남은 범위도 네 칸만 씀](/images/blog/modern-recipes/diagrams/part12-04-calibration-range.svg)

- **정규화를 빠뜨림(7.8%):** calibration 때만 0~255를 그대로 넣었습니다. 도구는 입력이 0~255라고 믿고 한 칸을 1.0으로 잡습니다. 실제로 들어오는 값은 -2.12~2.64이므로 256칸 가운데 네 칸만 쓰입니다. 0보다 작은 값은 잘려서, 0~0.5의 값은 반올림돼서 0이 되므로 픽셀의 66%가 0입니다. 변환은 오류 없이 끝납니다.
- **어두운 사진만 씀(33.4%):** 같은 사진을 밝기 15%로 낮춰 calibration했습니다. 밤에 모은 사진만으로 변환하고 낮에 쓰는 상황입니다. 어두운 사진의 값은 -1.14를 넘지 않지만, ONNX Runtime은 실수 0을 언제나 범위에 넣으므로 범위는 -2.12~0이 됩니다. 0보다 큰 밝은 쪽이 빠져 픽셀의 46%가 잘립니다.

장수의 영향은 이보다 작습니다. 한 장으로도 58.1%가 나왔고, 10장이면 64.2%로 100장과 비슷합니다. 스크립트와 별도로 600장까지 늘려 봐도 FP32와 같은 답은 87.5%로 100장의 88.1%와 차이가 없었습니다. LiteRT 문서는 [100~500개](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/post_training_quantization)를 권합니다. **장수를 늘리기 전에 전처리가 추론 때와 같은지, 실제로 만날 밝기와 장면이 들어 있는지를 봅니다.**

확인은 간단합니다. 변환한 모델에서 입력의 `scale`과 `zero_point`를 읽어 범위로 되돌립니다. `(-128 - zero_point) × scale`부터 `(127 - zero_point) × scale`까지가 모델이 기대하는 입력입니다. 이 값이 전처리한 입력의 범위와 다르면 더 볼 것이 없습니다.

```python title="quant_range.py"
from onnx import load, numpy_helper
for name in ("raw.onnx", "dark.onnx", "int8.onnx"):
    init = {i.name: numpy_helper.to_array(i) for i in load(name).graph.initializer}
    scale, zero = float(init["input_scale"]), int(init["input_zero_point"])
    print(f"{name:10s} {(-128 - zero) * scale:6.2f} {(127 - zero) * scale:6.2f}")
```

```text
$ venv/bin/python quant_range.py
raw.onnx     0.00 255.00
dark.onnx   -2.12   0.00
int8.onnx   -2.13   2.63
```

전처리한 입력은 -2.12~2.64이므로 맞는 것은 `int8.onnx`뿐입니다.

## 원인 2 — weight의 scale이 하나뿐인 경우

calibration이 맞다면 다음은 weight입니다. `per-tensor`는 층 하나에 `scale`을 하나만 두고, `per-channel`은 출력 channel마다 따로 둡니다. channel마다 값의 크기가 다르면 하나로는 모두를 담기 어렵습니다. MobileNetV2의 층을 살펴보면 다음과 같습니다.

```python title="quant_layers.py"
from quant_common import *
from onnx import numpy_helper

g = onnx.load("model17.onnx").graph
init = {i.name: numpy_helper.to_array(i) for i in g.initializer}
rows = []
for n in g.node:
    if n.op_type != "Conv":
        continue
    w = init[n.input[1]].reshape(len(init[n.input[1]]), -1)   # one row per output channel
    group = next(a.i for a in n.attribute if a.name == "group")
    top = np.abs(w).max(1)
    step = top.max() / 127                                    # one scale for the whole layer
    zeroed = (np.abs(np.round(w / step)).max(1) == 0).sum()
    rows.append((top.max() / np.median(top), n.name, group, len(w),
                 top.min(), np.median(top), top.max(), zeroed))
print("layer     groups  channels  min |w|max  median  max     max/median  all-zero channels")
for r in sorted(rows, reverse=True)[:6]:
    print(f"{r[1]:9s} {r[2]:6d}  {r[3]:8d}  {r[4]:10.4f}  {r[5]:6.2f}  {r[6]:5.2f}  {r[0]:10.1f}  {r[7]:d}")
print("layers", len(rows), " grouped layers in the top 10:",
      sum(r[2] > 1 for r in sorted(rows, reverse=True)[:10]))
```

```text
$ venv/bin/python quant_layers.py
layer     groups  channels  min |w|max  median  max     max/median  all-zero channels
Conv_80      960       960      0.3367    1.32   9.97         7.6  0
Conv_18      144       144      0.3489    0.81   5.91         7.3  0
Conv_46      384       384      0.0599    1.57  11.30         7.2  0
Conv_7        96        96      0.1933    0.90   6.36         7.1  0
Conv_92      960       960      0.0431    1.33   8.94         6.7  0
Conv_2        32        32      0.0068    2.36  15.07         6.4  5
layers 52  grouped layers in the top 10: 10
```

`Conv_2`에서 가장 큰 channel은 15.07이고 가장 작은 channel은 0.0068입니다. 한 칸이 15.07 / 127 = 0.119이므로, 작은 channel의 값은 반 칸에도 못 미쳐 모두 0이 됩니다. 32개 channel 가운데 5개가 이렇게 통째로 사라졌습니다. 자 하나로 15 m 건물과 7 mm 나사를 함께 재는 셈입니다.

차이가 큰 층 열 개는 모두 groups가 1보다 큰 층입니다. channel마다 따로 계산하는 깊이별 합성곱(depthwise convolution)으로, 모바일용 모델에 많습니다. 그래서 모바일 모델일수록 per-channel이 필요합니다. 위 결과에서 per-channel로 바꾸자 FP32와 같은 답이 80.4%에서 88.1%로 올랐고, 파일은 channel마다 `scale`을 적느라 0.24 MB 커졌습니다.

LiteRT 명세는 `CONV_2D`와 `DEPTHWISE_CONV_2D`의 weight를 per-channel(명세의 이름은 per-axis)로 정해 두었습니다. ONNX Runtime의 `quantize_static()`은 `per_channel`의 기본값이 `False`이므로 직접 켭니다. 가속기가 per-channel을 받지 않는다면 이 층들이 먼저 문제가 됩니다.

## 원인 3 — activation의 칸이 모자란 경우

두 가지를 고쳐도 88.1%입니다. 나머지 12%는 어디서 올까요? activation만 INT16으로 바꾸면 단서가 나옵니다. 칸이 65,536개라 activation의 오차가 거의 사라지므로, 이때 남는 차이는 weight를 INT8로 줄인 것만으로 생기는 차이입니다.

| 남겨 둔 오차 | FP32와 같은 답 |
|--------------|---------------:|
| weight와 activation 모두 INT8 | 88.1% |
| weight만 INT8 (activation은 INT16) | 93.2% |
| weight만 INT8, per-tensor (activation은 INT16) | 83.5% |
| activation만 INT8 (weight는 FP32) | 87.5% |

마지막 줄은 위 스크립트에 없습니다. 변환한 모델의 weight를 원래 값으로 되돌려 그래프 최적화를 끄고 따로 돌렸습니다. 같은 조건에서 둘 다 INT8인 모델은 88.6%입니다.

activation을 INT16으로 넓히면 88.1%가 93.2%로 오릅니다. 남은 6.8%p는 weight를 INT8로 줄인 것만으로도 생기는 차이입니다. 거꾸로 activation만 INT8로 줄여도 12.5%가 바뀌므로, 이 모델에서는 activation 쪽이 더 큰 원인입니다. **두 차이를 더해도 전체 차이가 되지는 않습니다.** 두 오차가 같은 사진의 답을 바꾸기도 하기 때문입니다.

per-tensor였다면 activation을 INT16으로 넓혀도 83.5%에 그치므로, 원인 2를 먼저 고쳐야 한다는 순서도 여기서 나옵니다.

INT16 activation은 진단용으로만 쓰는 설정이 아닙니다. weight는 그대로 INT8이라 파일은 커지지 않고, LiteRT에도 [16x8](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/post_training_quantization)이라는 이름으로 있습니다. 대신 중간 결과를 담는 RAM이 두 배가 됩니다. LiteRT 문서는 이 방식을 실험 기능으로 분류하고, INT8보다 느리며 기존 하드웨어 가속 delegate와 맞지 않는다고 적습니다.

다른 손잡이도 돌려 봤습니다. 비율은 모두 FP32와 같은 답의 비율이고, 극단값 버리기는 위 스크립트에 없어 `quantize()`에 인자를 더해 따로 돌렸습니다.

- **일부 층만 FP32로 남기기:** 마지막 합성곱 열 개부터 출력까지(맨 끝의 완전 연결 층 포함) 빼면 91.3%로 오르지만 파일이 12.1 MB로 커집니다. INT16 activation의 93.2%보다 높지 않으면서 파일은 세 배 큽니다. 정수 연산만 하는 NPU라면 빼 둔 층이 CPU에서 돕니다.
- **극단값 버리기:** 기본 calibration은 본 값의 최솟값과 최댓값을 그대로 씁니다. `calibrate_method=CalibrationMethod.Percentile`에 `extra_options={"CalibPercentile": 99.99}`를 주면 90.8%로 올랐습니다. 99.9를 주면 81.9%로 떨어졌으니 값을 바꿀 때마다 다시 잽니다.
- **대칭 activation:** `zero_point`를 0으로 고정하면 81.1%입니다. 한쪽으로 치우친 값에서 칸의 절반을 버리기 때문입니다. TensorRT 10.3처럼 이 설정이 필요한 도구가 있으므로([12-05](/blog/embedded/modern-recipes/part12-05-tensorrt)) 미리 재 둡니다.

## 남은 차이를 받아들일지 정합니다

받아들일지는 재기 전에 정한 기준과 비교해 정합니다. 예를 들어 정확도 손해를 2%p까지 허용하기로 했다면 이 모델은 통과하고, 1%p까지라면 아래 표의 넷째 줄로 갑니다.

출력의 마지막 두 줄이 판단 재료입니다. 답이 바뀐 119장 가운데 맞다가 틀린 것이 39장, 틀리다가 맞은 것이 24장, 틀린 채 다른 답으로 바뀐 것이 56장입니다. 정확도로는 15장, 1.5%p 손해입니다. 1,000장에서 39 대 24는 우연으로도 나올 만한 차이라, 이 손해가 얼마인지 정확히 알려면 사진이 더 필요합니다.

[ONNX Model Zoo의 표](https://github.com/onnx/models/tree/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/classification/mobilenet)에는 같은 모델이 ImageNet 검증 세트에서 FP32 69.48%, 다른 도구(Intel Neural Compressor)로 만든 QDQ INT8은 67.40%로 적혀 있습니다. 이 글은 열 종의 160 px 사진을 키워 썼으므로 정확도 자체가 아니라 줄어든 폭만 견줍니다. 표에서는 2.08%p, 여기서는 1.5%p입니다.

바뀐 답은 원래부터 아슬아슬하던 사진에 몰려 있습니다. FP32 모델이 1등과 2등에 준 점수의 차이는 답이 그대로인 사진에서 중앙값 2.37, 바뀐 사진에서 0.30입니다. 제품에서 점수가 낮은 결과를 버리는 문턱을 두고 있다면, INT8로 바꾼 뒤 그 문턱을 다시 정합니다.

고치는 순서를 정리하면 다음과 같습니다.

| 증상 | 먼저 볼 것 | 고치는 법 |
|------|------------|-----------|
| 거의 다 틀림 | 입력의 `scale`·`zero_point`가 나타내는 범위 | calibration 전처리를 추론과 같게 |
| 특정 조건에서만 틀림 | 그 조건의 입력이 calibration에 있는지 | 대표 입력을 보탬 |
| 정확도는 비슷한데 답이 자주 바뀜 | weight가 per-tensor인지 | per-channel |
| 위를 다 고쳐도 모자람 | INT16 activation으로 얼마나 돌아오는지 | INT16 activation, 극단값 버리기 |
| INT16 activation으로도 모자라거나, 가속기가 INT16을 지원하지 않음 | 극단값 버리기까지 해 본 결과가 목표에 못 미치는지 | QAT |

### QAT로 넘어갈 때

QAT는 학습 그래프 안에 "INT8로 바꿨다가 되돌리는" 연산을 끼워 넣습니다. 모델은 반올림된 값을 보면서 학습하므로, 반올림돼도 답이 바뀌지 않는 쪽으로 weight가 움직입니다. weight와 activation의 반올림을 함께 겪으며 학습하므로, PTQ 설정을 다 맞춰도 목표에 못 미칠 때 씁니다.

[LiteRT 문서](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/model_optimization)에 두 방법을 비교한 값이 있습니다. MobileNet-v2의 top-1이 원래 0.719, PTQ 뒤 0.637, QAT 뒤 0.709입니다. PTQ에서 8.2%p를 잃던 것이 1.0%p로 줄었습니다. 같은 문서의 다른 표에서는 0.718이 0.7126이 되어 손해가 0.5%p뿐입니다. 도구의 판과 설정이 다르면 결과가 이만큼 달라지므로, QAT를 시작하기 전에 PTQ를 제대로 했는지부터 확인합니다. 이 글에서 QAT는 실행하지 않았습니다.

## INT4는 왜 LLM에서 많이 쓸까

INT4는 weight 하나에 칸이 16개입니다. 같은 모델의 weight만 폭을 줄여 봤습니다. activation은 FP32로 두고 channel마다 `scale`을 줬습니다.

```python title="quant_bits.py"
from quant_common import *
from onnx import numpy_helper

test, label = images("val", 100)
fp = predict("model17.onnx", test).argmax(1)
for bits in (8, 6, 5, 4):
    m = onnx.load("model17.onnx")
    init = {i.name: i for i in m.graph.initializer}
    for n in m.graph.node:
        if n.op_type not in ("Conv", "Gemm"):
            continue
        t = init[n.input[1]]                   # weight: round to `bits`, store back as float
        w = numpy_helper.to_array(t)
        step = np.abs(w).reshape(len(w), -1).max(1) / (2 ** (bits - 1) - 1)
        step = step.reshape(-1, *[1] * (w.ndim - 1))
        t.CopyFrom(numpy_helper.from_array((np.round(w / step) * step).astype(np.float32), t.name))
    onnx.save(m, "bits.onnx")
    ans = predict("bits.onnx", test).argmax(1)
    print(f"weight {bits} bit, activation FP32: top-1 {100 * (ans == label).mean():.1f}%"
          f"  same as FP32 {100 * (ans == fp).mean():.1f}%", flush=True)
```

```text
$ venv/bin/python quant_bits.py
weight 8 bit, activation FP32: top-1 64.5%  same as FP32 93.2%
weight 6 bit, activation FP32: top-1 55.3%  same as FP32 67.2%
weight 5 bit, activation FP32: top-1 51.1%  same as FP32 55.1%
weight 4 bit, activation FP32: top-1 6.3%  same as FP32 6.8%
```

8-bit 줄의 93.2%는 앞에서 activation을 INT16으로 넓혔을 때와 같습니다. weight만 INT8로 줄였을 때의 차이가 6.8%p라는 것을 다른 방법으로 확인한 셈입니다. 한 bit를 줄일 때마다 칸이 두 배로 커지고, 4-bit에서는 사실상 답을 못 맞힙니다. 이 모델처럼 weight가 350만 개뿐인 작은 합성곱 모델에서는 PTQ만으로 INT4를 쓰기 어렵습니다.

LLM(Large Language Model)은 사정이 다릅니다. weight가 수십억 개라 파일과 메모리 크기부터 문제가 됩니다. 아래 방법 가운데 앞의 셋은 weight만 4-bit 안팎으로 줄입니다. 정확도는 다음 방법으로 지킵니다.

- **작은 묶음마다 scale:** llama.cpp는 weight를 작은 블록으로 나눠 저마다 `scale`을 줍니다. 이 `scale`까지 더하면 weight 하나에 4.5 bit이고, `Q4_K_M`은 일부 층을 6-bit 형식으로 남깁니다. 그래서 Llama 3.1 8B에서 실제로는 weight 하나에 [4.8944 bit](https://github.com/ggml-org/llama.cpp/blob/77a37b367baaca967afca253eb0dec50987986c2/tools/quantize/README.md)를 씁니다. 파일은 F16의 14.96 GiB에서 4.58 GiB가 됩니다.
- **[GPTQ](https://arxiv.org/abs/2210.17323):** weight를 바꿨을 때의 영향을 2차 미분 정보로 근사해, 재학습 없이 weight를 3~4 bit로 줄입니다.
- **[AWQ](https://arxiv.org/abs/2306.00978):** 큰 activation을 만나는 일부 channel이 중요하다고 보고, channel마다 배율을 조절해 그 weight를 보호합니다.
- **[SmoothQuant](https://arxiv.org/abs/2211.10438):** 이것은 INT8용입니다. activation의 극단값이 문제일 때 그 부담을 weight 쪽으로 옮깁니다. 원인 3을 다루는 방법입니다.

세 논문의 설명은 초록에서 옮긴 것이고 직접 돌려 보지 않았습니다. 변형별 크기와 품질을 실제로 잰 결과는 [12-11](/blog/embedded/modern-recipes/part12-11-on-device-llm)에 있습니다.

## 같은 손잡이를 LiteRT에서 찾기

MCU나 Ethos-U로 간다면 형식이 `.tflite`입니다. 이름만 다를 뿐 정할 것은 같습니다. 다음은 [LiteRT 문서](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/post_training_quantization)의 API로 쓴 예이고, 이 글에서는 실행하지 않았습니다. `model`은 학습을 마친 Keras 모델이고 `calib_images`는 전처리를 끝낸 입력 배열입니다. 둘 다 독자의 것으로 채웁니다.

```python
import tensorflow as tf

converter = tf.lite.TFLiteConverter.from_keras_model(model)
converter.optimizations = [tf.lite.Optimize.DEFAULT]

def representative_dataset():                  # calibration inputs, preprocessed as in training
    for x in calib_images[:500]:
        yield [tf.cast(x[None, ...], tf.float32)]

converter.representative_dataset = representative_dataset
converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
converter.inference_input_type = tf.int8
converter.inference_output_type = tf.int8

with open("model_int8.tflite", "wb") as f:
    f.write(converter.convert())
```

| 정할 것 | ONNX Runtime | LiteRT |
|---------|--------------|--------|
| calibration 입력 | `CalibrationDataReader` | `representative_dataset` |
| per-channel weight | `per_channel=True` | 합성곱은 명세가 per-channel |
| INT16 activation | `activation_type=QuantType.QInt16` | `supported_ops`에 `EXPERIMENTAL_TFLITE_BUILTINS_ACTIVATIONS_INT16_WEIGHTS_INT8` |
| 층별 진단 | `onnxruntime.quantization.qdq_loss_debug` | [Quantization Debugger](https://developers.google.com/edge/litert/conversion/tensorflow/quantization/quantization_debugger) |

`TFLITE_BUILTINS_INT8`만 허용하면 INT8로 바꿀 수 없는 연산이 있을 때 변환이 오류로 멈춥니다. 정수만 처리하는 NPU에서는 조용히 실수 연산이 섞이는 것보다 이편이 낫습니다. 만든 모델을 MCU에서 돌리는 법은 [12-06](/blog/embedded/modern-recipes/part12-06-tflite-micro)에서 다룹니다.

## 보드로 가기 전에

PC에서 잰 값이 보드에서도 맞는 것과 아닌 것을 나눠 둡니다.

| PC에서 잰 것 | 보드에서도 쓸 수 있나 |
|--------------|----------------------|
| 파일 크기, `scale`과 `zero_point` | 그대로. 단, NPU 컴파일러가 weight를 다시 압축하면 크기는 달라짐 |
| 원인을 가르는 순서 | 그대로 |
| 정확도와 답이 바뀐 비율 | 후보를 고르는 데까지만. 같은 INT8 모델도 계산하는 커널이 다르면 답이 바뀜. 이 모델은 같은 PC에서 그래프 최적화를 끄기만 해도 1,000장 중 99장이 달라짐 |
| 추론 시간 | 쓸 수 없음. 보드에서 잼 |

보드에서는 같은 입력 몇 장을 PC와 보드에 넣고 출력을 비교하는 일부터 합니다. 고른 답만 보지 말고 출력값의 차이를 봅니다. 크게 다르면 먼저 모델에 들어가는 입력 텐서가 PC와 같은지 확인하고, 같다면 NPU 컴파일러의 변환 결과와 드라이버를 봅니다.

> ⚠️ INT8 입력에 실수나 원본 픽셀을 그대로 넣음

위 LiteRT 예처럼 입력까지 INT8로 바꾼 모델은 호출하는 쪽이 `q = round(x / scale) + zero_point`를 계산하고, -128~127을 벗어난 값을 양 끝으로 자른 뒤 넣습니다. 자르지 않고 `int8_t`로 바꾸면 밝은 값이 어두운 값으로 뒤집힐 수 있습니다. `x`는 정규화까지 끝낸 값입니다. 빠뜨리면 원인 1과 똑같은 증상이 보드에서만 나타납니다. 이 글의 QDQ 모델은 입력이 실수이고 변환이 그래프 안에 있어, PC 시험에서는 이 실수가 드러나지 않습니다.

> ⚠️ 그래프에서 활성화 함수가 사라짐

원래 모델에는 0~6으로 자르는 `Clip`이 35개 있는데 변환한 모델에는 없습니다. 오류가 아닙니다. 그 출력의 INT8 범위를 0~6 안으로 잡으면 범위 밖의 값은 양자화할 때 이미 잘리므로 `Clip`이 따로 필요 없습니다.

## 정리

- INT8의 오차는 범위를 어떻게 잡느냐에서 나옵니다. weight의 범위는 모델이, activation의 범위는 calibration 입력이 정합니다.
- 크게 무너지면 calibration 전처리부터 봅니다. 이 글에서는 정규화 한 줄이 65.6%를 7.8%로 만들었습니다.
- 정확도와 함께 FP32와 같은 답의 비율을 잽니다. per-tensor의 문제는 정확도에 나타나지 않았습니다.
- activation을 INT16으로 바꿔 보면 activation을 넓혀서 어디까지 돌아오는지 알 수 있습니다. 그래도 목표에 모자라거나 가속기가 INT16을 지원하지 않으면 QAT를 생각합니다.

다음 편은 [TensorRT](/blog/embedded/modern-recipes/part12-05-tensorrt)입니다. 모델을 NVIDIA GPU에서 실행할 엔진으로 만듭니다.

## 관련 항목

- [12-03: NPU 구성 비교](/blog/embedded/modern-recipes/part12-03-npu-architecture) — INT8 모델을 받는 쪽인 NPU가 시간을 어디에 쓰는지 봅니다.
- [12-06: TFLite Micro](/blog/embedded/modern-recipes/part12-06-tflite-micro) — INT8 모델을 Cortex-M에서 실행하고 필요한 RAM을 잽니다.
- [12-07: ONNX Runtime](/blog/embedded/modern-recipes/part12-07-onnx-runtime) — calibration 없이 weight만 미리 바꾸는 dynamic quantization을 다룹니다.
- [12-11: 온디바이스 LLM](/blog/embedded/modern-recipes/part12-11-on-device-llm) — 4-bit 모델을 직접 만들고 품질을 비교합니다.
