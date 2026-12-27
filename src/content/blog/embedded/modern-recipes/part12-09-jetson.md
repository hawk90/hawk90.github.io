---
title: "Jetson Orin 실행 경로 선택 — GPU·DLA·공유 메모리"
slug: "embedded/modern-recipes/part12-09-jetson"
date: 2026-04-21T09:07:00
description: "GPU가 모자란 Jetson Orin에서 모델 하나를 DLA로 옮기면 해결되는지 계산과 NVIDIA 공개 수치로 따져 보고, INT8로 양자화하기 전에 시간부터 재서 옮길지 정하는 순서를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 145
tags: [recipes, jetson, tensorrt, dla, vpi]
topics: ["embedded"]
---

## 한 줄 요약

> **DLA는 GPU보다 느려도 됩니다.** GPU가 다른 일을 하는 동안 모델 하나를 통째로 맡아 주면 전체 응답이 빨라집니다. 다만 DLA 쪽이 GPU에서 둘 다 돌릴 때보다 늦게 끝나거나, 전력 모드가 낮아 한 프레임 안에 일을 못 끝내면 이득이 사라집니다. 그래서 INT8로 양자화하기 전에 시간부터 잽니다.

## 어떤 상황에서 쓰나

Jetson AGX Orin 64GB에 30 fps 카메라를 붙이고 기본 전력 모드인 30 W에서 모델 두 개를 돌립니다. 사람의 자세를 추정하는 모델이 GPU에서 20 ms, 물체를 검출하는 모델이 18 ms 걸립니다. 더하면 38 ms라 프레임 간격 33.3 ms를 넘습니다. 그런데 이 칩에는 DLA(Deep Learning Accelerator)라는 추론 전용 블록이 따로 있고, 지금은 놀고 있습니다. **물체 검출을 DLA로 옮기면 해결될까요?**

이 글은 이 질문을 따라갑니다. 옮길 수 있는 모듈인지 보고, 얼마나 느려도 되는지 계산하고, 보드에서 시간을 먼저 잰 뒤 양자화할지 정합니다. [추론 파이프라인](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)에서 단계별 시간을 재는 법과 [TensorRT 편](/blog/embedded/modern-recipes/part12-05-tensorrt)에서 엔진을 만드는 법을 안다고 보고 씁니다.

