---
title: "NVIDIA Nsight Systems — GPU·NPU 포함 시스템 분석"
slug: "embedded/performance-engineering/part5-08-nsight"
date: 2026-04-27T09:07:00
description: "Jetson 추론이 목표 프레임 속도에 못 미칠 때 Nsight Systems로 GPU가 쉬는 시간을 재고, CPU·복사·kernel 중 무엇부터 고칠지 정하는 방법입니다."
series: "Embedded Performance Engineering"
seriesOrder: 47
tags: [nsight, gpu, npu, jetson, cuda, nvtx]
topics: ["embedded"]
---

## 한 줄 요약

> **추론이 느리면 GPU 코드를 고치기 전에 GPU가 쉬는 시간부터 봅니다.** Nsight Systems는 CPU와 GPU가 한 일을 같은 시간축에 그려 줍니다. GPU가 오래 쉰다면 그때 CPU가 하던 일을 고치고, 거의 쉬지 않을 때 비로소 GPU 코드를 팝니다.

## 어떤 문제를 푸는가

Jetson 보드에서 카메라 영상을 받아 물체를 찾습니다. 카메라는 1초에 30장을 보내므로 33.3 ms마다 한 장을 끝내야 합니다. 그런데 한 장에 41 ms가 걸립니다. 모델을 줄여야 할까요, 아니면 다른 곳이 문제일까요?

`perf`로는 답이 나오지 않습니다. CPU가 무엇을 했는지만 보이고 GPU가 언제 일하고 언제 쉬었는지는 보이지 않습니다. 필요한 것은 둘을 나란히 놓은 시간표입니다. NVIDIA의 Nsight Systems가 이 시간표를 만듭니다.

용어 두 개만 먼저 정리합니다. CUDA는 NVIDIA GPU에서 계산을 돌리는 프로그래밍 환경입니다. 여기서 **kernel은 운영체제의 커널이 아니라 GPU에서 실행하는 함수**를 가리킵니다.

