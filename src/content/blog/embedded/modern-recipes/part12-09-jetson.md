---
title: "Jetson Orin 실행 경로 선택 — GPU·DLA·공유 메모리"
slug: "embedded/modern-recipes/part12-09-jetson"
date: 2026-04-21T09:07:00
description: "JetPack 6.2를 기준으로 Orin의 가속기 유무와 메모리 경로를 구분하고, GPU와 DLA 후보를 같은 조건에서 비교하는 절차를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 145
tags: [recipes, jetson, tensorrt, dla, vpi]
topics: ["embedded"]
---

## 한 줄 요약

> **"DLA로 옮겼는지가 아니라 전체 응답이 빨라졌는지로 실행 경로를 고릅니다."** 블록 유무를 확인하고 GPU 기준선을 만든 뒤, 한 번에 하나씩만 바꿉니다.

## 어떤 상황에서 쓰나

[앞 편](/blog/embedded/modern-recipes/part12-08-thermal)에서는 온도가 오른 뒤에도 성능을 유지하는 조건을 다뤘습니다. 이번 질문은 그 조건 안에서 **어느 작업을 어느 가속기에 맡길 것인가**입니다. 추론을 DLA로 옮기는 설정 하나만으로 카메라 입력부터 결과까지의 시간이 줄었다고 결론낼 수는 없습니다. 전처리·복사·추론·후처리의 경계를 함께 정해야 합니다.

이 글은 Linux 셸과 [추론 파이프라인](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)의 단계별 측정을 아는 독자를 대상으로 합니다. Jetson 보드에서 실행한 측정값은 없으며, 아래 명령은 장치에서 수행할 비교 절차입니다. 범위는 **Orin과 JetPack 6.2 기본 구성**입니다. Thor·JetPack 7과 다른 버전의 API를 섞지 않습니다.

## 모듈 이름보다 실행할 블록을 먼저 고릅니다

같은 Orin 계열이라도 사용할 수 있는 가속기가 다릅니다. DLA(Deep Learning Accelerator)는 신경망 추론을 맡는 블록이고, PVA(Programmable Vision Accelerator)는 VPI(Vision Programming Interface)를 통해 영상 알고리즘을 실행하는 블록입니다. VIC(Video and Image Compositor)도 영상 변환 경로에 쓰입니다. 이름이 다르다는 것은 같은 함수를 아무 블록에나 제출할 수 없다는 뜻입니다.

