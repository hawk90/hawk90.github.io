---
title: "OpenCL on FPGA — Kernel·Channel·Burst Memory 분석"
slug: "embedded/modern-recipes/part11-13-opencl-fpga"
date: 2026-04-20T09:12:00
description: "GPU에서 돌던 OpenCL 커널을 FPGA로 옮길 때 고칠 곳을 히스토그램 평활화 한 건으로 따라갑니다. atomic을 없애고 버스트로 읽게 만드는 법, 에뮬레이터는 통과하고 보드에서 멈추는 channel, 단종된 SDK에서 옮겨 갈 곳을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 135
tags: [recipes, fpga, opencl, sycl]
topics: ["embedded"]
---

## 한 줄 요약

> **GPU용 OpenCL 커널을 FPGA에 그대로 올려서는 빨라지지 않습니다.** work-item 수천 개 대신 loop 하나로 쓰고, 외부 메모리는 순서대로만 읽고, 중간 결과는 칩 안에 둡니다. 커널을 channel로 나눌 때는 에뮬레이터 통과를 믿지 말고 깊이를 따로 계산합니다.

## GPU에서 돌던 커널을 물려받았습니다

어두운 영상을 밝게 펴는 히스토그램 평활화(histogram equalization) 코드가 있다고 하겠습니다. 밝기별 화소 수를 세고, 그 누적값으로 256칸짜리 변환표를 만들고, 모든 화소를 표로 바꿉니다. GPU용 OpenCL 커널은 화소를 세는 것과 바꾸는 것 두 개이고, 변환표는 그 사이에 호스트가 만듭니다.

```c title="equalize.cl (GPU용)"
/* ---- GPU style: one work-item per pixel ---- */
__kernel void hist_ndr(__global const uchar *px, __global uint *hist)
{
    atomic_inc(&hist[px[get_global_id(0)]]);
}

__kernel void apply_ndr(__global const uchar *px, __global const uchar *lut,
                        __global uchar *out)
{
    size_t i = get_global_id(0);
    out[i] = lut[px[i]];
}
```

이 코드를 Intel FPGA 보드로 옮기라는 일을 받았습니다. Intel FPGA SDK for OpenCL의 컴파일러 `aoc`는 `.cl` 파일을 받아 FPGA 구성 파일인 `.aocx`를 만듭니다. 그러면 파일을 그대로 넣으면 될까요? 이 글은 이 코드를 고쳐 가며 세 가지에 답합니다. 무엇을 바꿔야 느려지지 않는지, 몇 시간짜리 하드웨어 컴파일 전에 무엇을 잡을 수 있는지, 그리고 지금 이 도구로 시작해도 되는지입니다.