Jetson 보드가 없어 아래 명령은 실행하지 못했습니다. 실행한 것은 시간표를 계산하는 Python 스크립트 하나입니다. GPU의 20 ms와 18 ms는 30 W 모드에서 쟀다고 가정한 예이고, DLA의 시간은 NVIDIA가 공개한 처리량을 뒤집어 계산한 값입니다. 범위는 Orin과 [JetPack 6.2](https://developer.nvidia.com/embedded/jetpack-sdk-62)(Jetson Linux 36.4.3, CUDA 12.6, TensorRT 10.3, VPI 3.2, DLA 3.14)입니다.

## 내 모듈에 DLA가 있는지부터 봅니다

같은 Orin이라도 들어 있는 블록이 다릅니다. [NVIDIA Orin 사양표](https://www.nvidia.com/en-us/autonomous-machines/embedded-systems/jetson-orin/)(판 표기 없음, 2026-12-27 확인)에서 필요한 부분만 옮겼습니다. PVA(Programmable Vision Accelerator)는 필터 같은 영상 처리를 맡는 블록이고, 뒤에서 다시 나옵니다.

| 모듈 | DLA | DLA INT8 성능(dense) | PVA |
| --- | --- | ---: | --- |
| AGX Orin 64GB | 2개 | 52.5 TOPS | 있음 |
| AGX Orin 32GB | 2개 | 46 TOPS | 있음 |
| Orin NX 16GB | 2개 | 40 TOPS | 있음 |
| Orin NX 8GB | 1개 | 20 TOPS | 있음 |
| Orin Nano 8GB·4GB | 없음 | — | 없음 |

Orin Nano라면 여기서 끝입니다. 모델을 줄이거나 GPU 안에서 해결해야 합니다. 개발은 AGX에서 하고 제품은 Nano로 내는 경우에는 이 표를 먼저 봐야 나중에 되돌리지 않습니다.

![CPU와 GPU가 같은 DRAM을 이용하고 DLA와 PVA·VIC는 모듈 및 소프트웨어 지원에 따라 선택하는 실행 경로임을 나타내는 개념도](/images/blog/modern-recipes/diagrams/part12-09-execution-paths.svg)

실선 상자는 모든 Orin에 있고, 점선 상자는 모듈과 라이브러리가 지원할 때만 쓸 수 있습니다. 모두 같은 DRAM을 나눠 쓴다는 점도 기억해 둡니다. 뒤에서 예상과 측정이 어긋나는 가장 큰 이유가 됩니다.

## DLA는 얼마나 느려도 될까

NVIDIA의 [DLA 자료](https://github.com/NVIDIA/Deep-Learning-Accelerator-SW/tree/b8226b87cfb330f1a6315a548d06567a55217213/FAQ#how-does-the-inference-latency-on-dla-compare-to-that-of-gpu)는 모델 하나만 놓고 보면 DLA 하나가 GPU보다 오래 걸린다고 적습니다. 그래도 GPU가 바쁠 때는 이득일 수 있습니다.

같은 자료의 [성능표](https://github.com/NVIDIA/Deep-Learning-Accelerator-SW/tree/b8226b87cfb330f1a6315a548d06567a55217213#dla-dense-performance)에서 물체 검출 모델인 RetinaNet ResNeXt-50(800×800, INT8)을 봅니다. AGX Orin 64GB의 DLA 두 개를 합친 처리량을 JetPack 5.1.1에서 잰 값입니다. 오른쪽 칸은 두 DLA가 똑같이 나눠 했다고 보고 처리량을 뒤집은 값입니다. 한 장의 지연을 잰 것이 아니므로 실제 지연은 이보다 길 수 있습니다.

| 전력 모드 | DLA 두 개의 처리량 | DLA 하나가 한 장에 쓰는 시간(계산) |
| --- | ---: | ---: |
| MAXN | 78장/s | 25.6 ms |
| 50 W | 72장/s | 27.8 ms |
| 30 W | 71장/s | 28.2 ms |
| 15 W | 36장/s | 55.6 ms |

이 값을 넣어 시간표를 계산합니다. 30 W 모드에서 DLA는 28 ms입니다. 15 W 모드에서는 DLA가 56 ms로 늘고 GPU도 느려집니다. [r36.4.3 전력 관리 문서](https://docs.nvidia.com/jetson/archives/r36.4.3/DeveloperGuide/SD/PlatformPowerAndPerformance/JetsonOrinNanoSeriesJetsonOrinNxSeriesAndJetsonAgxOrinSeries.html)의 표에서 GPU는 30 W일 때 TPC(GPU의 연산 묶음) 4개가 612 MHz, 15 W일 때 3개가 408 MHz로 돕니다. 개수와 클록을 곱하면 절반이므로 자세 추정을 40 ms로 둡니다. 자세 추정은 언제나 GPU에서 먼저 돌고, GPU와 DLA는 도착한 순서대로 하나씩 처리한다고 둡니다. DRAM 경합과 형식 변환은 넣지 않았으므로 실제보다 좋게 나오는 계산입니다.

```python title="dla_schedule.py"
"""When does each frame finish if one model moves from the GPU to the DLA?"""
import heapq

PERIOD, FRAMES = 33.3, 300           # 30 fps, about 10 s

def run(first, model):
    ready = [(f * PERIOD, i, f, chain) for f in range(FRAMES)
             for i, chain in enumerate((first, model))]
    heapq.heapify(ready)
    idle = {"GPU": 0.0, "DLA": 0.0}  # when each engine becomes free
    late = [0.0] * FRAMES
    while ready:                     # each engine serves jobs in arrival order
        t, i, f, chain = heapq.heappop(ready)
        engine, ms = chain[0]
        t = idle[engine] = max(t, idle[engine]) + ms
        if chain[1:]:
            heapq.heappush(ready, (t, i, f, chain[1:]))
        else:
            late[f] = max(late[f], t - f * PERIOD)
    return late

GPU, DLA = "GPU", "DLA"
for name, pose, model in (           # pose stays on the GPU and is queued first
    ("A all on GPU", 20, [(GPU, 18)]),
    ("B all on DLA", 20, [(DLA, 28)]),
    ("C tail on GPU", 20, [(DLA, 28), (GPU, 4)]),
    ("D middle on GPU", 20, [(DLA, 14), (GPU, 4), (DLA, 14)]),
    ("E B at 15 W", 40, [(DLA, 56)]),
    ("F small, GPU", 10, [(GPU, 10)]),
    ("G small, DLA", 10, [(DLA, 28)]),
):
    late = run([(GPU, pose)], model)
    print(f"{name:16s} first {late[0]:5.1f} ms   300th {late[-1]:7.1f} ms")
```

```text
$ python3 dla_schedule.py
A all on GPU     first  38.0 ms   300th  1443.3 ms
B all on DLA     first  28.0 ms   300th    28.0 ms
C tail on GPU    first  32.0 ms   300th    32.0 ms
D middle on GPU  first  38.0 ms   300th    38.0 ms
E B at 15 W      first  56.0 ms   300th  6843.3 ms
F small, GPU     first  20.0 ms   300th    20.0 ms
G small, DLA     first  28.0 ms   300th    28.0 ms
```

- **A. 모두 GPU:** 프레임마다 4.7 ms씩 밀려 10초 뒤에는 1.4초 늦은 결과가 나옵니다.
- **B. 통째로 DLA:** 18 ms짜리 일이 28 ms로 느려졌는데 전체는 38 ms에서 28 ms로 줄었습니다. 두 일이 겹쳐 돌기 때문입니다.
- **C. 끝의 4 ms가 GPU에:** 검출 결과를 추리는 마지막 단계(NMS)는 위 표의 모델에서도 언제나 GPU가 맡습니다. DLA가 끝날 때 GPU가 비어 있어 바로 이어집니다.
- **D. 가운데 4 ms가 GPU에:** 남은 일의 양은 C와 같은데 6 ms가 더 걸립니다. DLA가 앞부분을 끝내고도 GPU의 자세 추정이 끝나기를 기다립니다. 응답은 A의 첫 프레임과 같은 38 ms지만 A처럼 밀리지는 않습니다. 한 프레임에 GPU는 24 ms, DLA는 28 ms만 일하므로 300번째 프레임도 38 ms입니다.
- **E. 15 W 모드에서 B:** 계속 밀립니다. DLA의 56 ms뿐 아니라 GPU에 혼자 남은 자세 추정 40 ms도 33.3 ms를 넘습니다. 모델을 옮기는 것으로는 풀리지 않고 전력 모드를 올리거나 모델을 줄여야 합니다.
- **F와 G. 작은 모델 둘:** GPU에서 10 ms씩이면 둘을 이어 돌려도 20 ms입니다. 하나를 28 ms짜리 DLA로 옮기면 오히려 28 ms로 늦어집니다.

![세 배치의 한 프레임 시간표. 모두 GPU면 38 ms로 33.3 ms를 넘고, 검출 모델을 통째로 DLA로 옮기면 28 ms, 가운데 4 ms가 GPU에 남으면 DLA가 10 ms를 기다려 38 ms이지만 다음 프레임이 밀리지는 않음](/images/blog/modern-recipes/diagrams/part12-09-dla-schedule.svg)

그림의 D는 33.3 ms 선을 넘지만 다음 프레임을 막지는 않습니다. 밀리는지와 빨라지는지는 다른 문제라 조건도 둘로 나눕니다.

- **밀리지 않으려면** GPU와 DLA가 각각 한 프레임에 맡은 일을 프레임 간격 안에 끝내야 합니다.
- **빨라지려면** DLA로 옮긴 모델이 모두 GPU에서 돌릴 때보다 먼저 끝나야 합니다. GPU로 돌아오는 구간이 있다면 그때 GPU가 비어 있어야 하고, 맨 끝에 있을수록 맞추기 쉽습니다.

GPU에 이 모델 하나뿐이라면 응답 시간을 줄이려고 옮길 이유는 없습니다. 이때 남는 이유는 전력입니다. 같은 자료의 측정에서 DLA의 와트당 처리량은 GPU의 약 3~5배였습니다(가속기 전력만 계산).

## 옮기기 쉬운 모델인지 봅니다

DLA는 합성곱 신경망을 위해 회로가 고정된 블록입니다. 다음은 [TensorRT 10.x의 DLA 문서](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/work-with-dla.html)가 적은 제약 가운데 모델을 고를 때 자주 걸리는 것입니다.

| 확인할 것 | DLA의 제약 |
| --- | --- |
| 정밀도 | INT8과 FP16만 |
| 입력 크기 | 실행 중에 바뀔 수 없음. [12-05](/blog/embedded/modern-recipes/part12-05-tensorrt)의 동적 프로파일은 못 씀 |
| 합성곱 | 2D만, 커널 1~32, stride 1~8 |
| 풀링 | 최댓값·평균만, 창 크기 1~8 |
| 확대(Resize) | 정수 배만. nearest는 32배, bilinear는 4배까지 |
| Softmax | 축의 크기 1024까지(나머지 차원이 모두 1이면 예외) |

FP16으로 옮겨 놓고 느리다고 판단하지 않도록 주의합니다. Orin의 DLA는 INT8 성능을 키우는 대신 FP16 합성곱을 줄인 설계입니다. 같은 문서는 FP16 합성곱의 지연이 Xavier의 DLA보다 최대 2배 늘 수 있다고 적습니다. **Orin에서 DLA 후보는 INT8로 잽니다.** `trtexec`의 공식 예제에는 `--fp16`으로 DLA를 쓰는 명령도 있지만, 그 결과로 DLA를 탈락시키지 않습니다.

## 양자화하기 전에 시간부터 잽니다

INT8로 바꾸려면 대표 입력을 모으고 정확도를 다시 확인해야 합니다. 그 일을 하기 전에 옮길 가치가 있는지 알 수 있습니다. `trtexec`에 `--int8`만 주고 눈금 파일을 주지 않으면 임의의 눈금(scale)으로 엔진을 만듭니다([`sampleEngines.cpp`](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/common/sampleEngines.cpp#L392)). 답은 쓸 수 없지만 어느 계층이 DLA로 가는지와 걸리는 시간은 볼 수 있습니다. NVIDIA의 [모델 준비 문서](https://github.com/NVIDIA/Deep-Learning-Accelerator-SW/blob/b8226b87cfb330f1a6315a548d06567a55217213/scripts/prepare_models/README.md)도 이렇게 잰 지연이 진짜 눈금을 쓴 것과 비슷할 것이라고 적습니다.

입력 크기가 고정된, 양자화하지 않은 `model.onnx`로 시작합니다.

```bash
trtexec --onnx=model.onnx --int8 --useDLACore=0 --allowGPUFallback \
  --saveEngine=dla-timing.plan --skipInference --verbose > build-dla.log 2>&1
trtexec --loadEngine=dla-timing.plan --useDLACore=0 \
  --warmUp=1000 --duration=60 > run-dla.log 2>&1
grep -A20 'Layers Running on' build-dla.log
```

`--allowGPUFallback`은 DLA가 못 하는 계층을 GPU에서 돌리게 합니다. 이 옵션을 주면 거의 전부가 GPU에 남아도 빌드가 성공하므로, 성공했는지가 아니라 배치 목록을 봅니다. 다음은 [NVIDIA 튜토리얼](https://github.com/NVIDIA-AI-IOT/jetson_dla_tutorial)에 실린 2022년 로그입니다. 10.3에서 제목 문구가 같은지는 확인하지 못했습니다. `grep`에 안 걸리면 로그에서 `DlaLayer`를 찾습니다.

```text
[I] [TRT] ---------- Layers Running on DLA ----------
[I] [TRT] [DlaLayer] {ForeignNode[Conv_0]}
[I] [TRT] [DlaLayer] {ForeignNode[Relu_10...Conv_11]}
[I] [TRT] [DlaLayer] {ForeignNode[Relu_21...Conv_22]}
[I] [TRT] [DlaLayer] {ForeignNode[Relu_32...Conv_33]}
[I] [TRT] [DlaLayer] {ForeignNode[Relu_43]}
```

`ForeignNode` 하나가 DLA에서 끊기지 않고 도는 덩어리입니다. 이 모델은 다섯 덩어리로 끊겼으니 앞의 D가 여러 번 되풀이되는 셈입니다. 원인은 DLA가 지원하지 않는 GroupNorm이었고, BatchNorm으로 바꾸자 두 덩어리로 줄었습니다. 마지막까지 남은 GlobalAveragePool도 창 크기 8 이하의 AveragePool로 바꾸니 한 덩어리가 됐습니다. **덩어리가 여럿이면 양자화보다 계층 교체가 먼저입니다.**

덩어리가 하나인데도 시간이 모자라면 `--memPoolSize=dlaSRAM:1`을 더해 봅니다. Orin의 DLA는 하나마다 내부 SRAM이 1 MiB인데 TensorRT의 기본값은 0.5 MiB만 씁니다(앞의 DLA 문서). 덩어리가 여럿일 때 넘치지 않게 잡은 값이라, 하나뿐일 때는 다 써도 됩니다.

## 옮기기로 했다면 INT8 눈금을 넣습니다

시간이 맞으면 진짜 눈금을 넣습니다. 여기서 GPU와 길이 갈립니다. 12-05에서 Q/DQ 모델을 빌드할 때 쓴 `--stronglyTyped`는 [DLA에서 지원하지 않습니다](https://docs.nvidia.com/deeplearning/tensorrt/10.x.x/inference-library/precision-control.html). DLA에는 Q/DQ 노드가 없는 모델과 눈금 파일을 따로 넘깁니다.

NVIDIA의 [QDQ Translator](https://github.com/NVIDIA/Deep-Learning-Accelerator-SW/tree/b8226b87cfb330f1a6315a548d06567a55217213/tools/qdq-translator)가 이 둘을 나눠 줍니다. NVIDIA의 양자화 도구로 학습한 QAT 모델이 전제이고, activation은 텐서마다, weight는 채널마다 눈금을 둔 모델이어야 합니다.

```bash
python3 qdq_translator.py --input_onnx_models model_qat.onnx \
  --output_dir translated --add_unary_ew_scales_for_dla
trtexec --onnx=translated/model_qat_noqdq.onnx \
  --calib=translated/model_qat_precision_config_calib.cache \
  --useDLACore=0 --int8 --fp16 --allowGPUFallback \
  --precisionConstraints=prefer \
  --layerPrecisions=$(cat translated/model_qat_precision_config_layer_arg.txt) \
  --saveEngine=dla-int8.plan --skipInference --verbose > build-dla-int8.log 2>&1
```

이 도구의 문서는 TensorRT 8.6 기준이고, 10.3에서 그대로 되는지는 확인하지 못했습니다. 변환이 정확도를 바꾸기도 합니다. 문서의 표에서 ResNet-50v2는 75.77%가 73.87%로 떨어졌습니다. DLA가 아니라 RTX 3090에서 잰 값이므로 떨어질 수 있다는 예로만 봅니다.

변환한 엔진의 출력은 다음처럼 저장해 [12-05](/blog/embedded/modern-recipes/part12-05-tensorrt)의 참조와 비교합니다. 읽을 때도 `--useDLACore`를 줍니다. `ABS_TOL`과 `REL_TOL`에는 INT8용으로 미리 정한 허용 오차를 넣습니다.

```bash
trtexec --loadEngine=dla-int8.plan --useDLACore=0 \
  --loadInputs=input:input.bin --warmUp=0 --duration=0 --iterations=1 \
  --exportOutput=output-dla.json > check-dla.log 2>&1
python3 compare_output.py reference.json output-dla.json "$ABS_TOL" "$REL_TOL"
```

이어서 시험 사진 전체에서 FP32와 같은 답을 내는 비율([12-04](/blog/embedded/modern-recipes/part12-04-quantization))까지 봅니다. 시간도 이 엔진으로 다시 잽니다. 앞에서 시간만 보려고 만든 엔진과는 눈금이 다르고, `--fp16`과 `--layerPrecisions`가 더해져 INT8이 아닌 계층이 생길 수 있습니다.

> ⚠️ **TensorRT 버전을 올릴 계획이라면** 이 경로의 수명을 확인합니다. 눈금을 따로 넘기는 방식은 10.1에서 폐기 예정(deprecated)이 됐고 11.0에서 제거됐습니다([11.0.0 release notes](https://docs.nvidia.com/deeplearning/tensorrt/latest/getting-started/release-notes-11/11.0.0.html)). 위 명령은 10.x에만 해당합니다.

## 두 모델을 함께 돌려 판정합니다

지금까지의 측정은 DLA에서 모델 하나만 돌린 값입니다. 자세 추정과 함께 돌리면 더 느려질 수 있습니다. NVIDIA의 [FAQ](https://github.com/NVIDIA/Deep-Learning-Accelerator-SW/tree/b8226b87cfb330f1a6315a548d06567a55217213/FAQ#why-is-the-latency-higher-when-running-workloads-on-two-dla-cores-and-gpu)가 꼽은 이유는 셋입니다.

- GPU와 DLA가 같은 DRAM의 대역폭을 나눠 씁니다.
- 입출력이 DLA의 고유 형식이 아니면 앞뒤에 형식을 바꾸는 GPU 작업이 붙습니다. GPU를 비우려고 옮겼는데 GPU 일이 생깁니다.
- 프레임이 하나씩 일정한 간격으로 오면 DLA 작업의 시작과 완료 신호가 늦어질 수 있습니다.

비교하기 전에 전력 모드부터 고정합니다. `sudo /usr/sbin/nvpmodel -m <모드 번호>`로 바꾸고 아래 명령으로 기록합니다. AGX Orin 64GB의 30 W는 2번, 15 W는 1번이고, 바꿀 때 재부팅이 필요한 경우는 [앞 편](/blog/embedded/modern-recipes/part12-08-thermal)에 있습니다. 앞에서 DLA만 돌려 잰 시간도 같은 모드에서 잰 값이어야 합니다.

```bash
cat /etc/nv_tegra_release > platform.txt
dpkg-query -W 'nvidia-l4t-core' 'libnvinfer*' >> platform.txt
sudo /usr/sbin/nvpmodel -q > power-mode.txt
sudo /usr/bin/jetson_clocks --show > clocks.txt
```

`jetson_clocks --show`는 조회이고, 인자 없는 `jetson_clocks`는 클록 설정을 바꿉니다. 바꾼 뒤에 전력 모드를 다시 바꾸려면 재부팅이 필요합니다([r36.4.3 전력 관리 문서](https://docs.nvidia.com/jetson/archives/r36.4.3/DeveloperGuide/SD/PlatformPowerAndPerformance/JetsonOrinNanoSeriesJetsonOrinNxSeriesAndJetsonAgxOrinSeries.html#maximizing-jetson-orin-series-performance)). 측정하는 동안 다른 터미널에서 `tegrastats --interval 1000 > resources.log`로 클록, 온도, 전력을 함께 남깁니다. 간격의 단위는 ms이고 Ctrl-C로 끝냅니다. 오래 돌렸을 때의 판정은 앞 편의 방법을 따릅니다.

프로그램을 짜기 전에 `trtexec` 두 개를 동시에 돌려 서로 얼마나 느리게 하는지 봅니다. `pose-gpu.plan`은 자세 추정 모델로 만든 GPU 엔진입니다.

```bash
trtexec --loadEngine=pose-gpu.plan --warmUp=1000 --duration=60 \
  > together-gpu.log 2>&1 &
trtexec --loadEngine=dla-int8.plan --useDLACore=0 \
  --warmUp=1000 --duration=60 > together-dla.log 2>&1
wait
```

두 로그의 `Latency`를 각각 혼자 돌린 값과 비교합니다. 두 엔진이 쉬지 않고 도는 시험이라 30 fps로 돌릴 때와 조건이 다릅니다. 최종 판정은 [12-02](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)의 측정 틀로 합니다. 추론 스레드를 GPU용과 DLA용으로 나누고, 두 결과가 모두 나온 때를 프레임의 끝으로 보고 최악값을 잽니다.

## 추론 말고 영상 처리를 옮기는 방법

모델이 DLA에 맞지 않으면 GPU의 다른 일을 덜어 냅니다. 필터나 크기 조정 같은 전처리는 PVA나 VIC(Video and Image Compositor)로 보낼 수 있습니다. NVIDIA의 영상 처리 라이브러리 VPI(Vision Programming Interface)에서는 실행할 블록을 인자로 고릅니다. 다음은 7×7 Gaussian Filter를 PVA에 맡기는 코드입니다.

```c
VPIStream stream;
vpiStreamCreate(VPI_BACKEND_CUDA | VPI_BACKEND_PVA, &stream);  /* allowed backends */
vpiSubmitGaussianFilter(stream, VPI_BACKEND_PVA, input, output,
                        7, 7, 1.7f, 1.7f, VPI_BORDER_ZERO);    /* 7x7, sigma 1.7 */
vpiStreamSync(stream);                                         /* wait for the result */
```

`vpiStreamCreate()`에는 이 대기열(stream)이 쓸 수 있는 블록을 모두 적고, `vpiSubmitGaussianFilter()`에서 실제로 쓸 하나를 고릅니다. GPU와 비교할 때는 두 번째 인자만 `VPI_BACKEND_CUDA`로 바꿉니다. PVA가 없는 Orin Nano에서는 두 호출에서 `VPI_BACKEND_PVA`를 모두 빼고 CUDA만 씁니다. 시간은 제출 직전부터 `vpiStreamSync()`가 돌아올 때까지 잽니다. `input`과 `output`은 두 블록을 모두 허용해 만든 같은 크기의 `VPI_IMAGE_FORMAT_U8` 이미지이고, PVA에서는 크기가 64×32에서 3264×2448 사이여야 합니다. 실제 코드에서는 호출마다 돌려주는 `VPIStatus`를 확인합니다.

VPI 3.2의 문서는 지원 모듈을 서로 다르게 적습니다. [알고리즘 표](https://docs.nvidia.com/vpi/3.2/algorithms.html)는 PVA와 VIC를 AGX Orin에서만 된다고 하고, [소개 페이지](https://docs.nvidia.com/vpi/3.2/index.html)는 PVA를 AGX·NX, VIC를 모든 Orin에서 된다고 합니다. AGX가 아니라면 CUDA로 먼저 만들어 두고, 대상 보드에서 실행이 성공하는지 본 뒤 옮깁니다. 코드는 [VPI 3.2 Gaussian Filter 문서](https://docs.nvidia.com/vpi/3.2/algo_gaussian_filter.html)와 대조했습니다.

## 같은 DRAM이라도 복사는 따로 생깁니다

블록을 옮기면 버퍼도 오갑니다. CPU와 GPU가 DRAM을 함께 쓰니 복사가 없을 것 같지만, 할당한 방법에 따라 다릅니다. 다음은 [CUDA 12.6의 Tegra 메모리 표](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-for-tegra-appnote/index.html#memory-management)에서 Orin에 해당하는 값입니다.

| 할당 | CPU 접근 | 통합 GPU 접근 |
| --- | --- | --- |
| `cudaMalloc` 장치 메모리 | 직접 접근 불가 | 캐시 사용 |
| `cudaHostAlloc` 고정 호스트 메모리 | 캐시 사용 | 캐시 미사용 |
| `cudaMallocManaged` 통합 메모리 | 캐시 사용 | 캐시 사용 |

CPU가 만든 입력을 `cudaMalloc` 메모리에 넣으려면 복사해야 합니다. 고정 호스트 메모리를 GPU가 직접 읽으면 복사는 없어지지만 GPU 캐시를 못 씁니다. 같은 문서는 GPU가 큰 버퍼를 한 번 차례로 읽고 끝낸다면 고정 메모리도 통합 메모리만큼 빠를 수 있고, 되풀이해서 읽는다면 캐시를 쓰는 통합 메모리가 낫다고 적습니다. 복사 횟수만 세지 말고 전체 지연으로 비교합니다.

Orin의 GPU는 CPU 캐시에 있는 최신 값을 읽을 수 있습니다(I/O coherency). 한쪽 방향만 그렇고, 쓰는 중인 버퍼를 읽지 않게 막아 주지는 않습니다. 누가 언제 버퍼를 놓는지는 [다음 편](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에서 다룹니다.

## 옮길지 정하는 순서

위에서 본 것을 품이 적게 드는 확인부터 늘어놓으면 다음과 같습니다. 앞에서 걸리면 뒤의 일은 하지 않아도 됩니다.

| 순서 | 확인할 것 | 아니라면 |
| ---: | --- | --- |
| 1 | 제품에 쓸 모듈에 DLA가 있는가 | 모델을 줄이거나 GPU 안에서 해결합니다. |
| 2 | GPU에서 둘 다 돌린 시간이 DLA 시간(계산)보다 긴가 | 응답 시간으로는 이득이 없습니다. GPU를 비우거나 전력을 줄이는 것이 목적일 때만 갑니다. |
| 3 | 임의 눈금의 INT8 엔진이 한 덩어리이거나, 끝만 GPU에 남는가 | 지원하지 않는 계층을 바꾸고 다시 봅니다. |
| 4 | 쓸 전력 모드에서 DLA의 일과 GPU에 남은 일이 각각 프레임 간격보다 짧은가 | DLA만 넘치면 DLA 두 개에 프레임을 번갈아 줍니다(한 장의 지연은 그대로). GPU가 넘치면 모드를 올리거나 모델을 줄입니다. |
| 5 | 진짜 눈금을 넣은 엔진의 답이 참조와 맞는가 | 양자화를 고칩니다. 시간이 좋아도 넣지 않습니다. |
| 6 | 두 모델을 함께 돌린 최악 지연이 예산 안인가 | [Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight)에서 GPU 구간이 줄었는지, DLA Active 비율이 얼마인지 봅니다. |

처음 질문의 보드가 공개 수치만큼 나온다면 30 W에서는 4번을 통과합니다. 15 W로 묶으면 4번에서 멈춥니다. 이 보드에는 DLA가 두 개라 번갈아 맡기면 합쳐서 초당 36장으로 30 fps를 따라가지만, GPU에 남은 40 ms는 여전히 넘칩니다. 계산으로 정할 수 있는 것은 여기까지입니다. DRAM 경합이 들어가는 6번은 보드에서만 답이 나옵니다.

다음 [카메라 zero-copy 편](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에서는 카메라가 채운 버퍼를 복사하지 않고 GPU까지 넘기는 방법을 봅니다.

## 관련 항목

- [12-05: TensorRT](/blog/embedded/modern-recipes/part12-05-tensorrt) — GPU 기준 엔진과 참조 출력을 만듭니다.
- [12-08: Thermal](/blog/embedded/modern-recipes/part12-08-thermal) — 고른 전력 모드가 더운 곳에서도 버티는지 확인합니다.
- [PE 5-08: Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) — GPU와 DLA가 실제로 겹쳐 도는지 시간선에서 봅니다.