[NVIDIA Orin 사양표](https://www.nvidia.com/en-us/autonomous-machines/embedded-systems/jetson-orin/)(판 표기 없음, 2026-12-22 확인)에서 이 글의 선택에 필요한 부분만 추리면 다음과 같습니다. Nano는 Orin Nano 4GB·8GB를 가리킵니다.

| 모듈 | DLA | PVA | 설계에 반영할 차이 |
| --- | --- | --- | --- |
| AGX Orin 32GB·64GB | 2개 | 있음 | DLA 경로와 영상 가속 경로를 후보로 둡니다. |
| Orin NX 16GB | 2개 | 있음 | DLA 두 개에 작업을 나누는 설계를 검토할 수 있습니다. |
| Orin NX 8GB | 1개 | 있음 | 두 번째 DLA 코어를 지정하지 않습니다. |
| Orin Nano 4GB·8GB | 없음 | 없음 | DLA·PVA를 필수로 하는 경로를 배포하지 않습니다. |

하드웨어에 블록이 있는 것과 특정 라이브러리 조합이 그 블록을 지원하는 것은 별개의 조건입니다. VPI 3.2에서 Gaussian Filter는 PVA를, Rescale은 VIC를 쓸 수 있습니다. 다만 [알고리즘 표](https://docs.nvidia.com/vpi/3.2/algorithms.html)는 두 백엔드를 AGX Orin 한정으로, [소개 페이지](https://docs.nvidia.com/vpi/3.2/index.html)는 PVA를 AGX·NX, VIC를 모든 Orin으로 적어 서로 다릅니다. 그래서 AGX가 아닌 모듈에서는 CUDA 백엔드로 먼저 만들고, 대상 장치에서 PVA·VIC 실행이 성공한 뒤에 옮깁니다.

다음 그림은 작업을 배치할 후보와 공유 메모리의 관계입니다. 실선 상자는 모든 Orin에 있는 블록이고, 점선 상자는 모듈이나 라이브러리의 지원을 확인해야 하는 후보입니다. 화살표는 같은 물리 메모리를 이용한다는 뜻이며, 버퍼를 변환 없이 직접 넘길 수 있다는 보장은 아닙니다.

![CPU와 GPU가 같은 DRAM을 이용하고 DLA와 PVA·VIC는 모듈 및 소프트웨어 지원에 따라 선택하는 실행 경로임을 나타내는 개념도](/images/blog/modern-recipes/diagrams/part12-09-execution-paths.svg)

VPI에서 실행할 블록은 함수에 넘기는 백엔드 인자로 정합니다. 다음은 앞에서 예로 든 Gaussian Filter를 CUDA에서 확인한 뒤 PVA로 옮긴 모습입니다. VPI stream은 맡긴 작업을 처리하는 대기열입니다. `input`과 `output`은 CUDA와 PVA를 모두 허용해 미리 만든 같은 크기의 `VPI_IMAGE_FORMAT_U8` 이미지이고, PVA에서는 크기가 64×32에서 3264×2448 사이여야 합니다. PVA가 없는 Orin Nano에서는 두 호출의 `VPI_BACKEND_PVA`를 모두 빼고 CUDA만 씁니다.

```c
VPIStream stream;
vpiStreamCreate(VPI_BACKEND_CUDA | VPI_BACKEND_PVA, &stream);  /* allowed backends */
vpiSubmitGaussianFilter(stream, VPI_BACKEND_PVA, input, output,
                        7, 7, 1.7f, 1.7f, VPI_BORDER_ZERO);    /* 7x7, sigma 1.7 */
vpiStreamSync(stream);                                         /* wait for the result */
```

`vpiStreamCreate()`의 첫 인자에는 이 stream이 쓸 수 있는 백엔드를 모두 적고, `vpiSubmitGaussianFilter()`의 두 번째 인자로 실제로 실행할 백엔드 하나를 고릅니다. PVA가 나은지는 제출할 때의 백엔드만 `VPI_BACKEND_CUDA`로 바꿔 비교합니다. 이미지 형식이 `VPI_IMAGE_FORMAT_Y8`이면 CUDA는 3×3 이하 커널만 받으므로 이 7×7 비교를 할 수 없습니다.

작업은 stream에서 따로 실행되므로, 시간은 제출 직전부터 `vpiStreamSync()`가 돌아올 때까지 잽니다. 필터만 빨라졌는지보다 GPU가 비워진 만큼 전체 응답이 줄었는지로 고릅니다. 실제 코드에서는 각 호출이 돌려주는 `VPIStatus`를 확인합니다. 호출 형식은 [VPI 3.2 Gaussian Filter 문서](https://docs.nvidia.com/vpi/3.2/algo_gaussian_filter.html)와 대조했고 실행하지는 않았습니다.

## JetPack 버전으로 예제의 적용 범위를 고정합니다

데스크톱용 최신 TensorRT 예제를 가져오기 전에 장치의 소프트웨어 구성을 기록합니다. [JetPack 6.2 릴리스](https://developer.nvidia.com/embedded/jetpack-sdk-62)의 기본 조합은 Jetson Linux 36.4.3, Ubuntu 22.04, CUDA 12.6, TensorRT 10.3, VPI 3.2입니다. 개별 패키지를 올린 장치에서는 아래 조회 결과를 함께 남겨 기본 구성과 구분합니다.

다음 명령은 릴리스·패키지·전력 모드·클록 설정을 읽습니다. 작업 디렉터리에서 실행하고 결과를 실험 로그와 같이 보관합니다.

```bash
cat /etc/nv_tegra_release > platform.txt
dpkg-query -W 'nvidia-l4t-core' 'libnvinfer*' >> platform.txt
sudo /usr/sbin/nvpmodel -q > power-mode.txt
sudo /usr/bin/jetson_clocks --show > clocks.txt
```

여기서 `jetson_clocks --show`는 조회입니다. 인자 없는 `jetson_clocks`는 클록 설정을 바꾸는 명령입니다. [r36.4.3 전력 관리 문서](https://docs.nvidia.com/jetson/archives/r36.4.3/DeveloperGuide/SD/PlatformPowerAndPerformance/JetsonOrinNanoSeriesJetsonOrinNxSeriesAndJetsonAgxOrinSeries.html#maximizing-jetson-orin-series-performance)는 이 설정 이후 전력 모드를 바꾸려면 재부팅이 필요하다고 설명합니다. 비교 중간에 전력 모드나 클록 정책까지 함께 바꾸면 가속기 배치의 효과만 분리할 수 없습니다.

## GPU 기준선을 만든 뒤 DLA 후보를 추가합니다

처음부터 DLA와 GPU를 섞으면 느린 단계가 어디인지 분리하기 어렵습니다. 먼저 [TensorRT 편](/blog/embedded/modern-recipes/part12-05-tensorrt)에서 만든 `gpu-fp16.plan`을 기준선으로 삼습니다. 아래 DLA 후보도 `--fp16`으로 빌드하므로, 둘을 비교하면 실행 위치를 바꾼 효과를 볼 수 있습니다.

아래 명령은 TensorRT 10.3의 `trtexec`가 PATH에 있고, 현재 디렉터리에 고정 입력 크기를 가진 `model.onnx`가 있다는 전제입니다. DLA가 있는 모듈에서만 실행합니다. DLA는 실행 중에 바뀌는 입력 크기를 지원하지 않으므로([10.3 헤더](https://github.com/NVIDIA/TensorRT/blob/release/10.3/include/NvInfer.h)의 `addInput()` 설명) 12-05의 동적 입력 설정은 옮겨 오지 않습니다. 10.3의 [공식 DLA 예](https://github.com/NVIDIA/TensorRT/blob/release/10.3/samples/trtexec/README.md#example-2-running-a-network-on-dla)와 같이 FP16을 허용하고, 지원하지 못하는 계층의 GPU 실행도 허용합니다.

```bash
trtexec --onnx=model.onnx --fp16 --useDLACore=0 \
  --allowGPUFallback --saveEngine=dla0-fp16.plan \
  --skipInference --verbose > build-dla0.log 2>&1
```

이 명령이 성공해도 전체 모델이 DLA에서 실행됐다는 뜻은 아닙니다. GPU fallback은 DLA가 맡지 못하는 계층을 GPU에서 실행하도록 허용하는 설정입니다. `build-dla0.log`에서 계층 배치 목록을 찾습니다. [NVIDIA의 DLA 튜토리얼](https://github.com/NVIDIA-AI-IOT/jetson_dla_tutorial)에 실린 2022년 로그에서는 `Layers Running on DLA`와 `Layers Running on GPU`라는 제목으로 나뉘며, 10.3에서 문구가 같은지는 확인하지 못했습니다. DLA 쪽은 여러 계층이 `ForeignNode[Relu_10...Conv_11]`처럼 한 줄로 묶이므로 줄 수로 비율을 따지지 않습니다. GPU 목록에 남은 계층은 여전히 GPU 시간을 씁니다.

빌드 성공을 확인한 뒤 저장된 엔진만 실행합니다. 여기의 60초와 준비 시간 1000 ms는 비교 절차를 위한 선택값이며 열평형에 도달했다는 기준이 아닙니다.

```bash
trtexec --loadEngine=dla0-fp16.plan --useDLACore=0 \
  --warmUp=1000 --duration=60 > run-dla0.log 2>&1
```

출력도 12-05에서 만든 입력과 참조로 비교합니다.

```bash
trtexec --loadEngine=dla0-fp16.plan --useDLACore=0 \
  --loadInputs=input:input.bin --warmUp=0 --duration=0 --iterations=1 \
  --exportOutput=output-dla0.json > check-dla0.log 2>&1
python3 compare_output.py reference.json output-dla0.json 1e-3 1e-3
```

전처리나 후처리를 동시에 실행하지 않은 결과는 엔진 단독 결과입니다. 다음 비교에서는 [12-02](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement)의 측정 틀에서 추론 단계만 두 엔진으로 바꿔 끼우고, 단계별 시간과 전체 지연의 최악값을 함께 남깁니다. 속도만 통과하고 출력 비교를 실패한 후보는 배포 대상으로 고르지 않습니다.

## 같은 DRAM이어도 메모리 경로는 다릅니다

Orin의 CPU와 통합 GPU는 물리 DRAM을 공유합니다. 그러나 **같은 칩의 DRAM에 있다는 것과 같은 할당을 직접 읽는 것은 다릅니다.** [CUDA 12.6 Tegra 메모리 표](https://docs.nvidia.com/cuda/archive/12.6.0/cuda-for-tegra-appnote/index.html#memory-management)는 할당 종류에 따라 접근·캐시 특성이 달라짐을 보여 줍니다.

| 할당 | CPU 접근 | 통합 GPU 접근 |
| --- | --- | --- |
| `cudaMalloc` 장치 메모리 | 직접 접근 불가 | 캐시 사용 |
| `cudaHostAlloc` 고정 호스트 메모리 | 캐시 사용 | 캐시 미사용 |
| `cudaMallocManaged` 통합 메모리 | 캐시 사용 | 캐시 사용 |

이 표는 CUDA 12.6 문서에서 Orin에 해당하는 값만 옮긴 것입니다. 같은 문서에서 Xavier 이후의 I/O coherency는 GPU가 CPU 캐시의 최신 데이터를 읽는 단방향 일관성으로 설명합니다. 이를 CPU와 GPU가 동시에 아무 동기화 없이 같은 버퍼를 고쳐도 된다는 뜻으로 해석하지 않습니다.

경로를 비교할 때는 CPU가 쓴 입력을 매 프레임 장치 메모리로 복사하는 후보와, 매핑한 고정 호스트 메모리를 GPU가 직접 읽는 후보를 나눕니다. 복사 제거와 GPU 캐시 사용 여부가 함께 바뀌므로, 복사 횟수만 세어 승자를 정하지 않습니다. 카메라 버퍼를 가져오는 방법과 소유권 인계는 [다음 편](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에서 다룹니다.

## 측정 결과가 바꾸는 결정을 먼저 정합니다

후보마다 무엇을 바꾸고 무엇을 고정했는지 적어 두면 결과를 해석하기 쉽습니다. 메모리 경로 변경은 가속기 비교와 따로 실행해 두 효과를 섞지 않습니다.

별도 터미널에서 다음 명령으로 자원 상태를 기록합니다. [Tegrastats r36.4.3](https://docs.nvidia.com/jetson/archives/r36.4.3/DeveloperGuide/AT/JetsonLinuxDevelopmentTools/TegrastatsUtility.html)의 간격 단위는 ms이며, 실험이 끝나면 Ctrl-C로 종료합니다.

```bash
tegrastats --interval 1000 > resources.log
```

다음 표는 결과값을 채운 성능표가 아니라, 실험 뒤 내릴 결정과 그때 필요한 증거입니다. 전원 레일(rail)은 보드 안에서 정해진 블록 묶음에 전력을 공급하는 선이고, `tegrastats`가 레일별 전력을 보고합니다. 이 값을 그대로 기록하고 장치 전체의 콘센트 전력과 구분합니다.

| 질문 | 함께 보관할 증거 | 후보를 채택할 조건 |
| --- | --- | --- |
| DLA가 GPU 작업을 줄였는가? | 엔진 배치 로그, GPU 실행 시간선, DLA Active 비율 | 목표로 한 구간이 DLA로 이동했는지 확인합니다. |
| 전체 응답이 개선됐는가? | 동일 입력의 프레임 지연·완료 수·출력 비교 | 출력 허용 오차와 응답 시간 예산을 모두 만족해야 합니다. |
| 오래 실행해도 유지되는가? | 온도·클록·레일 전력의 시간 기록 | 앞 편에서 정한 운영 조건에서 성능 예산을 지켜야 합니다. |
| 복사를 없앤 효과인가? | 할당 방식·복사 구간·GPU 실행 구간 | 제거된 복사와 바뀐 접근 비용을 전체 지연으로 평가합니다. |

DLA 엔진 단독 결과가 좋아도 전체 응답이 나쁘면, 바로 모듈을 바꾸기보다 GPU로 되돌아오는 구간과 전후처리 대기를 시간선에서 찾습니다. 이때 [Nsight Systems 편](/blog/embedded/performance-engineering/part5-08-nsight)의 추적 방법을 씁니다. CUDA 시간선은 GPU 구간이 줄었는지를 보여 주고, DLA가 일한 비율은 같은 글에서 다루는 SoC Metrics의 DLA Active 지표로 봅니다.

## 정리

- Orin이라도 Nano에는 DLA와 PVA가 없고, NX 8GB에는 DLA가 하나뿐입니다.
- 예제와 문서를 장치의 JetPack 버전에 맞춥니다. 이 글은 JetPack 6.2, TensorRT 10.3 기준입니다.
- GPU 기준선을 먼저 만들고, DLA 후보는 배치 로그에서 GPU에 남은 계층까지 확인합니다.
- DRAM을 공유해도 할당 종류마다 접근과 캐시 특성이 다르고, 동기화는 여전히 필요합니다.
- 엔진 단독 결과와 전체 프레임 결과를 나눠 기록하고, 전체 프레임 결과로 고릅니다.

다음 [카메라 zero-copy 편](/blog/embedded/modern-recipes/part12-10-zero-copy-camera)에서는 이 중 버퍼 전달 경로를 구체화합니다.

## 관련 항목

- [12-05: TensorRT](/blog/embedded/modern-recipes/part12-05-tensorrt) — 같은 버전으로 엔진을 만들고 저장·실행하는 기준선을 준비합니다.
- [12-08: Thermal](/blog/embedded/modern-recipes/part12-08-thermal) — 전력 모드와 장시간 측정의 운영 조건을 정합니다.
- [PE 5-08: Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) — 복사·추론·대기를 시간선에서 구분합니다.