마지막 질문의 답부터 적습니다. **새 프로젝트라면 이 SDK로 시작하지 않습니다.** 22.4 문서 첫머리에 제품을 단종한다는 공지(PDN2219)가 있습니다. 이미 있는 코드를 유지하거나 다른 도구로 옮기는 사람에게 필요한 내용이고, 옮겨 갈 곳은 [뒤에서](#지금-시작한다면-무엇을-쓸까) 다룹니다.

> **실행 범위.** `aoc`와 FPGA 보드는 없어 실행하지 않았습니다. 커널은 macOS의 OpenCL(Apple M2 Pro GPU)에서 결과가 맞는지만 확인했습니다. GPU에서 돌았다는 사실은 FPGA에서의 속도나 자원을 알려 주지 않습니다. FPGA 쪽 설명과 수치는 SDK 22.4 문서에서 가져왔습니다.

## 화소마다 work-item을 띄우지 않습니다

GPU는 같은 커널을 화소 수만큼 띄웁니다. 이렇게 번호 범위를 주고 여러 개를 띄우는 방식이 NDRange이고, 띄운 하나하나가 work-item입니다. 여러 work-item이 같은 칸을 동시에 올릴 수 있으므로 `atomic_inc`가 필요합니다.

FPGA에는 이미 놓인 코어가 없습니다. 커널이 회로가 되고, loop의 반복이 그 회로에 차례로 들어갑니다. 새 반복을 시작하는 간격을 II(Initiation Interval)라고 하며, II=1이면 매 클록 화소 하나를 받습니다. 그래서 Intel 문서는 가능하면 커널을 work-item 하나짜리(single work-item)로 쓰라고 권합니다. work-item 사이에서 데이터를 잘게 주고받아야 하는 계산이라면 더욱 그렇습니다. 히스토그램이 바로 그런 계산입니다.

```c title="equalize.cl (FPGA용)"
/* ---- FPGA style: one work-item, three loops in a row ---- */
__kernel void equalize_swi(__global const uchar * restrict px,
                           __global uchar * restrict out, uint n)
{
    uint  hist[256];                  /* private arrays: on-chip memory */
    uchar lut[256];

    for (uint b = 0; b < 256; b++)
        hist[b] = 0;

    for (uint i = 0; i < n; i++)      /* pass 1: count, consecutive reads */
        hist[px[i]]++;

    uint sum = 0;
    for (uint b = 0; b < 256; b++) {  /* cumulative count -> table */
        sum += hist[b];
        lut[b] = (uchar)(sum * 255u / n);     /* needs n < 2^24 */
    }

    for (uint i = 0; i < n; i++)      /* pass 2: consecutive read and write */
        out[i] = lut[px[i]];
}
```

work-item이 하나이므로 `atomic`이 필요 없습니다. 커널 두 개도 하나로 합쳤습니다. 문서는 FPGA에서는 작은 커널 여럿보다 큰 커널 하나가 낫다고 적습니다. 커널 사이에서 데이터를 외부 메모리에 썼다가 다시 읽는 일이 없어지기 때문입니다.

호스트에서는 `clEnqueueNDRangeKernel` 대신 `clEnqueueTask`로 띄웁니다. 640×480 영상으로 두 버전을 돌려 C로 계산한 값과 비교했습니다.

```text
device: Apple M2 Pro, 307200 pixels
hist_ndr + apply_ndr: 0 pixels differ from C
equalize_swi:         0 pixels differ from C
value 40 -> 3, value 103 -> 255
```

고친 커널이 같은 답을 낸다는 것까지는 이렇게 GPU로 확인할 수 있습니다. 원래 커널과 한 장치에서 비교할 수 있다는 점이 OpenCL로 옮길 때의 장점입니다.

> **함정.** 커널 안에 `get_global_id()`나 `barrier`가 하나라도 남아 있으면 컴파일러는 그 커널을 NDRange로 해석합니다. loop로 고친 뒤 이 호출이 남았는지 검색해 봅니다.

## 외부 메모리 접근 모양이 회로를 정합니다

GPU에서는 어떤 순서로 읽든 이미 있는 캐시와 메모리 컨트롤러가 처리합니다. FPGA에서는 컴파일러가 메모리 접근 하나하나를 보고 전용 회로를 만듭니다. 이 회로가 LSU(Load-Store Unit)입니다. 코드에 `px[i]`를 어떻게 적었는지에 따라 종류가 달라집니다.

| 접근 모양 | 만들어지는 LSU | 성질 |
|---|---|---|
| 외부 메모리 접근(기본값) | burst-coalesced | 요청을 모아 긴 버스트로 보냄. 자원을 많이 씀 |
| `px[i]`처럼 연속해서 읽기 | prefetching이 될 수 있음 | 다음 주소를 미리 읽어 FIFO를 채움. 주소가 튀면 비우고 다시 채움 |
| 위치가 데이터에 따라 바뀌는 읽기 | burst-coalesced에 캐시가 붙을 수 있음 | 가장 많은 자원을 씀 |
| `atomic_*` | atomic-pipelined | 문서가 커널 성능을 크게 떨어뜨릴 수 있다고 경고 |
| 칩 안의 배열 | pipelined | 요청을 받는 대로 보냄. 충돌이 없으면 멈추지 않음 |

버스트(burst)는 주소 하나로 이어진 데이터 여러 개를 한꺼번에 주고받는 것입니다. 앞 요청의 답을 기다리지 않고 다음 요청을 보낼 수는 있습니다. 그래도 1바이트짜리 요청을 하나씩 보내면 넓은 메모리 버스를 대부분 비운 채 씁니다. burst-coalesced LSU는 이어진 요청 여러 개를 모아 큰 요청 하나로 보냅니다. 두 버전의 접근을 나란히 놓으면 이렇습니다.

![GPU용 hist_ndr는 화소를 연속으로 읽지만 hist 칸은 DDR에 atomic으로 고친다. FPGA용 equalize_swi는 DDR에서는 연속 읽기와 연속 쓰기만 하고 hist와 lut는 칩 안 RAM에 둔다](/images/blog/modern-recipes/diagrams/part11-13-access-units.svg)

FPGA용 커널의 외부 메모리 접근은 `px[i]`와 `out[i]`뿐이고 둘 다 연속입니다. 화소 값에 따라 튀는 접근은 모두 칩 안의 `hist`와 `lut`로 갔습니다. 문서의 다른 예제에서도 같은 방향이 보입니다. 배열을 외부 메모리에서 읽고 같은 배열에 쓰는 loop의 II가 227이었는데, 배열을 칩 안으로 복사한 뒤에는 2가 됐습니다. 외부 메모리 읽기가 끝나야 다음 반복을 시작할 수 있던 것이 원인입니다.

영상을 두 번 읽는 비용은 작습니다. 두 loop가 모두 II=1이라고 가정하면 화소 307,200개를 두 번 지나는 데 약 614,400클록입니다. 커널 클록을 200 MHz로 가정하면 약 3.1 ms입니다. 첫 결과가 나올 때까지의 지연과 메모리 대기를 뺀 계산값이므로, 목표가 초당 30장(33 ms)인지 1,000장(1 ms)인지 정도를 가르는 데만 씁니다.

1,000장이 목표라면 이 커널로는 모자랍니다. `#pragma unroll 8`을 붙이면 loop의 반복 여덟 개를 회로 여덟 벌로 펼쳐 한 클록에 화소 여덟 개를 처리합니다. 문서에 따르면 이때 컴파일러는 이어진 외부 읽기도 하나로 합칩니다. 다만 여덟 회로가 같은 `hist`에 쓰면 칩 안 RAM의 포트가 모자랍니다. `hist`를 여덟 벌 두어 따로 세고, 변환표를 만들 때 더합니다. 두 loop를 모두 펼치면 약 76,800클록, 200 MHz에서 약 0.38 ms입니다(같은 가정의 계산값). 여덟 벌로 나눠 세도 답이 같다는 것은 일반 C++로 확인했고, `aoc`로 만들지는 않았습니다.

### `restrict`와 `const`를 붙입니다

`px`와 `out`이 겹칠 수 있다고 보면 컴파일러는 읽기와 쓰기의 순서를 지키는 회로를 추가합니다. `restrict`는 겹치지 않는다는 약속이고, `const`는 읽기만 한다는 표시입니다. 문서는 둘 다 권합니다. 다만 실제로 겹치는 버퍼에 `restrict`를 붙이면 결과가 틀립니다. 입력 버퍼에 결과를 덮어쓰는 호스트 코드가 있는지 먼저 확인합니다.

### `hist[px[i]]++`는 II=1이 아닐 수 있습니다

같은 밝기가 이어지면 뒤 화소는 앞 화소가 쓴 값을 기다려야 합니다. 칩 안 RAM도 읽고 더하고 쓰는 데 여러 클록이 걸리면 II가 늘어납니다. 여기서 `#pragma ivdep`를 붙이면 컴파일러는 기다리는 회로를 빼지만, 이 loop에서는 거짓 약속이라 화소 수가 틀릴 수 있습니다. **에뮬레이터는 이 오류를 흉내 내지 않아 통과합니다.** 문서가 에뮬레이터와 하드웨어의 결과가 다른 원인으로 가장 먼저 드는 항목입니다.

올바른 방법은 최근 결과를 레지스터에 들고 있는 것이고, 화소를 얼마나 잃는지와 고친 코드는 같은 히스토그램을 다룬 [11-11](/blog/embedded/modern-recipes/part11-11-hls-optimization#dependence-false는-약속이지-해결이-아닙니다)에 있습니다. Intel 쪽에서는 거리를 아는 경우 `ivdep safelen(N)`으로 "N번 떨어진 반복부터만 의존할 수 있다"고 알려 줍니다.

## channel로 나누면 보드에서 멈출 수 있습니다

이제 누군가 이런 개선안을 냅니다. "외부 메모리를 두 번 읽지 말고 한 번만 읽자. 세는 커널과 바꾸는 커널로 나누고 화소를 양쪽에 보내면 된다." Intel OpenCL에는 커널끼리 외부 메모리를 거치지 않고 데이터를 넘기는 FIFO, channel이 있습니다.

```c title="channels.cl (멈추는 설계)"
#pragma OPENCL EXTENSION cl_intel_channels : enable
channel uchar c_px   __attribute__((depth(64)));
channel uchar c_hist __attribute__((depth(64)));
channel uchar c_lut  __attribute__((depth(64)));

__kernel void split(__global const uchar * restrict px, uint n)
{
    for (uint i = 0; i < n; i++) {
        uchar v = px[i];
        write_channel_intel(c_hist, v);
        write_channel_intel(c_px, v);
    }
}

__kernel void hist(uint n)
{
    uint h[256];
    for (uint b = 0; b < 256; b++) h[b] = 0;
    for (uint i = 0; i < n; i++)   h[read_channel_intel(c_hist)]++;

    uint sum = 0;
    for (uint b = 0; b < 256; b++) {
        sum += h[b];
        write_channel_intel(c_lut, (uchar)(sum * 255u / n));
    }
}

__kernel void apply(__global uchar * restrict out, uint n)
{
    uchar lut[256];
    for (uint b = 0; b < 256; b++) lut[b] = read_channel_intel(c_lut);
    for (uint i = 0; i < n; i++)   out[i] = lut[read_channel_intel(c_px)];
}
```

`write_channel_intel`은 FIFO가 가득 차면 자리가 날 때까지 커널을 멈춥니다. 여기서 문제가 생깁니다. `apply`는 변환표 256칸을 받아야 화소를 읽기 시작합니다. 변환표는 `hist`가 한 프레임을 모두 세야 나옵니다. 그동안 `c_px`에는 화소가 쌓이기만 합니다. `c_px`가 차면 `split`이 멈추고, `hist`도 더 받을 화소가 없어 멈춥니다.

세 커널이 한 번에 channel 하나씩만 쓰도록 흉내 낸 C 모델에서 깊이를 바꿔 봤습니다.

```text
depth     64: HANG, counted     65, applied      0, c_px holds 64
depth   4096: HANG, counted   4097, applied      0, c_px holds 4096
depth 307198: HANG, counted 307199, applied      0, c_px holds 307198
depth 307199: done, counted 307200, applied 307200, c_px holds 0
```

깊이를 64에서 4,096으로 늘려도 멈춥니다. 한 프레임보다 하나 적은 307,199칸이 되어야 끝까지 갑니다. 마지막 화소는 `c_hist`에 먼저 들어가므로 그 화소의 `c_px` 자리는 없어도 됩니다. 정확한 경계는 모델의 쓰기 순서에 따른 값이고, 설계에서는 한 프레임으로 잡습니다. 307,200바이트는 20 Kbit짜리 블록 RAM으로 용량만 나눠도 120개입니다. 외부 메모리를 한 번 덜 읽으려고 치르기에는 비쌉니다.

### 에뮬레이터는 깊이를 무시합니다

`aoc -march=emulator`로 만든 파일은 이 설계에서도 끝까지 돌 수 있습니다. 문서에 따르면 에뮬레이터는 기본 설정(`ignoredepth`)에서 코드에 적은 `depth`를 무시하고, 빨리 도는 깊이를 스스로 고릅니다. 문서는 이 차이 때문에 에뮬레이션은 문제없이 끝나고 하드웨어는 멈출 수 있다고 경고합니다. 컴파일하기 **전에** 다음 환경 변수를 두면 하드웨어와 같은 깊이로 돕니다.

```bash
export CL_CONFIG_CHANNEL_DEPTH_EMULATION_MODE=strict
aoc -march=emulator channels.cl
```

그래도 에뮬레이터는 커널들의 실제 클록 관계를 흉내 내지 않습니다. 조건에 따라 읽거나 건너뛰는 channel은 하드웨어와 순서가 달라질 수도 있습니다. 가장 느린 커널이 첫 데이터를 읽기 전까지 몇 개가 쌓이는지를 직접 세어 깊이를 정하고, 에뮬레이터는 그 확인에 씁니다.

### 큐 하나로 띄워도 멈춥니다

`c_px`를 한 프레임만큼 늘려도 호스트 코드 때문에 같은 증상이 납니다. 이번에는 64칸짜리 `c_hist`가 찹니다. in-order command queue는 앞 작업이 끝나야 다음 작업을 보냅니다. 큐 하나에 `split`, `hist`, `apply`를 차례로 넣으면 `split`만 실행됩니다. FIFO를 비울 `hist`가 시작하지 않으므로 `split`은 끝나지 않고, `clFinish()`도 돌아오지 않습니다. 커널마다 큐를 하나씩 만들거나, out-of-order 큐 하나에 서로 의존하지 않는 작업으로 넣습니다.

```c
cl_command_queue q[3];
for (int i = 0; i < 3; i++)
    q[i] = clCreateCommandQueue(ctx, dev, 0, &err);   /* check err */

clEnqueueTask(q[0], k_split, 0, NULL, NULL);
clEnqueueTask(q[1], k_hist,  0, NULL, NULL);
clEnqueueTask(q[2], k_apply, 0, NULL, NULL);
for (int i = 0; i < 3; i++)
    clFinish(q[i]);
```

### 이 문제에는 channel이 맞지 않습니다

이 알고리즘은 한 프레임을 다 본 뒤에야 첫 화소를 낼 수 있습니다. 그동안 프레임을 어딘가에 두어야 하고, 싼 곳은 외부 메모리입니다. 그래서 두 번 읽는 `equalize_swi`가 낫습니다.

동영상이라면 다른 선택도 있습니다. **직전 프레임의 변환표**로 현재 프레임을 바꾸면 화소를 쌓아 둘 필요가 없어 얕은 FIFO로 충분합니다. 대신 장면이 바뀌는 첫 프레임은 예전 표로 바뀝니다. 이것은 화질 문제이므로 영상을 쓰는 쪽과 정합니다.

channel이 잘 맞는 것은 뒤 커널이 앞 커널의 결과를 몇 개만 받아도 일을 시작하는 구조입니다. 이때도 channel 하나에는 쓰는 커널과 읽는 커널이 하나씩만 있어야 합니다. 두 커널이 같은 channel에 쓰면 `aoc`가 오류를 냅니다.

## 몇 시간짜리 컴파일 전에 확인할 것

`aoc`의 전체 하드웨어 컴파일은 몇 시간이 걸립니다. 그 앞에 몇 초에서 몇 분이면 끝나는 단계가 있고, 단계마다 잡을 수 있는 오류가 다릅니다.

| 단계 | 명령 | 잡는 것 | 못 잡는 것 |
|---|---|---|---|
| GPU나 CPU의 OpenCL | 일반 OpenCL 빌드 | 계산 오류 | Intel 전용 channel, FPGA에 관한 모든 것 |
| 에뮬레이터 | `aoc -march=emulator` | 계산 오류, `strict`일 때 일부 멈춤 | 거짓 `ivdep`, 속도, 자원 |
| 보고서 | `aoc -rtl … -report` | II, LSU 종류, 예상 자원 | 데이터에 따라 생기는 오류 |
| 시뮬레이션(preview) | 문서의 simulation 절차 | 만들어진 회로의 결과와 멈춤 | 큰 입력(매우 느림) |
| 하드웨어 | `aoc -board=<이름>` | 실제 클록과 메모리 대기 | |

보고서 단계를 건너뛰지 않습니다. `<이름>/reports/report.html`의 Loop Analysis에서 화소 loop 두 개의 II를 보고, System Viewer에서 `px`와 `out`의 LSU를 봅니다. `px`는 prefetching이나 burst-coalesced, `out`은 burst-coalesced면 됩니다. prefetching은 읽기 전용입니다. atomic-pipelined가 보이면 세는 접근이 외부 메모리에 남은 것입니다. burst-coalesced에 캐시가 붙었다면 어느 읽기의 주소가 연속이 아닌지 찾습니다. 속도가 부족하다는 사실은 대개 여기서 이미 드러나 있습니다.

결과가 에뮬레이터에서는 맞고 보드에서 틀리면 문서가 드는 원인부터 봅니다.

- `ivdep`로 끊은 의존성이 실제로 있음
- 초기화하지 않은 변수나 버퍼를 읽음. GPU에서 우연히 0이던 값에 기대면 여기서 드러납니다. 위 커널이 `hist`를 0으로 채우는 이유입니다.
- 버퍼나 배열의 범위를 넘음
- 조건부 channel 접근의 순서에 기댐
- float 결과의 마지막 비트까지 같다고 비교함

마지막 항목은 오류가 아닐 수도 있습니다. float를 누적하는 loop는 덧셈 결과를 기다리느라 II가 늘기 쉽습니다. `aoc -ffp-reassociate`는 덧셈 순서를 바꿔 균형 트리로 만드는 것을 허락하는데, 그만큼 값이 조금 달라집니다. 이 옵션을 쓴다면 비교에 허용 오차를 둡니다.

### 호스트는 소스가 아니라 `.aocx`를 올립니다

FPGA 회로는 실행 중에 만들 수 없으므로 `clCreateProgramWithSource`를 쓰지 않습니다. 미리 만든 `.aocx`를 읽어 `clCreateProgramWithBinary`에 넘깁니다. 그 뒤의 버퍼와 인자 설정은 GPU와 같습니다.

```c
/* bin, size: contents of equalize.aocx, already read into memory */
const unsigned char *image = bin;
cl_int bin_status, err;
cl_program prog = clCreateProgramWithBinary(ctx, 1, &dev, &size, &image,
                                            &bin_status, &err);
if (err != CL_SUCCESS || bin_status != CL_SUCCESS)
    return -1;
if (clBuildProgram(prog, 1, &dev, "", NULL, NULL) != CL_SUCCESS)
    return -1;
cl_kernel k = clCreateKernel(prog, "equalize_swi", &err);
```

이미 컴파일한 파일이어도 `clBuildProgram()`은 불러야 합니다. 빠뜨리면 `clCreateKernel()`이 `CL_INVALID_VALUE`를 돌려줄 수 있다고 문서의 알려진 문제 목록에 있습니다.

## 지금 시작한다면 무엇을 쓸까

Intel은 단종 공지에서 SYCL(하나의 C++ 소스에 호스트와 장치 코드를 함께 쓰는 Khronos 표준)로 옮기라고 안내했습니다. 지금은 Intel 컴파일러로 그 길을 갈 수 없습니다. oneAPI DPC++/C++는 2025.1에서 FPGA 통합 지원을 뺐고, 2025.2에서는 `-fintelfpga` 옵션도 없앴습니다. 오픈소스 DPC++인 [intel/llvm](https://github.com/intel/llvm)에서도 2025년 12월에 FPGA 확장이 빠졌습니다. 이미 쓰던 사람에게는 FPGA 개발이 되는 2025.0을 계속 쓰라고 안내합니다.

대신 Altera가 2026년 6월에 HLS IP Gen 26.1을 내놓았습니다. SYCL C++로 쓴 커널을 RTL IP로 만드는 도구입니다. 호스트 코드는 에뮬레이션과 시뮬레이션의 테스트벤치로 쓰이고, 만들어진 IP는 Quartus나 Platform Designer에서 설계에 넣습니다. Agilex, Stratix 10 같은 장치에는 Quartus Prime Pro 26.1이 필요합니다. 그러므로 새 설계의 커널을 C++로 쓰는 길은 있습니다. 하지만 이 글의 호스트처럼 카드에 커널을 올리고 띄우던 프로그램을 대신하지는 않습니다. 그 부분은 IP를 부르는 드라이버로 새로 만들어야 합니다.

| 상황 | 선택 |
|---|---|
| OpenCL 코드와 보드가 이미 돌고 있음 | SDK 22.4와 맞는 Quartus·보드 패키지 버전을 그대로 보관. 새 기능은 기대하지 않음 |
| Intel·Altera FPGA로 새로 시작 | C++라면 Altera HLS IP Gen으로 IP를 만들고, 아니면 RTL로 씀([11-14](/blog/embedded/modern-recipes/part11-14-intel-quartus)) |
| 기존 코드를 SYCL로 이미 옮기는 중 | 카드에서 커널을 띄우는 구조면 oneAPI 2025.0에 고정. IP로 바꿀 수 있으면 HLS IP Gen을 검토 |
| AMD FPGA도 가능 | Vitis HLS([11-10](/blog/embedded/modern-recipes/part11-10-hls)) |
| FPGA여야 할 이유가 없음 | 원래 GPU 코드를 유지 |

어느 쪽으로 가든 이 글에서 고친 모양은 남습니다. loop 하나, 연속된 외부 접근, 칩 안의 중간 결과, 깊이를 계산한 FIFO는 도구가 바뀌어도 같은 이유로 필요합니다. 이름은 이렇게 대응합니다.

| Intel OpenCL | SYCL(oneAPI 2025.0까지) | AMD Vitis HLS |
|---|---|---|
| single work-item 커널 | `single_task` | 최상위 C++ 함수 |
| channel | pipe | `hls::stream` |
| `#pragma ivdep` | `[[intel::ivdep]]` | `#pragma HLS DEPENDENCE` |
| `#pragma unroll` | `#pragma unroll` | `#pragma HLS UNROLL` |
| `aoc -march=emulator` | `icpx -fsycl -fintelfpga` | C 시뮬레이션 |
| `.aocx` + OpenCL API | 실행 파일 하나 | `.xclbin` + XRT |

HLS IP Gen에서는 이름이 조금 다릅니다. 네임스페이스가 `sycl::ext::altera`이고, 컴파일 명령은 `ahls`이며, `sycl::ext::intel::pipe`는 `sycl::ext::altera::experimental::pipe`로 바꿔야 합니다.

<details>
<summary>같은 커널을 SYCL의 single_task로 쓴 모습</summary>

HLS IP Gen의 핸드북이 보여 주는 형태를 따랐습니다. `operator()` 안은 OpenCL 커널과 같습니다. 이 부분을 일반 C++로 컴파일해 답이 같은지만 확인했고, SYCL 컴파일러로는 만들지 않았습니다.

```cpp
#include <cstdint>
#include <sycl/sycl.hpp>
#include <sycl/ext/altera/fpga_extensions.hpp>

class EqualizeID;

struct Equalize {
    const uint8_t *px;
    uint8_t *out;
    unsigned n;

    void operator()() const {
        unsigned hist[256] = {};
        uint8_t lut[256];
        for (unsigned i = 0; i < n; i++)
            hist[px[i]]++;
        unsigned sum = 0;
        for (unsigned b = 0; b < 256; b++) {
            sum += hist[b];
            lut[b] = static_cast<uint8_t>(sum * 255u / n);
        }
        for (unsigned i = 0; i < n; i++)
            out[i] = lut[px[i]];
    }
};

/* px and out come from sycl::malloc_shared() on the same queue. */
void run(const uint8_t *px, uint8_t *out, unsigned n, sycl::queue &q)
{
    q.single_task<EqualizeID>(Equalize{px, out, n}).wait();
}
```

큐는 `sycl::queue q{sycl::ext::altera::fpga_emulator_selector_v};`처럼 만듭니다. 시뮬레이션과 하드웨어에는 각각 `fpga_simulator_selector_v`와 `fpga_selector_v`를 씁니다.

</details>

XRT(Xilinx Runtime)는 AMD 가속 카드와 SoC에서 커널을 띄우는 호스트 라이브러리입니다. 자체 C++ API(`xrt::kernel`)와 OpenCL API를 모두 제공하므로, 호스트 코드를 OpenCL로 남겨 두고 커널만 바꾸는 순서도 가능합니다. 카드에서 커널을 띄우는 구조를 유지하려는 사람에게는 이쪽이 가장 가깝습니다.

<details>
<summary>XRT로 커널을 띄우는 호스트 코드</summary>

XRT 202610.2.23.244의 헤더로 문법 검사만 했습니다. 링크하거나 카드에서 실행하지 않았습니다. 예전 예제의 `xrt::kernel(device, uuid, name)`은 이 판에서 deprecated라서 `xrt::hw_context`를 거칩니다.

```cpp title="xrt_equalize.cpp"
#include <cstdint>
#include <string>
#include <vector>
#include <xrt/xrt_bo.h>
#include <xrt/xrt_device.h>
#include <xrt/xrt_hw_context.h>
#include <xrt/xrt_kernel.h>
#include <xrt/experimental/xrt_xclbin.h>

std::vector<uint8_t> equalize(const std::vector<uint8_t>& px)
{
    xrt::device device{0};
    xrt::xclbin xclbin{std::string{"equalize.xclbin"}};
    device.register_xclbin(xclbin);
    xrt::hw_context ctx{device, xclbin.get_uuid()};
    xrt::kernel krnl{ctx, "equalize"};      /* args: px, out, n */

    xrt::bo in (ctx, px.size(), krnl.group_id(0));
    xrt::bo out(ctx, px.size(), krnl.group_id(1));
    in.write(px.data());
    in.sync(XCL_BO_SYNC_BO_TO_DEVICE);

    xrt::run run = krnl(in, out, static_cast<uint32_t>(px.size()));
    run.wait();

    std::vector<uint8_t> result(px.size());
    out.sync(XCL_BO_SYNC_BO_FROM_DEVICE);
    out.read(result.data());
    return result;
}
```

`group_id()`는 그 인자가 연결된 메모리 뱅크를 알려 줍니다. `sync()`를 빠뜨리면 카드는 옛 입력을 읽고, 호스트는 옛 결과를 읽습니다.

</details>

## 전체 코드로 재현하기

커널 세 개는 위의 두 블록을 `equalize.cl` 하나에 이어 붙인 것입니다. macOS 27.2.1, Apple clang 21에서 다음 명령으로 실행했습니다. Linux에서는 OpenCL 헤더와 드라이버를 설치하고 `-framework OpenCL`을 `-lOpenCL`로 바꿉니다. 그 환경에서는 실행하지 않았습니다.

```bash
clang -O2 -Wall -Wno-deprecated-declarations host.c -framework OpenCL -o host && ./host
clang -O2 -Wall depth.c -o depth && ./depth
```

<details>
<summary>host.c — 두 버전을 띄워 C 결과와 비교</summary>

```c title="host.c"
/* Runs both versions of equalize.cl and compares them with plain C. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __APPLE__
#include <OpenCL/opencl.h>
#else
#include <CL/cl.h>
#endif

#define N (640 * 480)

static void check(cl_int err, const char *what)
{
    if (err != CL_SUCCESS) {
        fprintf(stderr, "%s failed: %d\n", what, err);
        exit(1);
    }
}

static void make_lut(const cl_uint *hist, cl_uchar *lut)
{
    cl_uint sum = 0;
    for (int b = 0; b < 256; b++) {
        sum += hist[b];
        lut[b] = (cl_uchar)(sum * 255u / N);
    }
}

static int differ(const cl_uchar *a, const cl_uchar *b)
{
    int bad = 0;
    for (int i = 0; i < N; i++)
        bad += a[i] != b[i];
    return bad;
}

int main(void)
{
    static cl_uchar px[N], want[N], got[N], lut[256];
    static cl_uint hist[256];
    static char src[8192];
    const char *text = src;
    char name[128];
    cl_int err;

    for (int i = 0; i < N; i++)       /* dark image: values 40..103 */
        px[i] = (cl_uchar)(40 + (i % 640) / 10);
    for (int i = 0; i < N; i++)
        hist[px[i]]++;
    make_lut(hist, lut);
    for (int i = 0; i < N; i++)
        want[i] = lut[px[i]];

    cl_platform_id plat;
    cl_device_id dev;
    check(clGetPlatformIDs(1, &plat, NULL), "clGetPlatformIDs");
    check(clGetDeviceIDs(plat, CL_DEVICE_TYPE_GPU, 1, &dev, NULL), "clGetDeviceIDs");
    clGetDeviceInfo(dev, CL_DEVICE_NAME, sizeof name, name, NULL);

    cl_context ctx = clCreateContext(NULL, 1, &dev, NULL, NULL, &err);
    check(err, "clCreateContext");
    cl_command_queue q = clCreateCommandQueue(ctx, dev, 0, &err);
    check(err, "clCreateCommandQueue");

    FILE *f = fopen("equalize.cl", "rb");
    if (!f || fread(src, 1, sizeof src - 1, f) == 0) {
        fprintf(stderr, "cannot read equalize.cl\n");
        return 1;
    }
    fclose(f);
    cl_program prog = clCreateProgramWithSource(ctx, 1, &text, NULL, &err);
    check(err, "clCreateProgramWithSource");
    check(clBuildProgram(prog, 1, &dev, "", NULL, NULL), "clBuildProgram");

    cl_mem in = clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, N, px, &err);
    check(err, "in");
    cl_mem out = clCreateBuffer(ctx, CL_MEM_READ_WRITE, N, NULL, &err);
    check(err, "out");
    printf("device: %s, %d pixels\n", name, N);

    /* GPU style: count, build the table on the host, apply */
    static cl_uint zero[256];
    size_t global = N;
    cl_mem bins = clCreateBuffer(ctx, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR,
                                 sizeof zero, zero, &err);
    check(err, "bins");
    cl_kernel k = clCreateKernel(prog, "hist_ndr", &err);
    check(err, "hist_ndr");
    clSetKernelArg(k, 0, sizeof in, &in);
    clSetKernelArg(k, 1, sizeof bins, &bins);
    check(clEnqueueNDRangeKernel(q, k, 1, NULL, &global, NULL, 0, NULL, NULL), "run");
    check(clEnqueueReadBuffer(q, bins, CL_TRUE, 0, sizeof hist, hist, 0, NULL, NULL), "read");
    make_lut(hist, lut);
    cl_mem table = clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR,
                                  sizeof lut, lut, &err);
    check(err, "table");
    k = clCreateKernel(prog, "apply_ndr", &err);
    check(err, "apply_ndr");
    clSetKernelArg(k, 0, sizeof in, &in);
    clSetKernelArg(k, 1, sizeof table, &table);
    clSetKernelArg(k, 2, sizeof out, &out);
    check(clEnqueueNDRangeKernel(q, k, 1, NULL, &global, NULL, 0, NULL, NULL), "run");
    check(clEnqueueReadBuffer(q, out, CL_TRUE, 0, N, got, 0, NULL, NULL), "read");
    printf("hist_ndr + apply_ndr: %d pixels differ from C\n", differ(got, want));

    /* FPGA style: one task */
    memset(got, 0, sizeof got);
    cl_uint n = N;
    k = clCreateKernel(prog, "equalize_swi", &err);
    check(err, "equalize_swi");
    clSetKernelArg(k, 0, sizeof in, &in);
    clSetKernelArg(k, 1, sizeof out, &out);
    clSetKernelArg(k, 2, sizeof n, &n);
    check(clEnqueueTask(q, k, 0, NULL, NULL), "task");
    check(clEnqueueReadBuffer(q, out, CL_TRUE, 0, N, got, 0, NULL, NULL), "read");
    printf("equalize_swi:         %d pixels differ from C\n", differ(got, want));
    printf("value 40 -> %d, value 103 -> %d\n", lut[40], lut[103]);
    return 0;
}
```

</details>

<details>
<summary>depth.c — channel 깊이를 바꿔 보는 모델</summary>

```c title="depth.c"
/* Three kernels, each advancing by at most one channel transfer per step. */
#include <stdio.h>

#define N (640 * 480)                 /* pixels per frame */

static void run(int depth)
{
    int c_px = 0, c_hist = 0, c_lut = 0;          /* values waiting in FIFO */
    int sent_h = 0, sent_p = 0, counted = 0, lut = 0, got_lut = 0, out = 0;

    for (;;) {
        int moved = 0;

        /* split: write c_hist, then c_px, for every pixel */
        if (sent_h == sent_p && sent_h < N && c_hist < depth) {
            c_hist++; sent_h++; moved = 1;
        } else if (sent_h > sent_p && c_px < depth) {
            c_px++; sent_p++; moved = 1;
        }
        /* hist: count the whole frame, then send 256 table entries */
        if (counted < N) {
            if (c_hist > 0) { c_hist--; counted++; moved = 1; }
        } else if (lut < 256 && c_lut < depth) {
            c_lut++; lut++; moved = 1;
        }
        /* apply: read the table first, then the pixels */
        if (got_lut < 256) {
            if (c_lut > 0) { c_lut--; got_lut++; moved = 1; }
        } else if (c_px > 0) {
            c_px--; out++; moved = 1;
        }

        if (!moved) break;
    }
    printf("depth %6d: %s, counted %6d, applied %6d, c_px holds %d\n",
           depth, out == N ? "done" : "HANG", counted, out, c_px);
}

int main(void)
{
    run(64);
    run(4096);
    run(N - 2);
    run(N - 1);
    return 0;
}
```

</details>

## 정리

- GPU 커널을 옮길 때는 먼저 화소별 work-item과 `atomic`을 loop 하나로 바꿉니다. 원래 커널과 같은 답인지는 GPU에서 확인할 수 있습니다.
- 외부 메모리는 `px[i]`처럼 순서대로만 읽고 쓰게 하고, 데이터에 따라 튀는 접근은 칩 안의 배열로 옮깁니다.
- 뒤 커널이 한 프레임을 기다리는 구조에서는 channel 깊이도 한 프레임이 필요합니다. 외부 메모리를 두 번 읽는 편이 싸다면 그렇게 합니다.
- 에뮬레이터는 channel 깊이를 무시하고 거짓 `ivdep`를 통과시킵니다. 깊이는 `strict`로 돌리고, 의존성은 코드에서 따집니다.
- 하드웨어 컴파일 전에 보고서에서 II와 LSU 종류를 봅니다.
- 이 SDK는 단종됐고 Intel의 SYCL 컴파일러에서도 FPGA가 빠졌습니다. 유지보수라면 버전을 고정합니다. 새 설계의 커널을 C++로 쓰려면 Altera HLS IP Gen이나 Vitis HLS로 시작합니다.

다음 편은 [Quartus 프로젝트 준비](/blog/embedded/modern-recipes/part11-14-intel-quartus)입니다. RTL의 리셋 동작을 시험하고 프로젝트에 소스와 클록 제약을 연결합니다.

## 참고 자료

- Intel, [FPGA SDK for OpenCL Pro Edition Best Practices Guide](https://docs.altera.com/r/docs/683521/22.4) 22.4(683521): 1.3절(single work-item과 NDRange), 3.6절(LSU 종류), 4.7절(`restrict`), 6.1.3절(II 227에서 2), 4.2절(unroll), 6.1.5절(`ivdep`), 8.1절(커널 합치기), 8.4절(칩 안 RAM의 동시 접근)
- Intel, [FPGA SDK for OpenCL Pro Edition Programming Guide](https://docs.altera.com/r/docs/683846/22.4) 22.4(683846): 5.4절(channel), 6.1.5절(command queue), 7.3절·7.11절(`-rtl`, `-report`), 8.2.2절(에뮬레이터의 channel 깊이), 8.7절(에뮬레이터와 하드웨어의 차이), 8.10절(알려진 문제)
- Intel, [oneAPI DPC++/C++ Compiler 2025 Release Notes](https://www.intel.com/content/www/us/en/developer/articles/release-notes/oneapi-dpcpp/2025.html): FPGA 지원 제거
- Altera, [HLS IP Gen Handbook](https://docs.altera.com/r/docs/m615048/current) 2026년 7월 판: 2.1절(필요한 Quartus), 4.2절(IP와 테스트벤치), 5.1절·5.3절(커널 형태와 장치 선택)
- Altera, [HLS IP Gen Release Notes](https://docs.altera.com/r/docs/m707363/current) 26.1: 2026년 6월 29일 첫 출시, pipe 이름 변경
- Intel, *Migrating OpenCL FPGA Designs to SYCL* 2024(767849): OpenCL과 SYCL의 대응
- AMD, *Vitis Application Acceleration Development* UG1393 2024.1과 XRT [`xrt_kernel.h`](https://github.com/Xilinx/XRT/blob/202610.2.23.244/src/runtime_src/core/include/xrt/xrt_kernel.h) 202610.2.23.244

## 관련 항목

- [11-10: Vitis HLS](/blog/embedded/modern-recipes/part11-10-hls) — 갈라졌다 다시 만나는 FIFO가 멈추는 모습을 RTL 시뮬레이션으로 보고, 깊이를 줄여 가며 정합니다.
- [11-11: HLS 최적화](/blog/embedded/modern-recipes/part11-11-hls-optimization) — 같은 히스토그램 loop의 II를 계산하고 거짓 의존성 선언이 화소를 잃는 것을 확인합니다.
- [11-05: PS-PL 통신](/blog/embedded/modern-recipes/part11-05-ps-pl-communication) — 카드가 아니라 SoC에서 CPU와 FPGA가 데이터를 주고받는 길입니다.