아래 시간은 설명을 위해 정한 예입니다. Jetson에서 잰 값이 아닙니다. 옵션과 도구의 동작은 [Nsight Systems 2026.6 설명서](https://docs.nvidia.com/nsight-systems/UserGuide/index.html)를 따랐습니다.

| 단계 | 하는 곳 | 시간 |
|---|---|---:|
| 전처리 (크기와 색 바꾸기) | CPU | 14 ms |
| 입력 복사 | GPU | 4 ms |
| 추론 | GPU | 15 ms |
| 후처리 (겹친 상자 정리) | CPU | 8 ms |

## 무엇을 빠르게 해도 모자랍니다

그림의 위쪽이 지금 프로그램입니다. 네 단계를 차례로 하고 다음 프레임으로 넘어갑니다.

![두 처리 방식의 CPU와 GPU 시간표. 차례로 처리하면 41 ms마다 한 프레임이 나오고 GPU는 프레임마다 22 ms를 쉼. 앞 프레임의 추론이 끝나기 전에 다음 프레임의 전처리를 시작하면 22 ms마다 한 프레임이 나옴](/images/blog/perf-eng/diagrams/part5-08-frame-overlap.svg)

GPU는 41 ms 가운데 22 ms를 쉽니다. 이 사실을 모르면 가장 긴 추론부터 줄이려 들기 쉽습니다. 바꿨을 때의 결과를 계산해 보면 다음과 같습니다. 마지막 줄을 빼고는 녹화 파일처럼 다음 프레임이 늘 준비돼 있다고 두었습니다.

| 바꾼 것 | 다음 프레임까지 | 한 프레임이 끝나기까지 |
|---|---:|---:|
| 그대로 | 41 ms | 41 ms |
| 추론을 두 배 빠르게 | 33.5 ms | 33.5 ms |
| 전처리를 두 배 빠르게 | 34 ms | 34 ms |
| CPU와 GPU 일을 겹침 | **22 ms** | 44 ms |
| 겹침, 카메라가 33.3 ms마다 보냄 | **33.3 ms** | 55.3 ms |

추론을 두 배 빠르게 해도 33.3 ms에 들지 못합니다. 그림의 아래쪽처럼 GPU가 앞 프레임을 추론하는 동안 CPU가 다음 프레임을 준비하면, 어느 단계도 빨라지지 않았는데 22 ms마다 한 장이 나옵니다.

카메라를 연결하면 숫자가 달라집니다. 프레임이 33.3 ms마다 오므로 결과도 그 간격으로 나옵니다. GPU는 프레임마다 19 ms를 일하고 14.3 ms를 쉽니다. **이 14.3 ms는 고칠 것이 아니라 카메라를 기다린 시간입니다.** 목표인 1초 30장은 이미 지켰습니다.

대신 한 프레임이 끝나기까지는 41 ms에서 55.3 ms로 늘었습니다. 한 스레드가 다음 프레임을 받아 전처리한 뒤에야 앞 프레임을 후처리하기 때문입니다(33.3 + 14 + 8). 후처리를 다른 스레드로 옮기면 다음 프레임을 기다리지 않으므로 계산으로는 41 ms로 돌아옵니다.

이 계산은 겹쳐도 각 단계의 시간이 그대로라고 봅니다. Jetson은 CPU와 GPU가 같은 DRAM을 쓰므로 함께 일하면 서로 느려질 수 있습니다. 고친 뒤에 단계별 시간도 다시 잽니다.

그래서 요구가 무엇인지 먼저 확인합니다. **1초에 30장을 처리하는 것이 목표라면 겹치기로 풀립니다. 카메라에 찍힌 뒤 33 ms 안에 반응하는 것이 목표라면 겹쳐도 소용없고** 단계 자체를 줄여야 합니다.

## 단계 이름을 붙여 기록합니다

GPU 행만 보면 어느 kernel이 몇 번째 프레임의 것인지 알 수 없습니다. NVTX(NVIDIA Tools Extension)는 코드의 구간에 이름을 붙이는 라이브러리입니다. 붙인 이름이 시간표에 막대로 나옵니다.

```cpp title="frame.cpp"
#include <nvtx3/nvToolsExt.h>
#include <cuda_runtime_api.h>

void submit(Frame& f, cudaStream_t stream) {
    f.range = nvtxRangeStartA("frame");
    nvtxRangePushA("preprocess");
    preprocess(f);
    nvtxRangePop();
    cudaMemcpyAsync(f.device_in, f.host_in, f.bytes, cudaMemcpyHostToDevice, stream);
    run_model(f, stream);                  // queues kernels and the result copy, returns early
}

void finish(Frame& f, cudaStream_t stream) {
    nvtxRangePushA("wait_gpu");
    cudaStreamSynchronize(stream);
    nvtxRangePop();
    nvtxRangePushA("postprocess");
    postprocess(f);
    nvtxRangePop();
    nvtxRangeEnd(f.range);
}
```

`run_model` 앞뒤에 "추론"이라는 이름을 붙이지 않은 데는 이유가 있습니다. GPU에 일을 시키는 함수는 큐에 넣기만 하고 바로 돌아옵니다. 여기에 이름을 붙이면 막대는 GPU가 추론을 마칠 때가 아니라 **CPU가 일을 넘긴 때 끝납니다.** 추론 시간은 GPU 행에서 봅니다. CPU가 결과를 기다린 시간은 `wait_gpu`로 따로 보입니다.

`frame`에는 Push와 Pop 대신 Start와 End를 썼습니다. 프레임을 겹치면 1번이 끝나기 전에 2번이 시작됩니다. Push와 Pop은 나중에 연 것을 먼저 닫으므로 이런 구간을 나타낼 수 없습니다.

NVTX는 헤더만 있으면 되고 따로 링크할 라이브러리가 없습니다. 도구를 붙이지 않은 상태에서 Push와 Pop 한 쌍을 1,000만 번 되풀이하는 측정을 다섯 번 했더니 차이의 중앙값이 0.36 ns였습니다(Apple M2 Pro, clang 21.0.0 `-O2`, NVTX `release-v3`의 abc6aed8bc34). Jetson의 값은 아니지만, 프레임마다 몇 번 부르는 정도면 걱정할 크기가 아닙니다. PyTorch라면 `torch.cuda.nvtx.range_push`와 `range_pop`을 쓰거나, 코드를 고치지 않고 nsys에 `--pytorch=autograd-nvtx`를 줍니다.

### 기록하는 명령

프로그램을 시작하고 10초 뒤부터 20초 동안 기록하는 명령입니다.

```bash
sudo nsys profile --trace=cuda,nvtx,osrt --delay=10 --duration=20 \
    -o yolo ./inference_app
```

- `sudo`를 붙인 까닭은 Jetson이 속한 Tegra 계열에서 CUDA 기록에 root 권한이 필요하기 때문입니다([2026.6 릴리스 노트](https://docs.nvidia.com/nsight-systems/ReleaseNotes/index.html)).
- `osrt`는 CPU 스레드가 `pthread_mutex_lock`이나 `sleep`에서 기다린 시간을 남깁니다. GPU가 쉬는 까닭을 찾을 때 씁니다.
- `--delay=10`은 모델을 읽는 처음 10초를 건너뜁니다. `--duration=20`이면 500프레임쯤 모입니다.
- **`--duration`이 끝나면 프로그램도 종료됩니다.** 계속 돌려야 하면 `--kill=none`을 더합니다.

생긴 `yolo.nsys-rep`는 PC로 옮겨 `nsys-ui`로 엽니다. PC의 `nsys-ui`가 보드의 `nsys`보다 오래된 버전이면 제대로 열리지 않을 수 있습니다. 보드만 업데이트했을 때 자주 만나는 문제입니다.

## GPU가 쉴 때 CPU가 무엇을 했는지 셉니다

화면으로는 프레임 몇 개만 볼 수 있습니다. 전체에서도 그런지는 세어 봐야 합니다. Nsight Systems에도 GPU가 쉰 구간을 찾는 `gpu_gaps` 규칙이 있습니다. 하지만 [기본값이 500 ms](https://docs.nvidia.com/nsight-systems/AnalysisGuide/index.html)라서 프레임마다 쉬는 22 ms는 걸리지 않습니다. 기준을 낮추면 구간은 나오지만, 어느 단계 때문인지는 직접 맞춰 봐야 합니다.

다행히 기록은 SQLite 데이터베이스로 바꿀 수 있고 표의 구조도 문서에 있습니다. 아래 코드는 GPU가 복사도 계산도 하지 않은 시간을 모은 뒤 그때 어떤 NVTX 구간이 열려 있었는지 셉니다. 파일을 주지 않으면 앞의 예를 그대로 만들어 계산합니다.

```python title="gpu_idle.py"
"""Which stage is running while the GPU sits idle?   python3 gpu_idle.py report.sqlite"""
import sqlite3, sys
from collections import Counter

def example(overlap):
    """A made-up recording: 20 frames of 14 ms CPU, 4 ms copy, 15 ms kernel, 8 ms CPU."""
    db, ms = sqlite3.connect(":memory:"), 1_000_000
    db.executescript("""CREATE TABLE NVTX_EVENTS (start, end, eventType, text, textId);
        CREATE TABLE CUPTI_ACTIVITY_KIND_MEMCPY (start, end);
        CREATE TABLE CUPTI_ACTIVITY_KIND_KERNEL (start, end);
        CREATE TABLE StringIds (id, value);""")
    period, post = (22, 36) if overlap else (41, 33)
    for t in range(0, 20 * period, period):
        for name, a, b in (("frame", 0, post + 8), ("preprocess", 0, 14), ("postprocess", post, post + 8)):
            db.execute("INSERT INTO NVTX_EVENTS VALUES (?, ?, 60, ?, NULL)", ((t + a) * ms, (t + b) * ms, name))
        db.execute("INSERT INTO CUPTI_ACTIVITY_KIND_MEMCPY VALUES (?, ?)", ((t + 14) * ms, (t + 18) * ms))
        db.execute("INSERT INTO CUPTI_ACTIVITY_KIND_KERNEL VALUES (?, ?)", ((t + 18) * ms, (t + 33) * ms))
    return db

def report(db):
    have = {name for name, in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if not {"NVTX_EVENTS", "StringIds"} <= have:
        sys.exit("no NVTX_EVENTS or StringIds table in this recording")
    ranges = db.execute("""SELECT COALESCE(e.text, s.value), e.start, e.end FROM NVTX_EVENTS e
        LEFT JOIN StringIds s ON s.id = e.textId
        WHERE e.eventType IN (59, 60) AND e.end IS NOT NULL ORDER BY e.start""").fetchall()
    frames = [(a, b) for name, a, b in ranges if name == "frame"][2:]  # skip warm-up
    if len(frames) < 2:
        sys.exit("fewer than 4 ranges named 'frame' in this recording")
    count, begin, stop = len(frames) - 1, frames[0][0], frames[-1][0]

    idle, cursor = [], begin                     # gaps between pieces of GPU work
    work = [f"SELECT start, end FROM {table}" for table in     # a table exists only if it has data
            (f"CUPTI_ACTIVITY_KIND_{kind}" for kind in ("MEMCPY", "MEMSET", "KERNEL", "GRAPH_TRACE"))
            if table in have]
    if not work:
        sys.exit("no GPU work in this recording")
    for a, b in db.execute(" UNION ALL ".join(work) + " ORDER BY start"):
        if min(a, stop) > cursor:
            idle.append((cursor, min(a, stop)))
        cursor = max(cursor, b)
    if stop > cursor:
        idle.append((cursor, stop))

    during = Counter()
    for name, a, b in ranges:
        if name != "frame":
            during[name] += sum(max(0, min(b, y) - max(a, x)) for x, y in idle)
    total = sum(y - x for x, y in idle)
    print(f"new frame every {(stop - begin) / count / 1e6:5.1f} ms"
          f", one frame takes {sum(b - a for a, b in frames[:-1]) / count / 1e6:5.1f} ms"
          f", GPU idle {total / count / 1e6:5.1f} ms ({total / (stop - begin):.0%})")
    for name, ns in during.most_common(5):
        print(f"  idle during {name:<12} {ns / count / 1e6:5.1f} ms per frame")

if len(sys.argv) > 1:
    report(sqlite3.connect(sys.argv[1]))
else:
    report(example(overlap=False))
    report(example(overlap=True))
```

```text
$ python3 gpu_idle.py
new frame every  41.0 ms, one frame takes  41.0 ms, GPU idle  22.0 ms (54%)
  idle during preprocess    14.0 ms per frame
  idle during postprocess    8.0 ms per frame
new frame every  22.0 ms, one frame takes  44.0 ms, GPU idle   3.0 ms (14%)
  idle during preprocess     3.0 ms per frame
  idle during postprocess    0.0 ms per frame
```

위 세 줄이 차례로 처리한 경우, 아래 세 줄이 겹친 경우입니다. 손으로 계산한 값과 같습니다. 실제 기록에는 이렇게 씁니다.

```bash
nsys export --type=sqlite yolo.nsys-rep
python3 gpu_idle.py yolo.sqlite
```

표 이름을 먼저 확인하는 까닭이 있습니다. 내보낸 데이터베이스에는 [기록이 있는 표만 생깁니다](https://docs.nvidia.com/nsight-systems/AnalysisGuide/index.html). 복사가 한 번도 없던 프로그램이라면 복사 표도 없습니다. NVTX 이름을 하나도 붙이지 않은 기록이라면 `NVTX_EVENTS` 표가 없으므로, 코드는 그 사실을 알리고 끝납니다. 여러 kernel을 묶어 한 번에 실행하는 CUDA graph는 kernel 표가 아니라 `GRAPH_TRACE` 표에 들어갑니다.

단계별 시간을 더해도 `GPU idle`에 못 미치면 나머지는 이름을 붙이지 않은 곳에서 쉰 것입니다. 카메라를 기다리는 곳에도 `wait_camera` 같은 NVTX 이름을 붙이면 고칠 시간과 기다릴 시간이 갈립니다.

이 코드는 GPU가 하나이고 이 프로그램만 쓴다고 봅니다. 이름이 `frame`인 구간이 적어도 네 개 있어야 하고, 처음 두 프레임은 준비 단계로 보고 뺍니다.

## 겹치도록 고칩니다

GPU가 쉬는 시간 대부분이 전처리와 후처리에 몰려 있으니 겹치면 됩니다. 앞의 두 함수를 부르는 순서만 바꿉니다.

```cpp
// Before: the GPU waits for the CPU, then the CPU waits for the GPU.
submit(frame[n], stream);
finish(frame[n], stream);

// After: prepare frame n + 1 while the GPU works on frame n.
submit(frame[n + 1], stream[(n + 1) % 2]);
finish(frame[n], stream[n % 2]);
```

입력과 출력 버퍼, 모델의 작업 공간은 두 벌이 필요합니다. 한 벌이면 GPU가 읽고 있는 1번 입력을 CPU가 2번 입력으로 덮어씁니다. Stream은 GPU에 넣는 일의 줄입니다. 같은 줄에 넣은 일은 순서대로 실행됩니다. 한 줄만 쓰면 `finish`가 1번을 기다리려다 방금 넣은 2번까지 기다리므로 줄도 둘로 나눕니다. 반복을 시작하기 전에는 첫 프레임을 `submit`해 두고, 끝난 뒤에는 남은 마지막 프레임을 `finish`합니다.

고쳤는데도 시간표에서 겹치지 않으면 다음을 봅니다.

| 시간표에 보이는 것 | 까닭 | 할 일 |
|---|---|---|
| CPU의 `cudaMemcpyAsync` 막대가 김 | 입력 버퍼가 `malloc`으로 잡은 메모리임 | 아래의 pinned 메모리로 바꿈 |
| 다른 stream인데 GPU 일이 한 줄로 섬 | 중간에 stream을 정하지 않은 호출이 있음 | 모든 호출에 stream을 넘김 |
| CPU가 mutex나 `sleep`에서 멈춤 | 다른 스레드나 카메라를 기다림 | 기다리는 상대를 먼저 봄 |
| 실행할 일이 있는데 스레드가 CPU를 못 받음 | 코어를 다른 스레드가 씀 | 우선순위와 코어 배치 ([4-10](/blog/embedded/performance-engineering/part4-10-smp-analysis)) |
| GPU가 카메라를 기다리는 동안만 쉼 | 카메라 속도를 이미 따라감 | 속도는 그만 고치고, 필요하면 한 프레임의 시간을 줄임 |
| GPU가 거의 쉬지 않음 | 이제 GPU가 한계임 | kernel을 봄 |

**`malloc`으로 잡은 메모리.** 운영체제가 옮길 수 있는 보통 메모리(pageable)입니다. GPU가 바로 읽어 가지 못해 드라이버가 고정된 메모리로 한 번 옮길 수 있습니다. 이름에 Async가 있어도 그동안 CPU가 기다릴 수 있습니다([CUDA 13.5 문서](https://docs.nvidia.com/cuda/cuda-runtime-api/api-sync-behavior.html)). `cudaMallocHost`로 고정된 메모리(pinned)를 잡으면 이 단계가 없습니다. 이 문제를 찾아 주는 `cuda_memcpy_async` 규칙은 Jetson용인 Embedded Platforms Edition에서 쓸 수 없으니 코드를 직접 봅니다. Jetson은 CPU와 GPU가 같은 DRAM을 쓰므로 복사를 아예 없애는 방법도 있습니다. 메모리 종류마다 캐시 동작이 다르니 [Modern Recipes 12-09](/blog/embedded/modern-recipes/part12-09-jetson)를 보고 고릅니다.

**Stream을 정하지 않은 호출.** 이런 호출은 기본 stream으로 갑니다. 기본 stream은 다른 stream의 일이 끝나기를 기다렸다가 실행되고, 다른 stream도 그 일이 끝나기를 기다립니다([CUDA 13.5 문서](https://docs.nvidia.com/cuda/cuda-runtime-api/stream-sync-behavior.html)). 라이브러리 안에 한 번만 있어도 겹침이 깨집니다. 다시 컴파일할 수 있으면 nvcc에 `--default-stream per-thread`를 주어 기본 stream의 동작을 바꿉니다. 고칠 수 없는 코드라면 직접 만드는 stream을 `cudaStreamNonBlocking`으로 만들어 이 규칙에서 뺍니다. 그러면 저절로 지켜지던 순서도 사라지므로 필요한 곳은 직접 맞춥니다.

## GPU가 쉬지 않으면 Nsight Compute로 넘어갑니다

카메라 속도를 따라갔다면 여기서 멈춰도 됩니다. 녹화 파일을 처리하거나 더 빠른 카메라를 쓴다면 계속합니다. 겹친 뒤에는 한 프레임에 CPU가 22 ms, GPU가 19 ms를 씁니다. 여기서 더 줄이려면 아직도 CPU입니다. 추론을 두 배 빠르게 해도 22 ms 그대로입니다. 전처리를 줄여 GPU가 더 긴 쪽이 되었을 때 kernel을 볼 차례가 옵니다.

그때 쓰는 도구가 Nsight Compute입니다. Nsight Systems는 어떤 kernel이 언제 돌았는지를, Nsight Compute는 그 kernel 하나가 왜 느린지를 보여 줍니다. 가장 오래 걸리는 kernel의 이름은 `nsys stats`로 찾습니다.

```bash
nsys stats --report cuda_gpu_kern_sum yolo.nsys-rep   # longest kernels first
ncu -k my_kernel -o kernel_report ./inference_app     # only this kernel
```

`ncu`로 잰 프로그램의 전체 시간은 프레임 속도로 쓰지 않습니다. GPU가 한 번에 셀 수 있는 값이 정해져 있어서, 나머지를 세려고 같은 kernel을 여러 번 되풀이합니다. 그때마다 GPU 메모리를 저장하고 되돌리기도 합니다([Profiling Guide](https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html) 2.2.3절). 값을 많이 고를수록 느려지므로 필요한 것만 고릅니다.

## NPU를 쓰면 GPU 행이 비어 보입니다

Jetson Orin에는 DLA(Deep Learning Accelerator)라는 추론 전용 회로를 넣은 제품이 있습니다. AGX Orin과 Orin NX에는 있고 Orin Nano에는 없습니다([12-09의 표](/blog/embedded/modern-recipes/part12-09-jetson)). 모델을 DLA에서 돌리면 그 일은 GPU 행에 나오지 않습니다. GPU 행이 비었다고 추론이 멈춘 것은 아닙니다.

이때는 `--soc-metrics=true`를 더합니다. Orin부터 쓸 수 있고, 정해진 간격으로 회로마다 바쁜 정도를 잽니다. 두 가지를 봅니다.

- **DLA0/DLA1 Active**: DLA가 일한 비율입니다. 낮다면 앞에서 본 것과 같은 순서로, 그때 CPU가 무엇을 했는지 찾습니다.
- **DRAM Read/Write Throughput**: 메모리 대역폭을 쓴 비율입니다. GPU와 DLA를 함께 돌렸더니 둘 다 느려졌다면 이것을 봅니다. 최대치에 가까우면 계산이 아니라 메모리가 모자랍니다.

프로그램이 cuDLA API로 DLA에 일을 시킨다면 `--trace`에 `cudla`를 더합니다. 그러면 CPU가 그 API를 부른 때가 시간표에 나옵니다. 비율이 아니라 회로가 일한 구간이 필요하면 `--accelerator-trace=tegra-accelerators`를 씁니다. 같은 옵션에 `dla`라는 값도 있지만 Windows on Arm 전용이라 Jetson에서는 쓸 수 없습니다.

## 정리

- GPU가 쉬는 시간이 길면 그때 CPU가 하던 일을 고칩니다. GPU가 거의 쉬지 않을 때 kernel을 봅니다.
- 겹치면 1초에 처리하는 프레임은 늘지만 한 프레임이 끝나는 시간은 오히려 늘 수 있습니다. 목표가 어느 쪽인지 먼저 정합니다.
- 카메라 속도를 따라간 뒤에 남은 GPU의 쉬는 시간은 고칠 것이 아닙니다.
- GPU에 일을 시키는 함수에 붙인 이름은 GPU가 일한 시간이 아닙니다.
- 고친 뒤에는 같은 입력으로 다시 기록해 GPU가 쉬는 시간이 정말 줄었는지 확인합니다.

다음 글에서는 CPU만 쓰는 프로그램에서 더 가볍게 쓸 수 있는 Tracy, Hotspot, uftrace를 다룹니다.

## 관련 항목

- [5-09: Tracy·Hotspot·uftrace](/blog/embedded/performance-engineering/part5-09-tracy-hotspot) — CPU 프로그램에 쓰는 가벼운 프로파일러
- [Modern Recipes 12-02: Edge 추론 Pipeline 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) — 단계별 시간과 최악의 지연을 재는 틀
- [Modern Recipes 12-09: Jetson Orin 실행 경로 선택](/blog/embedded/modern-recipes/part12-09-jetson) — GPU와 DLA 가운데 고르는 법, 공유 메모리
